/** Isolated, synthetic formal-schema clone. Never reads or mutates a production DB. */
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,copyFile,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {randomUUID,createHash} from 'node:crypto';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const require=createRequire(join(root,'packages/db/package.json'));
const postgres=require('postgres');const {drizzle}=require('drizzle-orm/postgres-js');const {migrate}=require('drizzle-orm/postgres-js/migrator');
const formalSha='10c324751bc71425c13c97d5b195681d9b5c5c40';
const adminUrl=process.env.CANVAS_SYNTHETIC_ADMIN_URL;
if(!adminUrl||new URL(adminUrl).hostname!=='127.0.0.1'||new URL(adminUrl).port!=='32768'||new URL(adminUrl).pathname!=='/canvas_s1_test')throw new Error('Existing local synthetic test cluster required');
const database='canvas_formal_clone_'+randomUUID().replaceAll('-','');
const admin=postgres(adminUrl,{max:1});const directory=await mkdtemp(join(tmpdir(),'canvas-formal-clone-'));let sql:any;let oldRepo:any;let newRepo:any;let created=false;
try {
 await admin.unsafe(`CREATE DATABASE "${database}"`);created=true;
 const url=new URL(adminUrl);url.pathname='/'+database;sql=postgres(url.toString(),{max:1});
 const migrationFolder=join(root,'packages/db/migrations');const journal=JSON.parse(await readFile(join(migrationFolder,'meta/_journal.json'),'utf8'));
 const formalJournal=JSON.parse(execFileSync('git',['show',`${formalSha}:packages/db/migrations/meta/_journal.json`],{cwd:root,encoding:'utf8'}));
 assert.equal(formalJournal.entries.length,15);assert.deepEqual(journal.entries.slice(0,15),formalJournal.entries);
 await mkdir(join(directory,'migrations/meta'),{recursive:true});await writeFile(join(directory,'migrations/meta/_journal.json'),JSON.stringify(formalJournal));
 const prefixHashes:Record<string,string>={};
 for(const entry of formalJournal.entries){const name=entry.tag+'.sql';const old=execFileSync('git',['show',`${formalSha}:packages/db/migrations/${name}`],{cwd:root});const current=await readFile(join(migrationFolder,name));assert.deepEqual(current,old);prefixHashes[name]=createHash('sha256').update(old).digest('hex');await copyFile(join(migrationFolder,name),join(directory,'migrations',name));}
 await migrate(drizzle(sql),{migrationsFolder:join(directory,'migrations')});
 // Execute the exact formal repository against its original 15-migration schema.
 const sourcePath='packages/db/src/repositories/postgres-control-plane-repository.ts';
 let oldSource=execFileSync('git',['show',`${formalSha}:${sourcePath}`],{cwd:root,encoding:'utf8'});
 oldSource=oldSource.replace(/from '([^']+)'/g,(full:string,name:string)=>{
   if(name.startsWith('.'))return `from '${pathToFileURL(resolve(root,dirname(sourcePath),name+'.ts')).href}'`;
   if(name==='postgres'||name==='zod')return `from '${pathToFileURL(require.resolve(name)).href}'`;
   return full;
 });
 const oldModulePath=join(directory,'formal-repository.mts');await writeFile(oldModulePath,oldSource);
 const old=await import(pathToFileURL(oldModulePath).href);oldRepo=old.createPostgresControlPlaneRepository(url.toString());
 const identities:any[]=[];const pendingIds:string[]=[];
 for(let index=0;index<2;index++){
   const suffix=randomUUID();const identity={familyRef:`family:clone-${suffix}`,personRef:`person:clone-${suffix}`,agentRef:'agent:clone-personal'};
   const actor=await oldRepo.resolveFamilyAccount({familyPersonRef:identity.personRef,familyRef:identity.familyRef,personDisplayName:'Synthetic clone member',familyDisplayName:'Synthetic clone family',familyRole:'adult',contextVersion:1,familyStatus:'active'});
   const rootSession=await oldRepo.prepareFamilyRootSession({actor,commandId:randomUUID(),selectedAgentRef:identity.agentRef,title:'Synthetic old personal root',scope:{serviceRef:'service:canvas',familyRef:identity.familyRef,personRef:identity.personRef,assignmentVersion:1,contextVersion:1},agents:[{agentRef:identity.agentRef,displayName:'Synthetic old agent',status:'available',capabilities:['chat','session-resume'],system:false,observedAt:new Date().toISOString()}]});
   const [space]=await sql`SELECT s.agent_binding_id,w.workspace_id FROM sessions s JOIN workflows w ON w.id=s.workflow_id WHERE s.id=${rootSession.sessionId}`;
   const workId='work:clone-'+suffix;const project=await oldRepo.prepareFamilyWorkflow({actor,workspaceId:space.workspace_id,agentBindingId:space.agent_binding_id,principalUri:`ai://family-ai/person/${identity.personRef}`,sourceWork:{schemaVersion:'resource-ref/1.0',system:'family-ai',kind:'work',id:workId,uri:`ai://family-ai/work/${workId}`},title:'Synthetic old formal project',goal:'Preserve history',summary:'',messageRefs:[],assets:[],sourceSequence:0,idempotencyKey:randomUUID()});
   const projectRoot=await oldRepo.createFamilyWorkflowRootSession({actor,integrationId:project.integrationId});identities.push({...identity,actor,projectRoot});
   const prepared=await oldRepo.prepareRun({actor,commandId:randomUUID(),idempotencyKey:randomUUID(),sessionId:projectRoot.rootSessionId,content:'Original complete historical request'});
   const dispatch=await oldRepo.beginFamilyDispatch({actor,runId:prepared.runId,requestedAt:new Date().toISOString()});
   await oldRepo.finalizeFamilyRun({actor,runId:prepared.runId,completion:{invocationRef:dispatch.invocationRef,correlationRef:dispatch.correlationRef,product:'canvas',familyRef:identity.familyRef,personRef:identity.personRef,agentRef:identity.agentRef,localSessionRef:dispatch.localSessionRef,status:'succeeded',output:'Original complete historical answer '+index,completedAt:new Date().toISOString(),externalSessionRef:'external-session:clone-'+suffix}});
 }
 for(let index=0;index<5;index++){
   const {actor,...identity}=identities[index%2];const createdRoot=await oldRepo.prepareFamilyRootSession({actor,commandId:randomUUID(),selectedAgentRef:identity.agentRef,title:'Synthetic old dispatching root '+index,scope:{serviceRef:'service:canvas',familyRef:identity.familyRef,personRef:identity.personRef,assignmentVersion:1,contextVersion:1},agents:[{agentRef:identity.agentRef,displayName:'Synthetic old agent',status:'available',capabilities:['chat','session-resume'],system:false,observedAt:new Date().toISOString()}]});
   // A distinct formal session avoids reusing a running personal root for another command.
   const [existing]=await sql`SELECT status FROM runs WHERE session_id=${createdRoot.sessionId} AND status IN ('queued','running')`;
   if(existing){
     const seed=identities[index%2];const [space]=await sql`SELECT s.agent_binding_id,w.workspace_id FROM sessions s JOIN workflows w ON w.id=s.workflow_id WHERE s.id=${seed.projectRoot.rootSessionId}`;
     const added=await oldRepo.createRootSession({actor,commandId:randomUUID(),workflowId:seed.projectRoot.workflowId,agentBindingId:space.agent_binding_id,title:'Synthetic legacy root '+index});createdRoot.sessionId=added.sessionId;
   }
   const prepared=await oldRepo.prepareRun({actor,commandId:randomUUID(),idempotencyKey:randomUUID(),sessionId:createdRoot.sessionId,content:'Do not redispatch legacy '+index});await oldRepo.beginFamilyDispatch({actor,runId:prepared.runId,requestedAt:new Date().toISOString()});pendingIds.push(prepared.runId);
 }
 await oldRepo.close();oldRepo=undefined;
 const tables=await sql`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name`;
 const snapshots:Record<string,{columns:string[];rows:unknown[]}>={};
 for(const {table_name:table} of tables){const columns=(await sql`SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=${table} ORDER BY ordinal_position`).map((row:any)=>row.column_name);const names=columns.map((name:string)=>'"'+name+'"').join(',');const rows=await sql.unsafe(`SELECT ${names} FROM "${table}"`);snapshots[table]={columns,rows:JSON.parse(JSON.stringify(rows)).sort((a:any,b:any)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))};}
 const oldJournal=await sql`SELECT * FROM drizzle.__drizzle_migrations ORDER BY created_at`;
 await migrate(drizzle(sql),{migrationsFolder:migrationFolder});
 for(const [table,snapshot] of Object.entries(snapshots)){const names=snapshot.columns.map(name=>'"'+name+'"').join(',');const rows=JSON.parse(JSON.stringify(await sql.unsafe(`SELECT ${names} FROM "${table}"`))).sort((a:any,b:any)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));assert.deepEqual(rows,snapshot.rows,`Formal historical table changed: ${table}`);}
 const finalJournal=await sql`SELECT * FROM drizzle.__drizzle_migrations ORDER BY created_at`;assert.equal(finalJournal.length,34);assert.deepEqual(JSON.parse(JSON.stringify(finalJournal.slice(0,15))),JSON.parse(JSON.stringify(oldJournal)));
 const legacy=await sql`SELECT state,result_protocol_version,result_sha256 FROM family_runtime_invocations WHERE run_id=ANY(${pendingIds}::uuid[])`;assert.equal(legacy.length,5);assert(legacy.every((row:any)=>row.state==='dispatching'&&row.result_protocol_version===0&&row.result_sha256===null));
 const {WorkbenchRepository}=await import('../packages/db/src/repositories/workbench-repository.ts');
 const current=await import('../packages/db/src/repositories/postgres-control-plane-repository.ts');newRepo=current.createPostgresControlPlaneRepository(url.toString());
 for(const identity of identities){const bench=new WorkbenchRepository(sql,async()=>({...identity,actorContextRef:'actor-context:clone'}));assert((await bench.overview()).projects.some(row=>row.workflowId===identity.projectRoot.workflowId));assert.equal((await bench.open(identity.projectRoot.workflowId)).rootSessionId,identity.projectRoot.rootSessionId);}
 for(const runId of pendingIds){const [owner]=await sql`SELECT s.created_by_account_id AS account_id FROM family_runtime_invocations i JOIN sessions s ON s.id=i.session_id WHERE i.run_id=${runId}`;const identity=identities.find(value=>value.actor.accountId===owner.account_id);await assert.rejects(()=>newRepo.beginFamilyDispatch({actor:identity.actor,runId,requestedAt:new Date().toISOString()}),/legacy|unsupported|disabled/i);}
 const evidence={formalSha,migrationsBefore:15,migrationsAfter:34,preservedTables:Object.keys(snapshots),preservedRowCounts:Object.fromEntries(Object.entries(snapshots).map(([table,value])=>[table,value.rows.length])),preservedFormalProjects:2,legacyDispatchingPreserved:5,legacyDispatchRejected:true,prefixHashes,synthetic:true,productionDatabaseAccessed:false,complete:true};
 await writeFile('/tmp/canvas-formal-migration-preservation-evidence.json',JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence,null,2));
}finally{await oldRepo?.close();await newRepo?.close();await sql?.end();if(created)await admin.unsafe(`DROP DATABASE "${database}" WITH (FORCE)`);await admin.end();await rm(directory,{recursive:true,force:true});console.log('Owned synthetic clone removed');}
