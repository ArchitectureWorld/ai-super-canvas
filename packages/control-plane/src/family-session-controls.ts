import {createHash} from 'node:crypto';
import {digestRuntimeTranscript} from '@ai-super-canvas/ai';
import type {FamilyTextSnapshot,FamilyNativeSnapshot,FamilyNativeTurnEvidence,LifecycleStep} from '@ai-super-canvas/db';
/** Hash the entire persisted prompt/reply history using the Broker's exact wire ordering. */
export function familyTextHistory(rows:LifecycleStep['transcript']) {
 if(!Array.isArray(rows)||rows.length<2||rows.length>200||rows.length%2)throw new Error('checkpoint_payload_invalid');
 const ids=new Set<string>();
 const payload=rows.map((row,index)=>{
  if(!row||typeof row.canvasMessageId!=='string'||!row.canvasMessageId||row.canvasMessageId.length>128||ids.has(row.canvasMessageId)||row.role!==(index%2?'assistant':'user')||typeof row.content!=='string'||!row.content.trim()||row.content.length>12000)throw new Error('checkpoint_payload_invalid');
  ids.add(row.canvasMessageId);return {canvasMessageId:row.canvasMessageId,role:row.role as 'user'|'assistant',content:row.content};
 });
 const messages=payload.map(row=>({role:row.role,content:row.content}));const serialized=JSON.stringify(messages);
 if(Buffer.byteLength(serialized)>=124*1024)throw new Error('checkpoint_payload_invalid');
 return {payload,messages,historySha256:createHash('sha256').update(serialized).digest('hex'),messageCount:messages.length};
}
export function validateFamilyTextSnapshot(value:unknown,rows:LifecycleStep['transcript'],externalSessionRef:string):FamilyTextSnapshot {
 const s=value as FamilyTextSnapshot;
 if(!s||typeof s!=='object'||Object.keys(s).sort().join(',')!=='checkpointRef,externalSessionRef,format,historySha256,messageCount,payload,version'||s.format!=='direct-text-v1'||s.version!=='1'||typeof s.checkpointRef!=='string'||!/^checkpoint:[a-z0-9][a-z0-9._:-]{1,126}$/.test(s.checkpointRef))throw new Error('checkpoint_payload_invalid');
 const history=familyTextHistory(rows);const saved=familyTextHistory(s.payload);
 if(s.externalSessionRef!==externalSessionRef||s.historySha256!==history.historySha256||saved.historySha256!==history.historySha256||s.messageCount!==history.messageCount||digestRuntimeTranscript(s.payload)!==digestRuntimeTranscript(rows))throw new Error('history_diverged');
 return structuredClone(s);
}
/** Local message evidence is intentionally separate from the opaque complete Hermes tool history. */
export function familyCanvasTranscript(rows:LifecycleStep['transcript']):FamilyNativeSnapshot['canvasTranscript'] {
 if(!Array.isArray(rows)||rows.length<2||rows.length>1000||rows.length%2)throw new Error('checkpoint_payload_invalid');
 const ids=new Set<string>();let bytes=0;
 return rows.map((row,index)=>{
  if(!row||Object.keys(row).sort().join(',')!=='canvasMessageId,content,role'||typeof row.canvasMessageId!=='string'||!row.canvasMessageId||row.canvasMessageId.length>128||ids.has(row.canvasMessageId)||row.role!==(index%2?'assistant':'user')||typeof row.content!=='string'||!row.content.trim()||row.content.length>12000||row.content.includes('\0'))throw new Error('checkpoint_payload_invalid');
  ids.add(row.canvasMessageId);bytes+=Buffer.byteLength(row.content);if(bytes>16*1024*1024)throw new Error('checkpoint_payload_invalid');
  return {canvasMessageId:row.canvasMessageId,role:row.role as 'user'|'assistant',content:row.content};
 });
}
function validNativeAudit(value:FamilyNativeTurnEvidence){return /^invocation:[a-z0-9][a-z0-9._:-]{1,126}$/.test(value.lastInvocationRef)&&/^[a-f0-9]{64}$/.test(value.lastTurnPromptSha256)&&/^[a-f0-9]{64}$/.test(value.lastTurnResponseSha256);}
export function verifyFamilyNativeAudit(value:FamilyNativeTurnEvidence,audit:FamilyNativeTurnEvidence):void {
 if(!validNativeAudit(value)||!validNativeAudit(audit)||value.lastInvocationRef!==audit.lastInvocationRef||value.lastTurnPromptSha256!==audit.lastTurnPromptSha256||value.lastTurnResponseSha256!==audit.lastTurnResponseSha256)throw new Error('history_diverged');
}
export function validateFamilyNativeSnapshot(value:unknown,rows:LifecycleStep['transcript'],externalSessionRef:string):FamilyNativeSnapshot {
 const s=value as FamilyNativeSnapshot;
 if(!s||typeof s!=='object'||Object.keys(s).sort().join(',')!=='canvasTranscript,checkpointRef,externalSessionRef,format,historySha256,lastInvocationRef,lastTurnPromptSha256,lastTurnResponseSha256,messageCount,version'||s.format!=='hermes-state-v1'||s.version!=='1'||!validNativeAudit(s)||typeof s.historySha256!=='string'||!/^[a-f0-9]{64}$/.test(s.historySha256)||!Number.isInteger(s.messageCount)||s.messageCount<2||s.messageCount>1000||typeof s.checkpointRef!=='string'||!/^checkpoint:[a-z0-9][a-z0-9._:-]{1,126}$/.test(s.checkpointRef)||typeof s.externalSessionRef!=='string'||!/^external-session:hermes-[a-z0-9._-]+-hermes-native-[a-f0-9]{32}$/.test(s.externalSessionRef))throw new Error('checkpoint_payload_invalid');
 const canvas=familyCanvasTranscript(rows);const saved=familyCanvasTranscript(s.canvasTranscript);
 if(s.externalSessionRef!==externalSessionRef||digestRuntimeTranscript(saved)!==digestRuntimeTranscript(canvas))throw new Error('history_diverged');
 return structuredClone(s);
}
export function validateFamilySnapshot(value:FamilyTextSnapshot|FamilyNativeSnapshot|unknown,rows:LifecycleStep['transcript'],externalSessionRef:string){
 return value&&typeof value==='object'&&'format' in value&&value.format==='hermes-state-v1'?validateFamilyNativeSnapshot(value,rows,externalSessionRef):validateFamilyTextSnapshot(value,rows,externalSessionRef);
}
