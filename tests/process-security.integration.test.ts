import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {afterAll,beforeEach,expect,it} from 'vitest';
import {createPostgresControlPlaneRepository,createProcessSql,ProcessAccessRepository,ProcessSourceRepository} from '../packages/db/src';
import {makeProcessIntegrationHandlers} from '../apps/web/src/server/process-integration-handlers';
const repo=createPostgresControlPlaneRepository(process.env.DATABASE_URL!);const sql=createProcessSql(process.env.DATABASE_URL!);
const owner={familyRef:'family:security',personRef:'person:owner',actorContextRef:'actor-context:security'};
beforeEach(()=>repo.resetTestData());afterAll(async()=>{await repo.close();await sql.end();});
async function setup(){
 const created=await repo.createFamilyWorkflow({actor:{...owner,personDisplayName:'Synthetic owner'},deepLinkOrigin:'http://127.0.0.1:3000',work:{schemaVersion:'family-work-to-canvas/1.1',agentRef:'agent:fixture',sourceWork:{schemaVersion:'resource-ref/1.0',system:'family-ai',kind:'work',id:'security',uri:'ai://family-ai/work/security'},title:'Protected fixture',goal:'ACL negatives',summary:'',messageRefs:[],assets:[],sourceSequence:0,idempotencyKey:randomUUID()}});
 const [link]=await sql`SELECT root_session_id,account_id FROM family_workflow_links WHERE workflow_id=${created.workflow.id}`;const workflowId=created.workflow.id;const sessionId=String(link!.root_session_id);
 await sql`INSERT INTO messages(id,workflow_id,session_id,ordinal,role,actor_account_id,content,status) VALUES(${randomUUID()},${workflowId},${sessionId},1,'user',${link!.account_id},${sql.json({text:'Protected synthetic decision'})},'completed')`;await sql`UPDATE sessions SET transcript_version=1 WHERE id=${sessionId}`;
 return {workflowId,sessionId,expectedTranscriptVersion:1,commandKey:randomUUID()};
}
it('denies read-revoked write-allowed snapshot replay and dispatch over actual HTTP before returning text or contacting ME',async()=>{
 const input=await setup();let calls=0;
 const handlers=makeProcessIntegrationHandlers({sql,familyClient:{identity:async()=>owner,review:async()=>{throw new Error('FORBIDDEN');},intent:async()=>{throw new Error('FORBIDDEN');}},publicOrigin:'http://127.0.0.1:34000',meOrigin:'http://127.0.0.1:1',meCredential:()=>{calls++;return 'fixture-only-service-token';},authorizeCredential:()=> 'fixture-only-service-token'});
 const server=createServer(async(req,res)=>{const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(Buffer.from(chunk));const request=new Request('http://127.0.0.1:34000'+req.url,{method:'POST',headers:{'content-type':'application/json','X-Family-AI-Context-Ref':'actor-context:security'},body:Buffer.concat(chunks).toString()});const response=await (req.url==='/snapshot'?handlers.snapshot:handlers.dispatch)(request);res.writeHead(response.status,Object.fromEntries(response.headers));res.end(await response.text());});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();if(!address||typeof address==='string')throw new Error('No address');const post=(path:string,body:unknown)=>fetch(`http://127.0.0.1:${address.port}${path}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
 try{
  const positive=await post('/snapshot',{protocolVersion:1,...input});expect(positive.status).toBe(200);const stored=await positive.json();expect(stored.snapshot.messages[0].text).toBe('Protected synthetic decision');
  const native=new ProcessSourceRepository(sql,async()=>owner);const expected={workflowId:input.workflowId,sessionId:input.sessionId};const lease=await native.claim(stored.eventId,expected);await native.ack(stored.eventId,lease!.leaseToken);
  await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${input.workflowId},${input.sessionId},false,true)`;
  const denied=await post('/snapshot',{protocolVersion:1,...input});expect(denied.status).toBe(403);expect(await denied.json()).toEqual({error:'FORBIDDEN'});
  const dispatch=await post('/dispatch',{protocolVersion:1,...expected,eventId:stored.eventId});expect(dispatch.status).toBe(403);expect(await dispatch.json()).toEqual({error:'FORBIDDEN'});expect(calls).toBe(0);
  await expect(native.snapshot(input)).rejects.toThrow('FORBIDDEN');await expect(native.claim(stored.eventId,expected)).rejects.toThrow('FORBIDDEN');await expect(native.deliveredSnapshot(stored.eventId,expected)).rejects.toThrow('FORBIDDEN');
  expect((await sql`SELECT count(*)::int AS n FROM process_snapshots`)[0]!.n).toBe(1);expect((await sql`SELECT count(*)::int AS n FROM process_snapshot_commands`)[0]!.n).toBe(1);expect((await sql`SELECT state FROM process_source_outbox WHERE event_id=${stored.eventId}`)[0]!.state).toBe('delivered');
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
it('requires both read and write for source extraction while preserving authorized read-only scopes',async()=>{
 const input=await setup();const sourceId=`canvas:session:${input.sessionId}`;const access=new ProcessAccessRepository(sql,async()=>owner);
 for(const [read,write] of [[false,true],[false,false],[true,false]]){
  await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${input.workflowId},${input.sessionId},${read!},${write!}) ON CONFLICT(session_id) DO UPDATE SET read_allowed=${read!},write_allowed=${write!}`;
  await expect(access.authorize({workflowId:input.workflowId,action:'write',sourceIds:[sourceId]})).rejects.toThrow('FORBIDDEN');
  expect((await access.authorize({workflowId:input.workflowId,action:'read'})).allowedSourceIds).toEqual(read?[sourceId]:[]);
 }
});

it('rolls back snapshots and leases when source read access is revoked during precommit identity validation',async()=>{
 for(const operation of ['snapshot','claim','ack'] as const){
  await repo.resetTestData();const input=await setup();const native=new ProcessSourceRepository(sql,async()=>owner);
  const stored=operation==='snapshot'?null:await native.snapshot(input);
  const lease=operation==='ack'?await native.claim(stored!.eventId):null;
  await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${input.workflowId},${input.sessionId},true,true)`;
  let calls=0;let ready!:()=>void;let release!:()=>void;
  const held=new Promise<void>(resolve=>{ready=resolve;});const resume=new Promise<void>(resolve=>{release=resolve;});
  const guarded=new ProcessSourceRepository(sql,async()=>{calls++;if(calls===2){ready();await resume;}return owner;});
  const pending=operation==='snapshot'?guarded.snapshot(input):operation==='claim'?guarded.claim(stored!.eventId):guarded.ack(stored!.eventId,lease!.leaseToken);
  const rejected=expect(pending).rejects.toThrow('FORBIDDEN');
  await held;
  try{await sql`UPDATE process_source_permissions SET read_allowed=false WHERE session_id=${input.sessionId}`;}finally{release();}
  await rejected;
  if(operation==='snapshot'){
   expect((await sql`SELECT count(*)::int AS n FROM process_snapshots`)[0]!.n).toBe(0);
   expect((await sql`SELECT count(*)::int AS n FROM process_snapshot_commands`)[0]!.n).toBe(0);
   expect((await sql`SELECT count(*)::int AS n FROM process_source_outbox`)[0]!.n).toBe(0);
  }else{
   const [outbox]=await sql`SELECT state,attempts,lease_token FROM process_source_outbox WHERE event_id=${stored!.eventId}`;
   expect(outbox).toMatchObject(operation==='claim'?{state:'pending',attempts:0,lease_token:null}:{state:'running',attempts:1,lease_token:lease!.leaseToken});
  }
 }
});
it('denies foreign identity, source and event bindings without persisting speculative receipts',async()=>{
 const input=await setup();const event=await new ProcessSourceRepository(sql,async()=>owner).snapshot(input);
 for(const identity of [{...owner,familyRef:'family:foreign'},{...owner,personRef:'person:foreign'}]){
  const foreign=new ProcessSourceRepository(sql,async()=>identity);
  await expect(foreign.snapshot(input)).rejects.toThrow('FORBIDDEN');
  await expect(foreign.claim(event.eventId)).rejects.toThrow('FORBIDDEN');
  const access=new ProcessAccessRepository(sql,async()=>identity);
  await expect(access.authorize({workflowId:input.workflowId,action:'read'})).rejects.toThrow('FORBIDDEN');
 }
 const native=new ProcessSourceRepository(sql,async()=>owner);
 await expect(native.snapshot({...input,sessionId:randomUUID(),commandKey:randomUUID()})).rejects.toThrow('FORBIDDEN');
 await expect(native.claim(event.eventId,{workflowId:input.workflowId,sessionId:randomUUID()})).rejects.toThrow('FORBIDDEN');
 await expect(native.claim(randomUUID())).rejects.toThrow('FORBIDDEN');
 expect((await sql`SELECT count(*)::int AS n FROM process_snapshot_commands`)[0]!.n).toBe(1);
 expect((await sql`SELECT state,attempts FROM process_source_outbox WHERE event_id=${event.eventId}`)[0]).toMatchObject({state:'pending',attempts:0});
});
it('replays one committed snapshot across independent connections after lost response and fences concurrent claims',async()=>{
 const input=await setup();const secondSql=createProcessSql(process.env.DATABASE_URL!);
 try{
  const first=new ProcessSourceRepository(sql,async()=>owner);const second=new ProcessSourceRepository(secondSql,async()=>owner);
  const [one,two]=await Promise.all([first.snapshot(input),second.snapshot(input)]);expect(two).toEqual(one);
  // The first response is discarded; a new repository on the independent client must return the durable receipt.
  expect(await new ProcessSourceRepository(secondSql,async()=>owner).snapshot(input)).toEqual(one);
  await expect(second.snapshot({...input,expectedTranscriptVersion:2})).rejects.toThrow('IDEMPOTENCY_CONFLICT');
  const claims=await Promise.all([first.claim(one.eventId),second.claim(one.eventId)]);expect(claims.filter(Boolean)).toHaveLength(1);
  const lease=claims.find(Boolean)!;
  await first.ack(one.eventId,lease.leaseToken);
  expect(await second.deliveredSnapshot(one.eventId,{workflowId:input.workflowId,sessionId:input.sessionId})).toEqual(one);
  expect(await second.claim(one.eventId)).toBeNull();
  expect((await sql`SELECT count(*)::int AS n FROM process_snapshots`)[0]!.n).toBe(1);
  expect((await sql`SELECT count(*)::int AS n FROM process_snapshot_commands`)[0]!.n).toBe(1);
  expect((await sql`SELECT count(*)::int AS n FROM process_source_outbox`)[0]!.n).toBe(1);
 }finally{await secondSql.end();}
});

it.each(['snapshot','claim','ack'] as const)('denies %s output on postcommit revocation while retaining exactly the already-authorized durable state',async operation=>{
 const input=await setup();const native=new ProcessSourceRepository(sql,async()=>owner);const stored=operation==='snapshot'?null:await native.snapshot(input);const lease=operation==='ack'?await native.claim(stored!.eventId):null;
 await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${input.workflowId},${input.sessionId},true,true)`;
 let calls=0,ready!:()=>void,release!:()=>void;const held=new Promise<void>(r=>ready=r),resume=new Promise<void>(r=>release=r);const guarded=new ProcessSourceRepository(sql,async()=>{if(++calls===3){ready();await resume;}return owner;});
 const pending=operation==='snapshot'?guarded.snapshot(input):operation==='claim'?guarded.claim(stored!.eventId):guarded.ack(stored!.eventId,lease!.leaseToken);const denied=expect(pending).rejects.toThrow('FORBIDDEN');await held;
 try{await sql.begin(async tx=>{await tx`SET LOCAL statement_timeout='3s'`;await tx`UPDATE process_source_permissions SET read_allowed=false WHERE session_id=${input.sessionId}`;});}finally{release();}await denied;
 expect((await sql`SELECT count(*)::int AS n FROM process_snapshots WHERE workflow_id=${input.workflowId}`)[0]!.n).toBe(1);expect((await sql`SELECT count(*)::int AS n FROM process_snapshot_commands WHERE workflow_id=${input.workflowId}`)[0]!.n).toBe(1);
 const events=await sql`SELECT o.event_id,o.state,o.attempts,o.lease_token,o.lease_expires_at FROM process_source_outbox o JOIN process_snapshots s ON s.id=o.snapshot_id WHERE s.workflow_id=${input.workflowId} AND s.session_id=${input.sessionId}`;expect(events).toHaveLength(1);const event=events[0]!;
 if(operation==='snapshot')expect(event).toMatchObject({state:'pending',attempts:0,lease_token:null,lease_expires_at:null});else if(operation==='claim'){expect(event).toMatchObject({state:'running',attempts:1});expect(event.lease_token).toMatch(/^[a-f0-9-]{36}$/);expect(event.lease_expires_at).toBeInstanceOf(Date);}else expect(event).toMatchObject({state:'delivered',attempts:1,lease_token:null,lease_expires_at:null});
 if(stored)expect(event.event_id).toBe(stored.eventId);
 await expect(native.snapshot(input)).rejects.toThrow('FORBIDDEN');await expect(native.claim(String(event.event_id))).rejects.toThrow('FORBIDDEN');if(operation==='ack')await expect(native.deliveredSnapshot(String(event.event_id),input)).rejects.toThrow('FORBIDDEN');
 await sql`UPDATE process_source_permissions SET read_allowed=true WHERE session_id=${input.sessionId}`;
 if(operation==='ack')await expect(native.ack(String(event.event_id),lease!.leaseToken)).rejects.toThrow('STALE_LEASE');else if(operation==='claim')await expect(native.ack(String(event.event_id),randomUUID())).rejects.toThrow('STALE_LEASE');
 expect((await sql`SELECT state,attempts,lease_token FROM process_source_outbox WHERE event_id=${event.event_id}`)[0]).toMatchObject({state:event.state,attempts:event.attempts,lease_token:event.lease_token});
});
