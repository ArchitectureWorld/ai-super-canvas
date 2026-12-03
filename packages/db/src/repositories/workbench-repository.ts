import {matchesFamilyAccountIdentity} from './family-account-identity';
import {workbenchTrunkText} from './workbench-trunk-text';
import {RichDocumentSelectorSchema,validateRichDocumentSelector,type RichDocumentSelector} from '@ai-super-canvas/core';
import {acceptedDocumentSnapshot} from './canvas-proposal-repository';
import type {RuntimeLifecycleProjection} from './runtime-lifecycle-types';
import {parseFrozenTranscriptPrefix} from './postgres-control-plane-repository';
import {createHash,randomUUID} from 'node:crypto';
import {sourceMessageCanonical,sourceMessageText,matchesSourceSelection} from '@ai-super-canvas/core';
import type postgres from 'postgres';
import {familyWorkToCanvasSchema,type FamilyWorkToCanvas,canonicalIntegrationJson,projectOverviewResponseSchema,type ProjectOverview} from '@ai-super-canvas/core';
import {ProcessAccessRepository,type ProcessAccessIdentity} from './process-access-repository';
export interface WorkbenchBlock {runtimeKind?:string;creationCommandId?:string;runtimeLifecycle?:RuntimeLifecycleProjection;latestRun?:{runId:string;status:string;previousRunId:string|null}|null;id:string;nodeId:string;title:string;bindingId:string;runtime:'unconfigured'|'configured';transcriptVersion:number;anchorId:string|null;parentSessionId?:string|null;messages:Array<{id:string;role:string;text:string;ordinal:number;sourceSessionId?:string;inherited?:boolean;sourceHash?:string}>}
export type WorkbenchConversion = {conversionRef:string;sourceMessageRefs:string[];workConversationRef:string} & ({homeChatStreamRef:string;sourceKind?:'home_chat'}|{chatRef:string;sourceKind:'personal_chat'});
export interface WorkbenchProject {assets?:FamilyWorkToCanvas['assets'];runtimeLifecycle?:RuntimeLifecycleProjection;sourceConversion?:WorkbenchConversion;id:string;title:string;sourceWorkUri:string;rootSessionId:string|null;trunkRevisionId:string;trunkVersion:number;trunkText:string;blocks:WorkbenchBlock[];edges?:Array<{sourceNodeId:string|null;targetNodeId:string;anchorId:string|null}>;anchors:Array<{selector?:RichDocumentSelector;id:string;sourceRevisionId:string;exact:string;start:number;end:number;sourceKind?:'trunk_revision'|'message';sourceMessageId?:string|null;contextState?:'current'|'historical';state?:'current'|'historical'|'orphaned'}>}
export interface WorkbenchIntent {fresh:boolean;phase:string;workRef:string|null;result:unknown}
/** Current display location is separate from immutable historical source readability. */
function richSelectorLocated(value:unknown,selector:RichDocumentSelector):boolean{
 if(Array.isArray(value))return value.some(item=>richSelectorLocated(item,selector));
 if(!value||typeof value!=='object')return false;
 const object=value as Record<string,unknown>;
 const metadata=(object.attrs as {structuredDocument?:Record<string,unknown>}|undefined)?.structuredDocument;
 if(metadata&&metadata.artifactId===selector.artifactId&&metadata.artifactRevision===selector.artifactRevision&&metadata.artifactHash===selector.artifactHash&&metadata.documentId===selector.documentId&&metadata.documentRevision===selector.documentRevision&&sourceMessageText(value).includes(selector.exact))return true;
 return Object.values(object).some(item=>richSelectorLocated(item,selector));
}
/** Server-only projection over existing Workflow/Session authorities; no parallel project store. */
export class WorkbenchRepository {
 constructor(private readonly sql:postgres.Sql,private readonly revalidate:()=>Promise<ProcessAccessIdentity>){}
 private async same(actor:ProcessAccessIdentity){const current=await this.revalidate();if(current.familyRef!==actor.familyRef||current.personRef!==actor.personRef)throw new Error('FORBIDDEN');return current;}
 async list():Promise<Array<{id:string;title:string}>>{
  const actor=await this.revalidate();await this.same(actor);const rows=await this.sql`SELECT w.id,w.title FROM family_workflow_links l JOIN workflows w ON w.id=l.workflow_id WHERE l.family_ref=${actor.familyRef} AND l.person_ref=${actor.personRef} AND l.status='active' AND w.status IN ('active','dormant') ORDER BY w.created_at,w.id`;
  return rows.map(row=>({id:row.id as string,title:row.title as string}));
 }
 /** Owned Workflow metadata only. Hold current authority through the final live Family check. */
 async overview():Promise<ProjectOverview>{
  const actor=await this.revalidate();
  const candidates=await this.sql`SELECT w.id FROM family_workflow_links l JOIN workflows w ON w.id=l.workflow_id WHERE l.family_ref=${actor.familyRef} AND l.person_ref=${actor.personRef} AND l.status='active' AND w.status IN ('active','dormant') ORDER BY w.created_at,w.id`;
  return this.sql.begin(async tx=>{
   await this.same(actor);
   const rows=await tx`SELECT w.id,w.title,a.auth_subject,a.family_ref AS account_family_ref,a.family_person_ref AS account_person_ref FROM family_workflow_links l
    JOIN workflows w ON w.id=l.workflow_id AND w.created_by_account_id=l.account_id
    JOIN accounts a ON a.id=l.account_id
    JOIN workspace_members m ON m.workspace_id=w.workspace_id AND m.account_id=a.id
    WHERE w.id=ANY(${candidates.map(row=>row.id as string)}::uuid[]) AND l.family_ref=${actor.familyRef} AND l.person_ref=${actor.personRef}
     AND l.status='active' AND w.status IN ('active','dormant')
     AND m.role IN ('owner','editor','runner','viewer') ORDER BY w.created_at,w.id FOR SHARE OF w,l,a,m`;
   // Every returned authority row stays locked while Family validates the last async read.
   // Concurrent revocation linearizes after this read; a subsequent read observes its commit.
   await this.same(actor);
   const visible=rows.filter(row=>matchesFamilyAccountIdentity({authSubject:row.auth_subject as string,familyRef:row.account_family_ref as string|null,personRef:row.account_person_ref as string|null},actor));const unknown={status:'unknown' as const};
   return projectOverviewResponseSchema.parse({protocolVersion:1,scope:{familyRef:actor.familyRef,personRef:actor.personRef},container:{kind:'display_workspace',label:'当前可见工作区',semantics:'presentation_only'},projectSizing:'equal',visibleProjectCount:visible.length,projects:visible.map(row=>({workflowId:row.id,title:row.title,contentCounts:{researchQuestions:unknown,materials:unknown,analysisBranches:unknown,outcomes:unknown},parsingCoverage:unknown})),edges:[]});
  });
 }
 async open(workflowId:string):Promise<WorkbenchProject>{
  const scope=await new ProcessAccessRepository(this.sql,this.revalidate).authorize({workflowId,action:'read'});
  const result=await this.sql.begin(async tx=>{
   const [row]=await tx`SELECT w.id,w.title,w.status AS workflow_status,w.current_trunk_revision_id,r.content,r.revision_number,l.root_session_id,l.source_work_uri,l.payload_canonical FROM family_workflow_links l JOIN workflows w ON w.id=l.workflow_id JOIN trunk_revisions r ON r.id=w.current_trunk_revision_id WHERE l.workflow_id=${workflowId} AND l.family_ref=${scope.familyRef} AND l.person_ref=${scope.personRef} AND l.status='active' AND w.status IN ('active','dormant') FOR SHARE OF l`;
   if(!row)throw new Error('FORBIDDEN');
   const allowed=scope.allowedSourceIds.filter(id=>id.startsWith('canvas:session:')).map(id=>id.slice('canvas:session:'.length));
   const sessions=allowed.length?await tx`SELECT s.id,s.status AS session_status,s.agent_binding_id,s.transcript_version,s.fork_anchor_id,s.parent_session_id,n.id AS node_id,n.title,b.status AS binding_status,b.runtime_kind FROM sessions s JOIN session_nodes n ON n.session_id=s.id JOIN agent_bindings b ON b.id=s.agent_binding_id WHERE s.workflow_id=${workflowId} AND s.id=ANY(${allowed}::uuid[]) ORDER BY s.created_at,s.id`:[];
   // Recover only an unambiguous native anchored creation command for this
   // visible Session and its exact stored anchor; no receipt payload is exposed.
   const creationReceipts=allowed.length?await tx`SELECT r.command_key,r.result_id FROM command_receipts r
    JOIN family_workflow_links l ON l.workflow_id=r.workflow_id
    JOIN workflows w ON w.id=l.workflow_id AND w.created_by_account_id=l.account_id
    JOIN sessions s ON s.workflow_id=r.workflow_id AND s.id=r.result_id AND s.created_by_account_id=l.account_id
    WHERE r.workflow_id=${workflowId} AND l.family_ref=${scope.familyRef} AND l.person_ref=${scope.personRef} AND l.status='active'
     AND r.account_id=l.account_id AND r.command_type='prepare-anchored-session' AND r.result_type='session'
     AND s.id=ANY(${allowed}::uuid[]) AND s.fork_anchor_id IS NOT NULL
     AND jsonb_typeof(r.result_payload->'sessionId')='string' AND r.result_payload->>'sessionId'=s.id::text
     AND jsonb_typeof(r.result_payload->'anchorId')='string' AND r.result_payload->>'anchorId'=s.fork_anchor_id::text`:[];
   const creationCommands=new Map<string,string[]>();
   for(const receipt of creationReceipts){const session=String(receipt.result_id);creationCommands.set(session,[...(creationCommands.get(session)??[]),String(receipt.command_key)]);}
   const lifecycleOps=await tx`SELECT id,scope,target_session_id,phase FROM runtime_lifecycle_operations WHERE workflow_id=${workflowId} ORDER BY created_at DESC,id DESC`;
   const projectOp=lifecycleOps.find(op=>op.scope==='project');
   const projectLifecycle:RuntimeLifecycleProjection={state:projectOp&&['pending','restoring','reconciling'].includes(projectOp.phase as string)?projectOp.phase as RuntimeLifecycleProjection['state']:row.workflow_status==='dormant'?'dormant':'active',operationId:projectOp?projectOp.id as string:null,supported:sessions.some(session=>session.runtime_kind==='fake')&&sessions.every(session=>session.runtime_kind==='fake'||session.binding_status==='provisioning')};
   const blocks:WorkbenchBlock[]=[];
   for(const session of sessions){
    const messages=await tx`SELECT id,role,content,ordinal FROM messages WHERE session_id=${session.id} AND status='completed' ORDER BY ordinal,id`;
    const [config]=await tx`SELECT 1 FROM session_config_revisions WHERE session_id=${session.id} LIMIT 1`;
    const [frozen]=await tx`SELECT result_payload FROM command_receipts WHERE result_id=${session.id} AND command_type='prepare-fork' AND result_type='session'`;
    const frozenPayload=frozen?.result_payload as {transcriptPrefix?:unknown;transcriptPrefixDigest?:string}|undefined;
    const prefix=frozenPayload?parseFrozenTranscriptPrefix(frozenPayload.transcriptPrefix):[];
    if(frozenPayload && frozenPayload.transcriptPrefixDigest!==`sha256:${createHash('sha256').update(sourceMessageCanonical(prefix)).digest('hex')}`)throw new Error('UNAVAILABLE');
    const inherited=[];
    for(const item of prefix){const [original]=await tx`SELECT session_id FROM messages WHERE id=${item.canvasMessageId} AND workflow_id=${workflowId}`;if(original && allowed.includes(original.session_id as string))inherited.push({id:item.canvasMessageId,role:item.role,text:sourceMessageText(item.content),ordinal:prefix.indexOf(item),sourceSessionId:original.session_id as string,inherited:true,sourceHash:`sha256:${createHash('sha256').update(sourceMessageCanonical(item.content)).digest('hex')}`});}
    const [latestRun]=await tx`SELECT id,status,previous_run_id FROM runs WHERE session_id=${session.id} ORDER BY created_at DESC,id DESC LIMIT 1`;
    const pending=lifecycleOps.find(op=>op.scope==='project'||op.target_session_id===session.id);
    const runtimeLifecycle:RuntimeLifecycleProjection={state:pending&&['pending','restoring','reconciling'].includes(pending.phase as string)?pending.phase as RuntimeLifecycleProjection['state']:session.session_status==='dormant'?'dormant':'active',operationId:pending?pending.id as string:null,supported:!!config&&session.runtime_kind==='fake'};
    const creationKeys=creationCommands.get(String(session.id));
    const creationCommandId=creationKeys?.length===1?creationKeys[0]:undefined;
    blocks.push({...(creationCommandId?{creationCommandId}:{}),runtimeKind:session.runtime_kind as string,runtimeLifecycle,latestRun:latestRun?{runId:latestRun.id as string,status:latestRun.status as string,previousRunId:latestRun.previous_run_id as string|null}:null,id:session.id as string,nodeId:session.node_id as string,title:session.title as string,bindingId:session.agent_binding_id as string,runtime:config && ['ready','degraded'].includes(session.binding_status as string)?'configured':'unconfigured',transcriptVersion:session.transcript_version as number,anchorId:session.fork_anchor_id as string|null,parentSessionId:allowed.includes(session.parent_session_id as string)?session.parent_session_id as string:null,messages:[...inherited,...messages.map(message=>({id:message.id as string,role:message.role as string,text:sourceMessageText(message.content),ordinal:message.ordinal as number,sourceSessionId:session.id as string,inherited:false,sourceHash:`sha256:${createHash('sha256').update(sourceMessageCanonical(message.content)).digest('hex')}`}))]});
   }
   const [receipt]=await tx`SELECT result FROM workbench_commands WHERE family_ref=${scope.familyRef} AND person_ref=${scope.personRef} AND phase='done' AND result->>'workflowId'=${workflowId} ORDER BY updated_at LIMIT 1`;
   const sourceConversion=(receipt?.result as {sourceConversion?:WorkbenchConversion}|undefined)?.sourceConversion;
   const anchorIds=blocks.flatMap(block=>block.anchorId?[block.anchorId]:[]);
   const anchors=anchorIds.length?await tx`SELECT a.id,a.context_trunk_revision_id,a.source_kind,a.source_message_id,a.selector,a.quote,m.session_id AS source_session_id FROM branch_anchors a LEFT JOIN messages m ON m.id=a.source_message_id AND m.workflow_id=a.workflow_id WHERE a.workflow_id=${workflowId} AND a.id=ANY(${anchorIds}::uuid[]) AND (a.source_kind='trunk_revision' OR m.session_id=ANY(${allowed}::uuid[]))`:[];
   for(const anchor of anchors){
    const kind=(anchor.selector as {kind?:string})?.kind;
    if(kind==='table-cell'||kind==='image-region'){
     const selector=RichDocumentSelectorSchema.parse(anchor.selector);
     const snapshot=await acceptedDocumentSnapshot(tx,{familyRef:scope.familyRef,personRef:scope.personRef},{protocolVersion:1,workflowId,proposalId:selector.proposalId,artifactId:selector.artifactId,artifactHash:selector.artifactHash});
     if(snapshot.acceptedTrunkRevisionId!==anchor.context_trunk_revision_id)throw new Error('FORBIDDEN');
     await validateRichDocumentSelector(snapshot,selector);
    }
   }
   const visibleAnchorIds=anchors.map(anchor=>anchor.id as string);for(const block of blocks){if(block.anchorId&&!visibleAnchorIds.includes(block.anchorId))block.anchorId=null;}
   const visibleNodeIds=blocks.map(block=>block.nodeId);
   const edges=visibleNodeIds.length?await tx`SELECT source_session_node_id,target_session_node_id,anchor_id FROM session_edges WHERE workflow_id=${workflowId} AND kind='derives' AND target_session_node_id=ANY(${visibleNodeIds}::uuid[]) AND (source_session_node_id IS NULL OR source_session_node_id=ANY(${visibleNodeIds}::uuid[]))`:[];
   const assets=allowed.includes(row.root_session_id as string)?familyWorkToCanvasSchema.parse({...JSON.parse(row.payload_canonical as string),idempotencyKey:'stored-asset-projection'}).assets:[];
   return {assets,runtimeLifecycle:projectLifecycle,...(sourceConversion?{sourceConversion}:{}),id:row.id as string,title:row.title as string,sourceWorkUri:row.source_work_uri as string,rootSessionId:allowed.includes(row.root_session_id as string)?row.root_session_id as string:null,trunkRevisionId:row.current_trunk_revision_id as string,trunkVersion:row.revision_number as number,trunkText:workbenchTrunkText(row.content),blocks,edges:edges.map(edge=>({sourceNodeId:edge.source_session_node_id as string|null,targetNodeId:edge.target_session_node_id as string,anchorId:edge.anchor_id as string|null})),anchors:anchors.map(anchor=>{const selector=anchor.selector as {kind?:string;exact?:string;startCodePoint?:number;endCodePoint?:number};const rich=selector.kind==='table-cell'||selector.kind==='image-region'?RichDocumentSelectorSchema.parse(selector):undefined;return {...(rich?{selector:rich}:{}),id:anchor.id as string,sourceRevisionId:anchor.context_trunk_revision_id as string,sourceKind:anchor.source_kind as 'trunk_revision'|'message',sourceMessageId:anchor.source_message_id as string|null,contextState:anchor.context_trunk_revision_id===row.current_trunk_revision_id?'current' as const:'historical' as const,state:rich?(anchor.context_trunk_revision_id===row.current_trunk_revision_id?'current' as const:richSelectorLocated(row.content,rich)?'historical' as const:'orphaned' as const):anchor.source_kind==='message'?'current' as const:anchor.context_trunk_revision_id===row.current_trunk_revision_id?'current' as const:matchesSourceSelection(row.content,selector as {exact:string;startCodePoint?:number;endCodePoint?:number})?'historical' as const:'orphaned' as const,exact:selector.exact??anchor.quote as string,start:selector.startCodePoint??0,end:selector.endCodePoint??Array.from(selector.exact??'').length};})};
  });
  await new ProcessAccessRepository(this.sql,this.revalidate).authorize({workflowId,action:'read',sourceIds:scope.allowedSourceIds});return result;
 }
 async reviseTrunk(input:{workflowId:string;expectedBaseRevisionId:string;commandKey:string;text:string}){
  const actor=await this.revalidate();await new ProcessAccessRepository(this.sql,this.revalidate).authorize({workflowId:input.workflowId,action:'write'});
  return this.sql.begin(async tx=>{
   const [workflow]=await tx`SELECT w.*,l.account_id,l.family_ref,l.person_ref,l.status AS link_status FROM workflows w JOIN family_workflow_links l ON l.workflow_id=w.id WHERE w.id=${input.workflowId} FOR UPDATE OF w FOR SHARE OF l`;
   const [lifecyclePending]=await tx`SELECT 1 FROM runtime_lifecycle_operations WHERE workflow_id=${input.workflowId} AND phase IN ('pending','restoring','reconciling') LIMIT 1`;if(lifecyclePending)throw new Error('lifecycle_conflict');
   if(!workflow||workflow.status!=='active'||workflow.link_status!=='active'||workflow.family_ref!==actor.familyRef||workflow.person_ref!==actor.personRef)throw new Error('FORBIDDEN');
   const canonical=canonicalIntegrationJson(input);const [receipt]=await tx`SELECT payload_canonical,result_payload,account_id,command_type FROM command_receipts WHERE workflow_id=${input.workflowId} AND command_key=${input.commandKey}`;
   if(receipt){if(receipt.payload_canonical!==canonical||receipt.account_id!==workflow.account_id||receipt.command_type!=='canvas.trunk.revise')throw new Error('CONFLICT');await this.same(actor);return receipt.result_payload;}
   if(workflow.current_trunk_revision_id!==input.expectedBaseRevisionId)throw new Error('STALE_BASE');
   const [base]=await tx`SELECT revision_number FROM trunk_revisions WHERE workflow_id=${input.workflowId} AND id=${input.expectedBaseRevisionId}`;
   const revisionId=randomUUID(),revisionNumber=Number(base!.revision_number)+1,content={type:'doc',content:[{type:'text',text:input.text}]};
   await tx`INSERT INTO trunk_revisions(id,workflow_id,parent_revision_id,revision_number,content,content_hash,created_by_account_id) VALUES(${revisionId},${input.workflowId},${input.expectedBaseRevisionId},${revisionNumber},${tx.json(content)},${createHash('sha256').update(sourceMessageCanonical(content)).digest('hex')},${workflow.account_id})`;
   await tx`UPDATE workflows SET current_trunk_revision_id=${revisionId},updated_at=now() WHERE id=${input.workflowId}`;
   const result={trunkRevisionId:revisionId,revisionNumber};
   await tx`INSERT INTO command_receipts(id,workflow_id,account_id,command_key,command_type,payload_hash,payload_canonical,orchestration_phase,external_resource_kind,external_resource_ref,result_type,result_id,result_payload,completed_at) VALUES(${randomUUID()},${input.workflowId},${workflow.account_id},${input.commandKey},'canvas.trunk.revise',${`sha256:${createHash('sha256').update(canonical).digest('hex')}`},${canonical},'attached','trunk-revision',${revisionId},'trunk-revision',${revisionId},${tx.json(result)},now())`;
   const [sequence]=await tx`SELECT coalesce(max(aggregate_sequence),0)+1 AS next FROM domain_events WHERE aggregate_type='workflow' AND aggregate_id=${input.workflowId}`;
   await tx`INSERT INTO domain_events(id,account_id,workspace_id,workflow_id,aggregate_type,aggregate_id,aggregate_sequence,event_type,event_version,payload,occurred_at) VALUES(${randomUUID()},${workflow.account_id},${workflow.workspace_id},${input.workflowId},'workflow',${input.workflowId},${sequence!.next},'canvas.trunk.revised',1,${tx.json({baseRevisionId:input.expectedBaseRevisionId,...result})},now())`;
   await this.same(actor);return result;
  });
 }
 /** Final read release barrier: hold the existing Workflow ACL epoch through asynchronous identity validation.
  * No nested repository work runs while this connection holds the epoch lock. */
 async guardContentRead<T>(workflowId:string,sourceIds:string[],release:()=>Promise<T>):Promise<T>{
  const scope=await new ProcessAccessRepository(this.sql,this.revalidate).authorize({workflowId,action:'read',sourceIds});
  const guarded=await this.sql.begin(async tx=>{
   const [workflow]=await tx`SELECT id,acl_version FROM workflows WHERE id=${workflowId} FOR SHARE`;
   if(!workflow||Number(workflow.acl_version)!==scope.aclVersion)throw new Error('FORBIDDEN');
   const [link]=await tx`SELECT l.account_id FROM family_workflow_links l JOIN workflows w ON w.id=l.workflow_id WHERE l.workflow_id=${workflowId} AND l.family_ref=${scope.familyRef} AND l.person_ref=${scope.personRef} AND l.status='active' AND w.status IN ('active','dormant') AND w.created_by_account_id=l.account_id`;
   if(!link)throw new Error('FORBIDDEN');
   // Source permission mutations take the same Workflow epoch lock via existing database triggers.
   // The authorization epoch above remains current until release completes and this transaction commits.
   await this.same(scope);return {value:await release()};
  });return guarded.value;
 }
 async actor(workflowId:string,action:'read'|'write',sourceIds?:string[]){
  const scope=await new ProcessAccessRepository(this.sql,this.revalidate).authorize({workflowId,action,sourceIds});
  const [link]=await this.sql`SELECT l.account_id,a.auth_subject FROM family_workflow_links l JOIN accounts a ON a.id=l.account_id WHERE l.workflow_id=${workflowId} AND l.family_ref=${scope.familyRef} AND l.person_ref=${scope.personRef} AND l.status='active'`;
  if(!link)throw new Error('FORBIDDEN');
  return {accountId:link.account_id as string,authSubject:link.auth_subject as string};
 }
 async reserve(commandKey:string,payloadCanonical:string):Promise<WorkbenchIntent>{
  const actor=await this.revalidate();
  return this.sql.begin(async tx=>{
   await tx`SELECT pg_advisory_xact_lock(hashtextextended(${canonicalIntegrationJson([actor.familyRef,actor.personRef,commandKey])},77))`;
   const [row]=await tx`SELECT phase,work_ref,result,payload_canonical FROM workbench_commands WHERE family_ref=${actor.familyRef} AND person_ref=${actor.personRef} AND command_key=${commandKey} FOR UPDATE`;
   if(row && row.payload_canonical!==payloadCanonical)throw new Error('CONFLICT');
   if(!row)await tx`INSERT INTO workbench_commands(family_ref,person_ref,command_key,payload_canonical,phase) VALUES(${actor.familyRef},${actor.personRef},${commandKey},${payloadCanonical},'creating_work')`;
   await this.same(actor);return {fresh:!row,phase:row?.phase as string??'creating_work',workRef:row?.work_ref as string|null??null,result:row?.result??null};
  });
 }
 async storeWork(commandKey:string,workRef:string,result?:unknown){await this.change(commandKey,'work_known',workRef,result);}
 async uncertain(commandKey:string){await this.change(commandKey,'uncertain');}
 async complete(commandKey:string,result:unknown){await this.change(commandKey,'done',undefined,result);}
 private async change(commandKey:string,phase:string,workRef?:string,result?:unknown){
  const actor=await this.revalidate();await this.sql.begin(async tx=>{
   const rows=await tx`UPDATE workbench_commands SET phase=${phase},work_ref=coalesce(${workRef??null},work_ref),result=coalesce(${result===undefined?null:tx.json(result as postgres.JSONValue)},result),updated_at=now() WHERE family_ref=${actor.familyRef} AND person_ref=${actor.personRef} AND command_key=${commandKey} RETURNING command_key`;
   if(rows.length!==1)throw new Error('FORBIDDEN');await this.same(actor);
  });
 }
}
