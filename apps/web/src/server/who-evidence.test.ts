import {expect,it} from 'vitest';
import {assertWhoEvidenceSupport} from './who-evidence';
const input={workflowId:'00000000-0000-4000-8000-000000000001',sessionId:'00000000-0000-4000-8000-000000000002',sourceId:'canvas:session:00000000-0000-4000-8000-000000000002',sourceRevision:1,sourceHash:'a'.repeat(64),messageId:'00000000-0000-4000-8000-000000000003',messageHash:'b'.repeat(64),transcriptOrdinal:0,role:'user' as const};
const root='who:user:'+'c'.repeat(64);
const ref={source_anchor:{type:'conversation_message',value:{workflow_id:input.workflowId,session_id:input.sessionId,source_id:input.sourceId,source_revision:1,snapshot_hash:input.sourceHash,message_id:input.messageId,message_hash:input.messageHash,transcript_ordinal:0,role:'user'}}};
const node={id:'who:preference:fixture',graph:'me_who',properties:{subject_root_id:root},source_refs:[ref]};
const slice={workflowId:input.workflowId,subjectRootId:root,graphSlice:{graph:'me_who',nodes:[node],edges:[]},candidates:[{changeId:'candidate:fixture',payload:node}]};
it('admits only exact evidence of the explicitly selected private Who object or candidate',()=>{
 expect(()=>assertWhoEvidenceSupport(slice,{kind:'node',id:node.id},input)).not.toThrow();
 expect(()=>assertWhoEvidenceSupport(slice,{kind:'candidate',id:'candidate:fixture'},input)).not.toThrow();
 for(const patch of [{sourceRevision:2},{sourceHash:'d'.repeat(64)},{messageHash:'e'.repeat(64)},{sessionId:input.workflowId},{messageId:input.sessionId},{transcriptOrdinal:1},{role:'assistant' as const},{workflowId:input.sessionId}])expect(()=>assertWhoEvidenceSupport(slice,{kind:'node',id:node.id},{...input,...patch})).toThrow('FORBIDDEN');
});
it('rejects another object even when the same source is authorized; no Brain or foreign subject fallback',()=>{
 for(const selection of [{kind:'edge' as const,id:node.id},{kind:'node' as const,id:'foreign'},{kind:'candidate' as const,id:'foreign'}])expect(()=>assertWhoEvidenceSupport(slice,selection,input)).toThrow('FORBIDDEN');
 expect(()=>assertWhoEvidenceSupport({...slice,graphSlice:{...slice.graphSlice,graph:'me_brain'}},{kind:'node',id:node.id},input)).toThrow('FORBIDDEN');
 expect(()=>assertWhoEvidenceSupport({...slice,subjectRootId:'who:user:'+'f'.repeat(64)},{kind:'node',id:node.id},input)).toThrow('FORBIDDEN');
 expect(()=>assertWhoEvidenceSupport({...slice,graphSlice:{...slice.graphSlice,nodes:[{...node,graph:'me_brain'}]}},{kind:'node',id:node.id},input)).toThrow('FORBIDDEN');
});
