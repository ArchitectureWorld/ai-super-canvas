import { sql } from 'drizzle-orm';
import { check, foreignKey, index, jsonb, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { accounts } from './identity';
import { familyWorkflowLinks } from './family';
export const workflowProjectMembers = pgTable('workflow_project_members', {
    workflowId: uuid('workflow_id').notNull(), familyRef: text('family_ref').notNull(), personRef: text('person_ref').notNull(),
    accountId: uuid('account_id').notNull().references(() => accounts.id), role: text('role').notNull(), status: text('status').notNull().default('active'),
    grantedByAccountId: uuid('granted_by_account_id').notNull().references(() => accounts.id), createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(), updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
    primaryKey({ columns: [table.workflowId, table.personRef] }), unique('workflow_project_members_account_unique').on(table.workflowId, table.accountId),
    check('workflow_project_members_role_check', sql `${table.role} IN ('viewer','editor')`), check('workflow_project_members_status_check', sql `${table.status} IN ('active','revoked')`),
    foreignKey({ columns: [table.familyRef, table.workflowId], foreignColumns: [familyWorkflowLinks.familyRef, familyWorkflowLinks.workflowId] }).onDelete('cascade'),
]);
export const workflowProjectTransfers = pgTable('workflow_project_transfers', {
    id: uuid('id').primaryKey(), workflowId: uuid('workflow_id').notNull(), familyRef: text('family_ref').notNull(), personRef: text('person_ref').notNull(), accountId: uuid('account_id').notNull().references(() => accounts.id),
    commandKey: uuid('command_key').notNull(), payloadHash: text('payload_hash').notNull(), requestJson: jsonb('request_json').notNull(), phase: text('phase').notNull().default('reserved'), transferRef: text('transfer_ref'), snapshotJson: jsonb('snapshot_json'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(), updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
    unique('workflow_project_transfers_command_unique').on(table.familyRef, table.personRef, table.commandKey), unique('workflow_project_transfers_ref_unique').on(table.transferRef),
    foreignKey({ columns: [table.familyRef, table.workflowId], foreignColumns: [familyWorkflowLinks.familyRef, familyWorkflowLinks.workflowId] }).onDelete('cascade'),
    check('workflow_project_transfers_payload_hash_check', sql `${table.payloadHash} ~ '^[a-f0-9]{64}$'`), check('workflow_project_transfers_request_json_check', sql `jsonb_typeof(${table.requestJson})='object'`), check('workflow_project_transfers_phase_check', sql `${table.phase} IN ('reserved','prepared','ready')`),
    check('workflow_project_transfers_check', sql `(${table.phase}='reserved' AND ${table.transferRef} IS NULL AND ${table.snapshotJson} IS NULL) OR (${table.phase} IN ('prepared','ready') AND ${table.transferRef} IS NOT NULL AND ${table.transferRef} LIKE 'project-transfer:%' AND ${table.snapshotJson} IS NOT NULL AND jsonb_typeof(${table.snapshotJson})='object')`),
    index('workflow_project_transfers_ready_idx').on(table.workflowId, table.createdAt, table.id).where(sql `${table.phase}='ready'`),
]);
