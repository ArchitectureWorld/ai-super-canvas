import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { accounts, agentBindings, workspaces } from './identity';
import { sessions, workflows } from './workflows';

export const familyWorkflowIntegrations = pgTable(
  'family_workflow_integrations',
  {
    id: uuid('id').primaryKey(),
    accountId: uuid('account_id').notNull().references(() => accounts.id),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
    agentBindingId: uuid('agent_binding_id').notNull(),
    principalUri: text('principal_uri').notNull(),
    sourceWorkUri: text('source_work_uri').notNull(),
    sourceSequence: integer('source_sequence').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    payloadHash: text('payload_hash').notNull(),
    payloadCanonical: text('payload_canonical').notNull(),
    sourceProjection: jsonb('source_projection').notNull(),
    workflowId: uuid('workflow_id').notNull().references(() => workflows.id),
    rootSessionCommandId: uuid('root_session_command_id').notNull(),
    rootSessionId: uuid('root_session_id').references(() => sessions.id),
    status: text('status').notNull().default('prepared'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('family_workflow_integrations_sequence_nonnegative', sql`${table.sourceSequence} >= 0`),
    foreignKey({
      name: 'family_workflow_agent_binding_fk',
      columns: [table.agentBindingId],
      foreignColumns: [agentBindings.id],
    }),
    check('family_workflow_integrations_status', sql`${table.status} IN ('prepared', 'ready', 'revoked')`),
    check(
      'family_workflow_integrations_ready_session',
      sql`(${table.status} = 'prepared' AND ${table.rootSessionId} IS NULL AND ${table.revokedAt} IS NULL) OR (${table.status} = 'ready' AND ${table.rootSessionId} IS NOT NULL AND ${table.revokedAt} IS NULL) OR (${table.status} = 'revoked' AND ${table.rootSessionId} IS NOT NULL AND ${table.revokedAt} IS NOT NULL)`,
    ),
    unique('family_workflow_integrations_actor_idempotency').on(
      table.principalUri,
      table.idempotencyKey,
    ),
    unique('family_workflow_integrations_source_version').on(
      table.principalUri,
      table.sourceWorkUri,
      table.sourceSequence,
    ),
    index('family_workflow_integrations_workflow_idx').on(table.workflowId),
  ],
);
