import type {WorkspaceState} from '@ai-super-canvas/core';
import type {WorkbenchProject} from '@ai-super-canvas/db';
export function projectWorkbenchCanvas(project:WorkbenchProject):WorkspaceState {
 return {version:1,trunk:{currentRevisionId:project.trunkRevisionId,revisions:[{id:project.trunkRevisionId,content:project.trunkText,createdAt:'',reason:'initial'}]},
 anchors:project.anchors.map(anchor=>({id:anchor.id,sourceRevisionId:anchor.sourceRevisionId,selector:{exact:anchor.exact,start:anchor.start,end:anchor.end,positionUnit:'unicode-code-point'},createdAt:''})),
 branches:project.blocks.map(block=>({id:block.id,anchorId:block.anchorId??'',title:block.title,lifecycle:block.runtimeLifecycle?.state==='dormant'?'dormant':'active',createdAt:''})),
 messages:project.blocks.flatMap(block=>block.messages.map(message=>({id:message.id,branchId:block.id,content:message.text,author:message.role==='user'?'user':message.role==='assistant'?'demo-ai':'system',createdAt:''}))),cards:[],events:[],commandReceipts:[]};
}
export function canvasCodePointSelection(text:string,start:number,end:number){
 if(start<0||end<=start||end>text.length)throw new Error('INVALID_SELECTION');const exact=text.slice(start,end);
 if(/[\uD800-\uDFFF]/u.test(exact)||/[\uD800-\uDFFF]/u.test(text.slice(0,start)))throw new Error('INVALID_SELECTION');
 return {exact,start:Array.from(text.slice(0,start)).length,end:Array.from(text.slice(0,end)).length};
}
