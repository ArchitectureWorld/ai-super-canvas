import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { accounts, agentBindings, agents } from './identity';
import {
  familyInvocationState,
  messageRole,
  runStatus,
  runtimeKind,
  transcriptGapKind,
} from './enums';
import { sessionRuntimeRefs, sessions } from './workflows';

export const modelCatalogEntries = pgTable(
  'model_catalog_entries',
  {
    id: uuid('id').primaryKey(),
    runtimeKind: runtimeKind('runtime_kind').notNull(),
    providerKey: text('provider_key').notNull(),
    modelKey: text('model_key').notNull(),
    displayName: text('display_name').notNull(),
    capabilities: jsonb('capabilities').notNull().default({}),
    availability: text('availability').notNull(),
    discoverySource: text('discovery_source').notNull(),
    observedAt: timestamp('observed_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    check(
      'model_catalog_entries_availability_check',
      sql`${table.availability} IN ('available', 'degraded', 'disabled')`,
    ),
    unique('model_catalog_entries_runtime_provider_model_unique').on(
      table.runtimeKind,
      table.providerKey,
      table.modelKey,
    ),
  ],
);

export const sessionConfigRevisions = pgTable(
  'session_config_revisions',
  {
    id: uuid('id').primaryKey(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    modelEntryId: uuid('model_entry_id'),
    instructionsOverlay: text('instructions_overlay'),
    toolPolicy: jsonb('tool_policy').notNull().default({}),
    contextPolicy: jsonb('context_policy').notNull().default({}),
    createdByAccountId: uuid('created_by_account_id')
      .notNull()
      .references(() => accounts.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('session_config_revisions_version_positive', sql`${table.version} > 0`),
    unique('session_config_revisions_session_version_unique').on(
      table.sessionId,
      table.version,
    ),
    unique('session_config_revisions_session_id_unique').on(
      table.sessionId,
      table.id,
    ),
    foreignKey({
      name: 'session_config_model_entry_fk',
      columns: [table.modelEntryId],
      foreignColumns: [modelCatalogEntries.id],
    }),
  ],
);

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey(),
    workflowId: uuid('workflow_id').notNull(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    runId: uuid('run_id'),
    ordinal: bigint('ordinal', { mode: 'number' }).notNull(),
    role: messageRole('role').notNull(),
    actorAccountId: uuid('actor_account_id').references(() => accounts.id),
    actorAgentId: uuid('actor_agent_id').references(() => agents.id),
    content: jsonb('content').notNull(),
    status: text('status').notNull(),
    externalMessageRef: text('external_message_ref'),
    sourceRuntimeEventKey: text('source_runtime_event_key'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('messages_ordinal_nonnegative', sql`${table.ordinal} >= 0`),
    check(
      'messages_status_check',
      sql`${table.status} IN ('partial', 'completed', 'failed')`,
    ),
    check(
      'messages_actor_by_role_check',
      sql`(
        ${table.role} = 'user'
        AND ${table.actorAccountId} IS NOT NULL
        AND ${table.actorAgentId} IS NULL
      ) OR (
        ${table.role} = 'assistant'
        AND ${table.actorAccountId} IS NULL
        AND ${table.actorAgentId} IS NOT NULL
      ) OR ${table.role} IN ('system', 'tool')`,
    ),
    check(
      'messages_runtime_event_requires_run',
      sql`${table.sourceRuntimeEventKey} IS NULL OR ${table.runId} IS NOT NULL`,
    ),
    unique('messages_session_ordinal_unique').on(table.sessionId, table.ordinal),
    unique('messages_session_id_unique').on(table.sessionId, table.id),
    unique('messages_workflow_id_unique').on(table.workflowId, table.id),
    foreignKey({
      name: 'messages_session_workflow_fk',
      columns: [table.workflowId, table.sessionId],
      foreignColumns: [sessions.workflowId, sessions.id],
    }).onDelete('cascade'),
    uniqueIndex('messages_runtime_projection_unique')
      .on(table.runId, table.sourceRuntimeEventKey)
      .where(sql`${table.sourceRuntimeEventKey} IS NOT NULL`),
    index('messages_session_created_idx').on(table.sessionId, table.createdAt),
  ],
);

export const runs = pgTable(
  'runs',
  {
    id: uuid('id').primaryKey(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    agentBindingId: uuid('agent_binding_id')
      .notNull()
      .references(() => agentBindings.id),
    configRevisionId: uuid('config_revision_id')
      .notNull()
      .references(() => sessionConfigRevisions.id),
    triggerMessageId: uuid('trigger_message_id')
      .notNull()
      .references(() => messages.id),
    previousRunId: uuid('previous_run_id'),
    idempotencyKey: text('idempotency_key').notNull(),
    status: runStatus('status').notNull().default('queued'),
    runtimeRunRef: text('runtime_run_ref'),
    runtimeSessionRefId: uuid('runtime_session_ref_id'),
    runtimeSessionExternalRef: text('runtime_session_external_ref'),
    expectedHistoryDigest: text('expected_history_digest'),
    runtimeBindingSnapshot: jsonb('runtime_binding_snapshot').notNull(),
    modelSnapshot: jsonb('model_snapshot').notNull(),
    toolPolicySnapshot: jsonb('tool_policy_snapshot').notNull(),
    contextPolicySnapshot: jsonb('context_policy_snapshot').notNull(),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('runs_session_idempotency_unique').on(
      table.sessionId,
      table.idempotencyKey,
    ),
    unique('runs_session_id_unique').on(table.sessionId, table.id),
    unique('runs_id_trigger_message_unique').on(table.id, table.triggerMessageId),
    check(
      'runs_runtime_session_ref_pair',
      sql`(
        ${table.runtimeSessionRefId} IS NULL
        AND ${table.runtimeSessionExternalRef} IS NULL
      ) OR (
        ${table.runtimeSessionRefId} IS NOT NULL
        AND ${table.runtimeSessionExternalRef} IS NOT NULL
      )`,
    ),
    foreignKey({name:'runs_previous_same_session_fk',columns:[table.sessionId,table.previousRunId],foreignColumns:[table.sessionId,table.id]}),
    check('runs_previous_not_self',sql`${table.previousRunId} IS NULL OR ${table.previousRunId} <> ${table.id}`),
    foreignKey({
      name: 'runs_runtime_session_ref_fk',
      columns: [
        table.sessionId,
        table.agentBindingId,
        table.runtimeSessionRefId,
        table.runtimeSessionExternalRef,
      ],
      foreignColumns: [
        sessionRuntimeRefs.sessionId,
        sessionRuntimeRefs.agentBindingId,
        sessionRuntimeRefs.id,
        sessionRuntimeRefs.externalSessionRef,
      ],
    }),
    foreignKey({
      name: 'runs_session_binding_fk',
      columns: [table.sessionId, table.agentBindingId],
      foreignColumns: [sessions.id, sessions.agentBindingId],
    }),
    foreignKey({
      name: 'runs_session_config_fk',
      columns: [table.sessionId, table.configRevisionId],
      foreignColumns: [
        sessionConfigRevisions.sessionId,
        sessionConfigRevisions.id,
      ],
    }),
    foreignKey({
      name: 'runs_session_trigger_message_fk',
      columns: [table.sessionId, table.triggerMessageId],
      foreignColumns: [messages.sessionId, messages.id],
    }),
    uniqueIndex('runs_one_active_per_session')
      .on(table.sessionId)
      .where(
        sql`${table.status} IN ('queued', 'running', 'waiting_approval', 'reconciling')`,
      ),
    index('runs_session_created_idx').on(table.sessionId, table.createdAt.desc()),
  ],
);

export const familyRuntimeInvocations = pgTable(
  'family_runtime_invocations',
  {
    runId: uuid('run_id')
      .primaryKey()
      .references(() => runs.id, { onDelete: 'cascade' }),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    invocationRef: text('invocation_ref').notNull().unique(),
    correlationRef: text('correlation_ref').notNull().unique(),
    resultProtocolVersion: integer('result_protocol_version').notNull().default(0),
    resultSha256: text('result_sha256'),
    requestSha256: text('request_sha256').notNull(),
    serviceRef: text('service_ref').notNull(),
    product: text('product').notNull(),
    familyRef: text('family_ref').notNull(),
    familyPersonRef: text('family_person_ref').notNull(),
    familyAgentRef: text('family_agent_ref').notNull(),
    localSessionRef: text('local_session_ref').notNull(),
    timeoutMs: integer('timeout_ms').notNull(),
    requestedAt: timestamp('requested_at', { withTimezone: true }),
    uncertainUntil: timestamp('uncertain_until', { withTimezone: true }),
    state: familyInvocationState('state').notNull(),
    requestedExternalSessionRef: text('requested_external_session_ref'),
    commandReceiptId: uuid('command_receipt_id').notNull().unique(),
    promptMessageId: uuid('prompt_message_id')
      .notNull()
      .unique()
      .references(() => messages.id),
    promptSha256: text('prompt_sha256').notNull(),
    resultExternalSessionRef: text('result_external_session_ref'),
    safeErrorCode: text('safe_error_code'),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'family_runtime_invocations_session_run_fk',
      columns: [table.sessionId, table.runId],
      foreignColumns: [runs.sessionId, runs.id],
    }),
    foreignKey({
      name: 'family_runtime_invocations_run_prompt_fk',
      columns: [table.runId, table.promptMessageId],
      foreignColumns: [runs.id, runs.triggerMessageId],
    }),
    foreignKey({
      name: 'family_runtime_invocations_session_prompt_fk',
      columns: [table.sessionId, table.promptMessageId],
      foreignColumns: [messages.sessionId, messages.id],
    }),
    check(
      'family_runtime_invocations_scope_check',
      sql`${table.requestSha256} ~ '^[a-f0-9]{64}$'
        AND ${table.promptSha256} ~ '^[a-f0-9]{64}$'
        AND ${table.serviceRef} ~ '^service:[a-z0-9][a-z0-9._:-]{1,126}$'
        AND ${table.product} = 'canvas'
        AND ${table.familyRef} ~ '^family:[a-z0-9][a-z0-9._:-]{1,126}$'
        AND ${table.familyPersonRef} ~ '^person:[a-z0-9][a-z0-9._:-]{1,126}$'
        AND ${table.familyAgentRef} ~ '^agent:[a-z0-9][a-z0-9._:-]{1,126}$'
        AND ${table.localSessionRef} ~ '^local-session:[a-z0-9][a-z0-9._:-]{1,126}$'
        AND (
          ${table.requestedExternalSessionRef} IS NULL
          OR ${table.requestedExternalSessionRef} ~ '^external-session:[a-z0-9][a-z0-9._:-]{1,126}$'
        )
        AND (
          ${table.resultExternalSessionRef} IS NULL
          OR ${table.resultExternalSessionRef} ~ '^external-session:[a-z0-9][a-z0-9._:-]{1,126}$'
        )
        AND (
          ${table.safeErrorCode} IS NULL
          OR ${table.safeErrorCode} ~ '^[A-Z][A-Z0-9_]{2,63}$'
        )`,
    ),
    check(
      'family_runtime_invocations_timeout_check',
      sql`${table.timeoutMs} BETWEEN 1000 AND 300000
        AND (
          ${table.requestedAt} IS NULL
          OR ${table.uncertainUntil} >= ${table.requestedAt}
        )`,
    ),
    check(
      'family_runtime_invocations_state_check',
      sql`(
        ${table.state} = 'prepared'
        AND ${table.requestedAt} IS NULL
        AND ${table.uncertainUntil} IS NULL
        AND ${table.resultExternalSessionRef} IS NULL
        AND ${table.safeErrorCode} IS NULL
        AND ${table.completedAt} IS NULL
      ) OR (
        ${table.state} = 'dispatching'
        AND ${table.requestedAt} IS NOT NULL
        AND ${table.uncertainUntil} IS NOT NULL
        AND ${table.resultExternalSessionRef} IS NULL
        AND ${table.safeErrorCode} IS NULL
        AND ${table.completedAt} IS NULL
      ) OR (
        ${table.state} IN ('succeeded', 'result_unavailable')
        AND ${table.requestedAt} IS NOT NULL
        AND ${table.uncertainUntil} IS NOT NULL
        AND ${table.resultExternalSessionRef} IS NOT NULL
        AND ${table.safeErrorCode} IS NULL
        AND ${table.completedAt} IS NOT NULL
      ) OR (
        ${table.state} = 'failed'
        AND ${table.requestedAt} IS NOT NULL
        AND ${table.uncertainUntil} IS NOT NULL
        AND ${table.resultExternalSessionRef} IS NULL
        AND ${table.safeErrorCode} IS NOT NULL
        AND ${table.completedAt} IS NOT NULL
      )`,
    ),
    check(
      'family_runtime_invocations_external_ref_check',
      sql`${table.resultExternalSessionRef} IS NULL
        OR ${table.requestedExternalSessionRef} IS NULL
        OR ${table.resultExternalSessionRef} = ${table.requestedExternalSessionRef}`,
    ),
    index('family_runtime_invocations_state_uncertain_idx').on(
      table.state,
      table.uncertainUntil,
    ),
    index('family_runtime_invocations_session_created_idx').on(
      table.sessionId,
      table.createdAt.desc(),
    ),
  ],
);

// Drizzle 0.45.2 cannot model DEFERRABLE foreign keys. Keep the exact migration
// contract exported and locked by schema-contract.test.ts instead of declaring a
// misleading non-deferrable relation in the table builder.
export const familyRuntimeInvocationsReceiptRunForeignKeySql =
  'CONSTRAINT "family_runtime_invocations_receipt_run_fk" '
  + 'FOREIGN KEY("command_receipt_id", "run_id") '
  + 'REFERENCES public."command_receipts"("id", "result_id") '
  + 'DEFERRABLE INITIALLY DEFERRED';

export const sessionTranscriptGaps = pgTable(
  'session_transcript_gaps',
  {
    id: uuid('id').primaryKey(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    runId: uuid('run_id').notNull().unique(),
    kind: transcriptGapKind('kind').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('session_transcript_gaps_session_run_unique').on(
      table.sessionId,
      table.runId,
    ),
    foreignKey({
      name: 'session_transcript_gaps_session_run_fk',
      columns: [table.sessionId, table.runId],
      foreignColumns: [runs.sessionId, runs.id],
    }).onDelete('cascade'),
  ],
);

export const runEvents = pgTable(
  'run_events',
  {
    id: uuid('id').primaryKey(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    sequence: bigint('sequence', { mode: 'number' }).notNull(),
    eventType: text('event_type').notNull(),
    payload: jsonb('payload').notNull(),
    externalEventRef: text('external_event_ref'),
    runtimeEventKey: text('runtime_event_key').notNull(),
    eventFingerprint: text('event_fingerprint').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    ingestedAt: timestamp('ingested_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('run_events_sequence_nonnegative', sql`${table.sequence} >= 0`),
    unique('run_events_sequence_unique').on(table.runId, table.sequence),
    unique('run_events_runtime_key_unique').on(table.runId, table.runtimeEventKey),
    uniqueIndex('run_events_external_ref_unique')
      .on(table.runId, table.externalEventRef)
      .where(sql`${table.externalEventRef} IS NOT NULL`),
    index('run_events_run_sequence_idx').on(table.runId, table.sequence),
  ],
);
