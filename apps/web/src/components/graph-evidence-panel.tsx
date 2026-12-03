'use client';
import {canonicalIntegrationJson,documentSourceEvidenceRequestSchema,documentSourceEvidenceResponseSchema,verifyDocumentSourceSnapshot,type DocumentSourceEvidenceRequest,type DocumentSourceEvidenceResponse} from '@ai-super-canvas/core';
import {LiteralStructuredDocPanel,sha256} from './structured-document-panel';
import React,{useEffect,useRef,useState} from 'react';
import {combinedGraph,relationLabel,sourceKindLabel} from './graph-view-model';
import {codeEvidenceRequestSchema,codeEvidenceResponseSchema,type CodeEvidenceRequest,type CodeEvidenceResponse,type ScopedGraphSlice} from '@ai-super-canvas/core';
import type {GraphSelection,GraphDisplaySlice} from './graph-view-model';
import type {WhoEvidenceSelection} from '../server/who-evidence';
export interface ExactEvidenceRequest {workflowId:string;sourceId:string;sourceRevision:number;sourceHash:string;messageId:string;messageHash:string;sessionId:string;transcriptOrdinal:number;role:'user'|'assistant'|'system'|'tool'}
export type WhoEvidenceResolver=(request:ExactEvidenceRequest,selection:WhoEvidenceSelection)=>Promise<ExactEvidence|undefined>;
export function graphEvidenceResolver(domain:string,selection:WhoEvidenceSelection|undefined,resolve:(request:ExactEvidenceRequest)=>Promise<ExactEvidence|undefined>,resolveWho?:WhoEvidenceResolver){
 return async(request:ExactEvidenceRequest)=>{
  if(domain==='me_who'){
   if(!selection||!resolveWho)throw new Error('WHO_EVIDENCE_UNAVAILABLE');
   return resolveWho(request,selection);
  }
  return resolve(request);
 };
}
export interface ExactEvidence extends ExactEvidenceRequest {text:string;occurredAt:string}
const fields=['workflowId','sourceId','sourceRevision','sourceHash','messageId','messageHash','sessionId','transcriptOrdinal','role'] as const;
export function evidenceMatches(request:ExactEvidenceRequest,response:ExactEvidence){return !!response&&fields.every(field=>request[field]===response[field])&&typeof response.text==='string'&&typeof response.occurredAt==='string'&&Number.isFinite(Date.parse(response.occurredAt));}
export class EvidenceReader {
 private generation=0;
 invalidate(){this.generation++;}
 async read(request:ExactEvidenceRequest,resolve:(request:ExactEvidenceRequest)=>Promise<ExactEvidence|undefined>){const current=++this.generation;const result=await resolve(request);if(current!==this.generation||!result)return undefined;if(!evidenceMatches(request,result))throw new Error('EVIDENCE_MISMATCH');return result;}
}
export function ImmutableEvidenceView({evidence}:{evidence:ExactEvidence}){return React.createElement('section',{'data-testid':'historical-evidence','aria-label':'不可变版本证据'},
 React.createElement('h4',null,'不可变版本证据'),React.createElement('p',null,'来源版本 ',React.createElement('span',{'data-testid':'evidence-source-revision'},String(evidence.sourceRevision))),
 React.createElement('p',null,'快照校验 ',React.createElement('code',{'data-testid':'evidence-snapshot-hash'},evidence.sourceHash)),
 React.createElement('p',null,'消息校验 ',React.createElement('code',{'data-testid':'evidence-message-hash'},evidence.messageHash)),
 React.createElement('p',null,`会话 ${evidence.sessionId} · 消息 ${evidence.messageId} · 消息序号 ${evidence.transcriptOrdinal} · ${evidence.role} · ${evidence.occurredAt}`),
 React.createElement('textarea',{'aria-label':'不可变来源文本',readOnly:true,value:evidence.text,rows:8}));}
