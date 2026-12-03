import {documentSourceExportRequestSchema,documentSourceImportRequestSchema,documentSourceImportReceiptSchema,documentSourceEvidenceRequestSchema,documentStructureAnchorSchema,type DocumentSourceSnapshot} from '@ai-super-canvas/core';
import {DocumentImportRepository,CanvasProposalRepository,documentEvidenceFromSnapshot} from '@ai-super-canvas/db';
import {createHash,timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import {
 canonicalIntegrationJson,canvasProcessSnapshotSchema,processScopeAuthorizationSchema,
 processImportReceiptSchema,reviewCommandSchema,reviewIntentRequestSchema,reviewReceiptSchema,
 scopedGraphSliceSchema,type ReviewCommand,reviewSourceIdSchema,
 whoReadCommandSchema,whoReadIntentRequestSchema,whoScopeAuthorizationSchema,scopedWhoGraphSliceSchema,type WhoReadCommand,
 codeSourceListRequestSchema,codeSourceListResponseSchema,codeImportRequestSchema,codePreparedArtifactSchema,codePublishRequestSchema,codeImportReceiptSchema,codeEvidenceRequestSchema,codeEvidenceResponseSchema,codeStructureAnchorSchema,
} from '@ai-super-canvas/core';
import {CodeSourceRepository,type CodeSourceProvenance,ProcessAccessRepository,ProcessSourceRepository,processScanPagePayloadHash as digestPage} from '@ai-super-canvas/db';
import {scanManifest,receiptPage,validateScanReceipt} from './process-scan-validation';
import {processServiceOrigin,type createProcessFamilyClient} from './process-family-client';

const MAX_BODY=40*1024*1024;
const sourceId=reviewSourceIdSchema;
const sourceIds=z.array(sourceId).max(1000).refine(value=>new Set(value).size===value.length);
const fields={protocolVersion:z.literal(1),workflowId:z.uuid(),sourceIds:sourceIds.optional()};
const authorizeSchema=z.union([
 z.object({...fields,action:z.literal('read')}).strict(),
 z.object({...fields,action:z.literal('write')}).strict(),
 z.object({...fields,action:z.literal('review'),command:reviewCommandSchema,graphNamespace:z.literal('me_who').optional()}).strict(),
 z.object({...fields,action:z.literal('read'),graphNamespace:z.literal('me_who'),command:whoReadCommandSchema}).strict(),
]);
const snapshotSchema=z.object({protocolVersion:z.literal(1),workflowId:z.uuid(),sessionId:z.uuid(),expectedTranscriptVersion:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),commandKey:z.string().trim().min(1).max(200)}).strict();
const dispatchSchema=z.object({protocolVersion:z.literal(1),workflowId:z.uuid(),sessionId:z.uuid(),eventId:z.string().min(1).max(200)}).strict();
const graphSchema=z.object(fields).strict();
class BoundaryError extends Error {constructor(readonly status:400|403|409|503){super('process boundary rejected');}}
const digest=(value:unknown)=>createHash('sha256').update(canonicalIntegrationJson(value)).digest('hex');
const forbidden=()=>{throw new BoundaryError(403);};

/** The transport already carries generic candidates. Reconstruct the exact
 * versioned directive hash before allowing its one historical support. Prefix
 * alone grants nothing; both immutable receipts are still checked below. */
function identityOldReference(candidate:{changeId:string;sourceId:string;sourceRevision:number;sourceHash:string;payload:Record<string,unknown>}){
 if(!candidate.changeId.startsWith('candidate:code-identity:'))return undefined;
 const fail=():never=>{throw new BoundaryError(503);};
 const parsed=scopedGraphSliceSchema.shape.graphSlice.shape.nodes.element.extend({authority:z.literal('candidate'),confirmation_status:z.literal('pending')}).safeParse(candidate.payload);
 if(!parsed.success)return fail();
 const node=parsed.data,p=node.properties;
 if(node.authority!=='candidate'||node.confirmation_status!=='pending'||node.status!=='current'||node.source_refs.length!==2||!['CodeFile','CodeSymbol'].includes(node.type)||!/^(brain:code:)[a-f0-9]{64}$/.test(node.id)||Object.keys(p).sort().join(',')!=='native_kind,path,qualified_name,signature'||Object.values(p).some(v=>typeof v!=='string'))return fail();
 const kind=String(p.native_kind);
 if(!['File','Module','Function','Method','Class'].includes(kind)||(node.type==='CodeFile')!==(kind==='File'))return fail();
 const oldRef=node.source_refs[0]!,newRef=node.source_refs[1]!;
 const old=codeStructureAnchorSchema.parse(oldRef.source_anchor).value,current=codeStructureAnchorSchema.parse(newRef.source_anchor).value;
 if(old.source_id!==candidate.sourceId||current.source_id!==candidate.sourceId||old.workflow_id!==current.workflow_id||old.source_revision>=candidate.sourceRevision||current.source_revision!==candidate.sourceRevision||current.snapshot_hash!==candidate.sourceHash||old.stable_object_id!==node.id||current.stable_object_id===node.id||!/^brain:code:[a-f0-9]{64}$/.test(current.stable_object_id)||old.native_kind!==kind||current.native_kind!==kind)return fail();
 for(const [ref,anchor] of [[oldRef,old],[newRef,current]] as const){
  if(!/^source:codebase:[a-f0-9]{64}$/.test(ref.source_id)||ref.version_id!==anchor.manifest_hash||ref.document_id!==null||ref.content_fragment_id!=='fragment:codebase:'+digest([ref.source_id,anchor.stable_object_id])||anchor.file_hash===null)return fail();
 }
 if(['File','Module'].includes(kind)&&old.file_hash!==current.file_hash)return fail();
 const proof={kind:'code-identity/1',old_id:node.id,new_id:current.stable_object_id,old_source:oldRef.source_id,old_fragment:oldRef.content_fragment_id,new_fragment:newRef.content_fragment_id,old_origin:{id:node.id,type:node.type,label:node.label,path:p.path,native_kind:p.native_kind,qualified_name:p.qualified_name,signature:p.signature},comparison:['File','Module'].includes(kind)?'equal_file_hash':'equal_syntactic_body_ignoring_declared_name'};
 if(candidate.changeId!=='candidate:code-identity:'+digest([newRef.source_id,proof]))return fail();
 return oldRef;
}

