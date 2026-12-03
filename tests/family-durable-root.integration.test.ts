import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
const postgres = createRequire(new URL('../packages/db/package.json',import.meta.url))('postgres');
import {afterAll,expect,it} from 'vitest';
import {FamilyAgentRuntime,type FamilyFederationTransport,type FamilyTransportInvocationResponse} from '../packages/ai/src';
import {SessionService} from '../packages/control-plane/src';
import {createPostgresControlPlaneRepository} from '../packages/db/src';

const url=process.env.DATABASE_URL;
if(!url || new URL(url).pathname !== '/canvas_real_broker_root_20261008') throw new Error('Dedicated synthetic durable-root database required');
const sql=postgres(url,{max:4});
const repositories:ReturnType<typeof createPostgresControlPlaneRepository>[]=[];
function repository(hooks?:Parameters<typeof createPostgresControlPlaneRepository>[1]){const value=createPostgresControlPlaneRepository(url!,hooks);repositories.push(value);return value;}
afterAll(async()=>{await Promise.all(repositories.map(value=>value.close()));await sql.end();});

async function root(repo:ReturnType<typeof repository>){
 const suffix=randomUUID();const identity={familyRef:`family:synthetic-${suffix}`,personRef:`person:synthetic-${suffix}`,agentRef:'agent:synthetic-personal'};
 const actor=await repo.resolveFamilyAccount({familyPersonRef:identity.personRef,familyRef:identity.familyRef,personDisplayName:'Synthetic personal member',familyDisplayName:'Synthetic family',familyRole:'adult',contextVersion:1,familyStatus:'active'});
 const created=await repo.prepareFamilyRootSession({actor,commandId:randomUUID(),selectedAgentRef:identity.agentRef,title:'Synthetic real-contract root',
  scope:{serviceRef:'service:canvas',familyRef:identity.familyRef,personRef:identity.personRef,assignmentVersion:1,contextVersion:1},
  agents:[{agentRef:identity.agentRef,displayName:'Synthetic personal assistant',status:'available',capabilities:['chat','session-resume'],system:false,observedAt:new Date().toISOString()}]});
 return {actor,created,identity,input:{actor,commandId:randomUUID(),idempotencyKey:`synthetic-${randomUUID()}`,sessionId:created.sessionId,content:'Synthetic ordinary chat',family:{product:'canvas' as const,actorContextRef:`actor-context:synthetic-${suffix}`,familyRef:identity.familyRef,personRef:identity.personRef}}};
}
function transport(){
 let posts=0;let reads=0;let output:FamilyTransportInvocationResponse|undefined;let allowed=true;
 const value:FamilyFederationTransport={
  async invoke({context,dispatch}){posts++;output={protocolVersion:1,scope:{serviceRef:dispatch.serviceRef,product:'canvas',actorContextRef:context.actorContextRef,familyRef:dispatch.familyRef,personRef:dispatch.personRef,agentRef:dispatch.agentRef,localSessionRef:dispatch.localSessionRef},correlationRef:dispatch.correlationRef,result:{protocolVersion:1,invocationRef:dispatch.invocationRef,correlationRef:dispatch.correlationRef,status:'succeeded',output:'Synthetic complete durable answer',completedAt:new Date().toISOString(),externalSessionRef:`external-session:${randomUUID()}`}};return {kind:'live',response:output};},
  async recover({context,dispatch}){if(!allowed)throw new Error('Synthetic revoked authorization');if(!output)return {status:'not_found'};return {protocolVersion:1,scope:{...output.scope,actorContextRef:context.actorContextRef},invocationRef:dispatch.invocationRef,correlationRef:dispatch.correlationRef,status:'succeeded',completedAt:output.result.completedAt,externalSessionRef:output.result.externalSessionRef,outputAvailable:true};},
  async readResult({context}){reads++;if(!allowed||!output)throw new Error('Synthetic unavailable result');return {...output,scope:{...output.scope,actorContextRef:context.actorContextRef}};}
 };
 return {value,posts:()=>posts,reads:()=>reads,revoke:()=>{allowed=false;},output:()=>output};
}
function service(repo:ReturnType<typeof repository>,wire:FamilyFederationTransport){return new SessionService(repo,new FamilyAgentRuntime(wire),{start:()=> 'started'},wire);}