export type CodeEvidenceResolver=(request:CodeEvidenceRequest)=>Promise<unknown>;
const codeFields=['protocolVersion','workflowId','sourceId','sourceRevision','sourceHash','manifestHash','fragmentId','fragmentHash'] as const;
export class CodeEvidenceReader {
 private generation=0;
 invalidate(){this.generation++;}
 async read(request:CodeEvidenceRequest,resolve:CodeEvidenceResolver){const current=++this.generation;const result=await resolve(codeEvidenceRequestSchema.parse(request));if(current!==this.generation||result===undefined)return undefined;const parsed=codeEvidenceResponseSchema.safeParse(result);if(!parsed.success||!codeFields.every(field=>parsed.data[field]===request[field]))throw new Error('CODE_EVIDENCE_MISMATCH');if(parsed.data.nativeKind==='PYTHON_AST_REFERENCE'){const source=parsed.data.file,target=parsed.data.relatedFiles?.[0];if(!source||!target)throw new Error('CODE_EVIDENCE_MISMATCH');const hashes=await Promise.all([sha256(source.text),sha256(target.text),sha256(canonicalIntegrationJson(parsed.data.structure))]);if(current!==this.generation)return undefined;if(hashes[0]!==source.fileHash||hashes[1]!==target.fileHash||hashes[2]!==request.fragmentHash)throw new Error('CODE_EVIDENCE_MISMATCH');}return parsed.data;}
}
export function ImmutableCodeEvidenceView({evidence}:{evidence:CodeEvidenceResponse}){const directory=["Folder","CONTAINS_FOLDER","CONTAINS_FILE"].includes(evidence.nativeKind);const reference='reference_validation' in evidence.structure?evidence.structure.reference_validation:undefined;return <section data-testid="historical-code-evidence" aria-label="不可变代码版本证据">
 <h4>不可变代码版本证据</h4><p>来源 {evidence.sourceId}</p><p>来源版本 <span data-testid="code-evidence-source-revision">{evidence.sourceRevision}</span></p>
 <p>快照校验 <code data-testid="code-evidence-snapshot-hash">{evidence.sourceHash}</code></p>
 <p>清单校验 <code data-testid="code-evidence-manifest-hash">{evidence.manifestHash}</code></p>
 <p>片段 {evidence.fragmentId} · 校验 <code data-testid="code-evidence-fragment-hash">{evidence.fragmentHash}</code></p>
 <p>稳定对象 <code data-testid="code-evidence-object-id">{evidence.stableObjectId}</code> · {evidence.nativeKind==='PYTHON_AST_REFERENCE'?'校验器关系类型':'原生类型'} {evidence.nativeKind}</p>
 {evidence.nativeKind==='IMPORTS'?<p>静态导入声明；不证明符号被引用或运行时依赖。</p>:null}
 <p>静态分析结构；运行时未观察。{evidence.structure.type==='SUGGESTED_CODE_RELATION'?'跨平台建议路径未验证；准确度未验证，人工采纳不代表运行事实。':''}</p>
 {reference?<section aria-label="已校验的静态词法引用"><h5>Python AST 静态词法引用（有限子集）</h5><p>按本版本源码的明确词法绑定校验；导入声明、调用和运行事实分别处理。</p><pre data-testid="code-reference-positions">{JSON.stringify({references:reference.references,targetDeclaration:reference.target_location},null,2)}</pre></section>:null}
 {evidence.referenceDiagnostics?.length?<section aria-label="未确认的原生报告"><h5>未确认的原生报告</h5><p>原生 USAGE/WRITES 未确认；人工审核不会提升其语义验证状态。</p><ul>{evidence.referenceDiagnostics.map((item,index)=><li key={index}>{item.file} · {item.reason}{item.reportedTarget?` · 工具报告目标 ${item.reportedTarget}`:""}</li>)}</ul></section>:null}
 <pre data-testid="code-evidence-structure">{JSON.stringify(evidence.structure,null,2)}</pre>
 <p>{directory?<span>来源目录</span>:"来源文件"} <code data-testid="code-evidence-path">{evidence.sourceAnchor.value.relative_path}</code></p>
 {evidence.file?<><p>捕获文件校验 <code data-testid="code-evidence-file-hash">{evidence.file.fileHash}</code></p><textarea aria-label="不可变代码捕获文件文本" readOnly value={evidence.file.text} rows={12}/></>:<p data-testid="code-evidence-file-unavailable">{directory?"目录包含关系由捕获的静态结构与版本清单证明；目录没有文件正文。":"捕获文件不可用；虚拟对象没有真实文件定位，仅显示存储的静态结构。"}</p>}
 {evidence.relatedFiles?.map(file=><section key={file.relativePath} aria-label={file.role==='reference_target'?'静态引用目标代码证据':'启发式目标代码证据'}><h5>{file.role==='reference_target'?'静态引用目标文件':'启发式目标文件'} · {file.role}</h5><p>目标路径 <code data-testid="code-evidence-target-path">{file.relativePath}</code></p><p>目标文件校验 <code data-testid="code-evidence-target-hash">{file.fileHash}</code></p><p>同一来源 {evidence.sourceId} · 版本 {evidence.sourceRevision} · 快照 {evidence.sourceHash} · 清单 {evidence.manifestHash}</p><textarea aria-label={file.role==='reference_target'?'不可变引用目标文件文本':'不可变启发式目标文件文本'} readOnly value={file.text} rows={12}/></section>)}
 </section>;}
