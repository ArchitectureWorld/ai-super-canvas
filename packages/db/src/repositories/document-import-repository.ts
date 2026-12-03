import type postgres from 'postgres';
import {documentRemovalAssessmentSchema,canonicalIntegrationJson,documentSourceExportRequestSchema,documentSourceImportRequestSchema,documentSourceImportReceiptSchema,resolveDocumentReferences,type DocumentSourceExportRequest,type DocumentSourceImportRequest,type DocumentSourceImportReceipt,type DocumentSourceSnapshot} from '@ai-super-canvas/core';
import {assertAcceptedDocumentHead,acceptedDocumentSnapshot,acceptedDocumentSources,type CanvasDocumentImportMetadata} from './canvas-proposal-repository';
import type {ProcessAccessIdentity} from './process-access-repository';
import {randomUUID} from 'node:crypto';
export type DocumentImportReservation=CanvasDocumentImportMetadata;
const same=(a:unknown,b:unknown)=>canonicalIntegrationJson(a)===canonicalIntegrationJson(b);
const identity=(a:ProcessAccessIdentity)=>[a.familyRef,a.personRef,a.sourceWorkUri??null];
const exportRequest=(input:DocumentSourceImportRequest):DocumentSourceExportRequest=>{const {commandKey,...request}=input;void commandKey;return request;};
export type DocumentRemovalAssessment=ReturnType<typeof documentRemovalAssessmentSchema.parse>;
/** Runs under the caller's Workflow lock, after its live identity proof. */
export async function assertDocumentRemovalAssessment(tx:postgres.TransactionSql,actor:ProcessAccessIdentity,workflowId:string,raw:DocumentRemovalAssessment,baseWrite=false,latest=true){
 const parsed=documentRemovalAssessmentSchema.safeParse(raw);if(!parsed.success)throw new Error('FORBIDDEN');const a=parsed.data;
 const snapshots:DocumentSourceSnapshot[]=[];
 for(const [artifactId,contentHash,write] of [[a.baseArtifactId,a.baseContentHash,baseWrite],[a.artifactId,a.contentHash,false]] as const){
  const [row]=await tx`SELECT * FROM document_imports WHERE workflow_id=${workflowId} AND artifact_id=${artifactId} AND artifact_hash=${contentHash} AND family_ref=${actor.familyRef} AND person_ref=${actor.personRef} AND state='completed'`;
  if(!row)throw new Error('FORBIDDEN');const request=documentSourceImportRequestSchema.safeParse(row.request_json);if(!request.success)throw new Error('FORBIDDEN');const input=request.data;
  if(input.workflowId!==workflowId||input.artifactId!==artifactId||input.artifactHash!==contentHash||row.proposal_id!==input.proposalId||row.command_key!==input.commandKey)throw new Error('FORBIDDEN');
  const snapshot=await acceptedDocumentSnapshot(tx,actor,exportRequest(input),write),receipt=documentSourceImportReceiptSchema.safeParse(row.receipt_json);if(!receipt.success)throw new Error('FORBIDDEN');
  const {runId,...fields}=receipt.data;void runId;
  const expected={...input,sourceId:snapshot.sourceId,sourceRevision:snapshot.sourceRevision,snapshotHash:snapshot.snapshotHash,documentId:snapshot.document.documentId,documentRevision:snapshot.document.documentRevision,artifactRevision:snapshot.artifactRevision,acceptedTrunkRevisionId:snapshot.acceptedTrunkRevisionId,candidateCount:1+2*snapshot.document.blocks.length+resolveDocumentReferences(snapshot.document).filter(r=>r.target!==null).length,fragmentCount:1+snapshot.document.blocks.length,status:'completed',verification:'unverified'};
  if(!same(fields,expected))throw new Error('FORBIDDEN');snapshots.push(snapshot);
 }
 const [base,current]=snapshots as [DocumentSourceSnapshot,DocumentSourceSnapshot];
 if(base.sourceId!==a.baseSourceId||current.sourceId!==a.currentSourceId||base.sourceRevision!==a.baseSourceRevision||current.sourceRevision!==a.sourceRevision||base.document.documentId!==a.documentId||current.document.documentId!==a.documentId||base.document.documentRevision!==a.baseDocumentRevision||current.document.documentRevision!==a.documentRevision||current.document.previousArtifactId!==base.artifactId||current.previousArtifactHash!==base.artifactHash||base.document.blocks.length!==a.baseExpectedCount||current.document.blocks.length!==a.expectedCount||a.receivedCount!==current.document.blocks.length)throw new Error('FORBIDDEN');
 const currentIds=new Set(current.document.blocks.map(block=>block.id)),missing=base.document.blocks.map(block=>block.id).filter(id=>!currentIds.has(id)).sort();
 if(!same([...a.missingBlockIds].sort(),missing)||a.targetBlockIds.some(id=>!missing.includes(id))||!same([...a.targetObjectIds].sort(),a.targetBlockIds.map(id=>`document:artifact:${base.artifactId}:block:${id}`).sort()))throw new Error('FORBIDDEN');
 if(latest)await assertAcceptedDocumentHead(tx,workflowId,current);
 return {base,current};
}
/** One durable key per immutable native publication. No network operation runs under a DB lock. */
export class DocumentImportRepository {
 constructor(private readonly sql:postgres.Sql,private readonly revalidate:()=>Promise<ProcessAccessIdentity>){}
 private async proof(){const actor=await this.revalidate();if(!same(identity(actor),identity(await this.revalidate())))throw new Error('FORBIDDEN');return actor;}
 private async authority(tx:postgres.TransactionSql,actor:ProcessAccessIdentity,workflowId:string,write=false){
  if(write)await tx`SELECT id FROM workflows WHERE id=${workflowId} FOR NO KEY UPDATE`;else await tx`SELECT id FROM workflows WHERE id=${workflowId} FOR SHARE`;
  const [row]=await tx`SELECT w.acl_version,w.workspace_id,l.account_id FROM workflows w JOIN family_workflow_links l ON l.workflow_id=w.id WHERE w.id=${workflowId} AND w.created_by_account_id=l.account_id AND w.status IN ('active','dormant') AND l.status='active' AND l.family_ref=${actor.familyRef} AND l.person_ref=${actor.personRef}`;if(!row)throw new Error('FORBIDDEN');return row;
 }
 private validateReceipt(input:DocumentSourceImportRequest,snapshot:DocumentSourceSnapshot,raw:unknown){
  const parsed=documentSourceImportReceiptSchema.safeParse(raw);if(!parsed.success)throw new Error('CONFLICT');const receipt=parsed.data;
  const expected={...input,sourceId:snapshot.sourceId,sourceRevision:snapshot.sourceRevision,snapshotHash:snapshot.snapshotHash,documentId:snapshot.document.documentId,documentRevision:snapshot.document.documentRevision,artifactRevision:snapshot.artifactRevision,acceptedTrunkRevisionId:snapshot.acceptedTrunkRevisionId,candidateCount:1+2*snapshot.document.blocks.length+resolveDocumentReferences(snapshot.document).filter(r=>r.target!==null).length,fragmentCount:1+snapshot.document.blocks.length,status:'completed',verification:'unverified'};
  const {runId,...fields}=receipt;void runId;if(!same(fields,expected))throw new Error('CONFLICT');return receipt;
 }
 private stored(row:postgres.Row,input:DocumentSourceExportRequest,snapshot:DocumentSourceSnapshot):DocumentImportReservation{
  const request=documentSourceImportRequestSchema.parse(row.request_json);if(!same(exportRequest(request),input)||row.workflow_id!==input.workflowId||row.proposal_id!==input.proposalId||row.artifact_id!==input.artifactId||row.artifact_hash!==input.artifactHash||row.command_key!==request.commandKey)throw new Error('CONFLICT');
  if(row.state==='reserved'&&row.receipt_json===null)return {request,state:'reserved',receipt:null};
  if(row.state==='completed'&&row.receipt_json!==null)return {request,state:'completed',receipt:this.validateReceipt(request,snapshot,row.receipt_json)};throw new Error('CONFLICT');
 }
 private async selected(tx:postgres.TransactionSql,actor:ProcessAccessIdentity,input:DocumentSourceExportRequest){const [row]=await tx`SELECT * FROM document_imports WHERE workflow_id=${input.workflowId} AND artifact_id=${input.artifactId} AND family_ref=${actor.familyRef} AND person_ref=${actor.personRef}`;return row;}
 private async predecessor(tx:postgres.TransactionSql,actor:ProcessAccessIdentity,snapshot:DocumentSourceSnapshot){
  if(!snapshot.document.previousArtifactId)return;
  const [row]=await tx`SELECT * FROM document_imports WHERE workflow_id=${snapshot.workflowId} AND artifact_id=${snapshot.document.previousArtifactId} AND artifact_hash=${snapshot.previousArtifactHash!} AND family_ref=${actor.familyRef} AND person_ref=${actor.personRef} AND state='completed'`;
  if(!row)throw new Error('CONFLICT');const request=documentSourceImportRequestSchema.parse(row.request_json),input=exportRequest(request);const previous=await acceptedDocumentSnapshot(tx,actor,input);this.stored(row,input,previous);
  if(previous.document.documentId!==snapshot.document.documentId||previous.document.documentRevision+1!==snapshot.document.documentRevision)throw new Error('CONFLICT');
 }
 private async finish<T>(actor:ProcessAccessIdentity,input:DocumentSourceExportRequest,epoch:number,write:boolean,result:T):Promise<T>{
  const current=await this.revalidate();if(!same(identity(actor),identity(current)))throw new Error('FORBIDDEN');
  await this.sql.begin(async tx=>{const w=await this.authority(tx,current,input.workflowId);if(Number(w.acl_version)!==epoch)throw new Error('FORBIDDEN');const snapshot=await acceptedDocumentSnapshot(tx,current,input,write);if(write)await this.predecessor(tx,current,snapshot);});return result;
 }
 async lookup(raw:DocumentSourceExportRequest):Promise<DocumentImportReservation|null>{
  const input=documentSourceExportRequestSchema.parse(raw),actor=await this.proof();let epoch=0;const result=await this.sql.begin(async tx=>{epoch=Number((await this.authority(tx,actor,input.workflowId)).acl_version);const snapshot=await acceptedDocumentSnapshot(tx,actor,input);const row=await this.selected(tx,actor,input);return row?this.stored(row,input,snapshot):null;});return this.finish(actor,input,epoch,false,result);
 }
 async reserve(raw:DocumentSourceImportRequest):Promise<DocumentImportReservation>{
  const input=documentSourceImportRequestSchema.parse(raw),request=exportRequest(input),actor=await this.proof();let epoch=0;
  const result=await this.sql.begin(async tx=>{const workflow=await this.authority(tx,actor,input.workflowId,true);epoch=Number(workflow.acl_version);const snapshot=await acceptedDocumentSnapshot(tx,actor,request,true);await this.predecessor(tx,actor,snapshot);
   const [key]=await tx`SELECT request_json FROM document_imports WHERE workflow_id=${input.workflowId} AND family_ref=${actor.familyRef} AND person_ref=${actor.personRef} AND command_key=${input.commandKey}`;if(key&&!same(key.request_json,input))throw new Error('CONFLICT');
   const row=await this.selected(tx,actor,request);if(row){const stored=this.stored(row,request,snapshot);if(!same(stored.request,input))throw new Error('CONFLICT');return stored;}
   await tx`INSERT INTO document_imports(workflow_id,proposal_id,artifact_id,artifact_hash,family_ref,person_ref,command_key,request_json,state) VALUES(${input.workflowId},${input.proposalId},${input.artifactId},${input.artifactHash},${actor.familyRef},${actor.personRef},${input.commandKey},${tx.json(input)},'reserved')`;return {request:input,state:'reserved' as const,receipt:null};
  });return this.finish(actor,request,epoch,true,result);
 }
 async acknowledge(raw:DocumentSourceImportRequest,rawReceipt:DocumentSourceImportReceipt):Promise<DocumentSourceImportReceipt>{
  const input=documentSourceImportRequestSchema.parse(raw),request=exportRequest(input),actor=await this.proof();let epoch=0;
  const result=await this.sql.begin(async tx=>{const workflow=await this.authority(tx,actor,input.workflowId,true);epoch=Number(workflow.acl_version);const snapshot=await acceptedDocumentSnapshot(tx,actor,request,true);await this.predecessor(tx,actor,snapshot);const row=await this.selected(tx,actor,request);if(!row)throw new Error('CONFLICT');const stored=this.stored(row,request,snapshot);if(!same(stored.request,input))throw new Error('CONFLICT');const receipt=this.validateReceipt(input,snapshot,rawReceipt);
   if(stored.state==='completed'){if(!same(stored.receipt,receipt))throw new Error('CONFLICT');return stored.receipt;}
   await tx`UPDATE document_imports SET state='completed',receipt_json=${tx.json(receipt)} WHERE workflow_id=${input.workflowId} AND artifact_id=${input.artifactId} AND family_ref=${actor.familyRef} AND person_ref=${actor.personRef}`;
   const [sequence]=await tx`SELECT coalesce(max(aggregate_sequence),0)+1 AS next FROM domain_events WHERE aggregate_type='workflow' AND aggregate_id=${input.workflowId}`;
   await tx`INSERT INTO domain_events(id,account_id,workspace_id,workflow_id,aggregate_type,aggregate_id,aggregate_sequence,event_type,event_version,payload,occurred_at) VALUES(${randomUUID()},${workflow.account_id},${workflow.workspace_id},${input.workflowId},'workflow',${input.workflowId},${sequence!.next},'document.source.imported',1,${tx.json({sourceSessionId:snapshot.source.sessionId,sourceId:receipt.sourceId,sourceRevision:receipt.sourceRevision,proposalId:receipt.proposalId,artifactId:receipt.artifactId,artifactHash:receipt.artifactHash,acceptedTrunkRevisionId:receipt.acceptedTrunkRevisionId})},now())`;return receipt;
  });return this.finish(actor,request,epoch,true,result);
 }
 async assertRemovalAssessment(workflowId:string,assessment:DocumentRemovalAssessment,latest=true):Promise<void>{
  const actor=await this.proof();let epoch=0;
  await this.sql.begin(async tx=>{epoch=Number((await this.authority(tx,actor,workflowId)).acl_version);await assertDocumentRemovalAssessment(tx,actor,workflowId,assessment,false,latest);});
  const current=await this.revalidate();if(!same(identity(actor),identity(current)))throw new Error('FORBIDDEN');
  await this.sql.begin(async tx=>{if(Number((await this.authority(tx,current,workflowId)).acl_version)!==epoch)throw new Error('FORBIDDEN');await assertDocumentRemovalAssessment(tx,current,workflowId,assessment,false,latest);});
 }
 /** Last graph response fence: one remote proof, then one native epoch for all offers. */
 async currentRemovalAssessments(workflowId:string,assessments:DocumentRemovalAssessment[]):Promise<boolean[]>{
  const actor=await this.proof();
  return this.sql.begin(async tx=>{await this.authority(tx,actor,workflowId);const current:boolean[]=[];
   for(const assessment of assessments){try{await assertDocumentRemovalAssessment(tx,actor,workflowId,assessment,true);current.push(true);}catch(error){if(!(error instanceof Error)||!['FORBIDDEN','INVALID_CONTENT'].includes(error.message))throw error;current.push(false);}}
   return current;
  });
 }
 async completedDocumentWatermarks(workflowId:string):Promise<Array<{sourceId:string;sourceRevision:number;contentHash:string}>>{
  const actor=await this.proof();let epoch=0;
  const read=async(tx:postgres.TransactionSql)=>{const snapshots=await acceptedDocumentSources(tx,actor,workflowId),rows=await tx`SELECT * FROM document_imports WHERE workflow_id=${workflowId} AND family_ref=${actor.familyRef} AND person_ref=${actor.personRef} AND state='completed'`;return snapshots.flatMap(snapshot=>{const row=rows.find(row=>row.artifact_id===snapshot.artifactId);if(!row)return [];const stored=this.stored(row,documentSourceExportRequestSchema.parse(Object.fromEntries(['protocolVersion','workflowId','proposalId','artifactId','artifactHash'].map(key=>[key,snapshot[key as keyof typeof snapshot]]))),snapshot);if(stored.state!=='completed')throw new Error('CONFLICT');return [{sourceId:snapshot.sourceId,sourceRevision:snapshot.sourceRevision,contentHash:snapshot.artifactHash}];});};
  const result=await this.sql.begin(async tx=>{epoch=Number((await this.authority(tx,actor,workflowId)).acl_version);return read(tx);});const current=await this.revalidate();if(!same(identity(actor),identity(current)))throw new Error('FORBIDDEN');await this.sql.begin(async tx=>{if(Number((await this.authority(tx,current,workflowId)).acl_version)!==epoch||!same(await read(tx),result))throw new Error('FORBIDDEN');});return result;
 }
}