it('persists a personal root answer after finalize rollback and process recreation using only GET recovery',async()=>{
 let fail=true;const first=repository({afterFamilyFinalizeWrite:async(stage)=>{if(stage==='run'&&fail){fail=false;throw new Error('Synthetic crash before Canvas commit');}}});
 const fixture=await root(first);const wire=transport();
 await expect(service(first,wire.value).startRun(fixture.input)).rejects.toThrow('Synthetic crash');
 expect(wire.posts()).toBe(1);
 const [pending]=await sql`SELECT id,status FROM runs WHERE session_id=${fixture.created.sessionId}`;
 expect(pending.status).toBe('running');
 const restarted=repository();
 const recovered=await service(restarted,wire.value).retryFamilyRunAfterNoRecord({actor:fixture.actor,runId:pending.id,confirmSameRequest:true,family:{...fixture.input.family,actorContextRef:`actor-context:refreshed-${randomUUID()}`}});
 expect(recovered.status).toBe('succeeded');expect(wire.posts()).toBe(1);expect(wire.reads()).toBe(1);
 const snapshot=await restarted.loadSessionSnapshot({actor:fixture.actor,sessionId:fixture.created.sessionId});
 expect(snapshot.messages.filter(message=>message.role==='assistant')).toHaveLength(1);
 expect(JSON.stringify(snapshot.messages)).toContain('Synthetic complete durable answer');
 expect(snapshot.runtimeRef?.externalSessionRef).toBe(wire.output()?.result.externalSessionRef);
 expect((await service(restarted,wire.value).startRun(fixture.input)).status).toBe('succeeded');
 expect(wire.posts()).toBe(1);
 const again=await restarted.loadSessionSnapshot({actor:fixture.actor,sessionId:fixture.created.sessionId});expect(again.messages).toEqual(snapshot.messages);
 const completion={invocationRef:wire.output()!.result.invocationRef,correlationRef:wire.output()!.correlationRef,product:'canvas' as const,
  familyRef:fixture.identity.familyRef,personRef:fixture.identity.personRef,agentRef:fixture.identity.agentRef,localSessionRef:wire.output()!.scope.localSessionRef,
  status:'succeeded' as const,output:'Conflicting answer',completedAt:wire.output()!.result.completedAt,externalSessionRef:wire.output()!.result.externalSessionRef};
 await expect(restarted.finalizeFamilyRun({actor:fixture.actor,runId:pending.id,completion})).rejects.toThrow('content conflict');
},30000);

it('gives exactly one acquired permit across repository instances and leaves legacy commands unqueried',async()=>{
 const first=repository();const fixture=await root(first);const prepared=await first.prepareRun(fixture.input);const second=repository();const at=new Date().toISOString();
 const permits=await Promise.all([first.beginFamilyDispatch({actor:fixture.actor,runId:prepared.runId,requestedAt:at}),second.beginFamilyDispatch({actor:fixture.actor,runId:prepared.runId,requestedAt:new Date(Date.parse(at)+1).toISOString()})]);
 expect(permits.map(value=>value.dispatchPermit).sort()).toEqual(['acquired','observe']);
 expect(permits[0].invocationRef).toBe(permits[1].invocationRef);
 const wire=transport();wire.revoke();
 await expect(service(second,wire.value).retryFamilyRunAfterNoRecord({actor:fixture.actor,runId:prepared.runId,confirmSameRequest:true,family:fixture.input.family})).rejects.toThrow();
 expect(wire.posts()).toBe(0);
 const [unchanged]=await sql`SELECT state,result_sha256 FROM family_runtime_invocations WHERE run_id=${prepared.runId}`;
 expect(unchanged).toEqual({state:'dispatching',result_sha256:null});
},30000);

it('dispatches one POST for two concurrent root commands and saves one assistant answer',async()=>{
 const first=repository();const fixture=await root(first);const second=repository();const wire=transport();
 const results=await Promise.allSettled([service(first,wire.value).startRun(fixture.input),service(second,wire.value).startRun(fixture.input)]);
 expect(results.some(value=>value.status==='fulfilled')).toBe(true);
 expect(wire.posts()).toBe(1);
 const snapshot=await second.loadSessionSnapshot({actor:fixture.actor,sessionId:fixture.created.sessionId});
 expect(snapshot.messages.filter(message=>message.role==='assistant')).toHaveLength(1);
},30000);

