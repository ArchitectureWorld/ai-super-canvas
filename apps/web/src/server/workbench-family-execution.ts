import {createProjectAssistantOperations} from './workbench-project-assistants';
import 'server-only';
import {AuthorizationError} from '@ai-super-canvas/db';
import {resolveFamilyActorContext,type ControlPlaneContext} from './control-plane';
import type {WorkbenchSession} from './workbench-family';
import type {WorkbenchHandlerOptions} from './workbench-handlers';
/** Every operation uses a fresh Family-issued context belonging to this browser request. */
export function createWorkbenchFamilyExecution(load:()=>Promise<ControlPlaneContext>,live:()=>Promise<WorkbenchSession>):NonNullable<WorkbenchHandlerOptions['execution']>{
 async function authority(actor:{accountId:string;authSubject:string}){
  const session=await live();if(!session.authority)throw new AuthorizationError();
  const control=await load();const current=await resolveFamilyActorContext(control.repository,session.authority);
  if(current.accountId!==actor.accountId||current.authSubject!==actor.authSubject)throw new AuthorizationError();
  return {control,family:{product:'canvas' as const,actorContextRef:session.authority.contextRef,familyRef:session.authority.familyRef,personRef:session.authority.personRef}};
 }
 async function ownRun(control:ControlPlaneContext,actor:{accountId:string;authSubject:string},runId:string,sessionId:string){const status=await control.repository.getRunStatus({actor,runId});if(status.sessionId!==sessionId)throw new AuthorizationError();}
 const assistants=createProjectAssistantOperations(load,live);
 return {
  async lifecycleCapability(actor,input){const {control,family}=await authority(actor);return control.service.familyLifecycleCapability({actor,family,workflowId:input.workflowId,...(input.sessionId?{sessionId:input.sessionId}:{})});},
  assistants:assistants.list,
  createAgentSession:assistants.create,
  async prepareTestRoot(){throw new Error('FORBIDDEN');},
  async branch(project,actor,input){const {control}=await authority(actor);const binding=project.blocks.find(block=>block.id===project.rootSessionId&&block.runtime==='configured')?.bindingId;if(!binding)throw new Error('RUNTIME_UNCONFIGURED');return control.service.createAnchoredSession({actor,command:{kind:'anchor-trunk',commandId:input.commandKey,workflowId:project.id,sourceRevisionId:input.sourceRevisionId,agentBindingId:binding,title:input.title,anchor:{sourceKind:'trunk-revision',sourceId:input.sourceRevisionId,selector:input.selector??{kind:'text-quote',exact:input.exact,startCodePoint:input.start,endCodePoint:input.end}}}});},
  async fork(){throw new Error('runtime_capability_unsupported');},
  async cancel(actor,input){const {control,family}=await authority(actor);await ownRun(control,actor,input.runId,input.sessionId);return control.service.cancelFamilyRun({actor,family,runId:input.runId,commandId:input.commandKey});},
  async lifecycle(actor,input){const {control,family}=await authority(actor);return control.service.lifecycleFamily({actor,family,workflowId:input.workflowId,commandId:input.commandKey,operation:input.operation,...(input.sessionId?{sessionId:input.sessionId}:{})});},
  async lifecycleStatus(actor,input){const {control,family}=await authority(actor);return control.service.lifecycleFamilyStatus({actor,family,workflowId:input.workflowId,operationId:input.operationId});},
  async status(actor,input){const {control,family}=await authority(actor);await ownRun(control,actor,input.runId,input.sessionId);return control.service.getFamilyRunStatus({actor,family,runId:input.runId,after:input.after});},
  async retry(actor,input){const {control,family}=await authority(actor);await ownRun(control,actor,input.previousRunId,input.sessionId);return control.service.retryFamilyRunAfterNoRecord({actor,runId:input.previousRunId,confirmSameRequest:true,family});},
  async run(actor,input){const {control,family}=await authority(actor);return control.service.startRun({actor,sessionId:input.sessionId,commandId:input.commandKey,idempotencyKey:input.commandKey,content:input.text,family});},
 };
}
