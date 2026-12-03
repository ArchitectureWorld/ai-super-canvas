import {randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,readFile,writeFile,copyFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import postgres from 'postgres';
import {drizzle} from 'drizzle-orm/postgres-js';
import {migrate} from 'drizzle-orm/postgres-js/migrator';
import {expect,it} from 'vitest';
import {assertDisposableTestDatabase} from '../testing/disposable-test-database';
import {createPostgresControlPlaneRepository} from '../repositories/postgres-control-plane-repository';
const databaseUrl=process.env.DATABASE_URL!;
assertDisposableTestDatabase(databaseUrl);
const folder=fileURLToPath(new URL('../../migrations',import.meta.url));
it('preserves populated 0013 run history, defaults legacy lineage to null and repeats lifecycle migrations once',async()=>{
 const databaseName=`canvas_s1_upgrade_${randomUUID().replaceAll('-','')}`;const url=new URL(databaseUrl);url.pathname=`/${databaseName}`;const admin=postgres(databaseUrl,{max:1});let sql:ReturnType<typeof postgres>|undefined;let repo:ReturnType<typeof createPostgresControlPlaneRepository>|undefined;let created=false;const legacy=await mkdtemp(join(tmpdir(),'canvas-a12-migration-'));
 try{
  const journal=JSON.parse(await readFile(join(folder,'meta/_journal.json'),'utf8')) as {entries:Array<{idx:number;tag:string}>};await mkdir(join(legacy,'meta'));const entries=journal.entries.filter(row=>row.idx<=13);await Promise.all(entries.map(row=>copyFile(join(folder,`${row.tag}.sql`),join(legacy,`${row.tag}.sql`))));await writeFile(join(legacy,'meta/_journal.json'),JSON.stringify({...journal,entries}));
  await admin.unsafe(`CREATE DATABASE "${databaseName}"`);created=true;sql=postgres(url.toString(),{max:2});await migrate(drizzle(sql),{migrationsFolder:legacy});repo=createPostgresControlPlaneRepository(url.toString());
  const authSubject=`local:migration:${randomUUID()}`;const seeded=await repo.bootstrapLocalAlpha({commandId:randomUUID(),authSubject,displayName:'Historical A12 owner'});const actor={accountId:seeded.accountId,authSubject};const root={sessionId:randomUUID()};
  // Build the actual 0013 root/config/node fixture without invoking current admission guards.
  await sql.begin(async tx=>{
   await tx`INSERT INTO sessions(id,workflow_id,agent_binding_id,status,created_by_account_id) VALUES(${root.sessionId},${seeded.workflowId},${seeded.agentBindingId},'provisioning',${actor.accountId})`;
   await tx`INSERT INTO session_nodes(id,workflow_id,session_id,title,node_kind,growth_state) VALUES(${randomUUID()},${seeded.workflowId},${root.sessionId},'Legacy populated','mainline','active')`;
   await tx`INSERT INTO session_config_revisions(id,session_id,version,model_entry_id,tool_policy,context_policy,created_by_account_id) SELECT ${randomUUID()},${root.sessionId},1,id,'{"allowedToolKeys":[],"approvalRequiredToolKeys":[],"deniedToolKeys":[]}'::jsonb,'{}'::jsonb,${actor.accountId} FROM model_catalog_entries WHERE provider_key='fake' AND model_key='deterministic-v1' LIMIT 1`;
  });
  // Historical 0013 fixture uses actual SQL, without asking current prepareRun for a future column.
  const msg=randomUUID(),run=randomUUID(),ref=randomUUID();await sql`INSERT INTO messages(id,workflow_id,session_id,ordinal,role,actor_account_id,content,status) VALUES(${msg},${seeded.workflowId},${root.sessionId},0,'user',${actor.accountId},'"historical prompt"'::jsonb,'completed')`;
  await sql`INSERT INTO session_runtime_refs(id,session_id,agent_binding_id,external_session_ref,runtime_version,is_primary,status,metadata) VALUES(${ref},${root.sessionId},${seeded.agentBindingId},'historical-session','fake-v1',true,'active','{"historyDigest":"legacy-digest"}'::jsonb)`;
  await sql`INSERT INTO runs(id,session_id,agent_binding_id,config_revision_id,trigger_message_id,idempotency_key,status,runtime_session_ref_id,runtime_session_external_ref,expected_history_digest,runtime_binding_snapshot,model_snapshot,tool_policy_snapshot,context_policy_snapshot,completed_at) SELECT ${run},${root.sessionId},${seeded.agentBindingId},c.id,${msg},'legacy-key','failed',${ref},'historical-session','legacy-digest',jsonb_build_object('canvasAgentBindingId',b.id,'agentId',b.agent_id,'runtimeKind',b.runtime_kind,'isolationKey',b.isolation_key),'{"providerKey":"fake","modelKey":"deterministic-v1"}'::jsonb,'{"allowedToolKeys":[],"deniedToolKeys":[],"approvalRequiredToolKeys":[]}'::jsonb,'[]'::jsonb,now() FROM session_config_revisions c JOIN agent_bindings b ON b.id=${seeded.agentBindingId} WHERE c.session_id=${root.sessionId}`;
  // Persisted pre-0022 linked authority must survive the upgrade; an unlinked
  // legacy workflow separately proves the new epoch default.
  await sql`INSERT INTO family_workflow_links(source_work_uri,family_ref,person_ref,source_sequence,workflow_id,root_session_id,account_id,payload_canonical,status,acl_version) VALUES('ai://family-ai/work/legacy-upgrade','family:legacy','person:legacy',0,${seeded.workflowId},${root.sessionId},${seeded.accountId},'{}','active',7)`;
  const unlinked=await repo.bootstrapLocalAlpha({commandId:randomUUID(),authSubject:`local:unlinked-migration:${randomUUID()}`,displayName:'Unlinked legacy owner'});
  const [legacyLink]=await sql`SELECT to_jsonb(l) AS value FROM family_workflow_links l WHERE workflow_id=${seeded.workflowId}`;
  const oldTables=['accounts','agents','agent_bindings','workspaces','workspace_members','workflows','sessions','messages','runs','command_receipts','domain_events','run_events','session_runtime_refs'];
  const snapshot=async()=>Object.fromEntries(await Promise.all(oldTables.map(async table=>{const historic=table==='workflows'?"to_jsonb(row) - 'acl_version' - 'previous_run_id'":"to_jsonb(row) - 'previous_run_id'";return [table,await sql!.unsafe(`SELECT ${historic} AS value FROM "${table}" row ORDER BY (${historic})::text`)];})));
  const before=await snapshot();await migrate(drizzle(sql),{migrationsFolder:folder});expect(await snapshot()).toEqual(before);expect((await sql`SELECT previous_run_id FROM runs WHERE id=${run}`)[0]!.previous_run_id).toBeNull();expect((await sql`SELECT acl_version FROM workflows WHERE id=${unlinked.workflowId}`)[0]!.acl_version).toBe(1);expect((await sql`SELECT acl_version FROM workflows WHERE id=${seeded.workflowId}`)[0]!.acl_version).toBe(7);expect((await sql`SELECT to_jsonb(l) AS value FROM family_workflow_links l WHERE workflow_id=${seeded.workflowId}`)[0]).toEqual(legacyLink);await migrate(drizzle(sql),{migrationsFolder:folder});expect(await snapshot()).toEqual(before);expect((await sql`SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations`)[0]!.count).toBe(journal.entries.length);
  for(const idx of [17,18,19,20,21,22]) expect(journal.entries.some(entry=>entry.idx===idx)).toBe(true);
  expect((await sql`SELECT to_regclass('runtime_checkpoints') AS checkpoints,to_regclass('runtime_lifecycle_operations') AS operations,to_regclass('runtime_lifecycle_steps') AS steps`)[0]).toMatchObject({checkpoints:'runtime_checkpoints',operations:'runtime_lifecycle_operations',steps:'runtime_lifecycle_steps'});
  await expect(sql`UPDATE runs SET previous_run_id=${run} WHERE id=${run}`).rejects.toThrow();
  expect((await sql`SELECT count(*)::int AS count FROM run_cancel_commands`)[0]!.count).toBe(0);
  await expect(repo.getRetryRunInput({actor,runId:run})).rejects.toThrow();
 }finally{if(repo)await repo.close();if(sql)await sql.end();if(created)await admin.unsafe(`DROP DATABASE "${databaseName}" WITH (FORCE)`);await admin.end();await rm(legacy,{recursive:true,force:true});}
});
