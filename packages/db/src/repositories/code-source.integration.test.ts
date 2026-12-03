import {randomUUID} from 'node:crypto';
import {afterAll,beforeEach,expect,it} from 'vitest';
import postgres from 'postgres';
import * as exported from '../index';
import {createPostgresControlPlaneRepository} from './postgres-control-plane-repository';
import {ProcessAccessRepository} from './process-access-repository';
import {WorkbenchRepository} from './workbench-repository';
import type {CodeSourceRepository} from './code-source-repository';
const sql=postgres(process.env.DATABASE_URL!);
const control=createPostgresControlPlaneRepository(process.env.DATABASE_URL!);
const owner={familyRef:'family:code-fixture',personRef:'person:code-fixture',actorContextRef:'actor-context:code-fixture',personDisplayName:'Code fixture'};
let actor={...owner},workflowId:string,sessionId:string,sourceId:`codebase:${string}`;
const revalidate=async()=>({...actor});
function repository(live=revalidate):CodeSourceRepository {
 expect(exported).toHaveProperty('CodeSourceRepository');
 const Constructor=(exported as unknown as {CodeSourceRepository:typeof CodeSourceRepository}).CodeSourceRepository;
 return new Constructor(sql,live);
}
const input=(commandKey='code:1')=>({workflowId,sourceId,commandKey});
function artifact(){return {protocolVersion:1 as const,workflowId,sourceId,artifactId:randomUUID(),manifestHash:'a'.repeat(64),contentHash:'b'.repeat(64),collectorVersion:'0.9.0' as const,coverage:'complete' as const,runtimeObserved:false as const,nodeCount:2,edgeCount:1};}
function receipt(prepared:ReturnType<typeof artifact>,revision=1){return {protocolVersion:1 as const,workflowId,sourceId,artifactId:prepared.artifactId,sourceRevision:revision,manifestHash:prepared.manifestHash,contentHash:prepared.contentHash,runId:'run:'+randomUUID(),candidateCount:3};}
async function configured(){const repo=repository();await repo.registerConfigured({workflowId,sourceId,repositoryIdentity:'repo:fixture',label:'Controlled Python',familyRef:owner.familyRef,personRef:owner.personRef});return repo;}
beforeEach(async()=>{
 actor={...owner};await control.resetTestData();
 const work=await control.createFamilyWorkflow({actor,deepLinkOrigin:'http://127.0.0.1:3000',work:{schemaVersion:'family-work-to-canvas/1.1',agentRef:'agent:fixture',sourceWork:{schemaVersion:'resource-ref/1.0',system:'family-ai',kind:'work',id:'code-fixture',uri:'ai://family-ai/work/code-fixture'},sourceSequence:0,title:'Code project',goal:'Bounded static evidence',summary:'',messageRefs:[],assets:[],idempotencyKey:'code-fixture'}});
 workflowId=work.workflow.id;sessionId=work.rootSession.id;sourceId='codebase:'+randomUUID();
});
afterAll(async()=>{await sql.end();await control.close();});
it('persists configured code UUID under the existing Workflow and only lists its safe ID and label',async()=>{
 const before=(await sql`SELECT acl_version FROM workflows WHERE id=${workflowId}`)[0]!.acl_version;
 const repo=await configured();const epoch=(await sql`SELECT acl_version FROM workflows WHERE id=${workflowId}`)[0]!.acl_version;
 expect(epoch).toBeGreaterThan(before);expect(await repo.list(workflowId)).toEqual([{sourceId,label:'Controlled Python'}]);
 await repo.registerConfigured({workflowId,sourceId,repositoryIdentity:'repo:fixture',label:'Controlled Python',familyRef:owner.familyRef,personRef:owner.personRef});
 expect((await sql`SELECT acl_version FROM workflows WHERE id=${workflowId}`)[0]!.acl_version).toBe(epoch);
 expect((await sql`SELECT count(*)::int AS n FROM sessions WHERE workflow_id=${workflowId}`)[0]!.n).toBe(1);
 const access=await new ProcessAccessRepository(sql,revalidate).authorize({workflowId,action:'read'});
 expect(access.allowedSourceIds.sort()).toEqual([sourceId,'canvas:session:'+sessionId].sort());
 expect((await new WorkbenchRepository(sql,revalidate).open(workflowId)).blocks.map(block=>block.id)).toEqual([sessionId]);
});
it('denies foreign owner and Family before registration, cached lists and import reservations',async()=>{
 const repo=await configured();await repo.reserve(input());
 for(const changed of [{personRef:'person:foreign'},{familyRef:'family:foreign'}]){
  actor={...owner,...changed};await expect(repo.list(workflowId)).rejects.toThrow('FORBIDDEN');await expect(repo.reserve(input())).rejects.toThrow('FORBIDDEN');
  await expect(repo.registerConfigured({workflowId,sourceId:'codebase:'+randomUUID(),repositoryIdentity:'repo:foreign',label:'Foreign',familyRef:owner.familyRef,personRef:owner.personRef})).rejects.toThrow('FORBIDDEN');
 }
 actor={...owner};await expect(repo.reserve({...input(),workflowId:randomUUID()})).rejects.toThrow('FORBIDDEN');
});
it('uses explicit enabled/read/write flags and bumps the Workflow epoch without admitting loose namespace IDs',async()=>{
 const repo=await configured();const access=new ProcessAccessRepository(sql,revalidate);const epoch=(await access.authorize({workflowId,action:'write',sourceIds:[sourceId]})).aclVersion;
 await sql`UPDATE code_sources SET write_allowed=false WHERE source_id=${sourceId.slice(9)}`;
 const read=await access.authorize({workflowId,action:'read',sourceIds:[sourceId]});expect(read.aclVersion).toBeGreaterThan(epoch);
 await expect(repo.reserve(input())).rejects.toThrow('FORBIDDEN');await expect(access.authorize({workflowId,action:'review',sourceIds:[sourceId],reviewCommandHash:'c'.repeat(64)})).rejects.toThrow('FORBIDDEN');
 await expect(access.authorize({workflowId,action:'read',sourceIds:['codebase:loose']})).rejects.toThrow('FORBIDDEN');
 await sql`UPDATE code_sources SET enabled=false WHERE source_id=${sourceId.slice(9)}`;
 expect(await repo.list(workflowId)).toEqual([]);await expect(access.authorize({workflowId,action:'read',sourceIds:[sourceId]})).rejects.toThrow('FORBIDDEN');
});
it('reserves one persistent numeric version and stable ME commands across concurrent exact retries and restarts',async()=>{
 const repo=await configured();const [a,b]=await Promise.all([repo.reserve(input()),repo.reserve(input())]);expect(a).toEqual(b);expect(a).toMatchObject({phase:'reserved',sourceRevision:1,baseSourceRevision:null,artifact:null,receipt:null});
 expect(a.prepareCommandKey).not.toEqual(a.publishCommandKey);expect(a.prepareCommandKey.length).toBeLessThanOrEqual(200);
 await expect(repo.reserve(input('code:competing'))).rejects.toThrow('SOURCE_BUSY');
 expect(await repository().reserve(input())).toEqual(a);
 const prepared=artifact();await repo.prepared(input(),prepared);expect((await repository().reserve(input())).artifact).toEqual(prepared);
 const done=receipt(prepared);await repo.complete(input(),done);await repo.complete(input(),done);expect((await repository().reserve(input())).receipt).toEqual(done);
 expect((await sql`SELECT count(*)::int AS n FROM code_imports WHERE workflow_id=${workflowId}`)[0]!.n).toBe(1);
 expect(await repo.reserve(input('code:2'))).toMatchObject({sourceRevision:2,baseSourceRevision:1,phase:'reserved'});
});
it('rejects changed prepared artifacts and every receipt/version/hash binding rather than settling a poisoned ledger',async()=>{
 const repo=await configured();await repo.reserve(input());const prepared=artifact();await repo.prepared(input(),prepared);
 for(const changed of [{artifactId:randomUUID()},{manifestHash:'d'.repeat(64)},{contentHash:'e'.repeat(64)},{workflowId:randomUUID()},{sourceId:`codebase:${randomUUID()}` as const}])await expect(repo.prepared(input(),{...prepared,...changed})).rejects.toThrow('CONFLICT');
 const done=receipt(prepared);for(const changed of [{sourceRevision:2},{artifactId:randomUUID()},{manifestHash:'d'.repeat(64)},{contentHash:'e'.repeat(64)},{workflowId:randomUUID()},{sourceId:`codebase:${randomUUID()}` as const}])await expect(repo.complete(input(),{...done,...changed})).rejects.toThrow('CONFLICT');
 await repo.complete(input(),done);await expect(repo.complete(input(),{...done,runId:'run:changed'})).rejects.toThrow('CONFLICT');
 await expect(repo.assertVersion({protocolVersion:1,workflowId,sourceId,sourceRevision:1,sourceHash:done.contentHash,manifestHash:done.manifestHash,fragmentId:'fragment:fixture',fragmentHash:'f'.repeat(64)})).resolves.toEqual(done);
 await expect(repo.assertVersion({protocolVersion:1,workflowId,sourceId,sourceRevision:2,sourceHash:done.contentHash,manifestHash:done.manifestHash,fragmentId:'fragment:fixture',fragmentHash:'f'.repeat(64)})).rejects.toThrow('FORBIDDEN');
});
it('guards configured bindings and prepared/completed evidence identity in native SQL while allowing permission revocation',async()=>{
 const repo=await configured();await repo.reserve(input());const prepared=artifact();await repo.prepared(input(),prepared);await repo.complete(input(),receipt(prepared));
 for(const statement of [()=>sql`UPDATE code_sources SET repository_identity='repo:changed' WHERE workflow_id=${workflowId}`,()=>sql`UPDATE code_sources SET person_ref='person:changed' WHERE workflow_id=${workflowId}`,()=>sql`UPDATE code_imports SET source_revision=2 WHERE workflow_id=${workflowId}`,()=>sql`UPDATE code_imports SET prepared_json='{}'::jsonb WHERE workflow_id=${workflowId}`,()=>sql`DELETE FROM code_imports WHERE workflow_id=${workflowId}`])await expect(statement()).rejects.toMatchObject({code:'23514'});
 await sql`UPDATE code_sources SET read_allowed=false WHERE workflow_id=${workflowId}`;await expect(repo.reserve(input())).rejects.toThrow('FORBIDDEN');
});
it('rejects late committed source revocation after the final delayed Family check without locking child authority after parent',async()=>{
 await configured();let calls=0,ready!:()=>void,release!:()=>void;const waiting=new Promise<void>(resolve=>ready=resolve),gate=new Promise<void>(resolve=>release=resolve);
 const repo=repository(async()=>{if(++calls===3){ready();await gate;}return {...actor};});const pending=repo.list(workflowId);const denial=expect(pending).rejects.toThrow('FORBIDDEN');await waiting;
 try{await sql.begin(async tx=>{await tx`SET LOCAL statement_timeout='3s'`;await tx`UPDATE code_sources SET read_allowed=false WHERE source_id=${sourceId.slice(9)}`;});}finally{release();}await denial;
});


