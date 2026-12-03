import {z} from 'zod';
import {documentBlockText,type DocumentSourceSnapshot} from './integrations/family-vendor/documentSource';
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const common={exact:z.string().min(1).max(12000),proposalId:z.uuid(),artifactId:z.uuid(),artifactRevision:z.number().int().positive(),artifactHash:hash,documentId:z.uuid(),documentRevision:z.number().int().positive(),blockId:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/)};
export const RichDocumentSelectorSchema=z.discriminatedUnion('kind',[
 z.object({...common,kind:z.literal('table-cell'),cellPath:z.object({row:z.number().int().nonnegative(),column:z.number().int().nonnegative()}).strict()}).strict(),
 z.object({...common,kind:z.literal('image-region'),resourceHash:hash,region:z.object({x:z.number().finite().min(0).max(1),y:z.number().finite().min(0).max(1),width:z.number().finite().positive().max(1),height:z.number().finite().positive().max(1)}).strict().refine(r=>r.x+r.width<=1&&r.y+r.height<=1,'Region exceeds image bounds')}).strict(),
]);
export type RichDocumentSelector=z.infer<typeof RichDocumentSelectorSchema>;
export type SafeSvgTag='rect'|'circle'|'ellipse'|'line'|'polyline'|'polygon'|'path'|'text';
export interface SafeStaticSvg {viewBox:string;primitives:Array<{tag:SafeSvgTag;attributes:Record<string,string>;text:string|null}>}
const tags=new Set<SafeSvgTag>(['rect','circle','ellipse','line','polyline','polygon','path','text']);
const geometryAttributes:Record<SafeSvgTag,string[]>={
 rect:['x','y','width','height','rx','ry'],circle:['cx','cy','r'],ellipse:['cx','cy','rx','ry'],
 line:['x1','y1','x2','y2'],polyline:['points'],polygon:['points'],path:['d'],text:['x','y','font-size','text-anchor'],
};
const paintAttributes=['fill','stroke','stroke-width','opacity','fill-opacity','stroke-opacity'];
const SVG_GEOMETRY_LIMIT=1_000_000;
function unsafeSvg():never{throw new Error('UNSAFE_SVG');}
function numericList(value:string):number[]{
 const tokens=value.trim().split(/[\s,]+/);
 if(!value.trim()||tokens.some(token=>!/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/.test(token)))return unsafeSvg();
 const numbers=tokens.map(Number);
 if(numbers.some(number=>!Number.isFinite(number)||Math.abs(number)>SVG_GEOMETRY_LIMIT))return unsafeSvg();
 return numbers;
}
/** Minimal absolute path grammar; complex/relative paths remain literal source only. */
function validatePath(value:string):void{
 let remaining=value.trim();let commands=0;let started=false;
 while(remaining){
  const command=/^([MLHVZ])/.exec(remaining);if(!command)return unsafeSvg();
  const kind=command[1]!;if(!started&&kind!=='M')return unsafeSvg();started=true;
  remaining=remaining.slice(1);
  // Exponent letters belong to a number; split only on recognized commands and reject all others via numericList.
  const boundary=remaining.search(/[MLHVZ]/);const raw=boundary<0?remaining:remaining.slice(0,boundary);
  if(kind==='Z'){if(raw.trim())return unsafeSvg();}
  else {const values=numericList(raw);if((kind==='M'||kind==='L')?(values.length<2||values.length%2!==0):values.length<1)return unsafeSvg();}
  remaining=boundary<0?'':remaining.slice(boundary);if(++commands>200)return unsafeSvg();
 }
 if(!commands)return unsafeSvg();
}
function svgAttributes(raw:string,tag:SafeSvgTag|'svg'):Record<string,string>{
 const result:Record<string,string>={};let remaining=raw;
 while(remaining.trim()){
  const match=/^\s+([A-Za-z][A-Za-z0-9-]*)\s*=\s*(?:"([^"<>]*)"|'([^'<>]*)')/.exec(remaining);if(!match)return unsafeSvg();
  const key=match[1]!,value=match[2]??match[3]!;
  const allowed=tag==='svg'?['xmlns','viewBox','width','height']:[...geometryAttributes[tag],...paintAttributes];
  if(Object.hasOwn(result,key)||!allowed.includes(key))return unsafeSvg();
  if(key==='xmlns'){if(value!=='http://www.w3.org/2000/svg')return unsafeSvg();}
  else if(key==='fill'||key==='stroke'){
   if(!/^(?:none|#[a-fA-F0-9]{3}|#[a-fA-F0-9]{4}|#[a-fA-F0-9]{6}|#[a-fA-F0-9]{8}|black|white|red|green|blue|gray|grey|yellow|orange|purple|transparent|currentColor)$/.test(value))return unsafeSvg();
  }else if(key==='text-anchor'){if(!['start','middle','end'].includes(value))return unsafeSvg();}
  else if(key==='d')validatePath(value);
  else {
   const values=numericList(value);
   if(key==='viewBox'){if(values.length!==4||values[2]!<=0||values[3]!<=0)return unsafeSvg();}
   else if(key==='points'){if(values.length<(tag==='polygon'?6:4)||values.length%2!==0)return unsafeSvg();}
   else {if(values.length!==1)return unsafeSvg();const number=values[0]!;
    if(['width','height','r','rx','ry','stroke-width','font-size'].includes(key)&&number<0)return unsafeSvg();
    if(['opacity','fill-opacity','stroke-opacity'].includes(key)&&(number<0||number>1))return unsafeSvg();
    if(tag==='svg'&&['width','height'].includes(key)&&number<=0)return unsafeSvg();
   }
  }
  result[key]=value;remaining=remaining.slice(match[0].length);
 }
 return result;
}
/** Fail closed static XML subset converted to data; never browser HTML or external fetch. */
export function parseSafeStaticSvg(svg:string):SafeStaticSvg {
 if(svg.length>12000||/[&]|<!|<\?/.test(svg))return unsafeSvg();
 // XML text permits tab, LF and CR; all other ASCII C0 controls fail closed.
 for(let index=0;index<svg.length;index++){const code=svg.charCodeAt(index);if(code<=31&&code!==9&&code!==10&&code!==13)return unsafeSvg();}
 const root=/^\s*<svg\b([^<>]*)>([\s\S]*)<\/svg>\s*$/.exec(svg);if(!root)return unsafeSvg();
 const rootAttrs=svgAttributes(root[1]!,'svg');
 const viewBox=rootAttrs.viewBox??`0 0 ${rootAttrs.width??'100'} ${rootAttrs.height??'100'}`;
 const dimensions=numericList(viewBox);if(dimensions.length!==4||dimensions[2]!<=0||dimensions[3]!<=0)return unsafeSvg();
 const primitives:SafeStaticSvg['primitives']=[];let body=root[2]!;
 while(body.trim()){
  const match=/^\s*<([a-z]+)\b([^<>]*?)(?:\/\s*>|>([^<>]*)<\/\1\s*>)/.exec(body);
  if(!match||!tags.has(match[1] as SafeSvgTag))return unsafeSvg();const tag=match[1] as SafeSvgTag;
  if(tag!=='text'&&match[3]?.trim())return unsafeSvg();
  primitives.push({tag,attributes:svgAttributes(match[2]!,tag),text:tag==='text'?(match[3]??''):null});
  if(primitives.length>200)return unsafeSvg();body=body.slice(match[0].length);
 }
 if(!primitives.length)return unsafeSvg();return {viewBox:dimensions.join(' '),primitives};
}
export async function validateRichDocumentSelector(snapshot:Pick<DocumentSourceSnapshot,'proposalId'|'artifactId'|'artifactRevision'|'artifactHash'|'document'>,raw:RichDocumentSelector):Promise<void>{
 const selector=RichDocumentSelectorSchema.parse(raw);
 if(selector.proposalId!==snapshot.proposalId||selector.artifactId!==snapshot.artifactId||selector.artifactRevision!==snapshot.artifactRevision||selector.artifactHash!==snapshot.artifactHash||selector.documentId!==snapshot.document.documentId||selector.documentRevision!==snapshot.document.documentRevision||selector.exact!==documentBlockText(snapshot.document,selector.blockId))throw new Error('CONFLICT');
 const block=snapshot.document.blocks.find(b=>b.id===selector.blockId);
 if(selector.kind==='table-cell'){if(block?.type!=='table'||selector.cellPath.row>=block.rows.length||selector.cellPath.column>=block.headers.length)throw new Error('CONFLICT');}
 else {if(block?.type!=='figure')throw new Error('CONFLICT');parseSafeStaticSvg(block.svg);const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(block.svg));const hash=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');if(hash!==selector.resourceHash)throw new Error('CONFLICT');}
}