export type DocumentEvidenceResolver=(request:DocumentSourceEvidenceRequest)=>Promise<DocumentSourceEvidenceResponse|undefined>;
export class DocumentEvidenceReader {
 private generation=0;
 invalidate(){this.generation++;}
 async read(request:DocumentSourceEvidenceRequest,resolve:DocumentEvidenceResolver){
  const current=++this.generation;const expected=documentSourceEvidenceRequestSchema.parse(request);
  const raw=await resolve(expected);if(current!==this.generation||raw===undefined)return undefined;
  const result=documentSourceEvidenceResponseSchema.parse(raw);
  if(canonicalIntegrationJson(result.anchor)!==canonicalIntegrationJson(expected.anchor))throw new Error('DOCUMENT_EVIDENCE_MISMATCH');
  await verifyDocumentSourceSnapshot(result.snapshot,sha256);
  const a=result.anchor.value;
  if(a.block_id!==null){const proof=result.snapshot.blockCanonicals.find(p=>p.blockId===a.block_id);if(!proof||await sha256(proof.canonical)!==a.fragment_hash)throw new Error('DOCUMENT_FRAGMENT_MISMATCH');
   const prefix=`document:artifact:${a.artifact_id}:reference:`;
   if(a.stable_object_id.startsWith(prefix)&&!result.selectedBlock?.references.some(target=>a.stable_object_id===`${prefix}${a.block_id!.length}:${a.block_id}:${target.length}:${target}`&&result.snapshot.document.blocks.some(b=>b.id===target)))throw new Error('DOCUMENT_REFERENCE_MISMATCH');
  }
  return current===this.generation?result:undefined;
 }
}
export type DocumentVersionTarget={workflowId:string;proposalId:string;artifactId:string;artifactHash:string;blockId:string|null};
export function ImmutableDocumentEvidenceView({evidence,onOpenVersion}:{evidence:DocumentSourceEvidenceResponse;onOpenVersion?:(target:DocumentVersionTarget)=>void}){return <section data-testid="historical-document-evidence" aria-label="不可变文稿版本证据"><h4>不可变文稿版本证据</h4><p>文稿结构已由本人确认；内容与引用仍未验证（unverified）</p><p>来源版本 {evidence.snapshot.sourceRevision} · 文稿版本 {evidence.snapshot.document.documentRevision} · 稳定对象 {evidence.anchor.value.stable_object_id}</p><LiteralStructuredDocPanel evidence={{...evidence.snapshot,selectedBlock:evidence.selectedBlock,selectedBlockText:evidence.selectedBlockText}}/>{onOpenVersion?<button type="button" onClick={()=>onOpenVersion({workflowId:evidence.snapshot.workflowId,proposalId:evidence.snapshot.proposalId,artifactId:evidence.snapshot.artifactId,artifactHash:evidence.snapshot.artifactHash,blockId:evidence.anchor.value.block_id})}>打开此版本成果</button>:null}</section>;}
export function codeEvidenceDisplayScope(graph:GraphDisplaySlice,selection?:GraphSelection,reviewedSuggestionsOnly=false){return JSON.stringify([graph.graphSlice.graph,'subjectRootId' in graph?graph.subjectRootId:null,graph.workflowId,graph.graphRevision,graph.sourceWatermarks,graph.reviewedCodeSuggestions,graph.documentStructure,graph.reviewHistory,selection,reviewedSuggestionsOnly]);}
type GraphEvidencePanelProps={graph:GraphDisplaySlice;selection?:GraphSelection;reviewedSuggestionsOnly?:boolean;resolve:(request:ExactEvidenceRequest)=>Promise<ExactEvidence|undefined>;resolveWho?:WhoEvidenceResolver;resolveCode?:CodeEvidenceResolver;resolveDocument?:DocumentEvidenceResolver;isCurrentScope?:()=>boolean;onOpenDocumentVersion?:(target:DocumentVersionTarget)=>void;onCurrentMessage:(sessionId:string,messageId:string)=>void};
export function GraphEvidencePanel(props:GraphEvidencePanelProps){const scope=codeEvidenceDisplayScope(props.graph,props.selection,props.reviewedSuggestionsOnly);return <ScopedGraphEvidencePanel key={scope} {...props}/>;}
function ScopedGraphEvidencePanel({graph,selection:objectSelection,reviewedSuggestionsOnly=false,resolve,resolveWho,resolveCode,resolveDocument,isCurrentScope,onOpenDocumentVersion,onCurrentMessage}:GraphEvidencePanelProps){
 const display=combinedGraph(graph);
 const scope=codeEvidenceDisplayScope(graph,objectSelection,reviewedSuggestionsOnly);
 const [evidence,setEvidence]=useState<{scope:string;value:ExactEvidence}|null>(null);const [codeEvidence,setCodeEvidence]=useState<{scope:string;value:CodeEvidenceResponse}|null>(null);const [documentEvidence,setDocumentEvidence]=useState<{scope:string;value:DocumentSourceEvidenceResponse}|null>(null);const documentReader=useRef(new DocumentEvidenceReader());const [loading,setLoading]=useState(false);const [error,setError]=useState('');const reader=useRef(new EvidenceReader());const codeReader=useRef(new CodeEvidenceReader());const mounted=useRef(true);const selection=useRef(0);
 useEffect(()=>{mounted.current=true;const current=reader.current;const code=codeReader.current;const doc=documentReader.current;return()=>{mounted.current=false;current.invalidate();code.invalidate();doc.invalidate();};},[]);
 async function read(request:ExactEvidenceRequest|CodeEvidenceRequest|DocumentSourceEvidenceRequest,sourceSelection?:WhoEvidenceSelection){const token=++selection.current;const origin=scope;reader.current.invalidate();codeReader.current.invalidate();documentReader.current.invalidate();setEvidence(null);setCodeEvidence(null);setDocumentEvidence(null);setError('');setLoading(true);const current=()=>isCurrentScope?.()!==false&&mounted.current&&selection.current===token;try{if('anchor' in request){if(!resolveDocument)throw new Error('DOCUMENT_EVIDENCE_UNAVAILABLE');const result=await documentReader.current.read(request,resolveDocument);if(current()&&result)setDocumentEvidence({scope:origin,value:result});}else if('fragmentId' in request){if(!resolveCode)throw new Error('CODE_EVIDENCE_UNAVAILABLE');const result=await codeReader.current.read(request,resolveCode);if(current()&&result)setCodeEvidence({scope:origin,value:result});}else{const result=await reader.current.read(request,graphEvidenceResolver(graph.graphSlice.graph,sourceSelection,resolve,resolveWho));if(current()&&result)setEvidence({scope:origin,value:result});}}catch{if(current())setError('版本证据未能通过当前权限与来源校验，请重新加载。');}finally{if(current())setLoading(false);}}
 const source=(ref:ScopedGraphSlice['graphSlice']['nodes'][number]['source_refs'][number],index:number,sourceSelection?:WhoEvidenceSelection)=>{
  if(ref.source_anchor.type==='document_structure'){
   const a=ref.source_anchor.value;const request:DocumentSourceEvidenceRequest={protocolVersion:1,anchor:ref.source_anchor};
   return <li key={index} data-evidence-fragment-id={ref.content_fragment_id}><p>来源类型 {sourceKindLabel(ref.source_anchor.type)} · 来源 {a.source_id} · 来源版本 {a.source_revision} · 文稿 V{a.document_revision}</p><p>结构经人工审阅；主张与引用 unverified · {a.block_id===null?'完整文稿版本':`声明块 ${a.block_id}`} · {a.page===null?'位置未知':`第 ${a.page} 页`}</p><p>快照校验 <code>{a.snapshot_hash}</code> · 片段校验 <code>{a.fragment_hash}</code></p><button type="button" disabled={loading||!resolveDocument} onClick={()=>{void read(request);}}>查看该版本文稿证据</button></li>;
  }
  if(ref.source_anchor.type==='code_structure'){
   const a=ref.source_anchor.value;const request=codeEvidenceRequestSchema.parse({protocolVersion:1,workflowId:a.workflow_id,sourceId:a.source_id,sourceRevision:a.source_revision,sourceHash:a.snapshot_hash,manifestHash:a.manifest_hash,fragmentId:ref.content_fragment_id,fragmentHash:a.fragment_hash});
   return <li key={index} data-evidence-fragment-id={ref.content_fragment_id}><p>来源类型 {sourceKindLabel(ref.source_anchor.type)} · 来源 {a.source_id} · 来源版本 {a.source_revision}</p><p>{["Folder","CONTAINS_FOLDER","CONTAINS_FILE"].includes(a.native_kind)?"来源目录":"来源文件"} {a.relative_path} · 稳定对象 {a.stable_object_id} · {a.native_kind==='PYTHON_AST_REFERENCE'?'校验器关系类型':'原生类型'} {a.native_kind}</p><p>快照校验 <code>{a.snapshot_hash}</code> · 清单校验 <code>{a.manifest_hash}</code> · 片段校验 <code>{a.fragment_hash}</code></p><button type="button" disabled={loading||!resolveCode} onClick={()=>{void read(request);}}>查看该版本代码证据</button></li>;
  }
  const a=ref.source_anchor.value;const request:ExactEvidenceRequest={workflowId:a.workflow_id,sourceId:a.source_id,sourceRevision:a.source_revision,sourceHash:a.snapshot_hash,messageId:a.message_id,messageHash:a.message_hash,sessionId:a.session_id,transcriptOrdinal:a.transcript_ordinal,role:a.role};return React.createElement('li',{key:index,'data-evidence-message-id':a.message_id},
 React.createElement('p',null,`来源类型 ${sourceKindLabel(ref.source_anchor.type)} · 来源 ${a.source_id} · 来源版本 ${a.source_revision} · 会话 ${a.session_id} · 消息 ${a.message_id} · 消息序号 ${a.transcript_ordinal} · ${a.role}`),
 React.createElement('p',null,'快照校验 ',React.createElement('code',null,a.snapshot_hash),' · 消息校验 ',React.createElement('code',null,a.message_hash)),
 React.createElement('button',{type:'button',disabled:loading||graph.graphSlice.graph==='me_who'&&!resolveWho,onClick:()=>{void read(request,sourceSelection);}},'查看该版本证据'),
 React.createElement('button',{type:'button',onClick:()=>onCurrentMessage(a.session_id,a.message_id)},'回看当前会话消息（不是历史快照）'));};
 const objects=(kind:'node'|'edge')=>{const values=kind==='node'?display.nodes:display.edges;return values.filter(object=>objectSelection===undefined||!!objectSelection&&objectSelection.kind===kind&&objectSelection.id===object.id).map(object=>React.createElement('article',{key:object.id,'data-graph-object-id':object.id,'data-graph-object-kind':kind},React.createElement('h4',null,'label' in object?object.label:relationLabel(object,display)),React.createElement('p',null,`类型 ${object.type} · 权威 ${object.authority} · 确认 ${object.confirmation_status}`),React.createElement('ul',null,object.source_refs.map((ref,index)=>source(ref,index,{kind,id:object.id})))));};
 const reviewed=graph.reviewedCodeSuggestions??[];
 if(reviewedSuggestionsOnly)return <section data-testid="reviewed-code-suggestions" aria-label="已采纳代码建议"><h3>已采纳代码建议</h3><p>人工审核仅采纳静态启发式建议；匹配准确度未验证，运行时未观察，不代表调用事实。</p>{reviewed.map(object=><article key={object.id} data-reviewed-code-suggestion-id={object.id}><h4>{object.id}</h4><p>原生类型 {String(object.properties.native_kind)} · 准确度未验证 · 运行时未观察</p><p>调用方 {object.from_id} · 调用方本地目标 {object.to_id}（不是服务器处理器 ID）</p><p>权威 {object.authority} · 审核状态 {object.confirmation_status}</p><pre aria-label="原生启发式匹配元数据">{JSON.stringify(object.properties.heuristic_match??null,null,2)}</pre><ul aria-label="人工审核历史">{(graph.reviewHistory??[]).filter(item=>'approvedObjectId' in item&&item.approvedObjectId===object.id).map(item=><li key={`${item.changeId}:${item.status}`}>{item.status} · 来源 {item.sourceId} · 来源版本 {item.sourceRevision} · 图谱版本 {item.graphRevision} · {item.changeId}</li>)}</ul><ul>{object.source_refs.map((ref,index)=>source(ref,index))}</ul></article>)}{!reviewed.length?<p>暂无已采纳代码建议</p>:null}{loading?<p role="status">正在读取该版本证据</p>:null}{error?<p role="alert">{error}</p>:null}{codeEvidence?.scope===scope?<ImmutableCodeEvidenceView evidence={codeEvidence.value}/>:null}</section>;
 return React.createElement('section',{'data-testid':'graph-facts','aria-label':'来源与结构证据'},React.createElement('h3',null,'来源与结构证据'),React.createElement('p',null,`图谱版本 ${graph.graphRevision} · 与待审建议分开展示`),React.createElement('h4',null,'节点'),...objects('node'),React.createElement('h4',null,'关系'),...objects('edge'),!display.nodes.length&&!display.edges.length?React.createElement('p',null,'暂无已确认事实'):null,loading?React.createElement('p',{role:'status'},'正在读取该版本证据'):null,error?React.createElement('p',{role:'alert'},error):null,evidence?.scope===scope?React.createElement(ImmutableEvidenceView,{evidence:evidence.value}):null,codeEvidence?.scope===scope?React.createElement(ImmutableCodeEvidenceView,{evidence:codeEvidence.value}):null,documentEvidence?.scope===scope?React.createElement(ImmutableDocumentEvidenceView,{evidence:documentEvidence.value,onOpenVersion:onOpenDocumentVersion?target=>{if(isCurrentScope?.()!==false&&mounted.current)onOpenDocumentVersion(target);}:undefined}):null);
}
