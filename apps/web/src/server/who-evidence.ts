import type {ProcessEvidenceInput} from '@ai-super-canvas/db';

export type WhoEvidenceSelection={kind:'node'|'edge'|'candidate';id:string};
type SupportedObject={id:string;graph:string;properties:Record<string,unknown>;source_refs:ReadonlyArray<{source_anchor:{type:string;value:Record<string,unknown>}}>};
type WhoEvidenceSlice={workflowId:string;subjectRootId:string;graphSlice:{graph:string;nodes:ReadonlyArray<SupportedObject>;edges:ReadonlyArray<SupportedObject>};candidates:ReadonlyArray<{changeId:string;payload:SupportedObject}>};

/** Admission only: callers must obtain and validate the protected Who slice,
 * then read the exact immutable source through the existing live repository. */
export function assertWhoEvidenceSupport(slice:WhoEvidenceSlice,selection:WhoEvidenceSelection,input:ProcessEvidenceInput):void {
 const deny=():never=>{throw new Error('FORBIDDEN');};
 if(slice.workflowId!==input.workflowId||slice.graphSlice.graph!=='me_who')deny();
 const object=selection.kind==='candidate'?slice.candidates.find(c=>c.changeId===selection.id)?.payload:
  (selection.kind==='node'?slice.graphSlice.nodes:slice.graphSlice.edges).find(o=>o.id===selection.id);
 if(!object||object.graph!=='me_who'||object.properties.subject_root_id!==slice.subjectRootId)deny();
 const expected={workflow_id:input.workflowId,session_id:input.sessionId,source_id:input.sourceId,
  source_revision:input.sourceRevision,snapshot_hash:input.sourceHash,message_id:input.messageId,
  message_hash:input.messageHash,transcript_ordinal:input.transcriptOrdinal,role:input.role};
 if(!object!.source_refs.some(ref=>ref.source_anchor.type==='conversation_message'&&
  Object.entries(expected).every(([key,value])=>ref.source_anchor.value[key]===value)))deny();
}
