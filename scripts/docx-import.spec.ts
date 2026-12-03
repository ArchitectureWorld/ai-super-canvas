import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
const library=readFileSync('apps/web/src/lib/docx-import.ts','utf8');
test('DOCX XML preserves literal title, paragraphs, every table row and rejects complex content',async({page})=>{
 await page.goto('about:blank');
 // Run the parser in a real browser with its native XML and stream APIs.
 const ts=await import('typescript');const code=ts.transpile(library.replace(/^import .*;\n/,'').replace(/export /g,''),{module:ts.ModuleKind.None,target:ts.ScriptTarget.ES2022}).replace(/export /g,'');
 const result=await page.evaluate(code=>{const source=code+'\nreturn {parseDocxXml,readDocxParts};';const api=new Function('structuredDocumentSchema',source)({parse:(value:unknown)=>value}) as {parseDocxXml:(parts:Map<string,string>,id:string)=>{blocks:Array<{text?:string;rows?:string[][];raw:string}>}};const w='http://schemas.openxmlformats.org/wordprocessingml/2006/main',p=(text:string)=>`<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`,wrap=(body:string)=>`<w:document xmlns:w="${w}"><w:body>${body}<w:sectPr/></w:body></w:document>`;const parse=(body:string)=>api.parseDocxXml(new Map([['word/document.xml',wrap(body)]]),'00000000-0000-4000-8000-000000000001');const body='<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>标题 🚀</w:t></w:r></w:p>'+p('原文 &amp; 段落')+'<w:tbl><w:tr><w:tc>'+p('第一行')+'</w:tc><w:tc>'+p('10')+'</w:tc></w:tr><w:tr><w:tc>'+p('第二行')+'</w:tc><w:tc>'+p('20')+'</w:tc></w:tr></w:tbl>';const document=parse(body);const rejected=[];for(const bad of ['<w:p><w:r><w:drawing/></w:r></w:p>','<w:ins>'+p('修订')+'</w:ins>','<w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>'+p('合并')+'</w:tc></w:tr></w:tbl>','<w:p><w:hyperlink>'+p('链接')+'</w:hyperlink></w:p>','<w:p><w:pPr><w:numPr/></w:pPr><w:r><w:t>编号</w:t></w:r></w:p>']){try{parse(bad);rejected.push(false);}catch{rejected.push(true);}}return {blocks:document.blocks,rejected};},code);
 expect(result.blocks[0]!.text).toBe('标题 🚀');expect(result.blocks[0]!.raw).toContain('Title');expect(result.blocks[1]!.text).toBe('原文 & 段落');expect(result.blocks[2]!.rows).toEqual([['第一行','10'],['第二行','20']]);expect(result.rejected).toEqual([true,true,true,true,true]);
});

for(const corrupt of [false,true])test(`DOCX ZIP deflate, CRC validation: corrupt=${corrupt}`,async({page})=>{
 await page.goto('about:blank');const ts=await import('typescript');const code=ts.transpile(library.replace(/^import .*;\n/,'').replace(/export /g,''),{module:ts.ModuleKind.None,target:ts.ScriptTarget.ES2022});
 const bytes=Array.from(readFileSync('scripts/fixtures/docx-basic.docx'));
 if(corrupt){for(let i=0;i<bytes.length-46;i++)if(bytes[i]===0x50&&bytes[i+1]===0x4b&&bytes[i+2]===1&&bytes[i+3]===2){bytes[i+16]^=1;}}
 const result=await page.evaluate(async({code,bytes})=>{const api=new Function('structuredDocumentSchema',code+'\nreturn {readDocxParts,parseDocxXml};')({parse:(value:unknown)=>value}) as {readDocxParts:(buffer:ArrayBuffer)=>Promise<Map<string,string>>;parseDocxXml:(parts:Map<string,string>,id:string)=>unknown};try{const parts=await api.readDocxParts(new Uint8Array(bytes).buffer);const document=api.parseDocxXml(parts,'00000000-0000-4000-8000-000000000001');return {ok:true,document};}catch{return {ok:false};}},{code,bytes});
 expect(result.ok).toBe(!corrupt);
 if(!corrupt){expect(JSON.stringify(result.document)).toContain('DOCX 精确历史正文');expect(JSON.stringify(result.document)).toContain('42');}
});
