import postgres from 'postgres';
import { afterAll, beforeEach, expect, it } from 'vitest';
import { createPostgresControlPlaneRepository } from './postgres-control-plane-repository';
import { ProcessAccessRepository } from './process-access-repository';
const sql=postgres(process.env.DATABASE_URL!);const control=createPostgresControlPlaneRepository(process.env.DATABASE_URL!);
const actor={familyRef:'family:acl',personRef:'person:owner',personDisplayName:'Fixture'};
let identity={...actor,actorContextRef:'actor-context:fixture',sourceWorkUri:'ai://family-ai/work/acl'};
const access=new ProcessAccessRepository(sql,async()=>identity);
async function fixture(){const result=await control.createFamilyWorkflow({actor,deepLinkOrigin:'http://127.0.0.1:3000',work:{schemaVersion:'family-work-to-canvas/1.1',agentRef:'agent:fixture',sourceWork:{schemaVersion:'resource-ref/1.0',system:'family-ai',kind:'work',id:'acl',uri:'ai://family-ai/work/acl'},sourceSequence:0,title:'Private',goal:'Goal',summary:'',messageRefs:[],assets:[],idempotencyKey:'acl-fixture-key'}});const [link]=await sql`SELECT root_session_id FROM family_workflow_links WHERE workflow_id=${result.workflow.id}`;return {workflowId:result.workflow.id,sourceId:`canvas:session:${link!.root_session_id}`};}
beforeEach(async()=>{identity={...actor,actorContextRef:'actor-context:fixture',sourceWorkUri:'ai://family-ai/work/acl'};await control.resetTestData();});afterAll(async()=>{await sql.end();await control.close();});
it('returns only persisted owned source permissions and hides revoked sources in project reads',async()=>{const f=await fixture();expect((await access.authorize({workflowId:f.workflowId,action:'read'})).allowedSourceIds).toEqual([f.sourceId]);await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES (${f.workflowId},${f.sourceId.slice('canvas:session:'.length)},false,false)`;expect((await access.authorize({workflowId:f.workflowId,action:'read'})).allowedSourceIds).toEqual([]);await expect(access.authorize({workflowId:f.workflowId,action:'write',sourceIds:[f.sourceId]})).rejects.toThrow('FORBIDDEN');});
it('never exposes another owner project and binds review proof to the exact Family Work',async()=>{const f=await fixture();identity={...identity,personRef:'person:foreign'};await expect(access.authorize({workflowId:f.workflowId,action:'read'})).rejects.toThrow('FORBIDDEN');identity={...identity,personRef:actor.personRef,sourceWorkUri:'ai://family-ai/work/other'};await expect(access.authorize({workflowId:f.workflowId,action:'review',sourceIds:[f.sourceId],reviewCommandHash:'a'.repeat(64)})).rejects.toThrow('FORBIDDEN');identity={...identity,sourceWorkUri:'ai://family-ai/work/acl'};expect(await access.authorize({workflowId:f.workflowId,action:'review',sourceIds:[f.sourceId],reviewCommandHash:'a'.repeat(64)})).toMatchObject({actorKind:'person',reviewCommandHash:'a'.repeat(64)});await sql`UPDATE family_workflow_links SET status='revoked'`;await expect(access.authorize({workflowId:f.workflowId,action:'read'})).rejects.toThrow('FORBIDDEN');});
it('reads rights after the final awaited identity proof so concurrent revoke cannot return stale source grants',async()=>{
 const f=await fixture();await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${f.workflowId},${f.sourceId.slice('canvas:session:'.length)},true,true)`;
 let calls=0;let ready!:()=>void,release!:()=>void;const waiting=new Promise<void>(resolve=>{ready=resolve;});const released=new Promise<void>(resolve=>{release=resolve;});const repo=new ProcessAccessRepository(sql,async()=>{if(++calls===2){ready();await released;}return identity;});const proof=repo.authorize({workflowId:f.workflowId,action:'read',sourceIds:[f.sourceId]});const outcome=proof.then(()=>({denied:false}),error=>({denied:error.message==='FORBIDDEN'}));await waiting;try{await sql`UPDATE process_source_permissions SET read_allowed=false,write_allowed=false WHERE session_id=${f.sourceId.slice('canvas:session:'.length)}`;}finally{release();}expect(await outcome).toEqual({denied:true});
});

