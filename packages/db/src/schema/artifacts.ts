import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { runs } from './execution';
import { accounts, workspaces } from './identity';
import { sessions, workflows } from './workflows';

export const canvasArtifacts = pgTable(
  'canvas_artifacts',
  {
    id: uuid('id').primaryKey(),
    accountId: uuid('account_id').notNull().references(() => accounts.id),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
    workflowId: uuid('workflow_id').notNull().references(() => workflows.id),
    sessionId: uuid('session_id').notNull().references(() => sessions.id),
    runId: uuid('run_id').notNull().references(() => runs.id),
    idempotencyKey: text('idempotency_key').notNull(),
    payloadHash: text('payload_hash').notNull(),
    payloadCanonical: text('payload_canonical').notNull(),
    fileName: text('file_name').notNull(),
    mediaType: text('media_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    sensitivity: text('sensitivity').notNull(),
    content: text('content').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('canvas_artifacts_size_nonnegative', sql`${table.sizeBytes} >= 0`),
    check('canvas_artifacts_sha256', sql`${table.sha256} ~ '^[a-f0-9]{64}$'`),
    check('canvas_artifacts_filename', sql`${table.fileName} <> '' AND ${table.fileName} !~ '[/\\\\]'`),
    unique('canvas_artifacts_account_session_idempotency').on(
      table.accountId,
      table.sessionId,
      table.idempotencyKey,
    ),
    foreignKey({
      name: 'canvas_artifacts_workflow_workspace_fk',
      columns: [table.workspaceId, table.workflowId],
      foreignColumns: [workflows.workspaceId, workflows.id],
    }),
    foreignKey({
      name: 'canvas_artifacts_session_workflow_fk',
      columns: [table.workflowId, table.sessionId],
      foreignColumns: [sessions.workflowId, sessions.id],
    }),
    foreignKey({
      name: 'canvas_artifacts_run_session_fk',
      columns: [table.sessionId, table.runId],
      foreignColumns: [runs.sessionId, runs.id],
    }),
    index('canvas_artifacts_session_idx').on(table.sessionId, table.createdAt),
  ],
);
