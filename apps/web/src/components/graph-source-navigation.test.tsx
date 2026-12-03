import React from 'react';
import {readFileSync} from 'node:fs';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it} from 'vitest';
import {documentBlockText,type DocumentSourceEvidenceResponse,type DocumentSourceSnapshot,type ScopedGraphSlice} from '@ai-super-canvas/core';
import {ImmutableDocumentEvidenceView} from './graph-evidence-panel';
const {snapshot,graph}=JSON.parse(readFileSync(new URL('./document-federation.fixture.json',import.meta.url),'utf8')) as {snapshot:DocumentSourceSnapshot;graph:ScopedGraphSlice};
const object=graph.documentStructure!.nodes.find(n=>n.source_refs[0].source_anchor.type==='document_structure'&&n.source_refs[0].source_anchor.value.block_id!==null)!;
const anchor=object.source_refs[0].source_anchor as DocumentSourceEvidenceResponse['anchor'];const selectedBlock=snapshot.document.blocks.find(b=>b.id===anchor.value.block_id)!;
const evidence:DocumentSourceEvidenceResponse={protocolVersion:1,anchor,snapshot,selectedBlock,selectedBlockText:documentBlockText(snapshot.document,selectedBlock.id)};
it('offers opening the exact historical native artifact and declaring block without replacing its immutable proof',()=>{
 let opened:unknown;const props={evidence,onOpenVersion:(target:unknown)=>{opened=target;}};
 const element=ImmutableDocumentEvidenceView(props);const buttons=React.Children.toArray(element.props.children).filter(n=>React.isValidElement<{children:string}>(n)&&n.type==='button');
 const button=buttons.find(n=>React.isValidElement<{children:string}>(n)&&n.props.children==='打开此版本成果') as React.ReactElement<{onClick:()=>void}>;
 expect(button).toBeDefined();button.props.onClick();expect(opened).toEqual({workflowId:snapshot.workflowId,proposalId:snapshot.proposalId,artifactId:snapshot.artifactId,artifactHash:snapshot.artifactHash,blockId:selectedBlock.id});
 const html=renderToStaticMarkup(element);expect(html).toContain('unverified');expect(html).toContain('捕获的来源消息');
});
it('does not advertise native navigation when no current project navigation capability is supplied',()=>{expect(renderToStaticMarkup(<ImmutableDocumentEvidenceView evidence={evidence}/>)).not.toContain('打开此版本成果');});

import {StructuredDocumentPanel} from './structured-document-panel';
it('explains why an old version absent from the current trunk cannot silently branch from another version',()=>{
 const html=renderToStaticMarkup(<StructuredDocumentPanel document={snapshot.document} artifactId={snapshot.artifactId} artifactHash={snapshot.artifactHash} artifactRevision={snapshot.artifactRevision} accepted trunkText="different current trunk" busy={false} readEvidence={async()=>undefined} onBranch={async()=>undefined}/>);
 expect(html).toContain('此版本片段在当前主干中不可唯一定位');expect(html).toContain('不会替换为其他版本建分支');
});
