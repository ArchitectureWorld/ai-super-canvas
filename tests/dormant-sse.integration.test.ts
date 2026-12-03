import {randomUUID} from 'node:crypto';
import {afterAll,beforeEach,expect,it} from 'vitest';
import {DeterministicFakeRuntime} from '../packages/ai/src';
import {createPostgresControlPlaneRepository,createProcessSql} from '../packages/db/src';
import {SessionService,RunEventPump} from '../packages/control-plane/src';
const repo=createPostgresControlPlaneRepository(process.env.DATABASE_URL!);const sql=createProcessSql(process.env.DATABASE_URL!);
beforeEach(()=>repo.resetTestData());afterAll(async()=>{await repo.close();await sql.end();});
async function setup(){const runtime=new DeterministicFakeRuntime();const pump=new RunEventPump(repo,runtime);const service=new SessionService(repo,runtime,pump);const authSubject=`a31-sse:${randomUUID()}`;const seed=await service.bootstrapLocalAlpha({commandId:randomUUID(),authSubject});const actor={accountId:seed.accountId,authSubject};const root=await service.createRootSession({actor,workflowId:seed.workflowId,agentBindingId:seed.agentBindingId,commandId:randomUUID(),title:'Root'});return {runtime,pump,service,seed,actor,root};}
it('opens dormant project SSE over real HTTP and preserves foreign, revoked and archived read denial',async()=>{
 const f=await setup();let identity={familyRef:'family:dormant-sse',personRef:'person:owner',actorContextRef:'actor-context:test'};
 await sql`INSERT INTO family_workflow_links(source_work_uri,family_ref,person_ref,source_sequence,workflow_id,root_session_id,account_id,payload_canonical,status) VALUES(${`ai://family-ai/work/work:${randomUUID()}`},${identity.familyRef},${identity.personRef},0,${f.seed.workflowId},${f.root.sessionId},${f.actor.accountId},'{}','active')`;
 await f.service.lifecycle({actor:f.actor,workflowId:f.seed.workflowId,commandId:randomUUID(),operation:'sleep'});
 const {CanvasEventRepository}=await import('../packages/db/src');const {makeWorkbenchEventsHandler}=await import('../apps/web/src/server/workbench-events');const {createServer}=await import('node:http');
 let origin='';const handler=makeWorkbenchEventsHandler({publicOrigin:'http://127.0.0.1:34000',session:async()=>({...identity,contextRef:identity.actorContextRef,displayName:'Test',expiresAt:new Date(Date.now()+60000).toISOString()}),backend:(revalidate,id)=>new CanvasEventRepository(sql,async()=>{await revalidate();return identity;},id)});
 const server=createServer(async(req,res)=>{const abort=new AbortController();res.on('close',()=>abort.abort());const response=await handler(new Request(`http://127.0.0.1:34000${req.url}`,{headers:{origin:'http://127.0.0.1:34000'},signal:abort.signal}));res.writeHead(response.status,Object.fromEntries(response.headers));if(response.body){const reader=response.body.getReader();try{while(true){const item=await reader.read();if(item.done)break;res.write(item.value);}}finally{await reader.cancel();}}res.end();});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();if(!address||typeof address==='string')throw new Error('No HTTP address');origin=`http://127.0.0.1:${address.port}`;
 const request=()=>fetch(`${origin}/events?workflowId=${f.seed.workflowId}`);
 try{
  const response=await request();expect(response.status).toBe(200);expect(response.headers.get('content-type')).toContain('text/event-stream');const reader=response.body!.getReader();expect(new TextDecoder().decode((await reader.read()).value)).toContain('event: ready');await reader.cancel();
  identity={...identity,personRef:'person:foreign'};expect((await request()).status).toBe(403);identity={...identity,personRef:'person:owner'};
  const events=new CanvasEventRepository(sql,async()=>identity,f.seed.workflowId);await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${f.seed.workflowId},${f.root.sessionId},false,false)`;expect((await events.open(null)).sources).toEqual([]);
  await sql`UPDATE family_workflow_links SET status='revoked' WHERE workflow_id=${f.seed.workflowId}`;expect((await request()).status).toBe(403);await sql`UPDATE family_workflow_links SET status='active' WHERE workflow_id=${f.seed.workflowId}`;
  await sql`UPDATE workflows SET status='archived' WHERE id=${f.seed.workflowId}`;expect((await request()).status).toBe(403);
  for(const status of ['closed','error']) await expect(sql`UPDATE workflows SET status=${status} WHERE id=${f.seed.workflowId}`).rejects.toMatchObject({code:'22P02'});
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
