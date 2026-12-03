import {sql} from 'drizzle-orm';
import {pgTable,uuid,text,jsonb,primaryKey,unique,foreignKey,check} from 'drizzle-orm/pg-core';
import {workflows} from './workflows';
import {familyWorkflowLinks} from './family';
import {canvasOutcomeArtifacts,canvasProposals} from './outcomes';
export const documentImports=pgTable('document_imports',{
 workflowId:uuid('workflow_id').notNull().references(()=>workflows.id),proposalId:uuid('proposal_id').notNull(),artifactId:uuid('artifact_id').notNull(),artifactHash:text('artifact_hash').notNull(),familyRef:text('family_ref').notNull(),personRef:text('person_ref').notNull(),commandKey:text('command_key').notNull(),requestJson:jsonb('request_json').notNull(),state:text('state').notNull(),receiptJson:jsonb('receipt_json'),
},t=>[primaryKey({columns:[t.workflowId,t.artifactId]}),unique().on(t.familyRef,t.personRef,t.workflowId,t.commandKey),foreignKey({columns:[t.familyRef,t.workflowId],foreignColumns:[familyWorkflowLinks.familyRef,familyWorkflowLinks.workflowId]}),foreignKey({columns:[t.workflowId,t.artifactId],foreignColumns:[canvasOutcomeArtifacts.workflowId,canvasOutcomeArtifacts.id]}),foreignKey({columns:[t.workflowId,t.proposalId],foreignColumns:[canvasProposals.workflowId,canvasProposals.id]}),check('document_import_hash',sql`${t.artifactHash} ~ '^[a-f0-9]{64}$'`),check('document_import_key',sql`length(${t.commandKey}) BETWEEN 1 AND 200`),check('document_import_state',sql`(${t.state}='reserved' AND ${t.receiptJson} IS NULL) OR (${t.state}='completed' AND ${t.receiptJson} IS NOT NULL)`) ]);
