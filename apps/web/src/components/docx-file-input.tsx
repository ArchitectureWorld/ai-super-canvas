'use client';
import {useEffect,useRef,useState} from 'react';
import type {StructuredDocument} from '@ai-super-canvas/core';
import {importDocx} from '../lib/docx-import';
export function DocxFileInput({busy,onImport}:{busy:boolean;onImport:(document:StructuredDocument)=>void}){
 const generation=useRef(0),alive=useRef(true);const [reading,setReading]=useState(false),[error,setError]=useState('');
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;generation.current++;};},[]);
 return <section aria-label="DOCX 文件导入"><p>导入 DOCX 标题、段落和规则表格，先预览再保存待审。只捕获正文 XML；字体、排版与页码不作精确还原。图片、页眉页脚、批注、修订、自动编号及合并单元格不支持，整份拒绝导入。表格所有行保留，列名使用中性编号。</p><label>选择 DOCX 文件<input type="file" accept=".docx" aria-label="选择 DOCX 文件" disabled={busy||reading} onChange={event=>{const file=event.target.files?.[0];event.target.value='';if(!file||busy||reading)return;const token=++generation.current;setReading(true);setError('');void importDocx(file).then(document=>{if(alive.current&&token===generation.current)onImport(document);}).catch(reason=>{if(alive.current&&token===generation.current)setError(reason instanceof Error?reason.message:'DOCX 解析失败');}).finally(()=>{if(alive.current&&token===generation.current)setReading(false);});}}/></label>{reading?<p role="status">正在本地解析 DOCX…</p>:null}{error?<p role="alert">{error}</p>:null}</section>;
}
