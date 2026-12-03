import {digestRuntimeTranscript,type RuntimeSnapshot,type RuntimeTranscriptMessage} from './contract';
/** Canvas persistence codec; generic adapter snapshots may support broader values. */
export function validateCheckpointSnapshot(snapshot:RuntimeSnapshot,transcript:readonly RuntimeTranscriptMessage[],expectedDigest:string):RuntimeSnapshot {
 if(Object.keys(snapshot).sort().join(',')!=='format,payload,version'||snapshot.format!=='fake-json'||snapshot.version!=='1'||!Array.isArray(snapshot.payload)||snapshot.payload.length>10000)throw new Error('checkpoint_format_unsupported');
 const payload=snapshot.payload;
 if(Reflect.ownKeys(payload).some(key=>typeof key!=='string'||(key!=='length'&&(!/^(0|[1-9][0-9]*)$/.test(key)||Number(key)>=payload.length))))throw new Error('checkpoint_payload_invalid');
 const ids=new Set<string>();let bytes=0;
 for(let index=0;index<snapshot.payload.length;index++){
  const row=snapshot.payload[index];
  if(!row||typeof row!=='object'||Object.keys(row).sort().join(',')!=='canvasMessageId,content,role'||typeof row.canvasMessageId!=='string'||!row.canvasMessageId.length||row.canvasMessageId.length>128||ids.has(row.canvasMessageId)||!['user','assistant','system','tool'].includes(row.role)||typeof row.content!=='string')throw new Error('checkpoint_payload_invalid');
  ids.add(row.canvasMessageId);bytes+=Buffer.byteLength(row.content);if(bytes>16*1024*1024)throw new Error('checkpoint_payload_invalid');
 }
 if(digestRuntimeTranscript(snapshot.payload)!==expectedDigest||digestRuntimeTranscript(transcript)!==expectedDigest)throw new Error('history_diverged');
 return structuredClone(snapshot);
}
export {digestRuntimeTranscript};
