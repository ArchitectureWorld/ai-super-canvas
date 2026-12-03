import { sql } from 'drizzle-orm';
import { pgTable, text, uuid, integer, check, unique, foreignKey } from 'drizzle-orm/pg-core';
import { accounts } from './identity';
import { workflows, sessions } from './workflows';
import {familyWorkflowIntegrations} from './integrations';

export const familyWorkflowLinks = pgTable('family_workflow_links', {
  formalIntegrationId:uuid('formal_integration_id').unique().references(()=>familyWorkflowIntegrations.id),
  familyRef: text('family_ref').notNull(),
  personRef: text('person_ref').notNull(),
  sourceWorkUri: text('source_work_uri').primaryKey(),
  accountId: uuid('account_id').notNull().references(() => accounts.id),
  workflowId: uuid('workflow_id').notNull().references(() => workflows.id, { onDelete: 'cascade' }),
  rootSessionId: uuid('root_session_id').notNull(),
  sourceSequence: integer('source_sequence').notNull(),
  aclVersion: integer('acl_version').notNull().default(1),
  payloadCanonical: text('payload_canonical').notNull(),
  status: text('status').notNull().default('active'),
}, (table) => [
  unique('family_workflow_links_workflow_unique').on(table.workflowId),
  unique('family_workflow_links_family_workflow_unique').on(table.familyRef,table.workflowId),
  check('family_workflow_links_status_check', sql`${table.status} IN ('active','revoked')`),
  check('family_workflow_links_acl_version_check', sql`${table.aclVersion} > 0`),
  check('family_workflow_links_sequence_check', sql`${table.sourceSequence} >= 0`),
  foreignKey({ name: 'family_workflow_root_session_fk', columns: [table.workflowId, table.rootSessionId], foreignColumns: [sessions.workflowId, sessions.id] }),
]);