it('accepts renewed live context for unchanged authority and returns the latest proof reference',async()=>{
 const f=await fixture();let calls=0;
 const repo=new ProcessAccessRepository(sql,async()=>({...identity,actorContextRef:++calls===1?'actor-context:old':'actor-context:renewed'}));
 expect(await repo.authorize({workflowId:f.workflowId,action:'read',sourceIds:[f.sourceId]})).toMatchObject({actorContextRef:'actor-context:renewed',allowedSourceIds:[f.sourceId]});
});
it.each(['familyRef','personRef','sourceWorkUri'] as const)('denies changed %s even when context renews',async field=>{
 const f=await fixture();let calls=0;const repo=new ProcessAccessRepository(sql,async()=>++calls===1?identity:{...identity,actorContextRef:'actor-context:renewed',[field]:'foreign'});
 await expect(repo.authorize({workflowId:f.workflowId,action:'review',sourceIds:[f.sourceId],reviewCommandHash:'a'.repeat(64)})).rejects.toThrow('FORBIDDEN');
});

it('durably advances authority through permission ABA and link replacement; refuses epoch reset',async()=>{
 const f=await fixture();const initial=(await access.authorize({workflowId:f.workflowId,action:'write'})).aclVersion;
 await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${f.workflowId},${f.sourceId.slice('canvas:session:'.length)},false,false)`;
 await sql`DELETE FROM process_source_permissions WHERE workflow_id=${f.workflowId}`;
 const restored=(await access.authorize({workflowId:f.workflowId,action:'write'})).aclVersion;expect(restored).toBeGreaterThan(initial);
 await sql.begin(async tx=>{const [link]=await tx`DELETE FROM family_workflow_links WHERE workflow_id=${f.workflowId} RETURNING *`;await tx`INSERT INTO family_workflow_links ${tx(link)}`;});
 const replaced=(await access.authorize({workflowId:f.workflowId,action:'write'})).aclVersion;expect(replaced).toBeGreaterThan(restored);
 await expect(sql`UPDATE workflows SET acl_version=1 WHERE id=${f.workflowId}`).rejects.toThrow();
});
it('rechecks workflow status after remote proof without holding authority locks across it',async()=>{
 const f=await fixture();let calls=0;let ready!:()=>void,release!:()=>void;const waiting=new Promise<void>(r=>ready=r),released=new Promise<void>(r=>release=r);
 const repo=new ProcessAccessRepository(sql,async()=>{if(++calls===2){ready();await released;}return identity;});const outcome=repo.authorize({workflowId:f.workflowId,action:'write',sourceIds:[f.sourceId]}).then(()=>false,e=>e.message==='FORBIDDEN');await waiting;
 try{await sql`SET statement_timeout='3s'`;await sql`UPDATE workflows SET status='archived' WHERE id=${f.workflowId}`;}finally{release();}
 expect(await outcome).toBe(true);
});

it('only durable workflow epoch controls wire authority and tracks real link/workflow changes',async()=>{
 const f=await fixture();const version=async()=>(await access.authorize({workflowId:f.workflowId,action:'write'})).aclVersion;let before=await version();
 await sql`UPDATE workflows SET title='irrelevant title' WHERE id=${f.workflowId}`;expect(await version()).toBe(before);
 await sql`UPDATE family_workflow_links SET acl_version=1 WHERE workflow_id=${f.workflowId}`;expect(await version()).toBe(before);
 await sql`UPDATE family_workflow_links SET source_work_uri='ai://family-ai/work/changed' WHERE workflow_id=${f.workflowId}`;expect(await version()).toBeGreaterThan(before);before=await version();
 await sql`UPDATE family_workflow_links SET source_work_uri='ai://family-ai/work/acl' WHERE workflow_id=${f.workflowId}`;expect(await version()).toBeGreaterThan(before);before=await version();
 await sql`UPDATE workflows SET status='archived' WHERE id=${f.workflowId}`;const [archived]=await sql`SELECT acl_version FROM workflows WHERE id=${f.workflowId}`;expect(archived!.acl_version).toBeGreaterThan(before);await expect(version()).rejects.toThrow('FORBIDDEN');
});
it.each(['owner','link_owner','link_replacement'] as const)('observes concurrent %s mutation after remote proof without deadlock',async mutation=>{
 const f=await fixture();const other=await control.createFamilyWorkflow({actor:{...actor,personRef:'person:other'},deepLinkOrigin:'http://127.0.0.1:3000',work:{schemaVersion:'family-work-to-canvas/1.1',agentRef:'agent:fixture',sourceWork:{schemaVersion:'resource-ref/1.0',system:'family-ai',kind:'work',id:'other',uri:'ai://family-ai/work/other'},sourceSequence:0,title:'Other',goal:'Goal',summary:'',messageRefs:[],assets:[],idempotencyKey:'other-fixture'}});const [otherLink]=await sql`SELECT account_id FROM family_workflow_links WHERE workflow_id=${other.workflow.id}`;
 let calls=0,ready!:()=>void,release!:()=>void;const waiting=new Promise<void>(r=>ready=r),released=new Promise<void>(r=>release=r);const repo=new ProcessAccessRepository(sql,async()=>{if(++calls===2){ready();await released;}return identity;});const outcome=repo.authorize({workflowId:f.workflowId,action:'write',sourceIds:[f.sourceId]}).then(()=>false,e=>e.message==='FORBIDDEN');await waiting;
 try{await sql.begin(async tx=>{await tx`SET LOCAL statement_timeout='3s'`;if(mutation==='owner')await tx`UPDATE workflows SET created_by_account_id=${otherLink!.account_id} WHERE id=${f.workflowId}`;else if(mutation==='link_owner')await tx`UPDATE family_workflow_links SET person_ref='person:foreign' WHERE workflow_id=${f.workflowId}`;else {const [link]=await tx`DELETE FROM family_workflow_links WHERE workflow_id=${f.workflowId} RETURNING *`;await tx`INSERT INTO family_workflow_links ${tx({...link,person_ref:'person:foreign'})}`;}});}finally{release();}
 expect(await outcome).toBe(true);
});
it('serializes opposite-direction permission moves by sorted workflow epochs without deadlock',async()=>{
 const first=await fixture();const created=await control.createFamilyWorkflow({actor,deepLinkOrigin:'http://127.0.0.1:3000',work:{schemaVersion:'family-work-to-canvas/1.1',agentRef:'agent:fixture',sourceWork:{schemaVersion:'resource-ref/1.0',system:'family-ai',kind:'work',id:'move-other',uri:'ai://family-ai/work/move-other'},sourceSequence:0,title:'Move other',goal:'Goal',summary:'',messageRefs:[],assets:[],idempotencyKey:'move-other-fixture'}});const [link]=await sql`SELECT root_session_id FROM family_workflow_links WHERE workflow_id=${created.workflow.id}`;
 const a={workflow:first.workflowId,session:first.sourceId.slice('canvas:session:'.length)},b={workflow:created.workflow.id,session:link!.root_session_id as string};const targetA=crypto.randomUUID(),targetB=crypto.randomUUID();
 await sql.begin(async tx=>{for(const [scope,destination] of [[a,targetA],[b,targetB]] as const){await tx`INSERT INTO sessions(id,workflow_id,agent_binding_id,created_by_account_id,transcript_version) SELECT ${destination},workflow_id,agent_binding_id,created_by_account_id,0 FROM sessions WHERE id=${scope.session}`;await tx`INSERT INTO session_nodes(id,workflow_id,session_id,title,node_kind,growth_state) VALUES(${crypto.randomUUID()},${scope.workflow},${destination},'Move target','review','active')`;await tx`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${scope.workflow},${scope.session},false,false)`;}});
 const before=await sql`SELECT id,acl_version FROM workflows WHERE id IN (${a.workflow},${b.workflow}) ORDER BY id`;let arrived=0,release!:()=>void;const held=new Promise<void>(r=>release=r);
 const move=(from:typeof a,to:typeof a,destination:string)=>sql.begin(async tx=>{await tx`SET LOCAL statement_timeout='3s'`;await tx`SELECT session_id FROM process_source_permissions WHERE session_id=${from.session} FOR UPDATE`;if(++arrived===2)release();await held;await tx`UPDATE process_source_permissions SET workflow_id=${to.workflow},session_id=${destination} WHERE session_id=${from.session}`;});
 await Promise.all([move(a,b,targetB),move(b,a,targetA)]);const after=await sql`SELECT id,acl_version FROM workflows WHERE id IN (${a.workflow},${b.workflow}) ORDER BY id`;expect(after.map((row,i)=>row.acl_version-before[i]!.acl_version)).toEqual([2,2]);
 expect((await sql`SELECT workflow_id,session_id FROM process_source_permissions ORDER BY workflow_id`).map(row=>[row.workflow_id,row.session_id]).sort()).toEqual([[a.workflow,targetA],[b.workflow,targetB]].sort());
});