it('preserves five synthetic legacy dispatching rows when applying the new migration',async()=>{
 const repo=repository();const ids:string[]=[];
 for(let index=0;index<5;index++){
  const fixture=await root(repo);const prepared=await repo.prepareRun(fixture.input);
  await repo.beginFamilyDispatch({actor:fixture.actor,runId:prepared.runId,requestedAt:new Date().toISOString()});ids.push(prepared.runId);
 }
 const schema=`legacy_clone_${randomUUID().replaceAll('-','')}`;
 const {readFile}=await import('node:fs/promises');
 const migration=await readFile(new URL('../packages/db/migrations/0015_family_durable_results.sql',import.meta.url),'utf8');
 await sql.begin(async(tx:any)=>{
  await tx.unsafe(`CREATE SCHEMA ${schema}`);
  await tx.unsafe(`CREATE TABLE ${schema}.family_runtime_invocations (LIKE public.family_runtime_invocations INCLUDING ALL)`);
  await tx.unsafe(`ALTER TABLE ${schema}.family_runtime_invocations DROP COLUMN result_protocol_version CASCADE, DROP COLUMN result_sha256 CASCADE`);
  const columns=await tx`SELECT column_name FROM information_schema.columns WHERE table_schema=${schema} AND table_name='family_runtime_invocations' ORDER BY ordinal_position`;
  const names=columns.map((value:{column_name:string})=>`"${value.column_name}"`).join(',');
  await tx.unsafe(`INSERT INTO ${schema}.family_runtime_invocations (${names}) SELECT ${names} FROM public.family_runtime_invocations WHERE run_id=ANY($1::uuid[])`,[ids]);
  const before=await tx.unsafe(`SELECT row_to_json(t) AS value FROM ${schema}.family_runtime_invocations t ORDER BY run_id`);
  await tx.unsafe(`SET LOCAL search_path TO ${schema}, public`);
  await tx.unsafe(migration);
  const after=await tx.unsafe(`SELECT to_jsonb(t)-'result_protocol_version'-'result_sha256' AS value FROM ${schema}.family_runtime_invocations t ORDER BY run_id`);
  expect(after).toEqual(before);
  const legacy=await tx.unsafe(`SELECT result_protocol_version,result_sha256,state FROM ${schema}.family_runtime_invocations`);
  expect(legacy).toHaveLength(5);
  expect(legacy.every((value:{result_protocol_version:number;result_sha256:string|null;state:string})=>value.result_protocol_version===0&&value.result_sha256===null&&value.state==='dispatching')).toBe(true);
  await tx.unsafe(`SET LOCAL search_path TO public`);
  await tx.unsafe(`DROP SCHEMA ${schema} CASCADE`);
 });
},30000);

