import {z} from 'zod';
import {attachmentPublicMetadataSchema,MAX_ATTACHMENTS_PER_MESSAGE,type AttachmentPublicMetadata} from '@ai-super-canvas/core';
const scope=z.object({personRef:z.string().regex(/^person:[a-z0-9._:-]+$/),projectId:z.uuid(),sessionId:z.uuid()}).strict();
const record=scope.extend({version:z.literal(1),attachments:z.array(attachmentPublicMetadataSchema).max(MAX_ATTACHMENTS_PER_MESSAGE).refine(values=>new Set(values.map(a=>a.attachmentRef)).size===values.length)}).strict();
export class ProjectAttachmentDraft{
 readonly key:string;private readonly scope:z.infer<typeof scope>;
 constructor(private storage:Pick<Storage,'getItem'|'setItem'|'removeItem'>,personRef:string,projectId:string,sessionId:string){this.scope=scope.parse({personRef,projectId,sessionId});this.key=`workbench-session-draft:${personRef}:${projectId}:${sessionId}:attachments`;}
 read():AttachmentPublicMetadata[]{try{const raw=this.storage.getItem(this.key);if(!raw||new TextEncoder().encode(raw).length>65536)return [];const value=record.parse(JSON.parse(raw));if(Object.entries(this.scope).some(([key,v])=>value[key as keyof typeof this.scope]!==v))return [];return value.attachments;}catch{return [];}}
 save(attachments:AttachmentPublicMetadata[]){if(!attachments.length){this.storage.removeItem(this.key);return;}const value=record.parse({...this.scope,version:1,attachments});const raw=JSON.stringify(value);if(new TextEncoder().encode(raw).length>65536)throw new Error('附件草稿超过保存预算');this.storage.setItem(this.key,raw);}
}
