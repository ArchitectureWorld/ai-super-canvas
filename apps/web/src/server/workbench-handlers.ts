import {deviceSessionReply} from './workbench-device-session';
import {resolveProjectRunAttachments} from './project-run-attachments';
import {attachmentFamilyPath} from './workbench-attachment-policy';
import {validatedPairingCookies} from './workbench-pairing-cookies';
import {inspectWorkbenchCookieNames,WorkbenchAuthError,type WorkbenchCookieNames} from './workbench-auth-diagnostics';
import type {WorkbenchRequestDiagnostic} from './workbench-request-diagnostics';
import {projectContent,searchContent,exportContent} from './project-content';
import {summarizeProject,projectSummarySchema} from '../lib/project-summary';
import {documentSourceImportRequestSchema,documentSourceEvidenceRequestSchema,documentSourceSnapshotSchema,RichDocumentSelectorSchema} from '@ai-super-canvas/core';
import type {DocumentImportRepository} from '@ai-super-canvas/db';
import {structuredDocumentSchema,strictDocumentEvidenceRequestSchema,strictDocumentEvidenceSchema} from '@ai-super-canvas/core';
import {processEvidenceInputSchema,AuthorizationError,ActiveRunConflictError,RunIdempotencyConflictError,RunStateConflictError,CommandPayloadConflictError} from '@ai-super-canvas/db';
import {transferSelectedProjectContent} from './workbench-shared';
import {createHash,randomUUID,randomBytes} from 'node:crypto';
import {assertWhoEvidenceSupport} from './who-evidence';
import {whoReadCommandSchema,scopedWhoGraphSliceSchema} from '@ai-super-canvas/core';
import {z} from 'zod';
import {createExecutionLinkRequestSchema,attachmentPublicMetadataSchema,attachmentRefSchema,MAX_ATTACHMENTS_PER_MESSAGE,canonicalIntegrationJson,chatWorkConversionSchema,personalChatResponseSchema,personalChatListResponseSchema,createWorkFromPersonalChatResponseSchema,reviewCommandSchema,type ReviewCommand,projectOverviewRequestSchema,projectOverviewResponseSchema} from '@ai-super-canvas/core';
import type {WorkbenchRepository,WorkbenchProject,CanvasProposalRepository,ProcessSourceRepository,SharedProjectRepository} from '@ai-super-canvas/db';
import {assertWorkbenchWriteOrigin,type WorkbenchSession,type createWorkbenchFamilyClient} from './workbench-family';
import {processSyncReceiptSchema,validateScanReceipt,snapshotScanManifest} from './process-scan-validation';
import {canvasProcessSnapshotSchema,processImportReceiptSchema,codeImportRequestSchema,codeSourceListRequestSchema,codeEvidenceRequestSchema} from '@ai-super-canvas/core';
import {strictProcessJson} from './process-integration-handlers';
const id=z.uuid();const title=z.string().trim().min(1).max(120);const commandKey=id;
const schema=z.discriminatedUnion('action',[
 projectOverviewRequestSchema,
 documentSourceImportRequestSchema.extend({action:z.literal('document-import')}),
 documentSourceEvidenceRequestSchema.extend({action:z.literal('document-evidence')}),
 codeSourceListRequestSchema.omit({protocolVersion:true}).extend({action:z.literal('code-sources')}),
 codeImportRequestSchema.omit({protocolVersion:true}).extend({action:z.literal('code-import'),commandKey}),
 codeEvidenceRequestSchema.omit({protocolVersion:true}).extend({action:z.literal('code-evidence')}),
 processEvidenceInputSchema.extend({action:z.literal('evidence')}),
 processEvidenceInputSchema.extend({action:z.literal('who-evidence'),graphNamespace:z.literal('me_who'),selection:z.object({kind:z.enum(['node','edge','candidate']),id:z.string().min(1).max(512)}).strict()}),
 z.object({action:z.literal('who-graph'),workflowId:id}).strict(),
 z.object({action:z.literal('session-restore')}).strict(),
 z.object({action:z.literal('device-logout')}).strict(),
 z.object({action:z.literal('pair'),code:z.string().regex(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/),deviceName:z.string().trim().min(1).max(80)}).strict(),
 z.object({action:z.literal('session')}).strict(),z.object({action:z.literal('projects')}).strict(),
 z.object({action:z.literal('open'),workflowId:id}).strict(),
 z.object({action:z.literal('project-summary'),workflowId:id,includePublishedDocuments:z.boolean().optional()}).strict(),
 z.object({action:z.literal('project-document-version'),workflowId:id,proposalId:id,artifactId:id,artifactHash:z.string().regex(/^[a-f0-9]{64}$/),documentId:id,documentRevision:z.number().int().positive(),artifactRevision:z.number().int().positive()}).strict(),
 z.object({action:z.literal('project-search'),workflowId:id,query:z.string().trim().min(1).max(200)}).strict(),
 z.object({action:z.literal('project-search-hit'),workflowId:id,query:z.string().trim().min(1).max(200),snapshotHash:z.string().regex(/^sha256:[a-f0-9]{64}$/),hitId:z.string().regex(/^sha256:[a-f0-9]{64}$/)}).strict(),
 z.object({action:z.literal('project-export'),workflowId:id,query:z.string().trim().min(1).max(200),snapshotHash:z.string().regex(/^sha256:[a-f0-9]{64}$/)}).strict(),
 z.object({action:z.literal('create'),commandKey,title,goal:z.string().trim().min(1).max(2000),expectedScope:projectOverviewResponseSchema.shape.scope.optional()}).strict(),
 z.object({action:z.literal('convert'),commandKey,title,goal:z.string().trim().min(1).max(2000),messageRefs:z.array(z.string().regex(/^message:[a-z0-9._:-]+$/)).min(1).max(100).refine(v=>new Set(v).size===v.length),chatRef:z.string().regex(/^chat:[a-z0-9._:-]+$/).optional(),homeAgentRef:z.string().regex(/^agent:[a-z0-9._:-]+$/).optional()}).strict(),
 z.object({action:z.literal('transfer-selected'),homeAgentRef:z.string().regex(/^agent:[a-z0-9._:-]+$/).optional(),workflowId:id,commandKey,messageRefs:z.array(z.string().regex(/^message:[a-z0-9._:-]+$/)).min(1).max(100).refine(v=>new Set(v).size===v.length),chatRef:z.string().regex(/^chat:[a-z0-9._:-]+$/).optional()}).strict(),
 z.object({action:z.literal('shared-content'),workflowId:id}).strict(),
 z.object({action:z.literal('project-transfer-targets')}).strict(),
 z.object({action:z.literal('project-members'),workflowId:id}).strict(),
 z.object({action:z.literal('project-member-directory'),workflowId:id}).strict(),
 z.object({action:z.literal('project-member-grant'),workflowId:id,personRef:z.string().regex(/^person:[a-z0-9._:-]+$/),role:z.enum(['viewer','editor'])}).strict(),
 z.object({action:z.literal('project-member-revoke'),workflowId:id,personRef:z.string().regex(/^person:[a-z0-9._:-]+$/)}).strict(),
 z.object({action:z.literal('chat'),homeAgentRef:z.string().regex(/^agent:[a-z0-9._:-]+$/).optional()}).strict(),
 z.object({action:z.literal('personal-chat-list'),beforeChatRef:z.string().regex(/^chat:[a-z0-9._:-]+$/).optional()}).strict(),
 z.object({action:z.literal('personal-chat-create'),commandKey,assistantChoice:z.literal(true).optional(),expectedAgentRef:z.string().regex(/^agent:[a-z0-9._:-]+$/)}).strict(),
 z.object({action:z.literal('personal-chat-open'),chatRef:z.string().regex(/^chat:[a-z0-9._:-]+$/)}).strict(),
 z.object({action:z.literal('send-chat'),threadRef:z.string().regex(/^thread:[a-z0-9._:-]+$/),commandKey,occurredAt:z.iso.datetime(),text:z.string().trim().max(12000),attachmentRefs:z.array(attachmentRefSchema).max(MAX_ATTACHMENTS_PER_MESSAGE).refine(v=>new Set(v).size===v.length).default([]),chatRef:z.string().regex(/^chat:[a-z0-9._:-]+$/).optional(),homeAgentRef:z.string().regex(/^agent:[a-z0-9._:-]+$/).optional()}).strict().refine(v=>!!v.text||v.attachmentRefs.length>0),
 z.object({action:z.literal('project-assistants'),workflowId:id}).strict(),
 z.object({action:z.literal('create-agent-session'),workflowId:id,commandKey,agentRef:z.string().regex(/^agent:[a-z0-9._:-]+$/)}).strict(),
 z.object({action:z.literal('branch'),workflowId:id,commandKey,sourceRevisionId:id,start:z.number().int().nonnegative(),end:z.number().int().positive(),exact:z.string().min(1).max(12000),title,selector:RichDocumentSelectorSchema.optional()}).strict().refine(value=>!value.selector||value.selector.exact===value.exact),
 z.object({action:z.literal('revise-trunk'),workflowId:id,commandKey,expectedBaseRevisionId:id,text:z.string().max(12000)}).strict(),
 z.object({action:z.literal('fork-message'),workflowId:id,parentSessionId:id,sourceMessageId:id,sourceRevisionId:id,expectedTranscriptVersion:z.number().int().nonnegative(),expectedSourceHash:z.string().regex(/^sha256:[a-f0-9]{64}$/),start:z.number().int().nonnegative(),end:z.number().int().positive(),exact:z.string().min(1).max(12000),title,commandKey}).strict(),
 z.object({action:z.literal('prepare-test-session'),workflowId:id,commandKey}).strict(),
 z.object({action:z.literal('lifecycle'),workflowId:id,commandKey,operation:z.enum(['sleep','wake']),sessionId:id.optional()}).strict(),
 z.object({action:z.literal('lifecycle-capability'),workflowId:id,sessionId:id.optional()}).strict(),
 z.object({action:z.literal('lifecycle-status'),workflowId:id,operationId:id}).strict(),
 z.object({action:z.literal('run-status'),workflowId:id,sessionId:id,runId:id,after:z.number().int().nonnegative().optional()}).strict(),
 z.object({action:z.literal('cancel-run'),workflowId:id,sessionId:id,runId:id,commandKey}).strict(),
 z.object({action:z.literal('retry-run'),workflowId:id,sessionId:id,previousRunId:id,commandKey}).strict(),
 z.object({action:z.literal('test-lifecycle-control'),workflowId:id,sessionId:id,stage:z.enum(['export','release','restore']),mode:z.enum(['hold','release','not-applied','unknown-after-effect'])}).strict(),
 z.object({action:z.literal('test-run-control'),workflowId:id,sessionId:id,mode:z.enum(['hold','release','step'])}).strict(),
 z.object({action:z.literal('run'),workflowId:id,sessionId:id,commandKey,text:z.string().trim().max(12000),attachments:z.array(attachmentPublicMetadataSchema).max(MAX_ATTACHMENTS_PER_MESSAGE).refine(v=>new Set(v.map(a=>a.attachmentRef)).size===v.length).optional()}).strict().refine(v=>!!v.text||!!v.attachments?.length),
 z.object({action:z.literal('sync'),workflowId:id,sessionId:id,commandKey,expectedTranscriptVersion:z.number().int().positive()}).strict(),
 strictDocumentEvidenceRequestSchema.extend({action:z.literal('proposal-evidence')}),
 z.object({action:z.literal('proposal-list'),workflowId:id}).strict(),
 z.object({action:z.literal('proposal-create'),workflowId:id,sourceMessageId:id,baseRevisionId:id,title,text:z.string().min(1).max(12000),structuredDocument:structuredDocumentSchema.optional(),commandKey}).strict(),
 z.object({action:z.literal('proposal-diff'),workflowId:id,proposalId:id,expectedVersion:z.number().int().positive(),notes:z.string().max(2000)}).strict(),
 z.object({action:z.literal('proposal-accept'),workflowId:id,proposalId:id,baseRevisionId:id,expectedVersion:z.number().int().positive(),reviewId:id,commandKey}).strict(),
 z.object({action:z.literal('proposal-rebase'),workflowId:id,proposalId:id,expectedVersion:z.number().int().positive(),commandKey}).strict(),
 z.object({action:z.literal('graph'),workflowId:id}).strict(),
 z.object({action:z.literal('review'),command:reviewCommandSchema}).strict(),
]);
export type WorkbenchAction=z.infer<typeof schema>;
export function workbenchError(error:unknown):Response {
 const code=error instanceof AuthorizationError?'FORBIDDEN':error instanceof ActiveRunConflictError||error instanceof RunIdempotencyConflictError||error instanceof RunStateConflictError||error instanceof CommandPayloadConflictError?'CONFLICT':error instanceof Error?(error.message==='IDEMPOTENCY_CONFLICT'?'CONFLICT':error.message):'UNAVAILABLE';const safe=['ATTACHMENT_UNSUPPORTED','FORBIDDEN','CONTENT_TOO_LARGE','CONFLICT','INVALID_REQUEST','OUTCOME_UNKNOWN','RUNTIME_UNCONFIGURED','UNAVAILABLE','STALE_BASE','DIFF_REQUIRED','SOURCE_NOT_READY','PRECONDITION_REQUIRED','runtime_capability_unsupported','checkpoint_context_unsupported','history_diverged','lifecycle_conflict'].includes(code)?code:'UNAVAILABLE';
 return Response.json({error:safe},{status:safe==='CONTENT_TOO_LARGE'?413:safe==='PRECONDITION_REQUIRED'?428:safe==='FORBIDDEN'?403:['INVALID_REQUEST','ATTACHMENT_UNSUPPORTED'].includes(safe)?400:['CONFLICT','OUTCOME_UNKNOWN','STALE_BASE','DIFF_REQUIRED','SOURCE_NOT_READY','history_diverged','lifecycle_conflict'].includes(safe)?409:503,headers:{'Cache-Control':'no-store'}});
}
async function body(request:Request){
 if(request.method!=='POST'||request.headers.get('content-type')?.split(';',1)[0]?.trim()!=='application/json'||Number(request.headers.get('content-length'))>65536)throw new Error('INVALID_REQUEST');
 const reader=request.body?.getReader();if(!reader)throw new Error('INVALID_REQUEST');let bytes=0;const decoder=new TextDecoder('utf8',{fatal:true});let text='';
 try{while(true){const part=await reader.read();if(part.done)break;bytes+=part.value.byteLength;if(bytes>65536){await reader.cancel();throw new Error();}text+=decoder.decode(part.value,{stream:true});}text+=decoder.decode();const value=strictProcessJson(text);if(value&&typeof value==='object'&&'action' in value&&value.action==='proposal-create'&&(!('structuredDocument' in value)||value.structuredDocument===undefined)&&'text' in value&&typeof value.text==='string')value.text=value.text.trim();return schema.parse(value);}catch{throw new Error('INVALID_REQUEST');}finally{reader.releaseLock();}
}
export interface WorkbenchHandlerOptions {
 diagnostic?:(record:WorkbenchRequestDiagnostic)=>void;
 publicOrigin:string;family:Pick<ReturnType<typeof createWorkbenchFamilyClient>,'session'|'entry'> & Partial<Pick<ReturnType<typeof createWorkbenchFamilyClient>,'deviceSession'|'attachment'|'prepareTransfer'|'finalizeTransfer'|'readTransfer'|'transferMembers'>>;
 shared?:(session:WorkbenchSession,revalidate:()=>Promise<WorkbenchSession>,cookie:string)=>SharedProjectRepository;
 repository:(session:WorkbenchSession,revalidate:()=>Promise<WorkbenchSession>)=>Pick<WorkbenchRepository,'list'|'open'|'reserve'> & Partial<Pick<WorkbenchRepository,'actor'|'storeWork'|'uncertain'|'complete'|'reviseTrunk'|'overview'|'guardContentRead'>>;
 process?:(kind:'snapshot'|'dispatch'|'scanSnapshot'|'scanDispatch'|'graph'|'whoGraph'|'whoIntent'|'intent'|'review'|'codeSources'|'codeImport'|'codeEvidence'|'documentImport'|'documentEvidence',request:Request)=>Promise<Response>;
 executionForRequest?:(live:()=>Promise<WorkbenchSession>)=>NonNullable<WorkbenchHandlerOptions['execution']>;
 execution?:{lifecycleCapability?(actor:{accountId:string;authSubject:string},input:{workflowId:string;sessionId?:string}):Promise<{supported:boolean;format:'direct-text-v1'|'hermes-state-v1'|'mixed'|null;reason?:string|null}>;assistants?(project:WorkbenchProject,actor:{accountId:string;authSubject:string}):Promise<unknown>;createAgentSession?(project:WorkbenchProject,actor:{accountId:string;authSubject:string},input:Extract<WorkbenchAction,{action:'create-agent-session'}>):Promise<unknown>;lifecycleControl?(actor:{accountId:string;authSubject:string},input:Extract<WorkbenchAction,{action:'test-lifecycle-control'}>):Promise<unknown>;lifecycle?(actor:{accountId:string;authSubject:string},input:Extract<WorkbenchAction,{action:'lifecycle'}>):Promise<unknown>;lifecycleStatus?(actor:{accountId:string;authSubject:string},input:Extract<WorkbenchAction,{action:'lifecycle-status'}>):Promise<unknown>;status?(actor:{accountId:string;authSubject:string},input:Extract<WorkbenchAction,{action:'run-status'}>):Promise<unknown>;cancel?(actor:{accountId:string;authSubject:string},input:Extract<WorkbenchAction,{action:'cancel-run'}>):Promise<unknown>;retry?(actor:{accountId:string;authSubject:string},input:Extract<WorkbenchAction,{action:'retry-run'}>):Promise<unknown>;control?(actor:{accountId:string;authSubject:string},input:Extract<WorkbenchAction,{action:'test-run-control'}>):Promise<unknown>;fork?(project:WorkbenchProject,actor:{accountId:string;authSubject:string},input:Extract<WorkbenchAction,{action:'fork-message'}>):Promise<unknown>;prepareTestRoot(project:WorkbenchProject,actor:{accountId:string;authSubject:string},commandKey:string):Promise<unknown>;branch(project:WorkbenchProject,actor:{accountId:string;authSubject:string},input:Extract<WorkbenchAction,{action:'branch'}>):Promise<unknown>;run(actor:{accountId:string;authSubject:string},input:Extract<WorkbenchAction,{action:'run'}>):Promise<unknown>};
 syncFingerprint?:(revalidate:()=>Promise<WorkbenchSession>,workflowId:string,sessionId:string)=>Promise<string>;
 evidence?:(revalidate:()=>Promise<WorkbenchSession>)=>Pick<ProcessSourceRepository,'evidence'>;
 documentImports?:(revalidate:()=>Promise<WorkbenchSession>)=>Pick<DocumentImportRepository,'lookup'>;
 proposals?:(revalidate:()=>Promise<WorkbenchSession>)=>Pick<CanvasProposalRepository,'list'|'create'|'compare'|'accept'|'rebase'> & Partial<Pick<CanvasProposalRepository,'evidence'|'publishedDocuments'|'exportDocumentSource'>>;
 testIdentity?:(session:WorkbenchSession)=>boolean;
}
export function makeWorkbenchHandler(options:WorkbenchHandlerOptions){return async(request:Request):Promise<Response>=>{const started=Date.now(),requestId=randomUUID();let action='invalid',phase='origin',workHash:string|undefined,cookieNames:WorkbenchCookieNames|undefined;let originAccepted=false;const finish=(response:Response,error?:unknown)=>{response.headers.set('X-Workbench-Request-Id',requestId);const kind=error instanceof Error&&/^[A-Za-z][A-Za-z0-9]{0,47}$/.test(error.name)?error.name:undefined;const dbCode=error&&typeof error==='object'&&'code'in error&&typeof error.code==='string'&&/^[A-Z0-9]{5}$/.test(error.code)?error.code:undefined;try{options.diagnostic?.({requestId,action,phase,status:response.status,elapsedMs:Date.now()-started,...(workHash?{workHash}:{}),...(kind?{errorKind:kind}:{}),...(dbCode?{databaseCode:dbCode}:{}),...(cookieNames??{}),...(error instanceof WorkbenchAuthError?{authFailure:error.diagnostic}:{})});}catch{/* Diagnostics cannot change request authority or outcome. */}return response;};try{
 assertWorkbenchWriteOrigin(request,options.publicOrigin);originAccepted=true;phase='parse';const input=await body(request);action=input.action;phase='family_session';const cookie=request.headers.get('cookie')??'';cookieNames=inspectWorkbenchCookieNames(cookie);
 if(input.action==='session-restore'||input.action==='device-logout'){
  phase='family_device';if(!options.family.deviceSession)throw Error('UNAVAILABLE');
  const operation=input.action==='session-restore'?'restore':'logout';
  return finish(await deviceSessionReply(await options.family.deviceSession(cookie,operation),operation,new URL(options.publicOrigin).protocol==='https:'));
 }
 if(input.action==='pair'){phase='family_pairing';
  const response=await options.family.entry('','POST','/api/v1/web-entry/pairing/claim',{protocolVersion:2,code:input.code,installationId:randomUUID(),deviceCredential:randomBytes(32).toString('base64url'),device:{displayName:input.deviceName,browser:'UnifiedWorkbench',operatingSystem:'Browser',appVersion:'0.1'}});
  const values=validatedPairingCookies(response,new URL(options.publicOrigin).protocol==='https:');
  const headers=new Headers({'Cache-Control':'no-store'});for(const value of values)headers.append('Set-Cookie',value);return finish(new Response(null,{status:204,headers}));
 }
 let session=await options.family.session(cookie);const initial=session;
 if(input.action==='create'&&input.expectedScope&&(input.expectedScope.familyRef!==initial.familyRef||input.expectedScope.personRef!==initial.personRef))throw new Error('FORBIDDEN');
 const output=(value:unknown)=>finish(Response.json(value,{headers:{'Cache-Control':'no-store','X-Workbench-Person-Ref':initial.personRef,'X-Content-Type-Options':'nosniff'}}));
 const live=async()=>{const next=await options.family.session(cookie);if(next.familyRef!==initial.familyRef||next.personRef!==initial.personRef)throw new Error('FORBIDDEN');session=next;return next;};
 phase=`canvas_${input.action}`;const repository=options.repository(session,live);
 const execution=options.executionForRequest?options.executionForRequest(live):options.execution;
 const entry=async(method:'GET'|'POST',path:string,value?:unknown)=>{await live();phase=`family_${method.toLowerCase()}_${path.replace(/(?:work|thread|chat):[a-z0-9._:-]+/g,':ref').split('?')[0]}`;const response=await options.family.entry(cookie,method,path,value);const result=await response.json();await live();return result;};
 const process=async(kind:'snapshot'|'dispatch'|'scanSnapshot'|'scanDispatch'|'graph'|'whoGraph'|'whoIntent'|'intent'|'review'|'codeSources'|'codeImport'|'codeEvidence'|'documentImport'|'documentEvidence',value:unknown,proof?:string)=>{
  if(!options.process)throw new Error('UNAVAILABLE');await live();const headers=new Headers({'content-type':'application/json',origin:options.publicOrigin,cookie,'X-Family-AI-Context-Ref':session.contextRef});if(proof)headers.set('X-Family-Authorization-Ref',proof);
  const response=await options.process(kind,new Request(new URL('/api/workbench',options.publicOrigin),{method:'POST',headers,body:JSON.stringify(value)}));if(!response.ok)throw new Error(response.status===403?'FORBIDDEN':response.status===409?'CONFLICT':response.status===400?'INVALID_REQUEST':'UNAVAILABLE');const result=await response.json();await live();return result;
 };
 if(input.action==='project-transfer-targets'){if(!options.shared)throw new Error('UNAVAILABLE');const projects=await options.shared(session,live,cookie).listTargets();await live();return output({projects});}
 if(['transfer-selected','shared-content','project-member-directory','project-member-grant','project-member-revoke','project-members'].includes(input.action)){
  if(!options.shared)throw new Error('UNAVAILABLE');
  const value=input as Extract<WorkbenchAction,{action:'transfer-selected'|'shared-content'|'project-member-directory'|'project-member-grant'|'project-member-revoke'|'project-members'}>;
  const shared=options.shared(session,live,cookie);
  if(value.action==='transfer-selected'){
   const prepareTransfer=options.family.prepareTransfer,finalizeTransfer=options.family.finalizeTransfer;if(!prepareTransfer||!finalizeTransfer)throw new Error('UNAVAILABLE');
   const source=value.chatRef?personalChatResponseSchema.parse(await entry('GET',`/api/v1/personal-chats/${value.chatRef}?scope=personal`)):await entry('GET',`/api/v1/chat?timezone=Etc%2FUTC${value.homeAgentRef?`&agentRef=${encodeURIComponent(value.homeAgentRef)}`:''}`);if(value.chatRef&&source.chat.chatRef!==value.chatRef||value.homeAgentRef&&source.chat.agentRef!==value.homeAgentRef)throw new Error('FORBIDDEN');const agentRef=z.string().regex(/^agent:[a-z0-9._:-]+$/).parse(source.chat.agentRef);
   const receipt=await transferSelectedProjectContent({repository:shared,family:{prepareTransfer,finalizeTransfer},cookie,authorize:()=>shared.authorize(value.workflowId,'transfer'),command:{schemaVersion:'project-transfer/1.0',workflowId:value.workflowId,commandKey:value.commandKey,agentRef,messageRefs:value.messageRefs,...(value.chatRef?{chatRef:value.chatRef}:{})}});
   await live();return output({id:receipt.id,workflowId:receipt.workflowId,phase:receipt.phase});
  }
  if(value.action==='shared-content'){
   if(!options.family.readTransfer)throw new Error('UNAVAILABLE');const initialAccess=await shared.authorize(value.workflowId);const rows=await shared.listTransfers(value.workflowId);const transfers=[];
   for(const row of rows){try{const snapshot=await options.family.readTransfer(cookie,{schemaVersion:'project-transfer/1.0',workflowId:value.workflowId,transferRef:row.snapshot.transferRef});if(canonicalIntegrationJson(snapshot)!==canonicalIntegrationJson(row.snapshot))throw new Error('UNAVAILABLE');transfers.push({id:row.id,workflowId:row.workflowId,snapshot});}catch(error){if(!(error instanceof Error)||error.message!=='FORBIDDEN')throw error;await live();}}
   const refreshed=await Promise.all(transfers.map(async row=>{try{const snapshot=await options.family.readTransfer!(cookie,{schemaVersion:'project-transfer/1.0',workflowId:value.workflowId,transferRef:row.snapshot.transferRef});if(canonicalIntegrationJson(snapshot)!==canonicalIntegrationJson(row.snapshot))throw new Error('UNAVAILABLE');return {...row,snapshot};}catch(error){if(!(error instanceof Error)||error.message!=='FORBIDDEN')throw error;await live();return null;}}));const access=await shared.authorize(value.workflowId);if(access.aclVersion!==initialAccess.aclVersion)throw new Error('FORBIDDEN');await live();return output({workflowId:value.workflowId,role:access.role,aclVersion:access.aclVersion,transfers:refreshed.filter(row=>row!==null)});
  }
  await shared.authorize(value.workflowId,'manage');
  if(value.action==='project-members'){const members=await shared.listMembers(value.workflowId);await live();return output({members});}
  if(value.action==='project-member-revoke'){await shared.revokeMember(value.workflowId,value.personRef);await live();return output({ok:true});}
  if(!options.family.transferMembers)throw new Error('UNAVAILABLE');const directory=await options.family.transferMembers(cookie);await live();
  if(value.action==='project-member-directory')return output(directory);
  const person=directory.people.find(person=>person.personRef===value.personRef);if(!person)throw new Error('FORBIDDEN');await shared.grantMember(value.workflowId,{familyRef:initial.familyRef,...person},value.role);await live();return output({ok:true});
 }
 if(input.action==='session')return output({personRef:session.personRef,displayName:session.displayName,testIdentity:options.testIdentity?.(session)===true,realAgentVerified:false});
 if(input.action==='projects')return output({projects:await repository.list()});
 if(input.action==='project-overview'){
  if(!repository.overview)throw new Error('UNAVAILABLE');
  const overview=projectOverviewResponseSchema.parse(await repository.overview());
  if(overview.scope.familyRef!==initial.familyRef||overview.scope.personRef!==initial.personRef)throw new Error('FORBIDDEN');
  return output(overview);
 }
 const authorizedPersonalChat=async(chatRef:string)=>{const opened=personalChatResponseSchema.parse(await entry('GET',`/api/v1/personal-chats/${chatRef}?scope=personal`));if(opened.chat.chatRef!==chatRef)throw new Error('UNAVAILABLE');return opened;};
 const authorizedHomeChat=async(homeAgentRef?:string)=>{const home=await entry('GET',`/api/v1/chat?timezone=Etc%2FUTC${homeAgentRef?`&agentRef=${encodeURIComponent(homeAgentRef)}`:''}`);if(homeAgentRef&&home.chat.agentRef!==homeAgentRef)throw new Error('UNAVAILABLE');return home;};
 const authorizedProject=async(workflowId:string)=>{
  const project=await repository.open(workflowId);const source=project.sourceConversion;
  if(source&&'chatRef' in source){await authorizedPersonalChat(source.chatRef);const fresh=await repository.open(workflowId);if(!fresh.sourceConversion||!('chatRef' in fresh.sourceConversion)||fresh.sourceConversion.chatRef!==source.chatRef)throw new Error('CONFLICT');return fresh;}
  return project;
 };
 const verifiedLifecycleProject=async(project:WorkbenchProject)=>{
  if(!execution?.lifecycleCapability||!repository.actor||!project.blocks.some(block=>block.runtimeKind==='family-federation'))return project;
  const actor=await repository.actor(project.id,'read');
  const capabilityFor=async(sessionId?:string)=>{
   try{return await execution.lifecycleCapability!(actor,{workflowId:project.id,...(sessionId?{sessionId}:{})});}
   catch(error){if(error instanceof AuthorizationError)return {supported:false,format:null,reason:'control-not-authorized'};throw error;}
  };
  const blocks=[];
  for(const block of project.blocks){
    if(block.runtimeKind!=='family-federation'||!block.runtimeLifecycle){blocks.push(block);continue;}
    const capability=await capabilityFor(block.id);
    blocks.push({...block,runtimeLifecycle:{...block.runtimeLifecycle,...capability}});
  }
  const capability=await capabilityFor();await live();await repository.actor(project.id,'read');
  return {...project,blocks,...(project.runtimeLifecycle?{runtimeLifecycle:{...project.runtimeLifecycle,...capability}}:{})};
 };
 const privateWho=async(workflowId:string)=>{
  const project=await authorizedProject(workflowId);
  const workRef=z.string().regex(/^work:[a-z0-9._:-]+$/).parse(project.sourceWorkUri.split('/').at(-1));
  const workList=await entry('GET','/api/v1/work-conversations');
  const work=workList.conversations.find((work:{workConversationRef:string})=>work.workConversationRef===workRef);
  if(!work)throw new Error('FORBIDDEN');
  const command=whoReadCommandSchema.parse({protocolVersion:1,workflowId,graphNamespace:'me_who'});
  const proof=z.object({authorizationRef:z.string().regex(/^work-authorization:[a-f0-9]{64}$/),expiresAt:z.iso.datetime({offset:true})}).strict().parse(await process('whoIntent',{protocolVersion:1,workRef,sourceSequence:work.lastSequence,command}));
  const checkExpiry=()=>{const expiry=Date.parse(proof.expiresAt);if(expiry<=Date.now()||expiry>Date.now()+60_000)throw new Error('FORBIDDEN');};
  const fetchSlice=async()=>{
   checkExpiry();
   const slice=scopedWhoGraphSliceSchema.parse(await process('whoGraph',command,proof.authorizationRef));
   const subject='who:user:'+createHash('sha256').update(canonicalIntegrationJson([initial.familyRef,initial.personRef,workflowId])).digest('hex');
   if(slice.workflowId!==workflowId||slice.subjectRootId!==subject)throw new Error('FORBIDDEN');
   const fresh=await authorizedProject(workflowId);
   if(fresh.sourceWorkUri!==project.sourceWorkUri)throw new Error('FORBIDDEN');
   await live();checkExpiry();return slice;
  };
  return {slice:await fetchSlice(),expiresAt:proof.expiresAt,fetchSlice};
 };
 if(input.action==='who-graph'){const {slice,expiresAt}=await privateWho(input.workflowId);return output({slice,expiresAt});}
 if(input.action==='who-evidence'){
  if(!options.evidence)throw new Error('UNAVAILABLE');
  const {action,graphNamespace,selection,...anchor}=input;void action;void graphNamespace;
  const privateRead=await privateWho(input.workflowId);
  assertWhoEvidenceSupport(privateRead.slice,selection,anchor);
  const evidence=await options.evidence(live).evidence(anchor);
  // Revalidate the same personal proof and selected fact/candidate after the
  // immutable source read. A late successful source cannot outlive Who access.
  assertWhoEvidenceSupport(await privateRead.fetchSlice(),selection,anchor);
  return output(evidence);
 }
 if(input.action==='project-search'||input.action==='project-search-hit'||input.action==='project-export'){
  if(!options.proposals||!repository.guardContentRead)throw new Error('UNAVAILABLE');
  const collect=async()=>{const project=await authorizedProject(input.workflowId);const proposals=await options.proposals!(live).list(input.workflowId);return projectContent(project,proposals);};
  const content=await collect();const result=searchContent(content,input.workflowId,initial.personRef,input.query);
  if(input.action!=='project-search'&&input.snapshotHash!==content.snapshotHash)throw new Error('CONFLICT');
  let payload:unknown=result;
  if(input.action==='project-search-hit'){const hit=result.hits.find(h=>h.id===input.hitId),doc=content.docs.find(d=>d.id===input.hitId);if(!hit||!doc)throw new Error('FORBIDDEN');payload={...hit,workflowId:input.workflowId,personRef:initial.personRef,snapshotHash:content.snapshotHash,text:doc.text};}
  if(input.action==='project-export')payload=exportContent(content,result);
  if(request.signal.aborted)throw new Error('UNAVAILABLE');const fresh=await collect();if(fresh.snapshotHash!==content.snapshotHash)throw new Error('CONFLICT');return await repository.guardContentRead(input.workflowId,content.sourceIds,async()=>{await live();if(request.signal.aborted)throw new Error('UNAVAILABLE');return output(payload);});
 }
 if(input.action==='project-summary'){
  const collect=async()=>{const summary=summarizeProject(await authorizedProject(input.workflowId),initial.personRef);if(!input.includePublishedDocuments)return summary;const native=options.proposals?.(live);if(!native?.publishedDocuments)throw new Error('UNAVAILABLE');return projectSummarySchema.parse({...summary,publishedDocuments:await native.publishedDocuments(input.workflowId)});};
  const summary=await collect(),fresh=await collect();if(canonicalIntegrationJson(summary)!==canonicalIntegrationJson(fresh))throw new Error('CONFLICT');await live();return output(fresh);
 }
 if(input.action==='project-document-version'){
  const original=await authorizedProject(input.workflowId);const native=options.proposals?.(live);if(!native?.exportDocumentSource)throw new Error('UNAVAILABLE');
  const snapshot=documentSourceSnapshotSchema.parse(await native.exportDocumentSource({protocolVersion:1,workflowId:input.workflowId,proposalId:input.proposalId,artifactId:input.artifactId,artifactHash:input.artifactHash}));
  if(snapshot.workflowId!==input.workflowId||snapshot.proposalId!==input.proposalId||snapshot.artifactId!==input.artifactId||snapshot.artifactHash!==input.artifactHash||snapshot.document.documentId!==input.documentId||snapshot.document.documentRevision!==input.documentRevision||snapshot.artifactRevision!==input.artifactRevision)throw new Error('FORBIDDEN');const fresh=await authorizedProject(input.workflowId);if(canonicalIntegrationJson(original.sourceConversion??null)!==canonicalIntegrationJson(fresh.sourceConversion??null)||original.sourceWorkUri!==fresh.sourceWorkUri)throw new Error('FORBIDDEN');await live();return output(snapshot);
 }
 if(input.action==='evidence'){if(!options.evidence)throw new Error('UNAVAILABLE');await authorizedProject(input.workflowId);const {action,...anchor}=input;void action;return output(await options.evidence(live).evidence(anchor));}
 if(input.action==='open'){const project=await authorizedProject(input.workflowId);if(project.sourceConversion&&'chatRef' in project.sourceConversion){const sourceChatRef=project.sourceConversion.chatRef;await authorizedPersonalChat(sourceChatRef);const fresh=await authorizedProject(input.workflowId);if(!fresh.sourceConversion||!('chatRef' in fresh.sourceConversion)||fresh.sourceConversion.chatRef!==sourceChatRef)throw new Error('CONFLICT');return output(await verifiedLifecycleProject(fresh));}return output(await verifiedLifecycleProject(project));}
 if(input.action==='proposal-evidence'){if(!options.proposals)throw new Error('UNAVAILABLE');const native=options.proposals(live);if(!native.evidence)throw new Error('UNAVAILABLE');const {action,...anchor}=input;void action;const result=await native.evidence(anchor);return output(strictDocumentEvidenceSchema.parse(result));}
 if(input.action==='proposal-list'||input.action==='proposal-create'||input.action==='proposal-diff'||input.action==='proposal-accept'||input.action==='proposal-rebase'){
  if(input.action==='proposal-accept'){const etag=request.headers.get('If-Match');if(!etag)throw new Error('PRECONDITION_REQUIRED');if(etag!==`"proposal:${input.proposalId}:${input.expectedVersion}:${input.baseRevisionId}"`)throw new Error('CONFLICT');}
  if(!options.proposals)throw new Error('UNAVAILABLE');const native=options.proposals(live);
  const result=input.action==='proposal-list'?{proposals:await native.list(input.workflowId,options.documentImports?.(live))}:input.action==='proposal-create'?await native.create(input):input.action==='proposal-diff'?await native.compare(input):input.action==='proposal-accept'?await native.accept(input):await native.rebase(input);
  return output(result);
 }
 if(input.action==='personal-chat-list'||input.action==='personal-chat-create'||input.action==='personal-chat-open'){
  const context=await entry('GET','/api/v1/web-entry/context');
  const defaultRef=z.string().regex(/^agent:[a-z0-9._:-]+$/).safeParse(context.context?.defaultAgentRef);
  const mounted=context.context?.mountedAgents??context.context?.agents??[];
  const availableAgents=z.array(z.object({agentRef:z.string().regex(/^agent:[a-z0-9._:-]+$/),displayName:z.string().trim().min(1).max(320),status:z.enum(['idle','working','problem'])}).passthrough()).safeParse(context.context?.mountedAgents??[]);
  const choices=availableAgents.success?availableAgents.data.filter(a=>a.status!=='problem'&&!['agent:hermes-jarvis','agent:codex-cli'].includes(a.agentRef)).map(({agentRef,displayName})=>({agentRef,displayName})):[];
  const defaultAgent=defaultRef.success&&Array.isArray(mounted)?mounted.find((a:{agentRef?:string})=>a.agentRef===defaultRef.data):null;
  const newDefault=defaultRef.success?{agentRef:defaultRef.data,displayName:typeof defaultAgent?.displayName==='string'?defaultAgent.displayName:defaultRef.data}:null;
  if(input.action==='personal-chat-list'){const list=personalChatListResponseSchema.parse(await entry('GET',`/api/v1/personal-chats?scope=personal&limit=30${input.beforeChatRef?`&beforeChatRef=${encodeURIComponent(input.beforeChatRef)}`:''}`));return output({...list,newDefault,availableAgents:choices});}
  if(input.action==='personal-chat-create'){
   if(input.assistantChoice){if(!choices.some(a=>a.agentRef===input.expectedAgentRef))throw new Error('FORBIDDEN');}
   else if(!defaultRef.success||defaultRef.data!==input.expectedAgentRef)throw new Error('CONFLICT');
  }
  const opened=input.action==='personal-chat-create'?personalChatResponseSchema.parse(await entry('POST','/api/v1/personal-chats',{protocolVersion:1,agentRef:input.expectedAgentRef,scope:'personal',commandKey:input.commandKey,title:'新聊天'})):await authorizedPersonalChat(input.chatRef);
  if(input.action==='personal-chat-create'&&opened.chat.agentRef!==input.expectedAgentRef)throw new Error('UNAVAILABLE');
  const messages=await entry('GET',`/api/v1/threads/${opened.chat.threadRef}/messages`);await authorizedPersonalChat(opened.chat.chatRef);const actualAgent=Array.isArray(mounted)?mounted.find((a:{agentRef?:string})=>a.agentRef===opened.chat.agentRef):null;const nativeAgentName='agentDisplayName' in opened.chat&&typeof opened.chat.agentDisplayName==='string'?opened.chat.agentDisplayName:undefined;return output({...opened,chat:{...opened.chat,agentDisplayName:nativeAgentName??actualAgent?.displayName??opened.chat.agentRef},newDefault,messages:messages.messages});
 }
 if(input.action==='chat'){
  const home=await authorizedHomeChat(input.homeAgentRef);const messages=await entry('GET',`/api/v1/threads/${home.chat.threadRef}/messages`);const context=await entry('GET','/api/v1/web-entry/context');const mounted=context.context?.mountedAgents??[];const actual=mounted.find((a:{agentRef:string})=>a.agentRef===home.chat.agentRef);const selected=mounted.find((a:{agentRef:string})=>a.agentRef===context.context?.defaultAgentRef);await authorizedHomeChat(home.chat.agentRef);return output({chat:{...home.chat,agentDisplayName:actual?.displayName??home.chat.agentRef},newDefault:selected?{agentRef:selected.agentRef,displayName:selected.displayName}:null,currentEpisode:home.currentEpisode,messages:messages.messages});
 }
 if(input.action==='send-chat'){const opened=input.chatRef?await authorizedPersonalChat(input.chatRef):await authorizedHomeChat(input.homeAgentRef);if(opened.chat.threadRef!==input.threadRef)throw new Error('FORBIDDEN');const result=await entry('POST',`/api/v1/threads/${input.threadRef}/messages`,{protocolVersion:1,clientMessageId:`client-message:${input.commandKey}`,occurredAt:input.occurredAt,content:{type:'text',text:input.text},attachmentRefs:input.attachmentRefs});if(input.chatRef)await authorizedPersonalChat(input.chatRef);else await authorizedHomeChat(input.homeAgentRef);return output(result);}
 if(input.action==='create'||input.action==='convert'){
  let conversionAttachmentRefs:string[]=[];if(input.action==='convert'){const opened=input.chatRef?await authorizedPersonalChat(input.chatRef):await authorizedHomeChat(input.homeAgentRef);const messages=await entry('GET',`/api/v1/threads/${opened.chat.threadRef}/messages`);const selected=input.messageRefs.map(ref=>messages.messages.find((m:{messageRef:string})=>m.messageRef===ref));if(selected.some(message=>!message))throw new Error('FORBIDDEN');try{conversionAttachmentRefs=createExecutionLinkRequestSchema.shape.attachmentRefs.parse([...new Set<string>(selected.flatMap((m:{attachments?:unknown[]})=>z.array(attachmentPublicMetadataSchema).parse(m.attachments??[]).map(a=>a.attachmentRef)))]);}catch{throw new Error('INVALID_REQUEST');}if(input.chatRef)await authorizedPersonalChat(input.chatRef);else await authorizedHomeChat(input.homeAgentRef);}
  phase='canvas_command_reserve';const payload=canonicalIntegrationJson(input);const intent=await repository.reserve(input.commandKey,payload);
  if(intent.phase==='done'){
   const result=z.object({workflowId:id}).passthrough().parse(intent.result);await repository.open(result.workflowId);return output(result);
  }
  if(input.action!=='convert'&&!intent.fresh && ['creating_work','uncertain'].includes(intent.phase))throw new Error('OUTCOME_UNKNOWN');
  let workRef=intent.workRef;let sourceConversion=(intent.result as {sourceConversion?:unknown}|null)?.sourceConversion;
  if(intent.fresh||(input.action==='convert'&&!workRef)){
   try{
    let result;
    if(input.action==='convert'){
     if(input.chatRef){const source=await authorizedPersonalChat(input.chatRef);const agentRef=source.chat.agentRef;result=createWorkFromPersonalChatResponseSchema.parse(await entry('POST',`/api/v1/personal-chats/${input.chatRef}/work-conversions`,{protocolVersion:1,commandKey:input.commandKey,agentRef,title:input.title,goal:input.goal,sourceMessageRefs:input.messageRefs,decisions:[],openQuestions:[]}));if(result.conversion.chatRef!==input.chatRef)throw new Error('UNAVAILABLE');}
     else{const home=await authorizedHomeChat(input.homeAgentRef);result=await entry('POST','/api/v1/chat/work-conversions',{protocolVersion:1,commandKey:input.commandKey,title:input.title,goal:input.goal,source:{homeChatStreamRef:home.chat.homeChatStreamRef,dailyEpisodeRef:null,messageRefs:input.messageRefs},decisions:[],openQuestions:[]});}
    }else{
     const context=await entry('GET','/api/v1/web-entry/context');const agentRef=context.context.defaultAgentRef;if(typeof agentRef!=='string')throw new Error('RUNTIME_UNCONFIGURED');
     result=await entry('POST','/api/v1/work-conversations',{protocolVersion:1,agentRef,title:input.title,goal:input.goal});
    }
    workRef=z.string().regex(/^work:[a-z0-9._:-]+$/).parse(result.conversation.workConversationRef);if(input.action==='convert')sourceConversion=input.chatRef?{...result.conversion,sourceKind:'personal_chat'}:chatWorkConversionSchema.parse(result.conversion);if(sourceConversion && (sourceConversion as {workConversationRef:string}).workConversationRef!==workRef)throw new Error('UNAVAILABLE');await repository.storeWork!(input.commandKey,workRef,sourceConversion?{sourceConversion}:undefined);
   }catch(error){await repository.uncertain?.(input.commandKey);throw error;}
  }
  if(!workRef)throw new Error('OUTCOME_UNKNOWN');workHash=createHash('sha256').update(workRef).digest('hex').slice(0,24);
  const response=await entry('POST',`/api/v1/work-conversations/${workRef}/execution-links`,{protocolVersion:1,idempotencyKey:input.commandKey,messageRefs:[],attachmentRefs:conversionAttachmentRefs});
  const workflowId=id.parse(response.link.externalResource.id);phase='canvas_receipt_read';await repository.open(workflowId);
  const result={workflowId,workRef,...(sourceConversion?{sourceConversion}: {})};phase='canvas_command_complete';await repository.complete!(input.commandKey,result);return output(result);
 }
 if(input.action==='lifecycle-capability'){
  if(!execution?.lifecycleCapability||!repository.actor)throw new Error('RUNTIME_UNCONFIGURED');
  const project=await authorizedProject(input.workflowId);if(input.sessionId&&!project.blocks.some(block=>block.id===input.sessionId))throw new Error('FORBIDDEN');
  const actor=await repository.actor(input.workflowId,'read',input.sessionId?[`canvas:session:${input.sessionId}`]:undefined);
  const capability=await execution.lifecycleCapability(actor,input);await live();await repository.actor(input.workflowId,'read',input.sessionId?[`canvas:session:${input.sessionId}`]:undefined);return output(capability);
 }
 if(input.action==='test-lifecycle-control'){if(!options.testIdentity?.(session)||!execution?.lifecycleControl||!repository.actor)throw new Error('FORBIDDEN');await authorizedProject(input.workflowId);const actor=await repository.actor(input.workflowId,'write',[`canvas:session:${input.sessionId}`]);const result=await execution.lifecycleControl(actor,input);await live();await repository.actor(input.workflowId,'read',[`canvas:session:${input.sessionId}`]);return output(result);}
 if(input.action==='lifecycle'||input.action==='lifecycle-status'){
  if(!execution?.lifecycle||!execution.lifecycleStatus||!repository.actor)throw new Error('RUNTIME_UNCONFIGURED');
  await authorizedProject(input.workflowId);const actor=await repository.actor(input.workflowId,input.action==='lifecycle'?'write':'read',input.action==='lifecycle'&&input.sessionId?[`canvas:session:${input.sessionId}`]:undefined);
  const result=input.action==='lifecycle'?await execution.lifecycle(actor,input):await execution.lifecycleStatus(actor,input);
  await live();const operationId=z.object({operationId:id}).passthrough().parse(result).operationId;const fresh=await execution.lifecycleStatus(actor,{action:'lifecycle-status',workflowId:input.workflowId,operationId});return output(fresh);
 }
 if(input.action==='prepare-test-session'){
  if(!execution || !repository.actor || !options.testIdentity?.(session))throw new Error('RUNTIME_UNCONFIGURED');const project=await authorizedProject(input.workflowId);const actor=await repository.actor(input.workflowId,'write');const result=await execution.prepareTestRoot(project,actor,input.commandKey);await live();return output(result);
 }
 if(input.action==='revise-trunk'){
  if(!repository.reviseTrunk)throw new Error('UNAVAILABLE');await authorizedProject(input.workflowId);return output(await repository.reviseTrunk(input));
 }
 if(input.action==='fork-message'){
  const project=await authorizedProject(input.workflowId);const parent=project.blocks.find(block=>block.id===input.parentSessionId);const message=parent?.messages.find(message=>message.id===input.sourceMessageId&&!message.inherited);
  if(!parent||!message)throw new Error('FORBIDDEN');
  if(!execution?.fork||!repository.actor)throw new Error('RUNTIME_UNCONFIGURED');
  const actor=await repository.actor(input.workflowId,'write',[`canvas:session:${input.parentSessionId}`]);
  try{const result=await execution.fork(project,actor,input);await repository.actor(input.workflowId,'write',[`canvas:session:${input.parentSessionId}`]);return output(result);}catch(error){const code=error instanceof Error?error.message:'';if(code.includes('payload')||code.includes('conflict'))throw new Error('CONFLICT');throw error;}
 }
 if(input.action==='project-assistants'||input.action==='create-agent-session'){
  const project=await authorizedProject(input.workflowId);if(!execution||!repository.actor)throw new Error('RUNTIME_UNCONFIGURED');const actor=await repository.actor(input.workflowId,'write');const result=input.action==='project-assistants'?await execution.assistants?.(project,actor):await execution.createAgentSession?.(project,actor,input);if(result===undefined)throw new Error('RUNTIME_UNCONFIGURED');await repository.actor(input.workflowId,'write');await live();return output(result);
 }
 if(input.action==='branch'){
  const project=await authorizedProject(input.workflowId);const points=Array.from(project.trunkText);
  if(input.sourceRevisionId!==project.trunkRevisionId||input.end>points.length||points.slice(input.start,input.end).join('')!==input.exact)throw new Error('CONFLICT');
  if(!execution||!repository.actor)throw new Error('RUNTIME_UNCONFIGURED');const actor=await repository.actor(input.workflowId,'write');const result=await execution.branch(project,actor,input);await live();return output(result);
 }
 if(['run-status','cancel-run','retry-run','test-run-control'].includes(input.action)){
  const value=input as Extract<WorkbenchAction,{action:'run-status'|'cancel-run'|'retry-run'|'test-run-control'}>;
  const project=await authorizedProject(value.workflowId);if(!project.blocks.some(block=>block.id===value.sessionId))throw new Error('FORBIDDEN');
  if(!execution||!repository.actor)throw new Error('RUNTIME_UNCONFIGURED');
  const write=value.action!=='run-status';const actor=await repository.actor(value.workflowId,write?'write':'read',[`canvas:session:${value.sessionId}`]);
  try{
    let result:unknown;
    if(value.action==='run-status')result=await execution.status?.(actor,value);
    else if(value.action==='cancel-run')result=await execution.cancel?.(actor,value);
    else if(value.action==='retry-run')result=await execution.retry?.(actor,value);
    else {if(!options.testIdentity?.(session))throw new Error('FORBIDDEN');result=await execution.control?.(actor,value);}
    if(result===undefined)throw new Error('RUNTIME_UNCONFIGURED');
    await repository.actor(value.workflowId,'read',[`canvas:session:${value.sessionId}`]);
    if(value.action!=='test-run-control'){
      if(!execution.status)throw new Error('RUNTIME_UNCONFIGURED');
      const runId=value.action==='retry-run'?z.object({runId:id}).passthrough().parse(result).runId:value.runId;
      const fresh=await execution.status(actor,{action:'run-status',workflowId:value.workflowId,sessionId:value.sessionId,runId,...(value.action==='run-status'&&value.after!==undefined?{after:value.after}:{})});
      if(value.action!=='retry-run')return output(fresh);
    }
    return output(result);
  }catch(error){const code=error instanceof Error?error.message:'';if(code.toLowerCase().includes('conflict')||code.includes('Retry predecessor'))throw new Error('CONFLICT');throw error;}
 }
 if(input.action==='run'){
  const project=await authorizedProject(input.workflowId);const block=project.blocks.find(block=>block.id===input.sessionId);if(!block)throw new Error('FORBIDDEN');if(block.runtime!=='configured'||!execution||!repository.actor)throw new Error('RUNTIME_UNCONFIGURED');
  const actor=await repository.actor(input.workflowId,'write',[`canvas:session:${input.sessionId}`]);const text=await resolveProjectRunAttachments(input.text,input.attachments??[],ref=>{if(!options.family.attachment)throw new Error('UNAVAILABLE');return options.family.attachment(cookie,'GET',attachmentFamilyPath(ref));},async()=>{await live();await repository.actor!(input.workflowId,'write',[`canvas:session:${input.sessionId}`]);});const result=await execution.run(actor,{...input,text});await repository.actor(input.workflowId,'read',[`canvas:session:${input.sessionId}`]);if(!execution.status)throw new Error('RUNTIME_UNCONFIGURED');const runId=z.object({runId:id}).passthrough().parse(result).runId;await execution.status(actor,{action:'run-status',workflowId:input.workflowId,sessionId:input.sessionId,runId});return output(result);
 }
 if(input.action==='document-import'||input.action==='document-evidence'){const {action,...fields}=input;return output(await process(action==='document-import'?'documentImport':'documentEvidence',fields));}
 if(input.action==='code-sources'||input.action==='code-import'||input.action==='code-evidence'){
  const {action,...fields}=input;const kind=action==='code-sources'?'codeSources':action==='code-import'?'codeImport':'codeEvidence';
  return output(await process(kind,{protocolVersion:1,...fields}));
 }
 if(input.action==='graph')return output(await process('graph',{protocolVersion:1,workflowId:input.workflowId}));
 if(input.action==='sync'){
  if(!options.syncFingerprint)throw new Error('UNAVAILABLE');
  const initialProject=await authorizedProject(input.workflowId);
  const before=await options.syncFingerprint(live,input.workflowId,input.sessionId);
  const prepared=await process('scanSnapshot',{protocolVersion:1,workflowId:input.workflowId,sessionId:input.sessionId,expectedTranscriptVersion:input.expectedTranscriptVersion,commandKey:input.commandKey});
  const snapshot=canvasProcessSnapshotSchema.parse(prepared.snapshot);const eventId=z.uuid().parse(prepared.eventId);
  if(snapshot.workflowId!==input.workflowId||snapshot.sessionId!==input.sessionId||snapshot.sourceId!==`canvas:session:${input.sessionId}`||snapshot.sourceRevision>input.expectedTranscriptVersion)throw new Error('UNAVAILABLE');
  const receipt=processSyncReceiptSchema.parse(await process('scanDispatch',{protocolVersion:1,workflowId:input.workflowId,sessionId:input.sessionId,eventId}));
  if(receipt.eventId!==eventId||receipt.sourceId!==snapshot.sourceId||receipt.sourceRevision!==snapshot.sourceRevision||receipt.contentHash!==snapshot.contentHash)throw new Error('UNAVAILABLE');
  const finalProject=await authorizedProject(input.workflowId);
  if(canonicalIntegrationJson([initialProject.sourceWorkUri??null,initialProject.sourceConversion??null])!==canonicalIntegrationJson([finalProject.sourceWorkUri??null,finalProject.sourceConversion??null]))throw new Error('FORBIDDEN');
  // The accessor performs all Family proofs before its final current Canvas SQL check.
  // No remote await may follow this final authority check.
  const after=await options.syncFingerprint(live,input.workflowId,input.sessionId);
  if(before!==after)throw new Error('FORBIDDEN');
  if('state' in receipt&&receipt.state==='pending'&&receipt.authorizationFingerprint!==after)throw new Error('FORBIDDEN');
  validateScanReceipt(receipt,snapshot,snapshotScanManifest(snapshot,eventId,after));
  if('state' in receipt&&receipt.authorizationFingerprint!==after){
   if(receipt.state==='pending')throw new Error('FORBIDDEN');
   return output(processImportReceiptSchema.parse(receipt.importReceipt));
  }
  return output(receipt);
 }
 if(input.action==='review'){
  const project=await repository.open(input.command.workflowId);const workRef=project.sourceWorkUri.split('/').at(-1)!;
  const workList=await entry('GET','/api/v1/work-conversations');const work=workList.conversations.find((work:{workConversationRef:string})=>work.workConversationRef===workRef);if(!work)throw new Error('FORBIDDEN');
  const proof=await process('intent',{protocolVersion:1,workRef,sourceSequence:work.lastSequence,command:input.command});return output(await process('review',input.command,proof.authorizationRef));
 }
 throw new Error('INVALID_REQUEST');
 }catch(error){const response=workbenchError(error);if(originAccepted&&(action==='session'||action==='pair')&&error instanceof WorkbenchAuthError){const payload=await response.json();return finish(Response.json({...payload,sessionDiagnostic:{requestId,...(cookieNames??{}),...error.diagnostic}},{status:response.status,headers:response.headers}),error);}return finish(response,error);}};}
export type {ReviewCommand};
