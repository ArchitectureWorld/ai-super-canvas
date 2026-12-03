import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {RuntimeAdapterError,DeterministicFakeRuntime} from '@ai-super-canvas/ai';
import {SessionService,RunEventPump} from '@ai-super-canvas/control-plane';
import {createPostgresControlPlaneRepository,type createProcessSql} from '@ai-super-canvas/db';
import {processServiceOrigin} from './process-family-client';
import {readProtectedFamilyCredential} from './family-authorization';
import type {WorkbenchHandlerOptions} from './workbench-handlers';
const principal=z.object({familyRef:z.string().regex(/^family:[a-z0-9._:-]+$/),personRef:z.string().regex(/^person:[a-z0-9._:-]+$/)}).strict();
export async function loadWorkbenchFixtureConfig(env:Record<string,string|undefined>){
 const file=env.WORKBENCH_FIXTURE_PRINCIPAL_FILE;if(!file)return null;
 if(!/^\/canvas_s1_workbench_[a-f0-9]{32}$/.test(new URL(env.DATABASE_URL??'').pathname))throw new Error('UNAVAILABLE');
 for(const name of ['FAMILY_GATEWAY_ORIGIN','CANVAS_PUBLIC_ORIGIN','ME_INTEGRATION_ORIGIN']){const url=processServiceOrigin(env[name]??'');if(url.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname))throw new Error('UNAVAILABLE');}
 return principal.parse(JSON.parse(await readProtectedFamilyCredential(file)));
}
/** Explicit guarded testing adapter. Never selected by missing production configuration. */
export function createWorkbenchFixtureExecution(databaseUrl:string,sql:ReturnType<typeof createProcessSql>,identity:z.infer<typeof principal>):NonNullable<WorkbenchHandlerOptions['execution']>{
 if(!/^\/canvas_s1_workbench_[a-f0-9]{32}$/.test(new URL(databaseUrl).pathname))throw new Error('UNAVAILABLE');
 const repository=createPostgresControlPlaneRepository(databaseUrl);const holds=new Map<string,{permits:number;waiters:Set<()=>void>}>();
 const runtime=new DeterministicFakeRuntime({beforeEvent:async sessionId=>{
  for(;;){const held=holds.get(sessionId);if(!held)return;if(held.permits>0){held.permits--;return;}await new Promise<void>(resolve=>held.waiters.add(resolve));}
 }});const lifecycleGates=new Map<string,{mode:'hold'|'not-applied'|'unknown-after-effect';waiters:Set<()=>void>}>();
 async function gated<T>(stage:string,sessionId:string,operation:()=>Promise<T>):Promise<T>{const key=`${sessionId}:${stage}`;const gate=lifecycleGates.get(key);if(gate?.mode==='hold')await new Promise<void>(resolve=>gate.waiters.add(resolve));if(gate?.mode==='not-applied'){lifecycleGates.delete(key);throw new RuntimeAdapterError('runtime_unavailable','isolated no-effect fixture',true,'not-applied');}const result=await operation();if(gate?.mode==='unknown-after-effect'){lifecycleGates.delete(key);throw new RuntimeAdapterError('runtime_unavailable','isolated response-loss fixture',true,'unknown');}return result;}
 const exportSnapshot=runtime.exportSnapshot.bind(runtime);runtime.exportSnapshot=input=>gated('export',input.canvasSessionId,()=>exportSnapshot(input));const releaseSession=runtime.releaseSession.bind(runtime);runtime.releaseSession=input=>gated('release',input.canvasSessionId,()=>releaseSession(input));const restoreSnapshot=runtime.restoreSnapshot.bind(runtime);runtime.restoreSnapshot=input=>gated('restore',input.canvasSessionId,()=>restoreSnapshot(input));
 const pump=new RunEventPump(repository,runtime);const service=new SessionService(repository,runtime,pump);
 async function allowed(actor:{accountId:string;authSubject:string}){
  let subject;try{subject=principal.parse(JSON.parse(actor.authSubject));}catch{throw new Error('FORBIDDEN');}
  if(subject.familyRef!==identity.familyRef||subject.personRef!==identity.personRef)throw new Error('FORBIDDEN');
  const [account]=await sql`SELECT id FROM accounts WHERE id=${actor.accountId} AND auth_subject=${actor.authSubject}`;if(!account)throw new Error('FORBIDDEN');
 }
 return {
  async prepareTestRoot(project,actor,commandKey){
   await allowed(actor);const block=project.blocks.find(block=>block.id===project.rootSessionId);if(!block)throw new Error('FORBIDDEN');
   await sql.begin(async tx=>{
    const [binding]=await tx`SELECT b.agent_id,b.status,b.runtime_kind FROM agent_bindings b JOIN agents a ON a.id=b.agent_id JOIN sessions s ON s.agent_binding_id=b.id JOIN family_workflow_links l ON l.workflow_id=s.workflow_id WHERE s.id=${block.id} AND l.workflow_id=${project.id} AND l.family_ref=${identity.familyRef} AND l.person_ref=${identity.personRef} AND l.status='active' AND a.owner_account_id=${actor.accountId} FOR UPDATE OF b`;
    if(!binding || (binding.runtime_kind!=='fake' && binding.status!=='provisioning'))throw new Error('RUNTIME_UNCONFIGURED');
    const modelId=randomUUID();await tx`INSERT INTO model_catalog_entries(id,runtime_kind,provider_key,model_key,display_name,availability,discovery_source,observed_at) VALUES(${modelId},'fake','fake','deterministic-v1','确定性测试模型','available','isolated-product-fixture',now()) ON CONFLICT(runtime_kind,provider_key,model_key) DO NOTHING`;
    await tx`UPDATE agents SET default_model_key='deterministic-v1' WHERE id=${binding.agent_id}`;
    await tx`UPDATE accounts SET default_agent_id=${binding.agent_id} WHERE id=${actor.accountId}`;
    await tx`UPDATE agent_bindings SET runtime_kind='fake',status='ready',is_primary=true WHERE id=${block.bindingId}`;
   });
   return service.createRootSession({actor,commandId:commandKey,workflowId:project.id,agentBindingId:block.bindingId,title:'测试主会话 · 未验证真实Agent'});
  },
  async branch(project,actor,input){
   await allowed(actor);const configured=project.blocks.find(block=>block.runtime==='configured');if(!configured)throw new Error('RUNTIME_UNCONFIGURED');
   return service.createAnchoredSession({actor,command:{kind:'anchor-trunk',commandId:input.commandKey,workflowId:project.id,sourceRevisionId:input.sourceRevisionId,agentBindingId:configured.bindingId,title:input.title,anchor:{sourceKind:'trunk-revision',sourceId:input.sourceRevisionId,selector:input.selector??{kind:'text-quote',exact:input.exact,startCodePoint:input.start,endCodePoint:input.end}}}});
  },
  async fork(project,actor,input){
   await allowed(actor);return service.forkMessageSession({actor,command:{kind:'fork-message',commandId:input.commandKey,workflowId:project.id,parentSessionId:input.parentSessionId,atMessageId:input.sourceMessageId,sourceRevisionId:input.sourceRevisionId,expectedTranscriptVersion:input.expectedTranscriptVersion,expectedSourceHash:input.expectedSourceHash,title:input.title,anchor:{sourceKind:'message',sourceId:input.sourceMessageId,selector:{kind:'text-quote',exact:input.exact,startCodePoint:input.start,endCodePoint:input.end}}}});
  },
  async control(actor,input){
   await allowed(actor);await repository.loadSessionSnapshot({actor,sessionId:input.sessionId});
   let held=holds.get(input.sessionId);
   if(input.mode==='release'){holds.delete(input.sessionId);for(const wake of held?.waiters??[])wake();held?.waiters.clear();}
   else {if(!held){held={permits:0,waiters:new Set()};holds.set(input.sessionId,held);}if(input.mode==='step'){held.permits++;for(const wake of held.waiters)wake();held.waiters.clear();}}
   const current=holds.get(input.sessionId);return {mode:input.mode,permits:current?.permits??0,waiting:current?.waiters.size??0};
  },
  async lifecycleControl(actor,input){await allowed(actor);await repository.loadSessionSnapshot({actor,sessionId:input.sessionId});const key=`${input.sessionId}:${input.stage}`;const previous=lifecycleGates.get(key);if(input.mode==='release'){lifecycleGates.delete(key);for(const wake of previous?.waiters??[])wake();}else{if(previous)throw new Error('CONFLICT');lifecycleGates.set(key,{mode:input.mode,waiters:new Set()});}return {stage:input.stage,mode:input.mode,waiting:lifecycleGates.get(key)?.waiters.size??0};},
  async lifecycle(actor,input){await allowed(actor);return service.lifecycle({actor,workflowId:input.workflowId,commandId:input.commandKey,operation:input.operation,...(input.sessionId?{sessionId:input.sessionId}:{})});},
  async lifecycleStatus(actor,input){await allowed(actor);return service.lifecycleStatus({actor,workflowId:input.workflowId,operationId:input.operationId});},
  async status(actor,input){await allowed(actor);const result=await service.getRunStatus({actor,runId:input.runId,after:input.after});if(result.sessionId!==input.sessionId)throw new Error('FORBIDDEN');return result;},
  async cancel(actor,input){await allowed(actor);const status=await repository.getRunStatus({actor,runId:input.runId});if(status.sessionId!==input.sessionId)throw new Error('FORBIDDEN');return service.cancelRun({actor,runId:input.runId,commandId:input.commandKey});},
  async retry(actor,input){await allowed(actor);const status=await repository.getRunStatus({actor,runId:input.previousRunId});if(status.sessionId!==input.sessionId)throw new Error('FORBIDDEN');return service.retryRun({actor,runId:input.previousRunId,commandId:input.commandKey});},
  async run(actor,input){await allowed(actor);return service.startRun({actor,sessionId:input.sessionId,commandId:input.commandKey,idempotencyKey:input.commandKey,content:input.text});},
 };
}
