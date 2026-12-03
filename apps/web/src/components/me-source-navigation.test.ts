import {expect,it} from 'vitest';
import {readFileSync} from 'node:fs';
const fixture=JSON.parse(readFileSync(new URL('./document-federation.fixture.json',import.meta.url),'utf8'));
import {canvasDocumentSourceHref,canvasMessageSourceHref} from './me-source-navigation';
it('returns the exact authorized document version and never substitutes another artifact',()=>{
 const anchor=fixture.graph.documentStructure.nodes[0].source_refs[0].source_anchor;
 const target={workflowId:anchor.value.workflow_id,proposalId:anchor.value.proposal_id,artifactId:anchor.value.artifact_id,artifactHash:anchor.value.artifact_hash,blockId:anchor.value.block_id};
 const href=canvasDocumentSourceHref(target,[anchor]);expect(href).toContain('view=projects');expect(href).toContain('documentId='+anchor.value.document_id);expect(href).toContain('documentRevision='+anchor.value.document_revision);expect(href).toContain('artifactHash='+anchor.value.artifact_hash);
 expect(canvasDocumentSourceHref({...target,artifactHash:'b'.repeat(64)},[anchor])).toBeNull();expect(canvasDocumentSourceHref(target,[])).toBeNull();
});
it('current-message returns require the exact message in an authorized project block',()=>{
 const project={id:fixture.graph.workflowId,blocks:[{id:'session:one',messages:[{id:'message:one'}]}]};
 expect(canvasMessageSourceHref(project,'session:one','message:one')).toContain('session=session%3Aone&message=message%3Aone');
 expect(canvasMessageSourceHref(project,'session:other','message:one')).toBeNull();expect(canvasMessageSourceHref(project,'session:one','message:other')).toBeNull();
});
