import {createHash,randomUUID} from 'node:crypto';
import type postgres from 'postgres';
import {z} from 'zod';
import {canonicalIntegrationJson,codePrepareRequestSchema,codePreparedArtifactSchema,codeImportReceiptSchema,codeEvidenceRequestSchema,codebaseSourceIdSchema,type CodePreparedArtifact,type CodeImportReceipt,type CodeEvidenceRequest} from '@ai-super-canvas/core';
import type {ProcessAccessIdentity} from './process-access-repository';
export type CodeImportCommand={workflowId:string;sourceId:string;commandKey:string};
export type CodeImportReservation=CodeImportCommand & {sourceRevision:number;baseSourceRevision:number|null;prepareCommandKey:string;publishCommandKey:string;phase:'reserved'|'prepared'|'completed';artifact:CodePreparedArtifact|null;receipt:CodeImportReceipt|null};
export type ConfiguredCodeSource={workflowId:string;sourceId:string;familyRef:string;personRef:string;repositoryIdentity:string;label:string};
export type CodeSourceProvenance={workflowId:string;sourceId:string;sourceRevision:number;sourceHash:string;manifestHash?:string};
const provenance=codeEvidenceRequestSchema.pick({workflowId:true,sourceId:true,sourceRevision:true,sourceHash:true}).extend({manifestHash:codeEvidenceRequestSchema.shape.manifestHash.optional()});
const configuration=z.object({workflowId:z.uuid(),sourceId:codebaseSourceIdSchema,familyRef:z.string().min(1).max(256),personRef:z.string().min(1).max(256),repositoryIdentity:z.string().regex(/^[a-z][a-z0-9._:-]{1,180}$/),label:z.string().trim().min(1).max(120)}).strict();
const hash=(value:unknown)=>createHash('sha256').update(canonicalIntegrationJson(value)).digest('hex');
const same=(a:ProcessAccessIdentity,b:ProcessAccessIdentity)=>a.familyRef===b.familyRef&&a.personRef===b.personRef;
const conflict=()=>{throw new Error('CONFLICT');};
const command=(input:CodeImportCommand)=>{const {protocolVersion,...value}=codePrepareRequestSchema.parse({protocolVersion:1,...input});void protocolVersion;return value;};
/** Immutable code versions reuse live Family identity and the Workflow parent epoch.
 * Permission children are never locked after their Workflow parent; network I/O stays outside these transactions. */