/** JSON.parse handles syntax; this pass rejects duplicate object keys before parsing loses them. */
export function strictProcessJson(text:string):unknown {
 const stack:Array<{object:boolean;keys:Set<string>}>=[];
 for(let index=0;index<text.length;index++){
  const char=text[index];
  if(char==='{'||char==='[') stack.push({object:char==='{',keys:new Set()});
  else if(char==='}'||char===']') stack.pop();
  else if(char==='"'){
   const start=index;
   for(index++;index<text.length;index++) {if(text[index]==='\\')index++;else if(text[index]==='"')break;}
   if(index>=text.length)throw new BoundaryError(400);
   let after=index+1;while(/\s/.test(text[after]??'')&&after<text.length)after++;
   if(text[after]===':'&&stack.at(-1)?.object){
    const key=JSON.parse(text.slice(start,index+1)) as string;
    const keys=stack.at(-1)!.keys;if(keys.has(key))throw new BoundaryError(400);keys.add(key);
   }
  }
 }
 return JSON.parse(text);
}
async function boundedJson(body:ReadableStream<Uint8Array>|null,length:string|null):Promise<unknown>{
 if(!body || (length!==null && (!/^\d+$/.test(length)||Number(length)>MAX_BODY)))throw new BoundaryError(400);
 const reader=body.getReader();const chunks:Uint8Array[]=[];let size=0;
 try {
  while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>MAX_BODY){await reader.cancel();throw new BoundaryError(400);}chunks.push(part.value);}
 } finally {reader.releaseLock();}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 return strictProcessJson(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
}
async function input<T extends z.ZodType>(request:Request,schema:T):Promise<z.output<T>>{
 if(request.method!=='POST'||request.headers.get('content-type')?.split(';',1)[0]?.trim().toLowerCase()!=='application/json')throw new BoundaryError(400);
 try{return schema.parse(await boundedJson(request.body,request.headers.get('content-length')));}catch(error){if(error instanceof BoundaryError)throw error;throw new BoundaryError(400);}
}
function reference(request:Request,kind:'context'|'proof'){
 const value=request.headers.get(kind==='context'?'X-Family-AI-Context-Ref':'X-Family-Authorization-Ref');
 const pattern=kind==='context'?/^actor-context:[a-zA-Z0-9:_-]{1,220}$/:/^work-authorization:[a-f0-9]{64}$/;
 if(!value||!pattern.test(value))forbidden();return value!;
}
async function credential(callback:()=>Promise<string>|string){
 const value=await callback();if(!/^[\x21-\x7e]{16,4096}$/.test(value))throw new BoundaryError(503);return value;
}
function safeError(error:unknown):Response {
 const message=error instanceof Error?error.message:'';
 const status=error instanceof BoundaryError?error.status:
  ['FORBIDDEN','REVOKED','FAMILY_AUTHORIZATION_DENIED','FAMILY_LINK_REVOKED'].includes(message)?403:
  ['CONFLICT','SOURCE_BUSY','STALE_TRANSCRIPT','INCOMPLETE_TRANSCRIPT','IDEMPOTENCY_CONFLICT','REVISION_HASH_CONFLICT','STALE_LEASE'].includes(message)?409:503;
 return Response.json({error:status===400?'INVALID_REQUEST':status===403?'FORBIDDEN':status===409?'CONFLICT':'UNAVAILABLE'},{status,headers:{'Cache-Control':'no-store'}});
}
const output=(value:unknown)=>Response.json(value,{headers:{'Cache-Control':'no-store'}});
export const processIntegrationUnavailable=()=>safeError(new BoundaryError(503));
export type ProcessIntegrationOptions={
 sql:ConstructorParameters<typeof ProcessAccessRepository>[0];
 familyClient:Pick<ReturnType<typeof createProcessFamilyClient>,'identity'|'review'|'intent'> & Partial<Pick<ReturnType<typeof createProcessFamilyClient>,'whoRead'|'whoIntent'>>;
 meOrigin:string;meCredential:()=>Promise<string>|string;authorizeCredential:()=>Promise<string>|string;publicOrigin:string;
};

