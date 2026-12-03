import {structuredDocumentSchema,type StructuredDocument,type StructuredDocumentBlock} from '@ai-super-canvas/core';
const W='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const LIMIT=1024*1024;
const fail=(reason:string):never=>{throw new Error(`DOCX 未导入：${reason}`);};
const children=(node:Element)=>Array.from(node.children);
function xml(text:string){if(/<!DOCTYPE|<!ENTITY/i.test(text))fail('不支持 XML 实体');const result=new DOMParser().parseFromString(text,'application/xml');if(result.getElementsByTagName('parsererror').length)fail('XML 损坏');return result;}
function crc32(bytes:Uint8Array){let crc=0xffffffff;for(const b of bytes){crc^=b;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0;}
/** Bounded ZIP reader: never extracts paths or follows relationships. */
export async function readDocxParts(buffer:ArrayBuffer):Promise<Map<string,string>>{
 if(buffer.byteLength>LIMIT||buffer.byteLength<22)fail('文件大小必须介于 22 字节和 1 MiB');
 const bytes=new Uint8Array(buffer),view=new DataView(buffer);let end=-1;
 for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--)if(view.getUint32(i,true)===0x06054b50&&i+22+view.getUint16(i+20,true)===bytes.length){end=i;break;}
 if(end<0)fail('ZIP 目录损坏');
 const count=view.getUint16(end+10,true),size=view.getUint32(end+12,true),offset=view.getUint32(end+16,true);
 if(view.getUint16(end+4,true)||view.getUint16(end+6,true)||view.getUint16(end+8,true)!==count||count>256||offset+size!==end)fail('不支持分卷、ZIP64 或超限目录');
 const seen=new Set<string>(),parts=new Map<string,string>();let cursor=offset,total=0;
 for(let i=0;i<count;i++){
  if(cursor+46>end||view.getUint32(cursor,true)!==0x02014b50)fail('ZIP 条目损坏');
  const flags=view.getUint16(cursor+8,true),method=view.getUint16(cursor+10,true),crc=view.getUint32(cursor+16,true),compressed=view.getUint32(cursor+20,true),plain=view.getUint32(cursor+24,true),nameLength=view.getUint16(cursor+28,true),extra=view.getUint16(cursor+30,true),comment=view.getUint16(cursor+32,true),local=view.getUint32(cursor+42,true);
  if(cursor+46+nameLength+extra+comment>end)fail('ZIP 条目越界');
  const name=new TextDecoder('utf-8',{fatal:true}).decode(bytes.slice(cursor+46,cursor+46+nameLength));cursor+=46+nameLength+extra+comment;
  if(seen.has(name)||name.startsWith('/')||name.includes('..')||name.includes('\\'))fail('重复或非法 ZIP 路径');seen.add(name);total+=plain;
  if(flags&1||![0,8].includes(method)||plain>LIMIT||total>4*LIMIT||view.getUint16(cursor-46-nameLength-extra-comment+34,true))fail('加密、压缩格式或解压大小不支持');
  if(local+30>offset||view.getUint32(local,true)!==0x04034b50)fail('ZIP 本地头损坏');
  const localName=view.getUint16(local+26,true),start=local+30+localName+view.getUint16(local+28,true);
  if(start+compressed>offset||view.getUint16(local+8,true)!==method||view.getUint16(local+6,true)!==flags||new TextDecoder().decode(bytes.slice(local+30,local+30+localName))!==name)fail('ZIP 本地头不一致');
  if(!['word/document.xml','word/styles.xml'].includes(name))continue;
  const data=bytes.slice(start,start+compressed);let output=data;
  if(method===8){const reader=new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();const chunks:Uint8Array[]=[];let length=0;try{while(true){const item=await reader.read();if(item.done)break;length+=item.value.length;if(length>plain||length>LIMIT){await reader.cancel();fail('解压大小超限');}chunks.push(item.value);}}finally{reader.releaseLock();}output=new Uint8Array(length);let at=0;for(const chunk of chunks){output.set(chunk,at);at+=chunk.length;}}
  if(output.length!==plain||crc32(output)!==crc)fail('ZIP 内容校验失败');parts.set(name,new TextDecoder('utf-8',{fatal:true}).decode(output));
 }
 if(cursor!==end||!seen.has('[Content_Types].xml')||!parts.has('word/document.xml'))fail('不是支持的 DOCX');
 for(const name of seen)if(/^word\/(media\/|embeddings\/|vbaProject|footnotes\.xml|endnotes\.xml|comments\.xml|header\d*\.xml|footer\d*\.xml)/.test(name))fail(`包含不支持的内容 ${name}`);
 return parts;
}
function paragraph(node:Element){let text='';for(const child of children(node)){if(child.namespaceURI!==W)fail('段落包含扩展内容');if(child.localName==='pPr')continue;if(child.localName!=='r')fail(`段落包含 ${child.localName}`);for(const run of children(child)){if(run.namespaceURI!==W)fail('文本包含扩展内容');switch(run.localName){case 'rPr':break;case 't':text+=run.textContent??'';break;case 'tab':text+='\t';break;case 'br':case 'cr':if(run.getAttributeNS(W,'type')==='page')fail('不支持分页定位');text+='\n';break;default:fail(`文本包含 ${run.localName}`);}}}if(node.getElementsByTagNameNS(W,'numPr').length)fail('不支持自动编号列表');return text;}
export function parseDocxXml(parts:Map<string,string>,documentId:string):StructuredDocument{
 const source=parts.get('word/document.xml');if(!source)return fail('缺少正文');const dom=xml(source),root=dom.documentElement;
 if(root.namespaceURI!==W||root.localName!=='document')fail('不支持该 Word XML 格式');
 const bodies=children(root);if(bodies.length!==1||bodies[0]!.localName!=='body')fail('正文结构不支持');
 for(const name of ['ins','del','moveFrom','moveTo','drawing','pict','object','altChunk','fldSimple','fldChar','instrText','sdt','vanish','webHidden','footnoteReference','endnoteReference','commentReference','lastRenderedPageBreak','headerReference','footerReference','gridBefore','gridAfter'])if(dom.getElementsByTagNameNS(W,name).length)fail(`包含不支持的内容 ${name}`);
 for(const tag of ['t','r','p'])for(const node of Array.from(dom.getElementsByTagNameNS(W,tag))){const expected=tag==='t'?['r']:tag==='r'?['p']:['body','tc'];if(!node.parentElement||node.parentElement.namespaceURI!==W||!expected.includes(node.parentElement.localName))fail('文本位于不支持的容器');}
 const blocks:StructuredDocumentBlock[]=[];
 for(const [index,node] of children(bodies[0]!).entries()){
  if(node.namespaceURI!==W)fail('正文包含扩展内容');if(node.localName==='sectPr')continue;
  const base={id:`docx-body-${index+1}`,page:null,raw:new XMLSerializer().serializeToString(node),references:[]};
  if(node.localName==='p'){blocks.push({...base,type:'text',text:paragraph(node)});continue;}
  if(node.localName!=='tbl')fail(`正文包含 ${node.localName}`);
  if(node.getElementsByTagNameNS(W,'gridSpan').length||node.getElementsByTagNameNS(W,'vMerge').length||node.getElementsByTagNameNS(W,'hMerge').length)fail('表格含合并单元格');
  const rows:string[][]=[];for(const row of children(node)){if(['tblPr','tblGrid'].includes(row.localName))continue;if(row.namespaceURI!==W||row.localName!=='tr')fail('不规则表格');const cells:string[]=[];for(const cell of children(row)){if(cell.localName==='trPr')continue;if(cell.namespaceURI!==W||cell.localName!=='tc')fail('不规则表格行');const texts:string[]=[];for(const part of children(cell)){if(part.localName==='tcPr')continue;if(part.namespaceURI!==W||part.localName!=='p')fail('不支持嵌套表格');texts.push(paragraph(part));}cells.push(texts.join('\n'));}rows.push(cells);}
  const width=rows[0]?.length??0;if(!width||rows.some(row=>row.length!==width))fail('表格行列不一致');
  // A Word first row is not necessarily a header: use neutral labels and preserve every row.
  blocks.push({...base,type:'table',headers:Array.from({length:width},(_,i)=>`列 ${i+1}`),units:Array(width).fill(null),rows});
 }
 if(!blocks.some(block=>block.type==='table'||block.type==='text'&&block.text.trim()))fail('正文为空');
 try{return structuredDocumentSchema.parse({namespace:'canvas.structured-document',schema_version:1,documentId,documentRevision:1,previousArtifactId:null,blocks});}catch{return fail('超过既有文稿限制（100 块、64 KiB 或 12000 字符）');}
}
export async function importDocx(file:File){if(!/\.docx$/i.test(file.name)||file.size>LIMIT)fail('仅支持不超过 1 MiB 的 .docx');return parseDocxXml(await readDocxParts(await file.arrayBuffer()),crypto.randomUUID());}
