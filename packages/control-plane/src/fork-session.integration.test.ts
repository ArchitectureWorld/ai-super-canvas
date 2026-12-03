import {familyWorkToCanvasSchema,canonicalIntegrationJson,sourceMessageCanonical,sourceMessageText} from '@ai-super-canvas/core';
import {WorkbenchRepository,CanvasEventRepository} from '@ai-super-canvas/db';
import {createHash,randomUUID} from 'node:crypto';
import {afterAll,beforeEach,expect,it,vi} from 'vitest';
import {DeterministicFakeRuntime} from '@ai-super-canvas/ai';
import {createPostgresControlPlaneRepository,createProcessSql} from '@ai-super-canvas/db';
import {SessionService} from './session-service';
import {RunEventPump} from './run-event-pump';
const repository=createPostgresControlPlaneRepository(process.env.DATABASE_URL!);
const sql=createProcessSql(process.env.DATABASE_URL!);
const runtime=new DeterministicFakeRuntime();
const pump=new RunEventPump(repository,runtime);
const service=new SessionService(repository,runtime,pump);
beforeEach(async()=>{await repository.resetTestData();});
afterAll(async()=>{await repository.close();await sql.end();});
it('dispatches two native forks and a subbranch with frozen history and distinct Runtime Sessions',async()=>{
 const seeded=await service.bootstrapLocalAlpha({commandId:randomUUID(),authSubject:'local:native-fork-fixture'});
 const actor={accountId:seeded.accountId,authSubject:'local:native-fork-fixture'};
 const root=await service.createRootSession({actor,commandId:randomUUID(),workflowId:seeded.workflowId,agentBindingId:seeded.agentBindingId,title:'Root'});
 const runKey=randomUUID();const run=await service.startRun({actor,sessionId:root.sessionId,commandId:runKey,idempotencyKey:runKey,content:'中文🚀 exact fork'});
 await pump.waitForIdle(run.runId);
 const original=await repository.loadSessionSnapshot({actor,sessionId:root.sessionId});
 const boundary=original.messages[0]!;
 const command={kind:'fork-message' as const,commandId:randomUUID(),workflowId:seeded.workflowId,sourceRevisionId:seeded.trunkRevisionId,parentSessionId:root.sessionId,atMessageId:boundary.id,title:'First',anchor:{sourceKind:'message' as const,sourceId:boundary.id,selector:{kind:'text-quote' as const,exact:'🚀',startCodePoint:2,endCodePoint:3}}};
 const first=await service.forkMessageSession({actor,command});
 const second=await service.forkMessageSession({actor,command:{...command,commandId:randomUUID(),title:'Second'}});
 expect(second.sessionId).not.toBe(first.sessionId);
 const inherited=await repository.loadSessionSnapshot({actor,sessionId:first.sessionId});
 expect(inherited.messages.map(m=>({id:m.id,content:m.content}))).toEqual([{id:boundary.id,content:boundary.content}]);
 const childRunKey=randomUUID();const childRun=await service.startRun({actor,sessionId:first.sessionId,commandId:childRunKey,idempotencyKey:childRunKey,content:'子分叉独立回复 🚀'});
 await pump.waitForIdle(childRun.runId);
 const childSnapshot=await repository.loadSessionSnapshot({actor,sessionId:first.sessionId});
 const ownBoundary=childSnapshot.messages.at(-1)!;
 const ownText=typeof ownBoundary.content==='string'?ownBoundary.content:(ownBoundary.content as {text:string}).text;
 expect(ownText).toContain('fake');
 const sub=await service.forkMessageSession({actor,command:{...command,commandId:randomUUID(),parentSessionId:first.sessionId,atMessageId:ownBoundary.id,title:'Subbranch',anchor:{sourceKind:'message',sourceId:ownBoundary.id,selector:{kind:'text-quote',exact:'fake',startCodePoint:0,endCodePoint:4}}}});
 expect(new Set([root.sessionId,first.sessionId,second.sessionId,sub.sessionId]).size).toBe(4);
 const restartedService=new SessionService(repository,runtime,pump);
 expect(await restartedService.forkMessageSession({actor,command})).toEqual(first);
 await expect(restartedService.forkMessageSession({actor,command:{...command,title:'Changed'}})).rejects.toThrow();
 const edges=await sql`SELECT parent_session_id FROM sessions WHERE id=ANY(${[first.sessionId,second.sessionId,sub.sessionId]}::uuid[])`;
 expect(edges.map(e=>e.parent_session_id).sort()).toEqual([root.sessionId,root.sessionId,first.sessionId].sort());
 const refs=await sql`SELECT external_session_ref FROM session_runtime_refs WHERE session_id=ANY(${[root.sessionId,first.sessionId,second.sessionId,sub.sessionId]}::uuid[]) AND is_primary=true AND status='active'`;
 expect(new Set(refs.map(r=>r.external_session_ref)).size).toBe(4);
});
async function familyLinkedRoot(){
 const authSubject=JSON.stringify({familyRef:'family:fork-fixture',personRef:'person:owner'});
 const seeded=await service.bootstrapLocalAlpha({commandId:randomUUID(),authSubject});
 const actor={accountId:seeded.accountId,authSubject};
 const root=await service.createRootSession({actor,commandId:randomUUID(),workflowId:seeded.workflowId,agentBindingId:seeded.agentBindingId,title:'Linked root'});
 const workId=`work:${randomUUID()}`,workUri=`ai://family-ai/work/${workId}`;
 const work=familyWorkToCanvasSchema.parse({idempotencyKey:'fixture-native-link',schemaVersion:'family-work-to-canvas/1.1',agentRef:'agent:fork-fixture',sourceWork:{schemaVersion:'resource-ref/1.0',system:'family-ai',kind:'work',id:workId,uri:workUri},sourceSequence:0,title:'Linked root',goal:'Synthetic fork fixture',summary:'',messageRefs:[],assets:[]});const payload:Partial<typeof work>={...work};delete payload.idempotencyKey;
 await sql`INSERT INTO family_workflow_links(family_ref,person_ref,source_work_uri,account_id,workflow_id,root_session_id,source_sequence,payload_canonical) VALUES('family:fork-fixture','person:owner',${workUri},${actor.accountId},${seeded.workflowId},${root.sessionId},0,${canonicalIntegrationJson(payload)})`;
 return {seeded,actor,root};
}
it('denies direct control-plane transcript/read and creation replay after persisted Family link revocation',async()=>{
 const {seeded,actor,root}=await familyLinkedRoot();
 await sql`UPDATE family_workflow_links SET status='revoked' WHERE workflow_id=${seeded.workflowId}`;
 await expect(repository.loadSessionSnapshot({actor,sessionId:root.sessionId})).rejects.toThrow();
 await expect(service.createRootSession({actor,commandId:randomUUID(),workflowId:seeded.workflowId,agentBindingId:seeded.agentBindingId,title:'Unauthorized'})).rejects.toThrow();
});
it('enforces persisted source read/write permissions on direct runtime paths without conflating them',async()=>{
 const {seeded,actor,root}=await familyLinkedRoot();
 await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${seeded.workflowId},${root.sessionId},true,false)`;
 expect((await repository.loadSessionSnapshot({actor,sessionId:root.sessionId})).sessionId).toBe(root.sessionId);
 const key=randomUUID();await expect(service.startRun({actor,sessionId:root.sessionId,commandId:key,idempotencyKey:key,content:'Denied write'})).rejects.toThrow();
 await sql`UPDATE process_source_permissions SET read_allowed=false WHERE session_id=${root.sessionId}`;
 await expect(repository.loadSessionSnapshot({actor,sessionId:root.sessionId})).rejects.toThrow();
});

it('rejects malicious completed Message UUIDs atomically and replays a stable message after reopen',async()=>{
 const {seeded,actor,root}=await familyLinkedRoot();const key=randomUUID();
 const prepared=await repository.prepareRun({actor,sessionId:root.sessionId,commandId:key,idempotencyKey:key,content:'Protected prompt'});
 const [prompt]=await sql`SELECT id,content FROM messages WHERE session_id=${root.sessionId} AND role='user'`;
 const other=await service.createRootSession({actor,commandId:randomUUID(),workflowId:seeded.workflowId,agentBindingId:seeded.agentBindingId,title:'Other source'});const otherKey=randomUUID();await repository.prepareRun({actor,sessionId:other.sessionId,commandId:otherKey,idempotencyKey:otherKey,content:'Foreign protected'});const [foreign]=await sql`SELECT id,content FROM messages WHERE session_id=${other.sessionId}`;
 const stableId=randomUUID();const base={runtimeEventKey:'stable-completed',eventType:'message.completed',payload:{kind:'test'},occurredAt:new Date(0).toISOString(),message:{canvasMessageId:stableId,role:'assistant' as const,content:'Stable response'}};
 const [before]=await sql`SELECT transcript_version FROM sessions WHERE id=${root.sessionId}`;
 for(const supplied of [prompt!.id,foreign!.id,'not-a-uuid',17]){
  await expect(repository.ingestRuntimeEvent({actor,runId:prepared.runId,event:{...base,message:{...base.message,canvasMessageId:supplied as string}}})).rejects.toThrow();
  expect((await sql`SELECT count(*)::int AS count FROM run_events WHERE run_id=${prepared.runId}`)[0]!.count).toBe(0);
  expect((await sql`SELECT transcript_version FROM sessions WHERE id=${root.sessionId}`)[0]!.transcript_version).toBe(before!.transcript_version);
  expect((await sql`SELECT content FROM messages WHERE id=${prompt!.id}`)[0]!.content).toEqual(prompt!.content);
  expect((await sql`SELECT content FROM messages WHERE id=${foreign!.id}`)[0]!.content).toEqual(foreign!.content);
 }
 const stored=await repository.ingestRuntimeEvent({actor,runId:prepared.runId,event:base});
 const reopened=createPostgresControlPlaneRepository(process.env.DATABASE_URL!);
 try{expect(await reopened.ingestRuntimeEvent({actor,runId:prepared.runId,event:base})).toEqual(stored);}finally{await reopened.close();}
 await expect(repository.ingestRuntimeEvent({actor,runId:prepared.runId,event:{...base,runtimeEventKey:'another-completed'}})).rejects.toThrow();
 await expect(repository.ingestRuntimeEvent({actor,runId:prepared.runId,event:{...base,message:{...base.message,canvasMessageId:randomUUID()}}})).rejects.toThrow();
 expect((await sql`SELECT count(*)::int AS count FROM messages WHERE id=${stableId}`)[0]!.count).toBe(1);
});
it('validates immutable source hash/version and exact Unicode position before native fork dispatch',async()=>{
 const {seeded,actor,root}=await familyLinkedRoot();const key=randomUUID();const run=await service.startRun({actor,sessionId:root.sessionId,commandId:key,idempotencyKey:key,content:'中文🚀 correct'});await pump.waitForIdle(run.runId);
 const snapshot=await repository.loadSessionSnapshot({actor,sessionId:root.sessionId});const boundary=snapshot.messages[0]!;
 const version=(await sql`SELECT transcript_version FROM sessions WHERE id=${root.sessionId}`)[0]!.transcript_version as number;
 const hash=`sha256:${createHash('sha256').update(sourceMessageCanonical(boundary.content)).digest('hex')}`;
 const command={kind:'fork-message' as const,commandId:randomUUID(),workflowId:seeded.workflowId,sourceRevisionId:seeded.trunkRevisionId,parentSessionId:root.sessionId,atMessageId:boundary.id,title:'Exact',expectedTranscriptVersion:version,expectedSourceHash:hash,anchor:{sourceKind:'message' as const,sourceId:boundary.id,selector:{kind:'text-quote' as const,exact:'🚀',startCodePoint:2,endCodePoint:3}}};
 await expect(service.forkMessageSession({actor,command:{...command,expectedSourceHash:'sha256:'+ '0'.repeat(64)}})).rejects.toThrow();
 await expect(service.forkMessageSession({actor,command:{...command,expectedTranscriptVersion:version-1}})).rejects.toThrow();
 await expect(service.forkMessageSession({actor,command:{...command,anchor:{...command.anchor,selector:{...command.anchor.selector,startCodePoint:0,endCodePoint:1}}}})).rejects.toThrow();
 const first=await service.forkMessageSession({actor,command});
 await sql`UPDATE messages SET content=${sql.json({text:'Edited body'})} WHERE id=${boundary.id}`;
 expect(await service.forkMessageSession({actor,command})).toEqual(first);
 await sql`UPDATE process_source_permissions SET read_allowed=false WHERE session_id=${root.sessionId}`;
 await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${seeded.workflowId},${root.sessionId},false,false) ON CONFLICT(session_id) DO UPDATE SET read_allowed=false,write_allowed=false`;
 await expect(service.forkMessageSession({actor,command})).rejects.toThrow();
});
it('revises the native trunk atomically with owner-first receipts and historical orphaned anchors',async()=>{
 const {seeded,actor,root}=await familyLinkedRoot();
 const identity={familyRef:'family:fork-fixture',personRef:'person:owner',actorContextRef:'actor-context:test'};
 const workbench=new WorkbenchRepository(sql,async()=>identity);
 const eventRepo=new CanvasEventRepository(sql,async()=>identity,seeded.workflowId);const eventStart=await eventRepo.open(null);
 const firstInput={workflowId:seeded.workflowId,expectedBaseRevisionId:seeded.trunkRevisionId,commandKey:randomUUID(),text:'中文🚀 exact'};
 const first=await workbench.reviseTrunk(firstInput) as {trunkRevisionId:string};
 const anchored=await service.createAnchoredSession({actor,command:{kind:'anchor-trunk',commandId:randomUUID(),workflowId:seeded.workflowId,sourceRevisionId:first.trunkRevisionId,agentBindingId:seeded.agentBindingId,title:'Anchored',anchor:{sourceKind:'trunk-revision',sourceId:first.trunkRevisionId,selector:{kind:'text-quote',exact:'🚀',startCodePoint:2,endCodePoint:3}}}});
 const edit={workflowId:seeded.workflowId,expectedBaseRevisionId:first.trunkRevisionId,commandKey:randomUUID(),text:'Removed original selection'};
 const second=await workbench.reviseTrunk(edit);expect(await workbench.reviseTrunk(edit)).toEqual(second);
 await expect(workbench.reviseTrunk({...edit,text:'Changed retry'})).rejects.toThrow('CONFLICT');
 const project=await workbench.open(seeded.workflowId);expect(project.anchors[0]).toMatchObject({sourceRevisionId:first.trunkRevisionId,exact:'🚀',state:'orphaned',contextState:'historical'});expect(project.blocks.some(block=>block.id===anchored.sessionId)).toBe(true);
 expect((await sql`SELECT count(*)::int AS count FROM domain_events WHERE workflow_id=${seeded.workflowId} AND event_type='canvas.trunk.revised'`)[0]!.count).toBe(2);
 const changes=await eventRepo.poll(eventStart.sequence);expect(changes.events).toHaveLength(2);expect(JSON.stringify(changes)).not.toContain(edit.text);expect(await eventRepo.proof(changes.events[0]!.id)).toMatchObject({visible:true});expect((await eventRepo.poll(changes.sequence)).events).toEqual([]);
 await sql`UPDATE family_workflow_links SET status='revoked' WHERE workflow_id=${seeded.workflowId}`;
 await expect(workbench.reviseTrunk(edit)).rejects.toThrow('FORBIDDEN');
 expect(root.sessionId).toBeTruthy();
});
it('hides revoked parent provenance and inherited body while retaining visible child own messages',async()=>{
 const {seeded,actor,root}=await familyLinkedRoot();const key=randomUUID();const run=await service.startRun({actor,sessionId:root.sessionId,commandId:key,idempotencyKey:key,content:'Parent secret'});await pump.waitForIdle(run.runId);
 const parent=await repository.loadSessionSnapshot({actor,sessionId:root.sessionId});const boundary=parent.messages[0]!;
 const child=await service.forkMessageSession({actor,command:{kind:'fork-message',commandId:randomUUID(),workflowId:seeded.workflowId,sourceRevisionId:seeded.trunkRevisionId,parentSessionId:root.sessionId,atMessageId:boundary.id,title:'Child visible',anchor:{sourceKind:'message',sourceId:boundary.id,selector:{kind:'text-quote',exact:'Parent',startCodePoint:0,endCodePoint:6}}}});
 const ownKey=randomUUID();const own=await service.startRun({actor,sessionId:child.sessionId,commandId:ownKey,idempotencyKey:ownKey,content:'Child public'});await pump.waitForIdle(own.runId);
 await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${seeded.workflowId},${root.sessionId},false,false)`;
 const workbench=new WorkbenchRepository(sql,async()=>({familyRef:'family:fork-fixture',personRef:'person:owner',actorContextRef:'actor-context:test'}));const project=await workbench.open(seeded.workflowId);const projected=project.blocks.find(block=>block.id===child.sessionId)!;
 expect(projected.parentSessionId).toBeNull();expect(projected.anchorId).toBeNull();expect(project.anchors).toEqual([]);expect(projected.messages.some(message=>message.text==='Parent secret')).toBe(false);expect(projected.messages.some(message=>message.text==='Child public')).toBe(true);
 const hydrated=await repository.hydrateWorkflow({actor,workflowId:seeded.workflowId});expect(hydrated.blocks.some(block=>block.session.id===root.sessionId)).toBe(false);expect(hydrated.blocks.find(block=>block.session.id===child.sessionId)?.session.parentSessionId).toBeNull();expect(hydrated.anchors).toEqual([]);expect(hydrated.edges).toEqual([]);
 const childSnapshot=await repository.loadSessionSnapshot({actor,sessionId:child.sessionId});expect(childSnapshot.messages.some(message=>message.id===boundary.id)).toBe(false);expect(childSnapshot.messages.some(message=>sourceMessageText(message.content)==='Child public')).toBe(true);
 await sql`UPDATE family_workflow_links SET status='revoked' WHERE workflow_id=${seeded.workflowId}`;await expect(repository.loadSessionSnapshot({actor,sessionId:child.sessionId})).rejects.toThrow();await expect(workbench.open(seeded.workflowId)).rejects.toThrow('FORBIDDEN');
});
async function blockedBy(pid:number):Promise<boolean>{const [row]=await sql`SELECT EXISTS(SELECT 1 FROM pg_stat_activity a WHERE a.datname=current_database() AND a.pid<>pg_backend_pid() AND ${pid}=ANY(pg_blocking_pids(a.pid))) AS blocked`;return row!.blocked as boolean;}
it('serializes an active Family link against revoke before authorizing a new command',async()=>{
 const {seeded,actor}=await familyLinkedRoot();let pending:Promise<unknown>|undefined;let settled=false;
 await sql.begin(async tx=>{
  const [backend]=await tx`SELECT pg_backend_pid() AS pid`;
  await tx`SELECT workflow_id FROM family_workflow_links WHERE workflow_id=${seeded.workflowId} FOR UPDATE`;
  pending=repository.createRootSession({actor,commandId:randomUUID(),workflowId:seeded.workflowId,agentBindingId:seeded.agentBindingId,title:'Should wait'}).finally(()=>{settled=true;});void pending.catch(()=>{});
  const deadline=Date.now()+3000;let blocked=false;while(!settled&&Date.now()<deadline){blocked=await blockedBy(backend!.pid as number);if(blocked)break;await new Promise(resolve=>setTimeout(resolve,10));}
  try{expect(blocked).toBe(true);expect(settled).toBe(false);}finally{await tx`UPDATE family_workflow_links SET status='revoked' WHERE workflow_id=${seeded.workflowId}`;}
 });
 await expect(pending).rejects.toThrow();
});
it('serializes absent source permission against deny insertion before runtime write context',async()=>{
 const {seeded,actor,root}=await familyLinkedRoot();let pending:Promise<unknown>|undefined;let settled=false;
 await sql.begin(async tx=>{
  const [backend]=await tx`SELECT pg_backend_pid() AS pid`;await tx`SELECT id FROM sessions WHERE id=${root.sessionId} FOR UPDATE`;
  pending=repository.getSessionRuntimeContext({actor,sessionId:root.sessionId,write:true}).finally(()=>{settled=true;});void pending.catch(()=>{});
  const deadline=Date.now()+3000;let blocked=false;while(!settled&&Date.now()<deadline){blocked=await blockedBy(backend!.pid as number);if(blocked)break;await new Promise(resolve=>setTimeout(resolve,10));}
  try{expect(blocked).toBe(true);expect(settled).toBe(false);}finally{await tx`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${seeded.workflowId},${root.sessionId},true,false)`;}
 });
 await expect(pending).rejects.toThrow();
});

it('does not iterate a Runtime event stream after persistent write authorization is withdrawn',async()=>{
 const {seeded,actor,root}=await familyLinkedRoot();
 const idleService=new SessionService(repository,runtime,{start:()=> 'started'});const key=randomUUID();const run=await idleService.startRun({actor,sessionId:root.sessionId,commandId:key,idempotencyKey:key,content:'Prepared authorized'});
 const context=await repository.getRunRuntimeContext({actor,runId:run.runId});const probe={commandId:'test-history',binding:context.binding,canvasSessionId:root.sessionId,externalSessionRef:context.externalSessionRef!};
 const before=await runtime.loadSession(probe);const [persisted]=await sql`SELECT transcript_version FROM sessions WHERE id=${root.sessionId}`;
 await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${seeded.workflowId},${root.sessionId},true,false)`;
 const streamSpy=vi.spyOn(runtime,'streamRunEvents');const isolatedPump=new RunEventPump(repository,runtime,{error:()=>{}});
 try{isolatedPump.start({actor,runId:run.runId});await isolatedPump.waitForIdle(run.runId);expect(streamSpy).not.toHaveBeenCalled();expect((await runtime.loadSession(probe)).historyDigest).toBe(before.historyDigest);expect((await sql`SELECT transcript_version FROM sessions WHERE id=${root.sessionId}`)[0]!.transcript_version).toBe(persisted!.transcript_version);expect((await sql`SELECT count(*)::int AS count FROM run_events WHERE run_id=${run.runId}`)[0]!.count).toBe(0);}finally{streamSpy.mockRestore();}
});