function reviewSources(command:ReviewCommand){
 const assessment=command.removalConfirmation?.assessment;
 return assessment?.scanScope==='document_blocks'?[assessment.baseSourceId,assessment.currentSourceId]:[command.sourceId];
}
export function makeProcessIntegrationHandlers(options:ProcessIntegrationOptions){
 if(/[?#\\]/.test(options.meOrigin)||/[?#\\]/.test(options.publicOrigin))throw new BoundaryError(503);
 const meOrigin=processServiceOrigin(options.meOrigin);
 const publicOrigin=processServiceOrigin(options.publicOrigin).origin;
 async function authorizeScope(request:Request,workflowId:string,action:'read'|'write'|'review',sources?:string[],command?:ReviewCommand|WhoReadCommand){
  const who=command?.graphNamespace==='me_who';
  if(who&&action==='write')forbidden();
  const context=action==='review'||who?undefined:reference(request,'context');
  const proof=action==='review'||who?reference(request,'proof'):undefined;
  const identity=()=>action==='review'?options.familyClient.review(command as ReviewCommand,proof!):
   who?(options.familyClient.whoRead?options.familyClient.whoRead(command as WhoReadCommand,proof!):forbidden()):options.familyClient.identity(context!);
  const access=new ProcessAccessRepository(options.sql,identity);
  const review=action==='review'?command as ReviewCommand:undefined;
  const params={workflowId,action,sourceIds:sources,reviewCommandHash:review?digest(review):undefined,...(who?{requirePrivateWho:true}:{}),...(review?.removalConfirmation?.assessment.scanScope==='code_repository'?{requireCompletedCodeImports:true}:{}),...(review?.removalConfirmation?.assessment.scanScope==='document_blocks'?{documentRemovalAssessment:review.removalConfirmation.assessment}:{})};
  const parse=(raw:unknown)=>{
   const base=processScopeAuthorizationSchema.parse(raw);
   // A verified purpose/hash-bound personal proof is required before this
   // projection; ordinary context authorization never reaches this branch.
   return who?whoScopeAuthorizationSchema.parse({...base,graphNamespace:'me_who',actorKind:'person',subjectRootId:'who:user:'+digest([base.familyRef,base.personRef,workflowId]),readCommandHash:action==='read'?digest(command):null}):base;
  };
  const scope=parse(await access.authorize(params));
  if(scope.workflowId!==workflowId || scope.action!==action || (action==='review'&&(scope.actorKind!=='person'||scope.reviewCommandHash!==digest(command))))forbidden();
  if(sources && (scope.allowedSourceIds.length!==sources.length || sources.some(source=>!new Set<string>(scope.allowedSourceIds).has(source))))forbidden();
  async function live(){
   const current=parse(await access.authorize(params));
   const stable=(value:typeof scope)=>{const {actorContextRef,...authority}=value;void actorContextRef;return canonicalIntegrationJson(authority);};
   if(stable(current)!==stable(scope))forbidden();
   return {familyRef:current.familyRef,personRef:current.personRef,actorContextRef:current.actorContextRef};
  }
  return {scope,live,context,proof};
 }
 async function me(path:string,body:unknown,headers:Record<string,string>,allowAbsent=false){
  try {
   const response=await fetch(new URL(path,meOrigin),{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+await credential(options.meCredential),...headers},body:canonicalIntegrationJson(body),redirect:'error',cache:'no-store',signal:AbortSignal.timeout(30000)});
   if(allowAbsent&&response.status===404)return null;
   if(!response.ok)throw new BoundaryError(response.status===403?403:response.status===409?409:503);
   return await boundedJson(response.body,response.headers.get('content-length'));
  }catch(error){if(error instanceof BoundaryError && (error.status===403||error.status===409))throw error;throw new BoundaryError(503);}
 }
 const guarded=(handler:(request:Request)=>Promise<Response>)=>async(request:Request)=>{try{return await handler(request);}catch(error){return safeError(error);}};
 return {
  documentExport:guarded(async request=>{
   const expected=Buffer.from('Bearer '+await credential(options.authorizeCredential)),actual=Buffer.from(request.headers.get('authorization')??'');if(actual.length!==expected.length||!timingSafeEqual(actual,expected))forbidden();
   const body=await input(request,documentSourceExportRequestSchema),granted=await authorizeScope(request,body.workflowId,'read',[`canvas:artifact:${body.artifactId}`]);
   const result=await new CanvasProposalRepository(options.sql,granted.live).exportDocumentSource(body);await granted.live();return output(result);
  }),
  documentImport:guarded(async request=>{
   const body=await input(request,documentSourceImportRequestSchema),granted=await authorizeScope(request,body.workflowId,'write',[`canvas:artifact:${body.artifactId}`]),repository=new DocumentImportRepository(options.sql,granted.live);
   const reserved=await repository.reserve(body);if(reserved.state==='completed'){await granted.live();return output(reserved.receipt);}
   await granted.live();const receipt=documentSourceImportReceiptSchema.parse(await me('/api/v1/document-sources/import',body,{'X-Family-AI-Context-Ref':granted.context!}));await granted.live();const result=await repository.acknowledge(body,receipt);await granted.live();return output(result);
  }),
  documentEvidence:guarded(async request=>{
   const body=await input(request,documentSourceEvidenceRequestSchema),anchor=body.anchor.value,granted=await authorizeScope(request,anchor.workflow_id,'read',[anchor.source_id]);const result=await new CanvasProposalRepository(options.sql,granted.live).documentSourceEvidence(body);await granted.live();return output(result);
  }),
  codeSources:guarded(async request=>{
   const body=await input(request,codeSourceListRequestSchema);
   const granted=await authorizeScope(request,body.workflowId,'read');
   const repository=new CodeSourceRepository(options.sql,granted.live);
   const result=codeSourceListResponseSchema.parse({...body,sources:await repository.list(body.workflowId)});
   await granted.live();return output(result);
  }),
  codeImport:guarded(async request=>{
   const body=await input(request,codeImportRequestSchema);
   const granted=await authorizeScope(request,body.workflowId,'write',[body.sourceId]);
   const repository=new CodeSourceRepository(options.sql,granted.live);
   let reserved=await repository.reserve({workflowId:body.workflowId,sourceId:body.sourceId,commandKey:body.commandKey});
   if(reserved.receipt){await granted.live();return output(reserved.receipt);}
   const headers={'X-Family-AI-Context-Ref':granted.context!};
   if(!reserved.artifact){
    await granted.live();
    const artifact=codePreparedArtifactSchema.parse(await me('/api/v1/code-sources/prepare',{...body,commandKey:reserved.prepareCommandKey},headers));
    if(artifact.workflowId!==body.workflowId||artifact.sourceId!==body.sourceId)throw new BoundaryError(503);
    reserved=await repository.prepared(body,artifact);
   }
   const artifact=reserved.artifact!;
   const publication=codePublishRequestSchema.parse({protocolVersion:1,workflowId:body.workflowId,sourceId:body.sourceId,artifactId:artifact.artifactId,sourceRevision:reserved.sourceRevision,baseSourceRevision:reserved.baseSourceRevision,manifestHash:artifact.manifestHash,contentHash:artifact.contentHash,commandKey:reserved.publishCommandKey});
   await granted.live();
   const receipt=codeImportReceiptSchema.parse(await me('/api/v1/code-sources/publish',publication,headers));
   if(receipt.workflowId!==body.workflowId||receipt.sourceId!==body.sourceId||receipt.sourceRevision!==reserved.sourceRevision||receipt.artifactId!==artifact.artifactId||receipt.manifestHash!==artifact.manifestHash||receipt.contentHash!==artifact.contentHash)throw new BoundaryError(503);
   await granted.live();const result=await repository.complete(body,receipt);
   await granted.live();return output(result);
  }),
  codeEvidence:guarded(async request=>{
   const body=await input(request,codeEvidenceRequestSchema);
   const granted=await authorizeScope(request,body.workflowId,'read',[body.sourceId]);
   const repository=new CodeSourceRepository(options.sql,granted.live);
   await repository.assertVersion(body);await granted.live();
   const result=codeEvidenceResponseSchema.parse(await me('/api/v1/code-sources/evidence',body,{'X-Family-AI-Context-Ref':granted.context!}));
   if(canonicalIntegrationJson(codeEvidenceRequestSchema.parse(Object.fromEntries(Object.keys(body).map(key=>[key,result[key as keyof typeof result]]))))!==canonicalIntegrationJson(body)||digest(result.structure)!==body.fragmentHash||result.file!==null&&createHash('sha256').update(result.file.text,'utf8').digest('hex')!==result.file.fileHash)throw new BoundaryError(503);
   if(result.relatedFiles?.some(file=>createHash('sha256').update(file.text,'utf8').digest('hex')!==file.fileHash))throw new BoundaryError(503);
   await repository.assertVersion(body);await granted.live();return output(result);
  }),
  authorize:guarded(async request=>{
   const expected=Buffer.from('Bearer '+await credential(options.authorizeCredential));
   const actual=Buffer.from(request.headers.get('authorization')??'');
   if(actual.length!==expected.length || !timingSafeEqual(actual,expected))forbidden();
   const body=await input(request,authorizeSchema);
   if(body.action==='review'&&(body.command.workflowId!==body.workflowId || (body.sourceIds && (body.sourceIds.length!==reviewSources(body.command).length || body.sourceIds.some(id=>!reviewSources(body.command).includes(id))))))throw new BoundaryError(400);
   if('graphNamespace' in body&&body.graphNamespace==='me_who'&&(!('command' in body)||body.command.graphNamespace!=='me_who'))throw new BoundaryError(400);
   if(body.action==='read'&&'command' in body&&(body.command.workflowId!==body.workflowId||canonicalIntegrationJson(body.command.sourceIds??null)!==canonicalIntegrationJson(body.sourceIds??null)))throw new BoundaryError(400);
   const granted=await authorizeScope(request,body.workflowId,body.action,body.action==='review'?reviewSources(body.command):body.sourceIds,'command' in body?body.command:undefined);
   await granted.live();return output(granted.scope);
  }),
  snapshot:guarded(async request=>{
   const body=await input(request,snapshotSchema);
   const granted=await authorizeScope(request,body.workflowId,'write',[`canvas:session:${body.sessionId}`]);
   const repository=new ProcessSourceRepository(options.sql,granted.live);
   const result=await repository.snapshot(body);
   canvasProcessSnapshotSchema.parse(result.snapshot);
   await granted.live();return output(result);
  }),
  scanSnapshot:guarded(async request=>{
   const body=await input(request,snapshotSchema);
   const granted=await authorizeScope(request,body.workflowId,'write',[`canvas:session:${body.sessionId}`]);
   const repository=new ProcessSourceRepository(options.sql,granted.live);
   const result=await repository.pendingSnapshot(body)??await repository.snapshot(body);
   canvasProcessSnapshotSchema.parse(result.snapshot);
   await granted.live();return output(result);
  }),
  scanDispatch:guarded(async request=>{
   const body=await input(request,dispatchSchema);
   const granted=await authorizeScope(request,body.workflowId,'write',[`canvas:session:${body.sessionId}`]);
   const repository=new ProcessSourceRepository(options.sql,granted.live);
   const expected={workflowId:body.workflowId,sessionId:body.sessionId};
   const lease=await repository.claim(body.eventId,expected);
   try {
    const stored=lease??await repository.deliveredSnapshot(body.eventId,expected);
    if(!stored)throw new BoundaryError(409);
    const snapshot=canvasProcessSnapshotSchema.parse(stored.snapshot);
    if(stored.eventId!==body.eventId||snapshot.workflowId!==body.workflowId||snapshot.sessionId!==body.sessionId)forbidden();
    const first=await repository.scanPage(body.eventId,expected),manifest=scanManifest(first);
    const headers={'X-Family-AI-Context-Ref':granted.context!};
    const status=await me('/api/v1/process-scans/status',manifest,headers,true);
    let receipt=status===null?null:validateScanReceipt(status,snapshot,manifest);
    if(!receipt||('state' in receipt&&receipt.state==='pending')){
     if(!lease)throw new BoundaryError(409);
     // Full staged count is pending finalization: resubmit the exact terminal page.
     const cursor=receipt&&'state' in receipt?(receipt.progress.nextCursor??receiptPage(snapshot,manifest,receipt.pageOffset).cursor):null;
     const page=cursor===null?first:await repository.scanPage(body.eventId,expected,cursor);
     if(canonicalIntegrationJson(scanManifest(page))!==canonicalIntegrationJson(manifest))forbidden();
     await granted.live();
     receipt=validateScanReceipt(await me('/api/v1/process-scans/pages',page,headers),snapshot,manifest);
     if(!('state' in receipt)||receipt.pageOffset!==page.offset||receipt.pagePayloadHash!==digestPage(page))throw new BoundaryError(503);
    }
    await granted.live();
    if(lease){if('state' in receipt&&receipt.state==='pending')await repository.fail(body.eventId,lease.leaseToken);else await repository.ack(body.eventId,lease.leaseToken);}
    return output(receipt);
   }catch(error){if(lease)try{await repository.fail(body.eventId,lease.leaseToken);}catch{/* Retain expired/revoked work for authorized recovery. */}throw error;}
  }),
  dispatch:guarded(async request=>{
   const body=await input(request,dispatchSchema);
   const granted=await authorizeScope(request,body.workflowId,'write',[`canvas:session:${body.sessionId}`]);
   const repository=new ProcessSourceRepository(options.sql,granted.live);
   const lease=await repository.claim(body.eventId,{workflowId:body.workflowId,sessionId:body.sessionId});
   if(!lease){
    const delivered=await repository.deliveredSnapshot(body.eventId,{workflowId:body.workflowId,sessionId:body.sessionId});
    if(!delivered)throw new BoundaryError(409);
    const snapshot=canvasProcessSnapshotSchema.parse(delivered.snapshot);
    if(snapshot.workflowId!==body.workflowId||snapshot.sessionId!==body.sessionId||snapshot.sourceId!==`canvas:session:${body.sessionId}`)forbidden();
    await granted.live();
    const receipt=processImportReceiptSchema.parse(await me('/api/v1/process-sources',{protocolVersion:1,eventId:body.eventId,snapshot},{'X-Family-AI-Context-Ref':granted.context!}));
    if(receipt.eventId!==body.eventId||receipt.sourceId!==snapshot.sourceId||receipt.sourceRevision!==snapshot.sourceRevision||receipt.contentHash!==snapshot.contentHash)throw new BoundaryError(503);
    await granted.live();return output(receipt);
   }
   try {
    const snapshot=canvasProcessSnapshotSchema.parse(lease.snapshot);
    if(lease.eventId!==body.eventId || snapshot.workflowId!==body.workflowId || snapshot.sessionId!==body.sessionId || snapshot.sourceId!==`canvas:session:${body.sessionId}`)forbidden();
    await granted.live();
    const receipt=processImportReceiptSchema.parse(await me('/api/v1/process-sources',{protocolVersion:1,eventId:body.eventId,snapshot},{'X-Family-AI-Context-Ref':granted.context!}));
    if(receipt.eventId!==body.eventId||receipt.sourceId!==snapshot.sourceId||receipt.sourceRevision!==snapshot.sourceRevision||receipt.contentHash!==snapshot.contentHash)throw new BoundaryError(503);
    await granted.live();await repository.ack(body.eventId,lease.leaseToken);return output(receipt);
   }catch(error){try{await repository.fail(body.eventId,lease.leaseToken);}catch{/* Revoked actors cannot settle the lease. */}throw error;}
  }),
  whoIntent:guarded(async request=>{
   if(request.headers.get('origin')!==publicOrigin)forbidden();
   const body=await input(request,whoReadIntentRequestSchema);
   const raw=request.headers.get('cookie')??'';
   const pairs=raw.split(';').map(value=>value.trim()).filter(value=>['family_ai_web_entry_session_ref','family_ai_web_entry_token'].includes(value.split('=')[0]!));
   if(pairs.length!==2||new Set(pairs.map(value=>value.split('=')[0])).size!==2||pairs.some(value=>value.indexOf('=')<0||!value.slice(value.indexOf('=')+1)||value.length>12000||!/^[\x21-\x3a\x3c-\x7e]+$/.test(value)))forbidden();
   if(!options.familyClient.whoIntent)forbidden();
   const proof=await options.familyClient.whoIntent!(body,pairs.join('; '));
   const headers=new Headers(request.headers);headers.set('X-Family-Authorization-Ref',proof.authorizationRef);
   const check=new Request(request.url,{method:'POST',headers});
   const granted=await authorizeScope(check,body.command.workflowId,'read',body.command.sourceIds,body.command);
   await granted.live();return output(proof);
  }),
  whoGraph:guarded(async request=>{
   const body=await input(request,whoReadCommandSchema);
   const granted=await authorizeScope(request,body.workflowId,'read',body.sourceIds,body);
   const result=scopedWhoGraphSliceSchema.parse(await me('/api/v1/who-slices',body,{'X-Family-Authorization-Ref':granted.proof!}));
   if(!('subjectRootId' in granted.scope)||result.workflowId!==body.workflowId||result.subjectRootId!==granted.scope.subjectRootId||result.sourceWatermarks.some(w=>!granted.scope.allowedSourceIds.includes(w.sourceId)))throw new BoundaryError(503);
   await granted.live();return output(result);
  }),
  intent:guarded(async request=>{
   if(request.headers.get('origin')!==publicOrigin)forbidden();
   const body=await input(request,reviewIntentRequestSchema);
   const raw=request.headers.get('cookie')??'';
   const pairs=raw.split(';').map(value=>value.trim()).filter(value=>['family_ai_web_entry_session_ref','family_ai_web_entry_token'].includes(value.split('=')[0]!));
   if(pairs.length!==2||new Set(pairs.map(value=>value.split('=')[0])).size!==2||pairs.some(value=>value.indexOf('=')<0||!value.slice(value.indexOf('=')+1)||value.length>12000||!/^[\x21-\x3a\x3c-\x7e]+$/.test(value)))forbidden();
   if(body.command.removalConfirmation?.assessment.scanScope==='code_repository'){
    const preflight=await authorizeScope(request,body.command.workflowId,'write',[body.command.sourceId]);
    const pending=await new CodeSourceRepository(options.sql,preflight.live).pendingSources(body.command.workflowId);
    if(pending.includes(body.command.sourceId))forbidden();
    await preflight.live();
   }
   if(body.command.removalConfirmation?.assessment.scanScope==='document_blocks'){
    const assessment=body.command.removalConfirmation.assessment;
    const base=await authorizeScope(request,body.command.workflowId,'write',[assessment.baseSourceId]);
    const current=await authorizeScope(request,body.command.workflowId,'read',[assessment.currentSourceId]);
    const documents=new DocumentImportRepository(options.sql,async()=>{await current.live();return base.live();});
    await documents.assertRemovalAssessment(body.command.workflowId,assessment);
   }
   const proof=await options.familyClient.intent(body,pairs.join('; '));
   const headers=new Headers(request.headers);headers.set('X-Family-Authorization-Ref',proof.authorizationRef);
   const check=new Request(request.url,{method:'POST',headers});
   const granted=await authorizeScope(check,body.command.workflowId,'review',reviewSources(body.command),body.command);
   await granted.live();return output(proof);
  }),
  review:guarded(async request=>{
   const body=await input(request,reviewCommandSchema);
   const granted=await authorizeScope(request,body.workflowId,'review',reviewSources(body),body);
   const receipt=reviewReceiptSchema.parse(await me('/api/v1/reviews',body,{'X-Family-Authorization-Ref':granted.proof!}));
   const status=body.decision==='approve'?'approved':body.decision==='reject'?'rejected':'withdrawn';
   if(receipt.changeId!==body.changeId || receipt.payloadHash!==body.expectedPayloadHash||receipt.status!==status || (status==='rejected'?receipt.approvedObjectId!==null:receipt.approvedObjectId===null))throw new BoundaryError(503);
   if(receipt.status==='withdrawn'&&(body.decision==='withdraw_support'&&receipt.withdrawalEffect!=='support'||body.decision==='withdraw'&&receipt.withdrawalEffect==='support'))throw new BoundaryError(503);
   if(body.removalConfirmation&&(receipt.status!=='withdrawn'||receipt.removalProofHash!==body.removalConfirmation.assessment.proofHash))throw new BoundaryError(503);
   if((body.removalConfirmation?.assessment.scanScope==='code_repository'||body.removalConfirmation?.assessment.scanScope==='document_blocks')&&(receipt.status!=='withdrawn'||!body.removalConfirmation.assessment.targetObjectIds.includes(receipt.approvedObjectId!)))throw new BoundaryError(503);
   await granted.live();return output(receipt);
  }),
  graph:guarded(async request=>{
   const body=await input(request,graphSchema);
   const granted=await authorizeScope(request,body.workflowId,'read',body.sourceIds);
   const repository=granted.scope.allowedSourceIds.some(id=>id.startsWith('codebase:'))?new CodeSourceRepository(options.sql,granted.live):null;
   const completed=repository?await repository.completedWatermarks(body.workflowId):[];
   const pendingCodeSources=repository?await repository.pendingSources(body.workflowId):[];
   const versions=new Map(completed.map(row=>[row.sourceId,row]));
   const documents=granted.scope.allowedSourceIds.some(id=>id.startsWith('canvas:artifact:'))?new DocumentImportRepository(options.sql,granted.live):null;
   const completedDocuments=documents?await documents.completedDocumentWatermarks(body.workflowId):[],documentVersions=new Map(completedDocuments.map(row=>[row.sourceId,row]));
   const visible=granted.scope.allowedSourceIds.filter(id=>(!id.startsWith('codebase:')||versions.has(id as `codebase:${string}`))&&(!id.startsWith('canvas:artifact:')||documentVersions.has(id)));
   const slice=scopedGraphSliceSchema.parse(await me('/api/v1/graph-slices',{...body,sourceIds:visible},{'X-Family-AI-Context-Ref':granted.context!}));
   if(slice.workflowId!==body.workflowId||slice.sourceWatermarks.some(source=>!visible.includes(source.sourceId)))forbidden();
   for(const source of slice.sourceWatermarks){if(source.sourceId.startsWith('codebase:')){const local=versions.get(source.sourceId as `codebase:${string}`);if(!local||local.sourceRevision!==source.sourceRevision||local.contentHash!==source.contentHash)throw new BoundaryError(503);}}
   const docObjects=[...(slice.documentStructure?.nodes??[]),...(slice.documentStructure?.edges??[])];
   for(const source of [...slice.sourceWatermarks,...slice.candidates.map(v=>({...v,contentHash:v.sourceHash})),...slice.reviewHistory.map(v=>({...v,contentHash:v.sourceHash}))]){if(!visible.includes(source.sourceId))throw new BoundaryError(503);if(source.sourceId.startsWith('canvas:artifact:')){const local=documentVersions.get(source.sourceId);if(!local||local.sourceRevision!==source.sourceRevision||local.contentHash!==source.contentHash)throw new BoundaryError(503);}}
   if([...docObjects,...slice.graphSlice.nodes,...slice.graphSlice.edges,...(slice.reviewedCodeSuggestions??[])].some(fact=>fact.source_refs.length===0))throw new BoundaryError(503);
   const references=[...docObjects.flatMap(object=>object.source_refs),...slice.graphSlice.evidence_handles,...slice.graphSlice.nodes.flatMap(node=>node.source_refs),...slice.graphSlice.edges.flatMap(edge=>edge.source_refs),...(slice.reviewedCodeSuggestions??[]).flatMap(edge=>edge.source_refs)];
   if(references.some(ref=>{
    const anchor=ref.source_anchor.value;
    return ref.source_id.startsWith('canvas:session:') || typeof anchor.source_id!=='string'||!new Set<string>(granted.scope.allowedSourceIds).has(anchor.source_id)||anchor.workflow_id!==body.workflowId;
   }))throw new BoundaryError(503);
   const native=new CanvasProposalRepository(options.sql,granted.live),snapshots=new Map<string,DocumentSourceSnapshot>();
   const documentAnchors:unknown[]=[];
   for(const ref of references)if(ref.source_anchor.type==='document_structure')documentAnchors.push(ref.source_anchor);
   for(const candidate of slice.candidates){if(candidate.sourceId.startsWith('canvas:artifact:')){const payload=candidate.payload as {source_refs?:Array<{source_anchor:unknown}>};for(const ref of payload.source_refs??[])documentAnchors.push(ref.source_anchor);}}
   for(const raw of documentAnchors){const anchor=documentStructureAnchorSchema.parse(raw),a=anchor.value,local=documentVersions.get(a.source_id);if(!visible.includes(a.source_id)||!local||a.source_revision!==local.sourceRevision||a.snapshot_hash!==local.contentHash||a.workflow_id!==body.workflowId)throw new BoundaryError(503);
    let snapshot=snapshots.get(a.artifact_id);if(!snapshot){snapshot=await native.exportDocumentSource({protocolVersion:1,workflowId:body.workflowId,proposalId:a.proposal_id,artifactId:a.artifact_id,artifactHash:a.artifact_hash});snapshots.set(a.artifact_id,snapshot);}documentEvidenceFromSnapshot({protocolVersion:1,anchor},snapshot);
   }
   const provenance:CodeSourceProvenance[]=[...slice.candidates,...slice.reviewHistory].filter(value=>value.sourceId.startsWith('codebase:')).map(value=>({workflowId:body.workflowId,sourceId:value.sourceId,sourceRevision:value.sourceRevision,sourceHash:value.sourceHash}));
   const addAnchor=(raw:unknown,owner?:{sourceId:string;sourceRevision:number;sourceHash:string})=>{
    const anchor=codeStructureAnchorSchema.parse(raw).value;
    if(anchor.workflow_id!==body.workflowId||!visible.includes(anchor.source_id)||owner&&(anchor.source_id!==owner.sourceId||anchor.source_revision!==owner.sourceRevision||anchor.snapshot_hash!==owner.sourceHash))throw new BoundaryError(503);
    provenance.push({workflowId:body.workflowId,sourceId:anchor.source_id,sourceRevision:anchor.source_revision,sourceHash:anchor.snapshot_hash,manifestHash:anchor.manifest_hash});
   };
   for(const ref of references){if(ref.source_anchor.type==='code_structure')addAnchor(ref.source_anchor);}
   for(const candidate of slice.candidates){
    if(candidate.sourceId.startsWith('codebase:')&&digest(candidate.payload)!==candidate.expectedPayloadHash)throw new BoundaryError(503);
    const historicalIdentityRef=identityOldReference(candidate);
    // Payload is generic JSON in the transport; parse every contained code anchor before exposure.
    const pending:unknown[]=[candidate.payload];
    while(pending.length){const value=pending.pop();if(!value||typeof value!=='object')continue;
     if(Array.isArray(value)){pending.push(...value);continue;}
     const object=value as Record<string,unknown>;
     if(object.type==='code_structure'){addAnchor(object,candidate);continue;}
     if('source_anchor' in object){
      const anchor=object.source_anchor;
      if(candidate.sourceId.startsWith('codebase:')||anchor!==null&&typeof anchor==='object'&&!Array.isArray(anchor)&&(anchor as Record<string,unknown>).type==='code_structure'){
       const ref=scopedGraphSliceSchema.shape.graphSlice.shape.evidence_handles.element.parse(object);
       if(ref.source_anchor.type!=='code_structure'||ref.version_id!==ref.source_anchor.value.manifest_hash||ref.source_id.startsWith('canvas:session:'))throw new BoundaryError(503);
       const exactHistorical=historicalIdentityRef&&canonicalIntegrationJson(ref)===canonicalIntegrationJson(historicalIdentityRef);
       addAnchor(ref.source_anchor,exactHistorical?undefined:candidate);
      }else pending.push(anchor);
     }
     for(const [key,child] of Object.entries(object)){if(key!=='source_anchor')pending.push(child);}
    }
   }
   const codeAssessments=slice.reviewHistory.flatMap(history=>{const assessment=history.status==='approved'?history.removalAssessment:history.status==='withdrawn'?history.removalConfirmation?.assessment:undefined;return assessment?.scanScope==='code_repository'?[{sourceId:history.sourceId,assessment}]:[];});
   for(const {sourceId,assessment} of codeAssessments){
    provenance.push({workflowId:body.workflowId,sourceId,sourceRevision:assessment.baseSourceRevision,sourceHash:assessment.baseContentHash,manifestHash:assessment.baseManifestHash});
    provenance.push({workflowId:body.workflowId,sourceId,sourceRevision:assessment.sourceRevision,sourceHash:assessment.contentHash,manifestHash:assessment.manifestHash});
   }
   if(provenance.length){
    if(!repository)throw new BoundaryError(503);
    const receipts=await repository.assertProvenances([...new Map(provenance.map(value=>[canonicalIntegrationJson(value),value])).values()]);
    const exactVersions=new Map(receipts.map(receipt=>[`${receipt.sourceId}:${receipt.sourceRevision}`,receipt]));
    for(const {sourceId,assessment} of codeAssessments){
     const base=exactVersions.get(`${sourceId}:${assessment.baseSourceRevision}`),current=exactVersions.get(`${sourceId}:${assessment.sourceRevision}`);
     if(!base||!current||base.artifactId!==assessment.baseArtifactId||base.manifestHash!==assessment.baseManifestHash||base.contentHash!==assessment.baseContentHash||current.artifactId!==assessment.artifactId||current.manifestHash!==assessment.manifestHash||current.contentHash!==assessment.contentHash)throw new BoundaryError(503);
    }
   }
   if(repository&&canonicalIntegrationJson(await repository.completedWatermarks(body.workflowId))!==canonicalIntegrationJson(completed))forbidden();
   if(documents&&canonicalIntegrationJson(await documents.completedDocumentWatermarks(body.workflowId))!==canonicalIntegrationJson(completedDocuments))forbidden();
   const finalPendingCodeSources=repository?await repository.pendingSources(body.workflowId):[];
   const pendingCode=new Set([...pendingCodeSources,...finalPendingCodeSources]);
   // Pending publication is not a loss of read authority. Keep history, omit only the absence-confirmation offer.
   const reviewed:typeof slice={...slice,reviewHistory:slice.reviewHistory.map(item=>{
    if(item.status!=='approved'||item.removalAssessment?.scanScope!=='code_repository'||!pendingCode.has(item.sourceId))return item;
    const {removalAssessment,...history}=item;void removalAssessment;return history;
   })};
   await granted.live();
   const documentOffers=reviewed.reviewHistory.flatMap(item=>item.status==='approved'&&item.removalAssessment?.scanScope==='document_blocks'?[item.removalAssessment]:[]);
   if(documentOffers.length){
    if(!documents)throw new BoundaryError(503);
    const fresh=await documents.currentRemovalAssessments(body.workflowId,documentOffers);let index=0;
    return output({...reviewed,reviewHistory:reviewed.reviewHistory.map(item=>{
     if(item.status!=='approved'||item.removalAssessment?.scanScope!=='document_blocks')return item;
     if(fresh[index++])return item;const {removalAssessment,...history}=item;void removalAssessment;return history;
    })});
   }
   return output(reviewed);
  }),
 };
}
