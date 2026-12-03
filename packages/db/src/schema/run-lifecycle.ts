import {sql} from 'drizzle-orm';
import {pgTable,uuid,text,timestamp,primaryKey,foreignKey,check} from 'drizzle-orm/pg-core';
import {accounts} from './identity';
import {sessions,workflows} from './workflows';
import {runs} from './execution';
export const runCancelCommands=pgTable('run_cancel_commands',{
 accountId:uuid('account_id').notNull().references(()=>accounts.id),workflowId:uuid('workflow_id').notNull().references(()=>workflows.id),sessionId:uuid('session_id').notNull(),operation:text('operation').notNull().default('cancel-run'),commandKey:text('command_key').notNull(),runId:uuid('run_id').notNull().references(()=>runs.id),payloadCanonical:text('payload_canonical').notNull(),payloadHash:text('payload_hash').notNull(),phase:text('phase').notNull().default('requested'),outcome:text('outcome'),createdAt:timestamp('created_at',{withTimezone:true}).notNull().defaultNow(),updatedAt:timestamp('updated_at',{withTimezone:true}).notNull().defaultNow(),
},table=>[
 primaryKey({columns:[table.accountId,table.workflowId,table.operation,table.commandKey]}),
 foreignKey({columns:[table.workflowId,table.sessionId],foreignColumns:[sessions.workflowId,sessions.id]}),
 foreignKey({columns:[table.sessionId,table.runId],foreignColumns:[runs.sessionId,runs.id]}),
 check('run_cancel_commands_operation_check',sql`${table.operation} = 'cancel-run'`),
 check('run_cancel_commands_phase_check',sql`${table.phase} IN ('requested','dispatched','acknowledged','not_applied','unknown')`),
 check('run_cancel_commands_outcome_check',sql`${table.outcome} IN ('accepted','already-terminal')`),
 check('run_cancel_commands_ack_check',sql`(${table.phase} = 'acknowledged') = (${table.outcome} IS NOT NULL)`),
]);
