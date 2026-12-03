import {recordWorkbenchRequest} from './workbench-request-diagnostics';
import {createWorkbenchFamilyExecution} from './workbench-family-execution';
import {getControlPlane} from './control-plane';
import 'server-only';
import {canonicalIntegrationJson} from '@ai-super-canvas/core';
import {createProcessSql,DocumentImportRepository,WorkbenchRepository,SharedProjectRepository,CanvasProposalRepository,CanvasEventRepository,ProcessSourceRepository,ProcessAccessRepository,processScanAuthorizationFingerprint} from '@ai-super-canvas/db';
import {readProtectedFamilyCredential} from './family-authorization';
import {createWorkbenchFamilyClient} from './workbench-family';
import {workbenchEventDiagnostics} from './workbench-event-diagnostics';
import {makeWorkbenchEventsHandler} from './workbench-events';
import {makeWorkbenchAttachmentsHandler} from './workbench-attachments';
import {makeWorkbenchHandler} from './workbench-handlers';
import {getProcessIntegrationHandlers} from './process-integrations';
import {createWorkbenchFixtureExecution,loadWorkbenchFixtureConfig} from './workbench-fixture';
let instance:Promise<{handler:ReturnType<typeof makeWorkbenchHandler>;events:ReturnType<typeof makeWorkbenchEventsHandler>;attachments:ReturnType<typeof makeWorkbenchAttachmentsHandler>}>|undefined;
async function create(){
 const databaseUrl=process.env.DATABASE_URL;const gatewayOrigin=process.env.FAMILY_GATEWAY_ORIGIN;const credentialFile=process.env.FAMILY_CANVAS_SERVICE_CREDENTIAL_FILE;const publicOrigin=process.env.CANVAS_PUBLIC_ORIGIN;
 if(!databaseUrl||!gatewayOrigin||!credentialFile||!publicOrigin)throw new Error('UNAVAILABLE');
 const sql=createProcessSql(databaseUrl);const fixture=await loadWorkbenchFixtureConfig(process.env);
 const family=createWorkbenchFamilyClient({gatewayOrigin,privateFederationOrigin:process.env.FAMILY_AI_FEDERATION_ORIGIN,credential:()=>readProtectedFamilyCredential(credentialFile)});
 const handler=makeWorkbenchHandler({diagnostic:recordWorkbenchRequest,publicOrigin,family,shared:(_session,revalidate,cookie)=>new SharedProjectRepository(sql,async()=>{const live=await revalidate();return {familyRef:live.familyRef,personRef:live.personRef,personDisplayName:live.displayName,actorContextRef:live.contextRef};},async(personRef)=>{const before=await revalidate();const directory=await family.transferMembers(cookie);const after=await revalidate();if(before.familyRef!==after.familyRef||before.personRef!==after.personRef)throw new Error('FORBIDDEN');const person=directory.people.find(person=>person.personRef===personRef);if(!person)throw new Error('FORBIDDEN');return {familyRef:after.familyRef,...person};}),repository:(_session,revalidate)=>new WorkbenchRepository(sql,async()=>{const session=await revalidate();return {familyRef:session.familyRef,personRef:session.personRef,actorContextRef:session.contextRef};}),
 syncFingerprint:async(revalidate,workflowId,sessionId)=>{
  const scope=await new ProcessAccessRepository(sql,async()=>{const session=await revalidate();return {familyRef:session.familyRef,personRef:session.personRef,actorContextRef:session.contextRef};}).authorize({workflowId,action:'write',sourceIds:[`canvas:session:${sessionId}`]});
  return processScanAuthorizationFingerprint(scope,workflowId,`canvas:session:${sessionId}`,scope.aclVersion);
 },
 evidence:revalidate=>new ProcessSourceRepository(sql,async()=>{const session=await revalidate();return {familyRef:session.familyRef,personRef:session.personRef,actorContextRef:session.contextRef};}),
 documentImports:revalidate=>new DocumentImportRepository(sql,async()=>{const session=await revalidate();return {familyRef:session.familyRef,personRef:session.personRef,actorContextRef:session.contextRef};}),
 proposals:revalidate=>new CanvasProposalRepository(sql,async()=>{const session=await revalidate();return {familyRef:session.familyRef,personRef:session.personRef,actorContextRef:session.contextRef};}),
 process:(kind,request)=>getProcessIntegrationHandlers()[kind](request),
 ...(fixture?{testIdentity:(session)=>session.familyRef===fixture.familyRef&&session.personRef===fixture.personRef,execution:createWorkbenchFixtureExecution(databaseUrl,sql,fixture)}:{executionForRequest:(live)=>createWorkbenchFamilyExecution(getControlPlane,live)}),
 });
 const events=makeWorkbenchEventsHandler({diagnostic:workbenchEventDiagnostics.record,publicOrigin,session:cookie=>family.session(cookie),backend:(revalidate,workflowId)=>new CanvasEventRepository(sql,async()=>{const session=await revalidate();return {familyRef:session.familyRef,personRef:session.personRef,actorContextRef:session.contextRef};},workflowId)});
 const attachments=makeWorkbenchAttachmentsHandler({publicOrigin,family,authorizeWrite:(revalidate,workflowId,sessionId)=>new WorkbenchRepository(sql,async()=>{const session=await revalidate();return {familyRef:session.familyRef,personRef:session.personRef,actorContextRef:session.contextRef};}).actor(workflowId,'write',[`canvas:session:${sessionId}`]),shared:async(_session,revalidate,cookie,workflowId,transferRef)=>{const shared=new SharedProjectRepository(sql,async()=>{const live=await revalidate();return {familyRef:live.familyRef,personRef:live.personRef,personDisplayName:live.displayName,actorContextRef:live.contextRef};});const rows=await shared.listTransfers(workflowId);const row=rows.find(row=>row.snapshot.transferRef===transferRef);if(!row)throw new Error('FORBIDDEN');const snapshot=await family.readTransfer(cookie,{schemaVersion:'project-transfer/1.0',workflowId,transferRef});if(canonicalIntegrationJson(snapshot)!==canonicalIntegrationJson(row.snapshot))throw new Error('FORBIDDEN');const access=await shared.authorize(workflowId);return {snapshot,aclVersion:access.aclVersion};},open:(_session,revalidate,workflowId)=>new WorkbenchRepository(sql,async()=>{const session=await revalidate();return {familyRef:session.familyRef,personRef:session.personRef,actorContextRef:session.contextRef};}).open(workflowId)});
 return {handler,events,attachments};
}
async function bundle(){instance??=create().catch(error=>{instance=undefined;throw error;});return instance;}
export async function getWorkbenchHandler(){return (await bundle()).handler;}
export async function getWorkbenchEventsHandler(){return (await bundle()).events;}

export async function getWorkbenchAttachmentsHandler(){return (await bundle()).attachments;}