export class CodeSourceRepository {
 constructor(private readonly sql:postgres.Sql,private readonly revalidate:()=>Promise<ProcessAccessIdentity>){}
 private async proof(){const first=await this.revalidate(),current=await this.revalidate();if(!same(first,current))throw new Error('FORBIDDEN');return current;}
 private async authority(tx:postgres.TransactionSql,actor:ProcessAccessIdentity,workflowId:string,sourceId?:string,action:'read'|'write'='read',lock=true):Promise<number>{
  if(lock)await tx`SELECT id FROM workflows WHERE id=${workflowId} FOR SHARE`;
  const [link]=await tx`SELECT w.acl_version FROM workflows w JOIN family_workflow_links l ON l.workflow_id=w.id WHERE w.id=${workflowId} AND w.created_by_account_id=l.account_id AND w.status IN ('active','dormant') AND l.status='active' AND l.family_ref=${actor.familyRef} AND l.person_ref=${actor.personRef}`;
  if(!link)throw new Error('FORBIDDEN');
  if(sourceId){
   if(!codebaseSourceIdSchema.safeParse(sourceId).success)throw new Error('FORBIDDEN');
   const [source]=await tx`SELECT source_id FROM code_sources WHERE source_id=${sourceId.slice(9)} AND workflow_id=${workflowId} AND family_ref=${actor.familyRef} AND person_ref=${actor.personRef} AND enabled AND read_allowed AND (${action}='read' OR write_allowed)`;
   if(!source)throw new Error('FORBIDDEN');
  }
  return Number(link.acl_version);
 }
 private async finish<T>(actor:ProcessAccessIdentity,workflowId:string,sourceId:string|undefined,action:'read'|'write',epoch:number,result:T):Promise<T>{
  const current=await this.revalidate();if(!same(actor,current))throw new Error('FORBIDDEN');
  await this.sql.begin(async tx=>{if(await this.authority(tx,current,workflowId,sourceId,action)!==epoch)throw new Error('FORBIDDEN');});return result;
 }
 private async stream(tx:postgres.TransactionSql,input:CodeImportCommand){await tx`SELECT pg_advisory_xact_lock(hashtextextended(${hash(['canvas-code-import-stream/1',input.workflowId,input.sourceId])},52))`;}
 private stored(row:postgres.Row):CodeImportReservation{
  const value={workflowId:String(row.workflow_id),sourceId:'codebase:'+row.source_id,commandKey:String(row.command_key),sourceRevision:Number(row.source_revision),baseSourceRevision:row.base_source_revision===null?null:Number(row.base_source_revision),prepareCommandKey:String(row.prepare_command_key),publishCommandKey:String(row.publish_command_key),phase:row.phase as CodeImportReservation['phase'],artifact:row.prepared_json===null?null:codePreparedArtifactSchema.parse(row.prepared_json),receipt:row.receipt_json===null?null:codeImportReceiptSchema.parse(row.receipt_json)};
  if(!Number.isSafeInteger(value.sourceRevision)||value.sourceRevision<1)throw new Error('FORBIDDEN');return value;
 }
 private async selected(tx:postgres.TransactionSql,actor:ProcessAccessIdentity,input:CodeImportCommand){
  const [row]=await tx`SELECT * FROM code_imports WHERE workflow_id=${input.workflowId} AND command_key=${input.commandKey} AND family_ref=${actor.familyRef} AND person_ref=${actor.personRef}`;
  if(row&&'codebase:'+row.source_id!==input.sourceId)throw new Error('IDEMPOTENCY_CONFLICT');return row;
 }
 /** Trusted composition/fixtures only; no HTTP registration or client-controlled repository path. */
 async registerConfigured(value:ConfiguredCodeSource):Promise<{sourceId:string;label:string}>{
  const input=configuration.parse(value),actor=await this.proof();if(input.familyRef!==actor.familyRef||input.personRef!==actor.personRef)throw new Error('FORBIDDEN');
  let epoch=0;
  const result=await this.sql.begin(async tx=>{
   // Registration writes the permission child first, then its epoch trigger locks the parent.
   await tx`SELECT pg_advisory_xact_lock(hashtextextended(${hash(['canvas-code-configuration/1',input.sourceId])},53))`;
   await this.authority(tx,actor,input.workflowId,undefined,'write',false);
   const [existing]=await tx`SELECT * FROM code_sources WHERE source_id=${input.sourceId.slice(9)}`;
   if(existing){if(existing.workflow_id!==input.workflowId||existing.family_ref!==input.familyRef||existing.person_ref!==input.personRef||existing.repository_identity!==input.repositoryIdentity||existing.label!==input.label)conflict();}
   else await tx`INSERT INTO code_sources(source_id,workflow_id,family_ref,person_ref,repository_identity,label) VALUES(${input.sourceId.slice(9)},${input.workflowId},${input.familyRef},${input.personRef},${input.repositoryIdentity},${input.label})`;
   epoch=await this.authority(tx,actor,input.workflowId,input.sourceId,'write');return {sourceId:input.sourceId,label:input.label};
  });return this.finish(actor,input.workflowId,input.sourceId,'write',epoch,result);
 }
 async list(workflowId:string):Promise<Array<{sourceId:string;label:string}>>{
  z.uuid().parse(workflowId);const actor=await this.proof();let epoch=0;
  const result=await this.sql.begin(async tx=>{epoch=await this.authority(tx,actor,workflowId);const rows=await tx`SELECT source_id,label FROM code_sources WHERE workflow_id=${workflowId} AND family_ref=${actor.familyRef} AND person_ref=${actor.personRef} AND enabled AND read_allowed ORDER BY source_id`;return rows.map(row=>({sourceId:'codebase:'+row.source_id,label:String(row.label)}));});
  return this.finish(actor,workflowId,undefined,'read',epoch,result);
 }
 async reserve(value:CodeImportCommand):Promise<CodeImportReservation>{
  const input=command(value),actor=await this.proof();let epoch=0;
  const result=await this.sql.begin(async tx=>{
   await this.stream(tx,input);epoch=await this.authority(tx,actor,input.workflowId,input.sourceId,'write');
   const existing=await this.selected(tx,actor,input);if(existing)return this.stored(existing);
   const [pending]=await tx`SELECT import_id FROM code_imports WHERE workflow_id=${input.workflowId} AND source_id=${input.sourceId.slice(9)} AND phase<>'completed'`;if(pending)throw new Error('SOURCE_BUSY');
   const [latest]=await tx`SELECT max(source_revision) AS revision FROM code_imports WHERE workflow_id=${input.workflowId} AND source_id=${input.sourceId.slice(9)} AND phase='completed'`;
   const base=latest?.revision==null?null:Number(latest.revision),revision=(base??0)+1;if(!Number.isSafeInteger(revision)||revision>Number.MAX_SAFE_INTEGER)conflict();
   const key=hash([actor.familyRef,actor.personRef,input.workflowId,input.sourceId,input.commandKey]);
   const [row]=await tx`INSERT INTO code_imports(import_id,workflow_id,source_id,family_ref,person_ref,command_key,prepare_command_key,publish_command_key,source_revision,base_source_revision) VALUES(${randomUUID()},${input.workflowId},${input.sourceId.slice(9)},${actor.familyRef},${actor.personRef},${input.commandKey},${'canvas:code:prepare:'+key},${'canvas:code:publish:'+key},${revision},${base}) RETURNING *`;
   return this.stored(row!);
  });return this.finish(actor,input.workflowId,input.sourceId,'write',epoch,result);
 }
 async prepared(value:CodeImportCommand,raw:CodePreparedArtifact):Promise<CodeImportReservation>{
  const input=command(value),artifact=codePreparedArtifactSchema.parse(raw),actor=await this.proof();if(artifact.workflowId!==input.workflowId||artifact.sourceId!==input.sourceId)conflict();let epoch=0;
  const result=await this.sql.begin(async tx=>{await this.stream(tx,input);epoch=await this.authority(tx,actor,input.workflowId,input.sourceId,'write');const row=await this.selected(tx,actor,input);if(!row)conflict();
   if(row!.prepared_json!==null){if(canonicalIntegrationJson(row!.prepared_json)!==canonicalIntegrationJson(artifact))conflict();return this.stored(row!);}
   const [stored]=await tx`UPDATE code_imports SET phase='prepared',prepared_json=${tx.json(artifact)} WHERE import_id=${row!.import_id} RETURNING *`;return this.stored(stored!);
  });return this.finish(actor,input.workflowId,input.sourceId,'write',epoch,result);
 }
 async complete(value:CodeImportCommand,raw:CodeImportReceipt):Promise<CodeImportReceipt>{
  const input=command(value),receipt=codeImportReceiptSchema.parse(raw),actor=await this.proof();let epoch=0;
  const result=await this.sql.begin(async tx=>{await this.stream(tx,input);epoch=await this.authority(tx,actor,input.workflowId,input.sourceId,'write');const row=await this.selected(tx,actor,input);if(!row||row.prepared_json===null)conflict();const stored=this.stored(row!);const artifact=stored.artifact!;
   if(receipt.workflowId!==input.workflowId||receipt.sourceId!==input.sourceId||receipt.sourceRevision!==stored.sourceRevision||receipt.artifactId!==artifact.artifactId||receipt.contentHash!==artifact.contentHash||receipt.manifestHash!==artifact.manifestHash)conflict();
   if(stored.receipt){if(canonicalIntegrationJson(stored.receipt)!==canonicalIntegrationJson(receipt))conflict();return stored.receipt;}
   await tx`UPDATE code_imports SET phase='completed',receipt_json=${tx.json(receipt)} WHERE import_id=${row!.import_id}`;return receipt;
  });return this.finish(actor,input.workflowId,input.sourceId,'write',epoch,result);
 }
 /** Current local publication fence; exposes only readable owned source IDs, never repository paths. */
 async pendingSources(workflowId:string):Promise<string[]>{
  z.uuid().parse(workflowId);const actor=await this.proof();let epoch=0;
  const result=await this.sql.begin(async tx=>{epoch=await this.authority(tx,actor,workflowId);const rows=await tx`SELECT DISTINCT i.source_id FROM code_imports i JOIN code_sources s ON s.workflow_id=i.workflow_id AND s.source_id=i.source_id WHERE i.workflow_id=${workflowId} AND i.family_ref=${actor.familyRef} AND i.person_ref=${actor.personRef} AND s.family_ref=${actor.familyRef} AND s.person_ref=${actor.personRef} AND s.enabled AND s.read_allowed AND i.phase<>'completed' ORDER BY i.source_id`;return rows.map(row=>'codebase:'+row.source_id);});
  return this.finish(actor,workflowId,undefined,'read',epoch,result);
 }
 async completedWatermarks(workflowId:string):Promise<CodeImportReceipt[]>{
  z.uuid().parse(workflowId);const actor=await this.proof();let epoch=0;
  const result=await this.sql.begin(async tx=>{epoch=await this.authority(tx,actor,workflowId);const rows=await tx`SELECT DISTINCT ON (i.source_id) i.receipt_json FROM code_imports i JOIN code_sources s ON s.workflow_id=i.workflow_id AND s.source_id=i.source_id WHERE i.workflow_id=${workflowId} AND i.family_ref=${actor.familyRef} AND i.person_ref=${actor.personRef} AND s.family_ref=${actor.familyRef} AND s.person_ref=${actor.personRef} AND s.enabled AND s.read_allowed AND i.phase='completed' ORDER BY i.source_id,i.source_revision DESC`;return rows.map(row=>codeImportReceiptSchema.parse(row.receipt_json));});
  return this.finish(actor,workflowId,undefined,'read',epoch,result);
 }
 async assertProvenances(raw:CodeSourceProvenance[]):Promise<CodeImportReceipt[]>{
  const inputs=z.array(provenance).max(20000).parse(raw);if(inputs.length===0)return [];
  const workflowId=inputs[0]!.workflowId;if(inputs.some(input=>input.workflowId!==workflowId))throw new Error('CODE_PROVENANCE_CONFLICT');
  const actor=await this.proof();let epoch=0;
  const result=await this.sql.begin(async tx=>{
   epoch=await this.authority(tx,actor,workflowId);
   for(const sourceId of new Set(inputs.map(input=>input.sourceId)))await this.authority(tx,actor,workflowId,sourceId);
   const sourceIds=[...new Set(inputs.map(input=>input.sourceId.slice(9)))],revisions=[...new Set(inputs.map(input=>String(input.sourceRevision)))];
   const rows=await tx`SELECT source_id,source_revision,receipt_json FROM code_imports WHERE workflow_id=${workflowId} AND source_id::text=ANY(${sourceIds}) AND source_revision::text=ANY(${revisions}) AND family_ref=${actor.familyRef} AND person_ref=${actor.personRef} AND phase='completed'`;
   const receipts=new Map(rows.map(row=>[`${'codebase:'+row.source_id}:${row.source_revision}`,codeImportReceiptSchema.parse(row.receipt_json)]));
   return inputs.map(input=>{const receipt=receipts.get(`${input.sourceId}:${input.sourceRevision}`);if(!receipt||receipt.contentHash!==input.sourceHash||input.manifestHash!==undefined&&receipt.manifestHash!==input.manifestHash)throw new Error('CODE_PROVENANCE_CONFLICT');return receipt;});
  });return this.finish(actor,workflowId,undefined,'read',epoch,result);
 }
 async assertVersion(raw:CodeEvidenceRequest):Promise<CodeImportReceipt>{
  const input=codeEvidenceRequestSchema.parse(raw);
  try{return (await this.assertProvenances([{workflowId:input.workflowId,sourceId:input.sourceId,sourceRevision:input.sourceRevision,sourceHash:input.sourceHash,manifestHash:input.manifestHash}]))[0]!;}
  catch(error){if(error instanceof Error&&error.message==='CODE_PROVENANCE_CONFLICT')throw new Error('FORBIDDEN');throw error;}
 }
}
