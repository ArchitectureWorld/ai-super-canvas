import {sql} from 'drizzle-orm';
import {pgTable,text,jsonb,primaryKey,check,timestamp} from 'drizzle-orm/pg-core';
/** Only orchestration receipts; projects, sessions, identities remain existing authorities. */
export const workbenchCommands=pgTable('workbench_commands',{
 familyRef:text('family_ref').notNull(),personRef:text('person_ref').notNull(),commandKey:text('command_key').notNull(),payloadCanonical:text('payload_canonical').notNull(),phase:text('phase').notNull(),workRef:text('work_ref'),result:jsonb('result'),updatedAt:timestamp('updated_at',{withTimezone:true}).notNull().defaultNow(),
},table=>[primaryKey({columns:[table.familyRef,table.personRef,table.commandKey]}),check('workbench_commands_phase_check',sql`${table.phase} IN ('creating_work','work_known','done','uncertain')`)]);
