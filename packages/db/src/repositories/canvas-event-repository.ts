import {canonicalIntegrationJson,documentSourceImportReceiptSchema} from '@ai-super-canvas/core';
import {acceptedDocumentSources} from './canvas-proposal-repository';
import type postgres from 'postgres';
import type {ProcessAccessIdentity} from './process-access-repository';
export interface CanvasEventSnapshot {sources:Array<{id:string;write:boolean}>;sequence:number;reset:boolean;events:Array<{id:string;sequence:number}>}
/** Internal diagnostic only; retains the existing public FORBIDDEN mapping. */
export class CanvasEventSourceSetChangedError extends Error {
 constructor(){super('FORBIDDEN');this.name='CanvasEventSourceSetChangedError';}
}
/** Internal stream projection: source IDs and sequences never become SSE payloads. */
export class CanvasEventRepository {
 constructor(private readonly sql:postgres.Sql,private readonly revalidate:()=>Promise<ProcessAccessIdentity>,private readonly workflowId:string){}
 private async currentActor(actor:ProcessAccessIdentity){const current=await this.revalidate();const stable=(value:ProcessAccessIdentity)=>JSON.stringify([value.familyRef,value.personRef,value.sourceWorkUri??null]);if(stable(current)!==stable(actor))throw new Error('FORBIDDEN');return current;}
 private async authority(tx:postgres.TransactionSql,actor:ProcessAccessIdentity){
  await tx`SELECT id FROM workflows WHERE id=${this.workflowId} FOR SHARE`;
  const [link]=await tx`SELECT l.family_ref,l.person_ref,l.account_id,l.status,w.status AS workflow_status,w.created_by_account_id,w.acl_version FROM family_workflow_links l JOIN workflows w ON w.id=l.workflow_id WHERE l.workflow_id=${this.workflowId}`;
  if(!link||link.status!=='active'||!['active','dormant'].includes(link.workflow_status)||link.family_ref!==actor.familyRef||link.person_ref!==actor.personRef||link.account_id!==link.created_by_account_id)throw new Error('FORBIDDEN');return Number(link.acl_version);
 }
 private async sourceRights(tx:postgres.TransactionSql,actor:ProcessAccessIdentity){
  const sessions=await tx`SELECT s.id,coalesce(p.write_allowed,true) AS write FROM sessions s LEFT JOIN process_source_permissions p ON p.workflow_id=s.workflow_id AND p.session_id=s.id WHERE s.workflow_id=${this.workflowId} AND coalesce(p.read_allowed,true) ORDER BY s.id`;
  const code=await tx`SELECT source_id,write_allowed FROM code_sources WHERE workflow_id=${this.workflowId} AND family_ref=${actor.familyRef} AND person_ref=${actor.personRef} AND enabled AND read_allowed ORDER BY source_id`;
  const documents=await acceptedDocumentSources(tx,actor,this.workflowId);
  const rights=new Map(sessions.map(row=>[String(row.id),row.write===true]));
  return {documents,sessionIds:new Set(sessions.map(row=>String(row.id))),sources:[...documents.map(snapshot=>({id:snapshot.sourceId,write:rights.get(snapshot.source.sessionId)===true})),...sessions.map(row=>({id:String(row.id),write:row.write===true})),...code.map(row=>({id:`codebase:${row.source_id}`,write:row.write_allowed===true}))]};
 }
 private async read(mode:'open'|'poll'|'proof',cursor:string|null|number){const actor=await this.currentActor(await this.revalidate());let epoch=0;const result=await this.sql.begin(async tx=>{
  await tx`SET LOCAL statement_timeout='5000'`;
  epoch=await this.authority(tx,actor);
  const rows=mode==='poll'?await tx`SELECT id,aggregate_sequence,payload,event_type FROM domain_events WHERE workflow_id=${this.workflowId} AND aggregate_type='workflow' AND aggregate_sequence>${cursor as number} AND event_type IN ('canvas.proposal.accepted','canvas.trunk.revised','document.source.imported') ORDER BY aggregate_sequence LIMIT 64`:cursor?await tx`SELECT id,aggregate_sequence,payload,event_type FROM domain_events WHERE workflow_id=${this.workflowId} AND id=${cursor as string} AND aggregate_type='workflow' AND event_type IN ('canvas.proposal.accepted','canvas.trunk.revised','document.source.imported')`:[];
  const [frontier]=await tx`SELECT coalesce(max(aggregate_sequence),0) AS sequence FROM domain_events WHERE workflow_id=${this.workflowId} AND aggregate_type='workflow'`;
  // Rights are read after the pretransaction issuer proof and workflow epoch lock.
  const {sources,sessionIds,documents}=await this.sourceRights(tx,actor);
  const visible=[];for(const row of rows){if(row.event_type==='document.source.imported'){
   const payload=row.payload as Record<string,unknown>,snapshot=documents.find(s=>s.artifactId===payload.artifactId);if(!snapshot)continue;
   const expected={sourceSessionId:snapshot.source.sessionId,sourceId:snapshot.sourceId,sourceRevision:snapshot.sourceRevision,proposalId:snapshot.proposalId,artifactId:snapshot.artifactId,artifactHash:snapshot.artifactHash,acceptedTrunkRevisionId:snapshot.acceptedTrunkRevisionId};if(canonicalIntegrationJson(payload)!==canonicalIntegrationJson(expected))continue;
   const [stored]=await tx`SELECT receipt_json FROM document_imports WHERE workflow_id=${this.workflowId} AND artifact_id=${snapshot.artifactId} AND artifact_hash=${snapshot.artifactHash} AND proposal_id=${snapshot.proposalId} AND family_ref=${actor.familyRef} AND person_ref=${actor.personRef} AND state='completed'`;
   const parsed=documentSourceImportReceiptSchema.safeParse(stored?.receipt_json);if(!parsed.success)continue;const r=parsed.data;if(r.workflowId!==this.workflowId||r.proposalId!==snapshot.proposalId||r.artifactId!==snapshot.artifactId||r.artifactHash!==snapshot.artifactHash||r.sourceId!==snapshot.sourceId||r.sourceRevision!==snapshot.sourceRevision||r.acceptedTrunkRevisionId!==snapshot.acceptedTrunkRevisionId)continue;visible.push(row);
  }else if(row.event_type==='canvas.trunk.revised'||sessionIds.has((row.payload as {sourceSessionId?:string}).sourceSessionId??''))visible.push(row);}
  const latest=Number(frontier!.sequence);if(!Number.isSafeInteger(latest)||latest<0)throw new Error('UNAVAILABLE');
  const sequence=mode==='poll'?(rows.length?Number(rows[rows.length-1]!.aggregate_sequence):latest):mode==='open'&&visible[0]?Number(visible[0].aggregate_sequence):latest;
  return {sources,sequence,reset:mode==='open'&&cursor!==null&&visible.length===0,events:mode==='poll'?visible.map(row=>({id:String(row.id),sequence:Number(row.aggregate_sequence)})):[],visible:visible.length>0};
 });
 const current=await this.currentActor(actor);await this.sql.begin(async tx=>{await tx`SET LOCAL statement_timeout='5000'`;if(await this.authority(tx,current)!==epoch)throw new Error('FORBIDDEN');const {sources}=await this.sourceRights(tx,current);if(JSON.stringify(sources)!==JSON.stringify(result.sources))throw new CanvasEventSourceSetChangedError();});return result;}
 async open(cursor:string|null):Promise<CanvasEventSnapshot>{return this.read('open',cursor);}
 async poll(sequence:number):Promise<CanvasEventSnapshot>{if(!Number.isSafeInteger(sequence)||sequence<0)throw new Error('INVALID_REQUEST');return this.read('poll',sequence);}
 async proof(eventId:string):Promise<{sources:CanvasEventSnapshot['sources'];visible:boolean}>{const result=await this.read('proof',eventId);return {sources:result.sources,visible:result.visible};}
}