it('filters current source authorization after a held repeatable-read data snapshot',async()=>{
 const {seeded,actor,root}=await familyLinkedRoot();let release!:()=>void;let established!:()=>void;
 const hold=new Promise<void>(resolve=>{release=resolve;});const ready=new Promise<void>(resolve=>{established=resolve;});
 const reader=createPostgresControlPlaneRepository(process.env.DATABASE_URL!,{afterHydrateSnapshotEstablished:async()=>{established();await hold;}});
 try{const pending=reader.hydrateWorkflow({actor,workflowId:seeded.workflowId});await ready;
 await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${seeded.workflowId},${root.sessionId},false,false)`;
 release();const hydrated=await pending;expect(hydrated.blocks.some(block=>block.session.id===root.sessionId)).toBe(false);
 }finally{release();await reader.close();}
});

it.each(['membership','account'] as const)('rejects %s revoked between snapshot authorization and the final policy query',async(scope)=>{
 const {seeded,actor}=await familyLinkedRoot();let release!:()=>void;let established!:()=>void;
 const hold=new Promise<void>(resolve=>{release=resolve;});const ready=new Promise<void>(resolve=>{established=resolve;});
 const reader=createPostgresControlPlaneRepository(process.env.DATABASE_URL!,{beforeFinalHydratePolicyQuery:async()=>{established();await hold;}});
 try{const pending=reader.hydrateWorkflow({actor,workflowId:seeded.workflowId});void pending.catch(()=>{});await ready;
 if(scope==='membership')await sql`DELETE FROM workspace_members WHERE workspace_id=${seeded.workspaceId} AND account_id=${actor.accountId}`;
 else await sql`UPDATE accounts SET auth_subject=${`revoked:${randomUUID()}`} WHERE id=${actor.accountId}`;
 release();await expect(pending).rejects.toThrow();
 }finally{release();await reader.close();}
});