it.each(['reserved','prepared'] as const)('blocks confirmed code removal during %s import while leaving ordinary reviews and historical evidence available',async phase=>{
 const repo=await configured();const base=artifact();await repo.reserve(input());await repo.prepared(input(),base);await repo.complete(input(),receipt(base));
 const access=new ProcessAccessRepository(sql,async()=>({...actor,sourceWorkUri:'ai://family-ai/work/code-fixture'}));
 const grant={workflowId,action:'review' as const,sourceIds:[sourceId],reviewCommandHash:'c'.repeat(64)};
 await expect(access.authorize({...grant,requireCompletedCodeImports:true})).resolves.toMatchObject({allowedSourceIds:[sourceId]});
 await repo.reserve(input('code:pending'));const next=artifact();if(phase==='prepared')await repo.prepared(input('code:pending'),next);
 await expect(access.authorize(grant)).resolves.toMatchObject({allowedSourceIds:[sourceId]});
 await expect(access.authorize({workflowId,action:'read',sourceIds:[sourceId]})).resolves.toMatchObject({allowedSourceIds:[sourceId]});
 await expect(repo.assertVersion({protocolVersion:1,workflowId,sourceId,sourceRevision:1,sourceHash:base.contentHash,manifestHash:base.manifestHash,fragmentId:'fragment:fixture',fragmentHash:'f'.repeat(64)})).resolves.toMatchObject({sourceRevision:1});
 await expect(access.authorize({...grant,requireCompletedCodeImports:true})).rejects.toThrow('FORBIDDEN');
 if(phase==='reserved')await repo.prepared(input('code:pending'),next);await repo.complete(input('code:pending'),receipt(next,2));
 await expect(access.authorize({...grant,requireCompletedCodeImports:true})).resolves.toMatchObject({allowedSourceIds:[sourceId]});
});
it('rechecks selected pending import state after an awaited proof and does not block another exact completed source',async()=>{
 const repo=await configured();const base=artifact();await repo.reserve(input());await repo.prepared(input(),base);await repo.complete(input(),receipt(base));
 const otherSource=`codebase:${randomUUID()}` as const;await repo.registerConfigured({workflowId,sourceId:otherSource,repositoryIdentity:'repo:other',label:'Other',familyRef:owner.familyRef,personRef:owner.personRef});await repo.reserve({...input('other:pending'),sourceId:otherSource});
 const grant={workflowId,action:'review' as const,sourceIds:[sourceId],reviewCommandHash:'c'.repeat(64),requireCompletedCodeImports:true};
 await expect(new ProcessAccessRepository(sql,async()=>({...actor,sourceWorkUri:'ai://family-ai/work/code-fixture'})).authorize(grant)).resolves.toMatchObject({allowedSourceIds:[sourceId]});
 let calls=0,ready!:()=>void,release!:()=>void;const waiting=new Promise<void>(resolve=>ready=resolve),gate=new Promise<void>(resolve=>release=resolve);
 const access=new ProcessAccessRepository(sql,async()=>{if(++calls===2){ready();await gate;}return {...actor,sourceWorkUri:'ai://family-ai/work/code-fixture'};});
 const pending=access.authorize(grant);const denial=expect(pending).rejects.toThrow('FORBIDDEN');await waiting;try{await repo.reserve(input('code:newpending'));}finally{release();}await denial;
});

