import {canonicalIntegrationJson} from './integrations/family-vendor/workAuthorization';
import {z} from 'zod';
// This is the paragraph shape emitted by CanvasProposalRepository.accept.
// Metadata is validated but never treated as visible text or authority.
const publishedParagraphSchema=z.object({
 type:z.literal('paragraph'),
 content:z.array(z.object({type:z.literal('text'),text:z.string()}).strict()).min(1),
 attrs:z.object({structuredDocument:z.object({
  documentId:z.uuid(),documentRevision:z.number().int().positive(),
  artifactId:z.uuid(),artifactRevision:z.number().int().positive(),
  artifactHash:z.string().regex(/^[a-f0-9]{64}$/),verification:z.literal('unverified'),
 }).strict()}).strict().optional(),
}).strict();
/** Hash wire source content with SHA-256 over UTF-8 bytes of this canonical JSON. */
export const sourceMessageCanonical = canonicalIntegrationJson;
export function sourceMessageText(value:unknown):string {
 if(typeof value==='string')return value;
 if(value && typeof value==='object'){
  if('type' in value && value.type==='document'){
   if(!('blocks' in value)||!Array.isArray(value.blocks))throw Error('UNAVAILABLE');
   return value.blocks.map(raw=>{
    if(!raw||typeof raw!=='object')throw Error('UNAVAILABLE');
    const block=raw as Record<string,unknown>;
    if(block.type==='paragraph'){
     const paragraph=publishedParagraphSchema.safeParse(block);
     if(!paragraph.success)throw Error('UNAVAILABLE');
     return paragraph.data.content.map(leaf=>leaf.text).join('');
    }
    if(block.type!=='family-work-source'||block.schemaVersion!=='family-work-source/1.0'||typeof block.goal!=='string'||typeof block.summary!=='string')throw Error('UNAVAILABLE');
    return[block.goal,block.summary].filter(text=>text.length>0).join('\n\n');
   }).join('\n\n');
  }
  if('text' in value && typeof value.text==='string')return value.text;
  if('content' in value && Array.isArray(value.content))return value.content.map(sourceMessageText).join('\n');
 }
 return '';
}
export function matchesSourceSelection(value:unknown,selector:{exact:string;startCodePoint?:number;endCodePoint?:number}):boolean {
 const points=Array.from(sourceMessageText(value));
 return selector.startCodePoint===undefined || selector.endCodePoint===undefined
  ? points.join('').includes(selector.exact)
  : selector.endCodePoint<=points.length && points.slice(selector.startCodePoint,selector.endCodePoint).join('')===selector.exact;
}
