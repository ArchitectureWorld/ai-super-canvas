import {assertDocumentRemovalAssessment,type DocumentRemovalAssessment} from './document-import-repository';
import {acceptedDocumentSources} from './canvas-proposal-repository';
import type postgres from 'postgres';
import { processScopeAuthorizationSchema, type ProcessScopeAuthorization } from '@ai-super-canvas/core';
export type ProcessAccessIdentity = {familyRef:string;personRef:string;actorContextRef:string;sourceWorkUri?:string};
export type ProcessAccessInput = {workflowId:string;action:'read'|'write'|'review';sourceIds?:string[];reviewCommandHash?:string;requireCompletedCodeImports?:boolean;documentRemovalAssessment?:DocumentRemovalAssessment;requirePrivateWho?:boolean};
/** Authorization projection: Family supplies identity; Canvas alone supplies persisted project/source permissions. */
export class ProcessAccessRepository {
  constructor(private readonly sql:postgres.Sql,private readonly revalidate:()=>Promise<ProcessAccessIdentity>){}
  async authorize(input:ProcessAccessInput):Promise<ProcessScopeAuthorization> {
    if(input.requirePrivateWho&&input.action==='write')throw new Error('FORBIDDEN');
    const actor=await this.revalidate();
    const current=await this.revalidate();
    const stable=(identity:ProcessAccessIdentity)=>JSON.stringify([identity.familyRef,identity.personRef,identity.sourceWorkUri??null]);
    if(stable(actor)!==stable(current))throw new Error('FORBIDDEN');
    return this.sql.begin(async tx=>{
      await tx`SELECT id FROM workflows WHERE id=${input.workflowId} FOR SHARE`;
      // Fresh statement after the epoch lock: never lock child authority rows.
      const [link]=await tx`SELECT l.family_ref,l.person_ref,l.source_work_uri,l.status,w.acl_version FROM family_workflow_links l JOIN workflows w ON w.id=l.workflow_id WHERE w.id=${input.workflowId} AND w.created_by_account_id=l.account_id AND w.status IN ('active','dormant')`;
      if (!link || link.status!=='active' || link.family_ref!==current.familyRef || link.person_ref!==current.personRef || (input.action==='review' && !input.reviewCommandHash) || ((input.action==='review'||input.requirePrivateWho) && (!current.sourceWorkUri||link.source_work_uri!==current.sourceWorkUri))) throw new Error('FORBIDDEN');
      const sources=await tx`SELECT s.id FROM sessions s LEFT JOIN process_source_permissions p ON p.session_id=s.id AND p.workflow_id=s.workflow_id WHERE s.workflow_id=${input.workflowId} AND CASE WHEN ${input.action}='read' THEN coalesce(p.read_allowed,true) WHEN ${input.action}='write' THEN coalesce(p.read_allowed,true) AND coalesce(p.write_allowed,true) ELSE coalesce(p.read_allowed,true) AND coalesce(p.write_allowed,true) END ORDER BY s.id`;
      const code=await tx`SELECT source_id FROM code_sources WHERE workflow_id=${input.workflowId} AND family_ref=${current.familyRef} AND person_ref=${current.personRef} AND enabled AND read_allowed AND (${input.action}='read' OR write_allowed) ORDER BY source_id`;
      const assessment=input.documentRemovalAssessment;
      if(assessment&&(input.action!=='review'||!input.reviewCommandHash||input.requirePrivateWho||!input.sourceIds||input.sourceIds.length!==2||!input.sourceIds.includes(assessment.baseSourceId)||!input.sourceIds.includes(assessment.currentSourceId)))throw new Error('FORBIDDEN');
      if(assessment)await assertDocumentRemovalAssessment(tx,current,input.workflowId,assessment,true);
      const documents=await acceptedDocumentSources(tx,current,input.workflowId,input.action!=='read');
      if(assessment&&!documents.some(snapshot=>snapshot.sourceId===assessment.currentSourceId)){
        const readable=await acceptedDocumentSources(tx,current,input.workflowId);
        const source=readable.find(snapshot=>snapshot.sourceId===assessment.currentSourceId);if(!source)throw new Error('FORBIDDEN');documents.push(source);
      }
      const all=(input.requirePrivateWho?sources.map(row=>`canvas:session:${row.id}`):[...documents.map(snapshot=>snapshot.sourceId),...sources.map(row=>`canvas:session:${row.id}`),...code.map(row=>`codebase:${row.source_id}`)]).sort();
      if (input.sourceIds && (new Set(input.sourceIds).size!==input.sourceIds.length || input.sourceIds.some(id=>!all.includes(id)))) throw new Error('FORBIDDEN');
      const allowedSourceIds=input.sourceIds?[...input.sourceIds].sort():all;
      // Internal review fencing, never a client-supplied authority field. Historical reads and ordinary reviews stay available.
      if(input.requireCompletedCodeImports){
        if(input.action!=='review'||!input.sourceIds?.length||input.sourceIds.some(id=>!id.startsWith('codebase:')))throw new Error('FORBIDDEN');
        const selected=input.sourceIds.map(id=>id.slice(9));
        const pending=await tx`SELECT import_id FROM code_imports WHERE workflow_id=${input.workflowId} AND family_ref=${current.familyRef} AND person_ref=${current.personRef} AND source_id::text=ANY(${selected}) AND phase<>'completed' LIMIT 1`;
        if(pending.length)throw new Error('FORBIDDEN');
      }
      return processScopeAuthorizationSchema.parse({protocolVersion:1,familyRef:actor.familyRef,personRef:actor.personRef,actorContextRef:current.actorContextRef,workflowId:input.workflowId,aclVersion:link.acl_version,allowedSourceIds,action:input.action,actorKind:input.action==='review'?'person':'agent',reviewCommandHash:input.action==='review'?input.reviewCommandHash:null});
    });
  }
}
