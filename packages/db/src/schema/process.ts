import { sql } from 'drizzle-orm';
import { pgTable, boolean, uuid, text, integer, jsonb, timestamp, unique, check, foreignKey } from 'drizzle-orm/pg-core';
import { sessions, workflows } from './workflows';
export const processSnapshots = pgTable('process_snapshots', {
  id: uuid('id').primaryKey(),
  workflowId: uuid('workflow_id').notNull().references(() => workflows.id),
  sessionId: uuid('session_id').notNull(),
  sourceRevision: integer('source_revision').notNull(),
  contentHash: text('content_hash').notNull(),
  snapshot: jsonb('snapshot').notNull(),
}, (t) => [
  foreignKey({ columns: [t.workflowId,t.sessionId], foreignColumns: [sessions.workflowId,sessions.id], name: 'process_snapshot_session_fk' }),
  unique('process_snapshot_revision_unique').on(t.sessionId,t.sourceRevision),
  check('process_snapshot_revision_positive',sql`${t.sourceRevision}>0`),
]);
export const processSourceOutbox = pgTable('process_source_outbox', {
  eventId: uuid('event_id').primaryKey(),
  snapshotId: uuid('snapshot_id').notNull().references(() => processSnapshots.id),
  state: text('state').notNull().default('pending'),
  leaseToken: uuid('lease_token'),
  leaseExpiresAt: timestamp('lease_expires_at',{withTimezone:true}),
  attempts: integer('attempts').notNull().default(0),
}, (t) => [
  unique('process_outbox_snapshot_unique').on(t.snapshotId),
  check('process_outbox_state_check',sql`${t.state} IN ('pending','running','delivered')`),
  check('process_outbox_attempts_check',sql`${t.attempts}>=0`),
  check('process_outbox_lease_check',sql`(${t.state}='running' AND ${t.leaseToken} IS NOT NULL AND ${t.leaseExpiresAt} IS NOT NULL) OR (${t.state}<>'running' AND ${t.leaseToken} IS NULL AND ${t.leaseExpiresAt} IS NULL)`),
]);
export const processSnapshotCommands = pgTable('process_snapshot_commands', {
  workflowId: uuid('workflow_id').notNull().references(() => workflows.id),
  commandKey: text('command_key').notNull(),
  requestHash: text('request_hash').notNull(),
  snapshotId: uuid('snapshot_id').notNull().references(() => processSnapshots.id),
}, (t) => [unique('process_snapshot_command_unique').on(t.workflowId,t.commandKey)]);

export const processSourcePermissions = pgTable('process_source_permissions', {
  workflowId: uuid('workflow_id').notNull().references(() => workflows.id),
  sessionId: uuid('session_id').primaryKey(),
  readAllowed: boolean('read_allowed').notNull().default(true),
  writeAllowed: boolean('write_allowed').notNull().default(true),
}, (t) => [foreignKey({name:'process_source_permission_session_fk',columns:[t.workflowId,t.sessionId],foreignColumns:[sessions.workflowId,sessions.id]})]);
