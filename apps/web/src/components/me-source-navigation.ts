import {documentStructureAnchorSchema} from '@ai-super-canvas/core';
import type {DocumentVersionTarget} from './graph-evidence-panel';
import {publishedDocumentHref} from './published-document-version-panel';
export function canvasDocumentSourceHref(target:DocumentVersionTarget,visibleAnchors:readonly unknown[]):string|null {
 for(const value of visibleAnchors){const parsed=documentStructureAnchorSchema.safeParse(value);if(!parsed.success)continue;const a=parsed.data.value;
  if(a.workflow_id===target.workflowId&&a.proposal_id===target.proposalId&&a.artifact_id===target.artifactId&&a.artifact_hash===target.artifactHash&&a.block_id===target.blockId)return publishedDocumentHref({workflowId:a.workflow_id,proposalId:a.proposal_id,artifactId:a.artifact_id,artifactHash:a.artifact_hash,artifactRevision:a.artifact_revision,documentId:a.document_id,documentRevision:a.document_revision});
 }return null;
}
export function canvasMessageSourceHref(project:{id:string;blocks:readonly {id:string;messages:readonly {id:string}[]}[]},sessionId:string,messageId:string):string|null {
 if(!project.blocks.some(block=>block.id===sessionId&&block.messages.some(message=>message.id===messageId)))return null;
 return '/?'+new URLSearchParams({view:'projects',project:project.id,session:sessionId,message:messageId});
}
