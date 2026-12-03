import {randomUUID} from 'node:crypto';
import {afterAll,beforeEach,expect,it,vi} from 'vitest';
import {canvasProcessScanManifestSchema,type CanvasProcessScanPage} from '../packages/core/src';
import {createProcessSql,ProcessAccessRepository,ProcessSourceRepository,processScanAuthorizationFingerprint,processScanPagePayloadHash,WorkbenchRepository} from '../packages/db/src';
import {createPostgresControlPlaneRepository} from '../packages/db/src/repositories/postgres-control-plane-repository';
import {makeProcessIntegrationHandlers} from '../apps/web/src/server/process-integration-handlers';
import {makeWorkbenchHandler} from '../apps/web/src/server/workbench-handlers';
import {synchronizeProcess} from '../apps/web/src/components/process-sync';
import {scanManifest} from '../apps/web/src/server/process-scan-validation';
const sql=createProcessSql(process.env.DATABASE_URL!);const control=createPostgresControlPlaneRepository(process.env.DATABASE_URL!);
const actor={familyRef:'family:scan',personRef:'person:scan',personDisplayName:'Scan',actorContextRef:'actor-context:scan'};
const source=new ProcessSourceRepository(sql,async()=>actor);
let workflowId:string,sessionId:string,accountId:string;
let lose=false,expire=false,revoke=false,failFinal=false;
const ledger=new Map<string,Record<string,unknown>>();const pages:CanvasProcessScanPage[]=[];
function handlers(){return makeProcessIntegrationHandlers({sql,familyClient:{identity:async()=>actor,review:async()=>({...actor,sourceWorkUri:'ai://family-ai/work/scan'}),intent:async()=>{throw new Error('UNAVAILABLE');}},meOrigin:'http://127.0.0.1:3001',meCredential:()=> 'fixture-me-service-token',authorizeCredential:()=> 'fixture-authorize-token',publicOrigin:'http://127.0.0.1:3000'});}
function req(body:unknown){return new Request('http://127.0.0.1:3000/api/workbench',{method:'POST',headers:{origin:'http://127.0.0.1:3000','content-type':'application/json','X-Family-AI-Context-Ref':actor.actorContextRef},body:JSON.stringify(body)});}
function dispatch(eventId:string){return handlers().scanDispatch(req({protocolVersion:1,workflowId,sessionId,eventId}));}
function bff(){return makeWorkbenchHandler({publicOrigin:'http://127.0.0.1:3000',family:{session:async()=>({...actor,displayName:'Scan',contextRef:actor.actorContextRef,expiresAt:'2027-01-01T00:00:00Z'}),entry:async()=>{throw new Error('UNAVAILABLE');}},repository:()=>new WorkbenchRepository(sql,async()=>actor),syncFingerprint:async(live,workflow,session)=>{const scope=await new ProcessAccessRepository(sql,async()=>{await live();return actor;}).authorize({workflowId:workflow,action:'write',sourceIds:[`canvas:session:${session}`]});return processScanAuthorizationFingerprint(scope,workflow,`canvas:session:${session}`,scope.aclVersion);},process:(kind,request)=>handlers()[kind](request)});}
async function outbox(eventId:string){return (await sql`SELECT state,attempts,lease_expires_at,lease_token FROM process_source_outbox WHERE event_id=${eventId}`)[0]!;}
beforeEach(async()=>{
 await control.resetTestData();ledger.clear();pages.length=0;lose=false;expire=false;revoke=false;failFinal=false;
 const created=await control.createFamilyWorkflow({actor,deepLinkOrigin:'http://127.0.0.1:3000',work:{schemaVersion:'family-work-to-canvas/1.1',agentRef:'agent:fixture',sourceWork:{schemaVersion:'resource-ref/1.0',system:'family-ai',kind:'work',id:'scan',uri:'ai://family-ai/work/scan'},title:'Scan',goal:'Goal',summary:'',messageRefs:[],assets:[],sourceSequence:0,idempotencyKey:'scan-work'}});
 workflowId=created.workflow.id;const [link]=await sql`SELECT root_session_id,account_id FROM family_workflow_links WHERE workflow_id=${workflowId}`;sessionId=link!.root_session_id;accountId=link!.account_id;
 for(let i=0;i<102;i++)await sql`INSERT INTO messages(id,workflow_id,session_id,ordinal,role,actor_account_id,content,status) VALUES (${randomUUID()},${workflowId},${sessionId},${i*2},'user',${accountId},${sql.json({text:`message ${i}`})},'completed')`;
 await sql`UPDATE sessions SET transcript_version=1 WHERE id=${sessionId}`;
 vi.stubGlobal('fetch',async(url:URL,init:RequestInit)=>{
  const body=JSON.parse(init.body as string);const manifest=canvasProcessScanManifestSchema.parse(url.pathname.endsWith('/status')?body:scanManifest(body));
  if(url.pathname.endsWith('/status')){const existing=ledger.get(manifest.scanId)??[...ledger.values()].find(value=>value.eventId===manifest.eventId&&value.state==='completed');return existing?Response.json(existing):new Response(null,{status:404});}
  expect(url.pathname).toBe('/api/v1/process-scans/pages');const page=body as CanvasProcessScanPage;pages.push(page);
  const [held]=await sql`SELECT extract(epoch from lease_expires_at-clock_timestamp())::float8 AS seconds FROM process_source_outbox WHERE event_id=${page.eventId}`;expect(held!.seconds).toBeGreaterThan(0);expect(held!.seconds).toBeLessThanOrEqual(30);
  const end=page.offset+page.messages.length;
  const complete=page.completionMarker&&!failFinal;
  const receipt={...manifest,pageOffset:page.offset,pagePayloadHash:processScanPagePayloadHash(page),...(complete?{state:'completed',receivedCount:end,importReceipt:{protocolVersion:1,eventId:page.eventId,sourceId:page.sourceId,sourceRevision:page.sourceRevision,contentHash:page.contentHash,runId:`run:${page.eventId}`,candidateCount:0},comparison:{status:'not_compared',reason:'no_baseline'}}:{state:'pending',progress:{receivedCount:end,nextOffset:end,nextCursor:page.nextCursor}})};
  ledger.set(manifest.scanId,receipt);
  if(expire)await sql`UPDATE process_source_outbox SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE event_id=${page.eventId}`;
  if(revoke)await sql`INSERT INTO process_source_permissions(session_id,workflow_id,read_allowed,write_allowed) VALUES (${sessionId},${workflowId},true,false) ON CONFLICT(session_id) DO UPDATE SET write_allowed=false`;
  if(lose)throw new Error('lost network ACK');
  return Response.json(receipt);
 });
});
afterAll(async()=>{vi.unstubAllGlobals();await control.close();await sql.end();});
it('ordinary reload finishes staged N then current N+1 using real BFF, repository, lease and UI loop',async()=>{
 const original=await source.snapshot({workflowId,sessionId,expectedTranscriptVersion:1,commandKey:'original'});
 expect((await dispatch(original.eventId)).status).toBe(200);expect(await outbox(original.eventId)).toMatchObject({state:'pending',attempts:1,lease_token:null});
 await sql`INSERT INTO messages(id,workflow_id,session_id,ordinal,role,actor_account_id,content,status) VALUES (${randomUUID()},${workflowId},${sessionId},205,'user',${accountId},${sql.json({text:'new revision'})},'completed')`;
 await sql`UPDATE sessions SET transcript_version=2 WHERE id=${sessionId}`;
 const commandKey=randomUUID();let calls=0;
 const result=await synchronizeProcess({workflowId,sessionId,expectedTranscriptVersion:2,current:()=>true,request:async()=>{calls++;const response=await bff()(req({action:'sync',workflowId,sessionId,expectedTranscriptVersion:2,commandKey}));expect(response.status).toBe(200);return response.json();}});
 expect(result).toEqual({state:'completed'});expect(calls).toBe(3);expect(pages.map(p=>[p.sourceRevision,p.offset,p.messages.length])).toEqual([[1,0,100],[1,100,2],[2,0,100],[2,100,3]]);
 expect((await sql`SELECT state FROM process_source_outbox`).map(row=>row.state)).toEqual(['delivered','delivered']);
 expect((await sql`SELECT snapshot FROM process_snapshots ORDER BY source_revision`)[0]!.snapshot).toEqual(original.snapshot);
});
it.each(['pending','final'])('recovers lost %s ACK with fresh handlers and no duplicate page submission',async stage=>{
 const event=await source.snapshot({workflowId,sessionId,expectedTranscriptVersion:1,commandKey:'lost'});
 if(stage==='final')expect((await dispatch(event.eventId)).status).toBe(200);
 lose=true;expect((await dispatch(event.eventId)).status).toBe(503);expect((await outbox(event.eventId)).state).toBe('pending');
 lose=false;const next=await dispatch(event.eventId);expect(next.status).toBe(200);expect((await outbox(event.eventId)).state).toBe('delivered');expect(pages.map(p=>p.offset)).toEqual([0,100]);
 const count=pages.length;expect((await dispatch(event.eventId)).status).toBe(200);expect(pages).toHaveLength(count);
});
it('expired lease cannot ACK an ME completion and next owner recovers via status',async()=>{
 const event=await source.snapshot({workflowId,sessionId,expectedTranscriptVersion:1,commandKey:'expiry'});await dispatch(event.eventId);expire=true;
 expect((await dispatch(event.eventId)).status).toBe(409);expect((await outbox(event.eventId)).state).toBe('running');expire=false;
 expect((await dispatch(event.eventId)).status).toBe(200);expect((await outbox(event.eventId)).state).toBe('delivered');expect(pages).toHaveLength(2);
});
it('current revocation denies completion ACK and restore uses a fresh attempt at offset zero',async()=>{
 const event=await source.snapshot({workflowId,sessionId,expectedTranscriptVersion:1,commandKey:'epoch'});revoke=true;
 expect((await dispatch(event.eventId)).status).toBe(403);expect((await outbox(event.eventId)).state).toBe('running');
 revoke=false;await sql`UPDATE process_source_permissions SET write_allowed=true WHERE session_id=${sessionId}`;await sql`UPDATE process_source_outbox SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE event_id=${event.eventId}`;
 expect((await dispatch(event.eventId)).status).toBe(200);expect(pages.map(p=>p.offset)).toEqual([0,0]);expect(pages[0]!.scanId).not.toBe(pages[1]!.scanId);expect((await outbox(event.eventId)).state).toBe('pending');
});
it('full staged terminal receipt stays pending until a later finalization retry completes',async()=>{
 const event=await source.snapshot({workflowId,sessionId,expectedTranscriptVersion:1,commandKey:'final'});await dispatch(event.eventId);failFinal=true;
 expect((await dispatch(event.eventId)).status).toBe(200);expect((await outbox(event.eventId)).state).toBe('pending');failFinal=false;
 expect((await dispatch(event.eventId)).status).toBe(200);expect((await outbox(event.eventId)).state).toBe('delivered');expect(pages.map(p=>p.offset)).toEqual([0,100,100]);
});

it('historical completed receipt remains exact after restore while BFF suppresses old comparison',async()=>{
 const event=await source.snapshot({workflowId,sessionId,expectedTranscriptVersion:1,commandKey:'history'});await dispatch(event.eventId);const done=await (await dispatch(event.eventId)).json();
 await sql`INSERT INTO process_source_permissions(session_id,workflow_id,read_allowed,write_allowed) VALUES (${sessionId},${workflowId},true,false)`;
 expect((await dispatch(event.eventId)).status).toBe(403);await sql`UPDATE process_source_permissions SET write_allowed=true WHERE session_id=${sessionId}`;
 expect(await (await dispatch(event.eventId)).json()).toEqual(done);
 const response=await bff()(req({action:'sync',workflowId,sessionId,expectedTranscriptVersion:1,commandKey:randomUUID()}));expect(response.status).toBe(200);expect(await response.json()).toEqual(done.importReceipt);expect(pages).toHaveLength(2);expect(ledger.size).toBe(1);
});
