import {attachmentRefSchema} from '@ai-super-canvas/core';
export async function readBoundedAttachmentBody(request:Request,limit:number):Promise<Uint8Array>{
 const length=request.headers.get('content-length');if(length!==null&&(!/^\d+$/.test(length)||Number(length)>limit))throw new Error('INVALID_REQUEST');
 const reader=request.body?.getReader();if(!reader)throw new Error('INVALID_REQUEST');const chunks:Uint8Array[]=[];let size=0;
 try{while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>limit){await reader.cancel();throw new Error('INVALID_REQUEST');}chunks.push(part.value);}const result=new Uint8Array(size);let offset=0;for(const chunk of chunks){result.set(chunk,offset);offset+=chunk.length;}return result;}finally{reader.releaseLock();}
}
export function attachmentFamilyPath(ref:string){if(!attachmentRefSchema.safeParse(ref).success)throw new Error('INVALID_REQUEST');return '/api/v1/attachments/'+ref;}