it('only reports readable pending code sources in this owner workflow and stops reporting completed imports',async()=>{
 const repo=await configured();expect(await repo.pendingSources(workflowId)).toEqual([]);await repo.reserve(input());expect(await repo.pendingSources(workflowId)).toEqual([sourceId]);const prepared=artifact();await repo.prepared(input(),prepared);expect(await repo.pendingSources(workflowId)).toEqual([sourceId]);await repo.complete(input(),receipt(prepared));expect(await repo.pendingSources(workflowId)).toEqual([]);
 await repo.reserve(input('next'));await sql`UPDATE code_sources SET read_allowed=false WHERE source_id=${sourceId.slice(9)}`;expect(await repo.pendingSources(workflowId)).toEqual([]);
 actor={...owner,personRef:'person:foreign'};await expect(repo.pendingSources(workflowId)).rejects.toThrow('FORBIDDEN');
});
it('refuses a pending-source projection after late permission revocation',async()=>{
 const repo=await configured();await repo.reserve(input());let calls=0,ready!:()=>void,release!:()=>void;const waiting=new Promise<void>(resolve=>ready=resolve),gate=new Promise<void>(resolve=>release=resolve);
 const held=repository(async()=>{if(++calls===3){ready();await gate;}return {...actor};});const pending=held.pendingSources(workflowId);const denied=expect(pending).rejects.toThrow('FORBIDDEN');await waiting;try{await sql`UPDATE code_sources SET read_allowed=false WHERE source_id=${sourceId.slice(9)}`;}finally{release();}await denied;
});

it.each(['read_allowed','write_allowed'] as const)('denies confirmed-removal review after late %s revocation on the exact owned code source',async field=>{
 const repo=await configured();const base=artifact();await repo.reserve(input());await repo.prepared(input(),base);await repo.complete(input(),receipt(base));
 let calls=0,ready!:()=>void,release!:()=>void;const waiting=new Promise<void>(resolve=>ready=resolve),gate=new Promise<void>(resolve=>release=resolve);
 const access=new ProcessAccessRepository(sql,async()=>{if(++calls===2){ready();await gate;}return {...actor,sourceWorkUri:'ai://family-ai/work/code-fixture'};});
 const pending=access.authorize({workflowId,action:'review',sourceIds:[sourceId],reviewCommandHash:'c'.repeat(64),requireCompletedCodeImports:true});const denied=expect(pending).rejects.toThrow('FORBIDDEN');await waiting;
 try{await sql.begin(async tx=>{await tx`SET LOCAL statement_timeout='3s'`;await tx`UPDATE code_sources SET ${tx({[field]:false})} WHERE source_id=${sourceId.slice(9)}`;});}finally{release();}await denied;
});