it('projects a formal Family project into Workbench, publishes a document, creates an independent lazy content branch and retains exact evidence',async()=>{
 const repo=repository();const fixture=await root(repo);const [space]=await sql`SELECT s.workflow_id,w.workspace_id,s.agent_binding_id FROM sessions s JOIN workflows w ON w.id=s.workflow_id WHERE s.id=${fixture.created.sessionId}`;
 const workId=`work:synthetic-${randomUUID()}`;
 const prepared=await repo.prepareFamilyWorkflow({actor:fixture.actor,workspaceId:space.workspace_id,agentBindingId:space.agent_binding_id,principalUri:`ai://family-ai/person/${fixture.identity.personRef}`,sourceWork:{schemaVersion:'resource-ref/1.0',system:'family-ai',kind:'work',id:workId,uri:`ai://family-ai/work/${workId}`},title:'Synthetic DOCX formal project',goal:'Preserve complete workflow',summary:'',messageRefs:[],assets:[],sourceSequence:0,idempotencyKey:randomUUID()});
 const project=await repo.createFamilyWorkflowRootSession({actor:fixture.actor,integrationId:prepared.integrationId});
 const {WorkbenchRepository}=await import('../packages/db/src/repositories/workbench-repository');
 const {CanvasProposalRepository}=await import('../packages/db/src/repositories/canvas-proposal-repository');
 const {renderStructuredDocument}=await import('../packages/core/src');
 const identity={...fixture.identity,actorContextRef:fixture.input.family.actorContextRef};
 const bench=new WorkbenchRepository(sql,async()=>identity);expect(await bench.actor(project.workflowId,'write')).toEqual(fixture.actor);
 expect((await bench.overview()).projects.map(row=>row.workflowId)).toContain(project.workflowId);
 expect((await bench.open(project.workflowId)).rootSessionId).toBe(project.rootSessionId);
 const wire=transport();await service(repo,wire.value).startRun({...fixture.input,commandId:randomUUID(),idempotencyKey:randomUUID(),sessionId:project.rootSessionId!});
 const [message]=await sql`SELECT id FROM messages WHERE session_id=${project.rootSessionId} AND role='assistant'`;
 const opened=await bench.open(project.workflowId);
 const document={namespace:'canvas.structured-document' as const,schema_version:1 as const,documentId:randomUUID(),documentRevision:1,previousArtifactId:null,blocks:[{id:'heading',type:'text' as const,page:null,raw:'<w:p>Heading</w:p>',text:'Heading',references:[]},{id:'paragraph',type:'text' as const,page:null,raw:'<w:p>Paragraph</w:p>',text:'Paragraph',references:[]},{id:'table',type:'table' as const,page:null,raw:'<w:tbl/>',headers:['列 1'],rows:[['Complete first row'],['Complete second row']],units:[null],references:[]}]};
 const proposals=new CanvasProposalRepository(sql,async()=>identity);const proposal=await proposals.create({workflowId:project.workflowId,sourceMessageId:message.id,baseRevisionId:opened.trunkRevisionId,title:'Synthetic DOCX',text:renderStructuredDocument(document),structuredDocument:document,commandKey:randomUUID()});
 await expect(proposals.accept({workflowId:project.workflowId,proposalId:proposal.id,expectedVersion:1,reviewId:randomUUID(),commandKey:randomUUID()})).rejects.toThrow();
 const comparison=await proposals.compare({workflowId:project.workflowId,proposalId:proposal.id,expectedVersion:1,notes:'Reviewed full table'});
 const accepted=await proposals.accept({workflowId:project.workflowId,proposalId:proposal.id,expectedVersion:1,reviewId:comparison.reviewId!,commandKey:randomUUID()});
 const evidenceRequest={workflowId:project.workflowId,proposalId:proposal.id,artifactId:proposal.artifactId,artifactHash:proposal.artifactHash!,blockId:'table'};const evidence=await proposals.evidence(evidenceRequest);
 const branch=await service(repo,wire.value).createAnchoredSession({actor:fixture.actor,command:{kind:'anchor-trunk',commandId:randomUUID(),workflowId:project.workflowId,sourceRevisionId:accepted.trunkRevisionId,agentBindingId:space.agent_binding_id,title:'Independent content branch',anchor:{sourceKind:'trunk-revision',sourceId:accepted.trunkRevisionId,selector:{kind:'text-quote',exact:'Paragraph'}}}});
 expect(branch.status).toBe('active');expect(wire.posts()).toBe(1);
 const [binding]=await sql`SELECT external_session_ref,state FROM family_runtime_sessions WHERE session_id=${branch.sessionId}`;expect(binding).toMatchObject({external_session_ref:null,state:'unbound'});
 await expect(repo.claimRunCancellation({actor:fixture.actor,runId:(await sql`SELECT id FROM runs WHERE session_id=${project.rootSessionId}`)[0].id,commandId:randomUUID()})).rejects.toThrow('runtime_capability_unsupported');
 await sql`UPDATE messages SET content=${sql.json({text:'Changed current message'})} WHERE id=${message.id}`;
 expect(await proposals.evidence(evidenceRequest)).toEqual(evidence);
 expect((await bench.open(project.workflowId)).blocks.map(block=>block.id)).toContain(branch.sessionId);
 await repo.revokeFamilyWorkflow({actor:fixture.actor,principalUri:`ai://family-ai/person/${fixture.identity.personRef}`,workflowId:project.workflowId});
 await expect(bench.open(project.workflowId)).rejects.toThrow('FORBIDDEN');
});
