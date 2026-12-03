import {createHash} from 'node:crypto';
import type {WorkbenchProject,CanvasProposal} from '@ai-super-canvas/db';
export const MAX_PROJECT_CONTENT_BYTES=1024*1024,MAX_PROJECT_CONTENT_ITEMS=2000,MAX_SEARCH_HITS=100;
export type ContentTarget={kind:'trunk';revisionId:string;version:number}|{kind:'message';sessionId:string;messageId:string;version:number}|{kind:'artifact';proposalId:string;artifactId:string;artifactHash?:string;version:number;proposalVersion:number;status:CanvasProposal['status'];verification:'unverified'};
export interface ContentDocument {id:string;title:string;text:string;textHash:string;target:ContentTarget}
export interface ContentHit {id:string;title:string;textHash:string;target:ContentTarget;start:number;end:number;excerpt:string}
export interface ProjectSearchResult {workflowId:string;personRef:string;query:string;snapshotHash:string;hits:ContentHit[];truncated:boolean}
export interface ProjectHitResult extends ContentHit {workflowId:string;personRef:string;snapshotHash:string;text:string}
export interface ProjectExportResult {workflowId:string;personRef:string;snapshotHash:string;mime:'text/plain;charset=utf-8';filename:string;text:string;textHash:string}
const hash=(text:string)=>'sha256:'+createHash('sha256').update(text).digest('hex');
/** Explicit native read projection, never an index of repository DTOs or source graphs. */
export function projectContent(project:WorkbenchProject,proposals:CanvasProposal[]){const docs:ContentDocument[]=[];let bytes=0;const seen=new Set<string>();
 const add=(title:string,text:string,target:ContentTarget)=>{const key=JSON.stringify(target);if(seen.has(key))return;seen.add(key);bytes+=Buffer.byteLength(title)+Buffer.byteLength(text)+Buffer.byteLength(key);if(bytes>MAX_PROJECT_CONTENT_BYTES||docs.length>=MAX_PROJECT_CONTENT_ITEMS)throw Error('CONTENT_TOO_LARGE');docs.push({id:hash(key),title,text,textHash:hash(text),target});};
 add('主稿',project.trunkText,{kind:'trunk',revisionId:project.trunkRevisionId,version:project.trunkVersion});
 for(const block of project.blocks)for(const message of block.messages){if(message.inherited)continue;add(block.title+' · '+message.role,message.text,{kind:'message',sessionId:block.id,messageId:message.id,version:block.transcriptVersion});}
 const allowed=new Set(project.blocks.map(b=>b.id));for(const proposal of proposals){if(proposal.workflowId!==project.id||!allowed.has(proposal.sourceSessionId))continue;add(proposal.title,proposal.text,{kind:'artifact',proposalId:proposal.id,artifactId:proposal.artifactId,...(proposal.artifactHash?{artifactHash:proposal.artifactHash}:{}),version:proposal.artifactRevision??proposal.version,proposalVersion:proposal.version,status:proposal.status,verification:'unverified'});}
 const sourceIds=project.blocks.map(block=>'canvas:session:'+block.id).sort();return {docs,sourceIds,snapshotHash:hash(JSON.stringify({workflowId:project.id,trunkRevisionId:project.trunkRevisionId,sourceIds,docs}))};
}
export function searchContent(content:ReturnType<typeof projectContent>,workflowId:string,personRef:string,query:string):ProjectSearchResult{const hits:ContentHit[]=[];let truncated=false;
 for(const doc of content.docs){const textStart=doc.text.indexOf(query),titleMatch=doc.title.includes(query);if(textStart<0&&!titleMatch)continue;if(hits.length>=MAX_SEARCH_HITS){truncated=true;break;}const start=Math.max(0,textStart),end=textStart<0?0:start+query.length;hits.push({id:doc.id,title:doc.title,textHash:doc.textHash,target:doc.target,start,end,excerpt:doc.text.slice(Math.max(0,start-60),Math.min(doc.text.length,Math.max(end,start)+140))});}
 return {workflowId,personRef,query,snapshotHash:content.snapshotHash,hits,truncated};
}
export function exportContent(content:ReturnType<typeof projectContent>,result:ProjectSearchResult):ProjectExportResult{const entries=result.hits.map(hit=>{const doc=content.docs.find(d=>d.id===hit.id)!;return ['条目 '+doc.title,'位置 '+JSON.stringify(doc.target),'正文校验 '+doc.textHash,...doc.text.split(/\r\n|\r|\n/).map(line=>'│ '+line)].join('\n');});const text=['当前授权项目内容搜索结果','Workflow '+result.workflowId,'查询（区分大小写字面匹配） '+result.query,'快照校验 '+content.snapshotHash,'仅本次查询当前可读匹配；不是全项目导出或推断事实。',result.truncated?'结果最多100条；更多匹配未导出。':'当前匹配 '+entries.length+'条。',...entries].join('\n\n');if(Buffer.byteLength(text)>MAX_PROJECT_CONTENT_BYTES)throw Error('CONTENT_TOO_LARGE');return {workflowId:result.workflowId,personRef:result.personRef,snapshotHash:content.snapshotHash,mime:'text/plain;charset=utf-8',filename:'project-search-results.txt',text,textHash:hash(text)};}
