import {sql} from 'drizzle-orm';
import type {PgTableExtraConfigValue} from 'drizzle-orm/pg-core';
import {pgTable,uuid,text,integer,jsonb,timestamp,unique,foreignKey,check} from 'drizzle-orm/pg-core';
import {accounts} from './identity';
import {sessions,trunkRevisions,workflows} from './workflows';
import {messages,runs} from './execution';
const created=()=>timestamp('created_at',{withTimezone:true}).notNull().defaultNow();
/** Native Canvas outcomes. Normal artifacts always retain a completed Session/Run/Message source. */
export const canvasOutcomeArtifacts=pgTable('canvas_outcome_artifacts',{
 id:uuid('id').primaryKey(),workflowId:uuid('workflow_id').notNull().references(()=>workflows.id,{onDelete:'cascade'}),
 sourceSessionId:uuid('source_session_id').notNull(),sourceRunId:uuid('source_run_id').notNull(),sourceMessageId:uuid('source_message_id').notNull(),
 createdByAccountId:uuid('created_by_account_id').notNull().references(()=>accounts.id),title:text('title').notNull(),revision:integer('revision').notNull(),content:jsonb('content').notNull(),contentHash:text('content_hash').notNull(),status:text('status').notNull(),createdAt:created(),
},(t):PgTableExtraConfigValue[]=>[
 unique('canvas_outcome_artifacts_workflow_id_unique').on(t.workflowId,t.id),
 check('canvas_outcome_artifacts_revision_positive',sql`${t.revision}>0`),check('canvas_outcome_artifacts_status_check',sql`${t.status} IN ('ready','accepted')`),
 foreignKey({name:'canvas_outcome_artifacts_source_session_fk',columns:[t.workflowId,t.sourceSessionId],foreignColumns:[sessions.workflowId,sessions.id]}),
 foreignKey({name:'canvas_outcome_artifacts_source_message_fk',columns:[t.workflowId,t.sourceMessageId],foreignColumns:[messages.workflowId,messages.id]}),
 foreignKey({name:'canvas_outcome_artifacts_message_session_fk',columns:[t.sourceSessionId,t.sourceMessageId],foreignColumns:[messages.sessionId,messages.id]}),
 foreignKey({name:'canvas_outcome_artifacts_source_run_fk',columns:[t.sourceSessionId,t.sourceRunId],foreignColumns:[runs.sessionId,runs.id]}),
]);
export const canvasProposals=pgTable('canvas_proposals',{
 id:uuid('id').primaryKey(),workflowId:uuid('workflow_id').notNull().references(()=>workflows.id,{onDelete:'cascade'}),artifactId:uuid('artifact_id').notNull(),baseRevisionId:uuid('base_revision_id').notNull(),version:integer('version').notNull(),operation:jsonb('operation').notNull(),status:text('status').notNull(),notes:text('notes').notNull().default(''),createdByAccountId:uuid('created_by_account_id').notNull().references(()=>accounts.id),acceptedTrunkRevisionId:uuid('accepted_trunk_revision_id'),createdAt:created(),
},(t):PgTableExtraConfigValue[]=>[
 unique('canvas_proposals_workflow_id_unique').on(t.workflowId,t.id),check('canvas_proposals_version_positive',sql`${t.version}>0`),check('canvas_proposals_status_check',sql`${t.status} IN ('pending','accepted','rejected','stale')`),check('canvas_proposals_acceptance_check',sql`(${t.status}='accepted')=(${t.acceptedTrunkRevisionId} IS NOT NULL)`),
 foreignKey({name:'canvas_proposals_artifact_fk',columns:[t.workflowId,t.artifactId],foreignColumns:[canvasOutcomeArtifacts.workflowId,canvasOutcomeArtifacts.id]}),
 foreignKey({name:'canvas_proposals_base_fk',columns:[t.workflowId,t.baseRevisionId],foreignColumns:[trunkRevisions.workflowId,trunkRevisions.id]}),
 foreignKey({name:'canvas_proposals_accepted_revision_fk',columns:[t.workflowId,t.acceptedTrunkRevisionId],foreignColumns:[trunkRevisions.workflowId,trunkRevisions.id]}),
]);
export const canvasProposalVersions=pgTable('canvas_proposal_versions',{
 id:uuid('id').primaryKey(),workflowId:uuid('workflow_id').notNull(),proposalId:uuid('proposal_id').notNull(),version:integer('version').notNull(),baseRevisionId:uuid('base_revision_id').notNull(),operation:jsonb('operation').notNull(),createdAt:created(),
},(t):PgTableExtraConfigValue[]=>[unique('canvas_proposal_versions_unique').on(t.proposalId,t.version),check('canvas_proposal_versions_positive',sql`${t.version}>0`),foreignKey({name:'canvas_proposal_versions_proposal_fk',columns:[t.workflowId,t.proposalId],foreignColumns:[canvasProposals.workflowId,canvasProposals.id]}).onDelete('cascade'),foreignKey({name:'canvas_proposal_versions_base_fk',columns:[t.workflowId,t.baseRevisionId],foreignColumns:[trunkRevisions.workflowId,trunkRevisions.id]})]);
export const canvasProposalReviews=pgTable('canvas_proposal_reviews',{
 id:uuid('id').primaryKey(),workflowId:uuid('workflow_id').notNull(),proposalId:uuid('proposal_id').notNull(),version:integer('version').notNull(),baseRevisionId:uuid('base_revision_id').notNull(),operationHash:text('operation_hash').notNull(),accountId:uuid('account_id').notNull().references(()=>accounts.id),createdAt:created(),
},(t):PgTableExtraConfigValue[]=>[foreignKey({name:'canvas_proposal_reviews_proposal_fk',columns:[t.workflowId,t.proposalId],foreignColumns:[canvasProposals.workflowId,canvasProposals.id]}).onDelete('cascade'),foreignKey({name:'canvas_proposal_reviews_version_fk',columns:[t.proposalId,t.version],foreignColumns:[canvasProposalVersions.proposalId,canvasProposalVersions.version]}),foreignKey({name:'canvas_proposal_reviews_base_fk',columns:[t.workflowId,t.baseRevisionId],foreignColumns:[trunkRevisions.workflowId,trunkRevisions.id]})]);
