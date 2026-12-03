import {randomUUID} from 'node:crypto';
import {afterAll,beforeEach,expect,it} from 'vitest';
import {DeterministicFakeRuntime} from '../packages/ai/src/index';
import {createPostgresControlPlaneRepository,createProcessSql} from '../packages/db/src/index';
import {SessionService} from '../packages/control-plane/src/session-service';
const repository=createPostgresControlPlaneRepository(process.env.DATABASE_URL!);
const sql=createProcessSql(process.env.DATABASE_URL!);
const runtime=new DeterministicFakeRuntime();
const service=new SessionService(repository,runtime,{start:()=> 'started'});
beforeEach(async()=>{await repository.resetTestData();});
afterAll(async()=>{await repository.close();await sql.end();});
async function setup(){const authSubject=`local:a12:${randomUUID()}`;const seed=await service.bootstrapLocalAlpha({commandId:randomUUID(),authSubject});const actor={accountId:seed.accountId,authSubject};const root=await service.createRootSession({actor,commandId:randomUUID(),workflowId:seed.workflowId,agentBindingId:seed.agentBindingId,title:'A12'});const key=randomUUID();const run=await service.startRun({actor,sessionId:root.sessionId,commandId:key,idempotencyKey:key,content:'immutable prompt'});return {actor,seed,root,run};}
it('denies a real-PG status body after Agent revocation during the final BFF authority await',async()=>{
 const {actor,run,root,seed}=await setup();const {makeWorkbenchHandler}=await import('../apps/web/src/server/workbench-handlers');let release!:()=>void;let entered!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});const reached=new Promise<void>(resolve=>{entered=resolve;});let calls=0;
 const project={id:seed.workflowId,title:'A12 final BFF',sourceWorkUri:'ai://family-ai/work/work:a12',rootSessionId:root.sessionId,trunkRevisionId:seed.trunkRevisionId,trunkVersion:1,trunkText:'',anchors:[],blocks:[{id:root.sessionId,nodeId:root.nodeId,title:'Root',bindingId:seed.agentBindingId,runtime:'configured' as const,transcriptVersion:1,anchorId:null,messages:[]}]};
 const handler=makeWorkbenchHandler({publicOrigin:'http://localhost:3000',family:{session:async()=>({familyRef:'family:a12',personRef:'person:owner',displayName:'Test owner',contextRef:'context:a12',expiresAt:new Date(Date.now()+60000).toISOString()}),entry:async()=>{throw new Error('UNAVAILABLE');}},repository:()=>({list:async()=>[],open:async()=>project,reserve:async()=>{throw new Error('UNAVAILABLE');},actor:async()=>{calls++;if(calls===2){entered();await gate;}return actor;}}),execution:{prepareTestRoot:async()=>{throw new Error();},branch:async()=>{throw new Error();},run:async()=>{throw new Error();},status:async(value,input)=>service.getRunStatus({actor:value,runId:input.runId,after:input.after})}});
 const pending=handler(new Request('http://localhost:3000/api/workbench',{method:'POST',headers:{'Content-Type':'application/json','Origin':'http://localhost:3000'},body:JSON.stringify({action:'run-status',workflowId:seed.workflowId,sessionId:root.sessionId,runId:run.runId})}));
 try{await reached;await sql`UPDATE agents SET status='disabled' WHERE id=${seed.agentId}`;release();const response=await pending;expect(response.status).toBe(403);expect(await response.json()).toEqual({error:'FORBIDDEN'});}finally{release();await pending;}
});
