import {sql} from 'drizzle-orm';
import {pgTable,uuid,text,boolean,bigint,jsonb,unique,foreignKey,check,uniqueIndex} from 'drizzle-orm/pg-core';
import {workflows} from './workflows';
import {familyWorkflowLinks} from './family';
export const codeSources=pgTable('code_sources',{
 sourceId:uuid('source_id').primaryKey(),workflowId:uuid('workflow_id').notNull().references(()=>workflows.id),
 familyRef:text('family_ref').notNull(),personRef:text('person_ref').notNull(),repositoryIdentity:text('repository_identity').notNull(),label:text('label').notNull(),
 enabled:boolean('enabled').notNull().default(true),readAllowed:boolean('read_allowed').notNull().default(true),writeAllowed:boolean('write_allowed').notNull().default(true),
},t=>[unique().on(t.workflowId,t.sourceId),unique().on(t.workflowId,t.sourceId,t.familyRef,t.personRef),foreignKey({columns:[t.familyRef,t.workflowId],foreignColumns:[familyWorkflowLinks.familyRef,familyWorkflowLinks.workflowId]}),check('code_source_repository_identity',sql`${t.repositoryIdentity} ~ '^[a-z][a-z0-9._:-]{1,180}$'`),check('code_source_label',sql`length(${t.label}) BETWEEN 1 AND 120`)]);
export const codeImports=pgTable('code_imports',{
 importId:uuid('import_id').primaryKey(),workflowId:uuid('workflow_id').notNull(),sourceId:uuid('source_id').notNull(),familyRef:text('family_ref').notNull(),personRef:text('person_ref').notNull(),
 commandKey:text('command_key').notNull(),prepareCommandKey:text('prepare_command_key').notNull(),publishCommandKey:text('publish_command_key').notNull(),
 sourceRevision:bigint('source_revision',{mode:'number'}).notNull(),baseSourceRevision:bigint('base_source_revision',{mode:'number'}),phase:text('phase').notNull().default('reserved'),preparedJson:jsonb('prepared_json'),receiptJson:jsonb('receipt_json'),
},t=>[unique().on(t.workflowId,t.commandKey),unique().on(t.workflowId,t.sourceId,t.sourceRevision),foreignKey({columns:[t.workflowId,t.sourceId,t.familyRef,t.personRef],foreignColumns:[codeSources.workflowId,codeSources.sourceId,codeSources.familyRef,codeSources.personRef]}),uniqueIndex('code_import_single_pending').on(t.workflowId,t.sourceId).where(sql`${t.phase}<>'completed'`),check('code_import_revision',sql`${t.sourceRevision} BETWEEN 1 AND 9007199254740991`),check('code_import_base',sql`${t.baseSourceRevision}>0 AND ${t.baseSourceRevision}<${t.sourceRevision}`),check('code_import_phase',sql`${t.phase} IN ('reserved','prepared','completed')`)]);
