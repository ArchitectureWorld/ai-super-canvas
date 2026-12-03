import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it} from 'vitest';
import type {ScopedGraphSlice} from '@ai-super-canvas/core';
import {GraphExplorer} from './graph-explorer';
const graph={protocolVersion:1,workflowId:'00000000-0000-4000-8000-000000000001',graphRevision:0,sourceWatermarks:[],graphSlice:{schema_version:'graph-slice/0.1',slice_id:'slice:summary',graph:'me_brain',as_of_time:'2026-10-06T00:00:00Z',root_ids:[],summary:'',nodes:[],edges:[],evidence_handles:[],excluded:{superseded:[],unauthorized:[]},truncated:false},candidates:[],reviewHistory:[],derivedSummary:{generationId:'d'.repeat(64),graphRevision:0,verification:'unverified',method:'deterministic_graph_metadata_v1',text:'来源记录摘要（未验证）：0 项当前有支持记录；不代表客观成果或已执行结果。',entries:[]}} as unknown as ScopedGraphSlice;
it('shows unverified source synopsis separately from objective outcomes alongside the graph controls',()=>{
 const html=renderToStaticMarkup(React.createElement(GraphExplorer,{graph,resolve:async()=>undefined,onCurrentMessage:()=>undefined}));
 expect(html).toContain('来源摘要与派生检索');expect(html).toContain('unverified');expect(html).toContain('不代表客观成果或已执行结果');expect(html).toContain('data-derived-generation');
});
import {initialGraphView,visibleGraph} from './graph-view-model';
function nonempty(){
 const sourceId='canvas:session:00000000-0000-4000-8000-000000000002';
 const ref={source_id:'physical:source',document_id:null,version_id:null,content_fragment_id:'fragment:fixture',source_anchor:{type:'conversation_message',value:{conversation_id:sourceId,message_id:'00000000-0000-4000-8000-000000000003',ordinal:1,role:'user',workflow_id:graph.workflowId,session_id:sourceId.slice(15),source_id:sourceId,source_revision:2,transcript_version:2,transcript_ordinal:1,message_hash:'b'.repeat(64),snapshot_hash:'a'.repeat(64)}}};
 const node={schema_version:'graph-node/0.1',id:'fact:derived',graph:'me_brain',type:'Project',label:'合成来源项目',properties:{},authority:'human_confirmed',confirmation_status:'human_confirmed',status:'current',valid_from:null,valid_to:null,sensitivity:'project_private',source_refs:[ref]};
 const value=structuredClone(graph);value.sourceWatermarks=[{sourceId,sourceRevision:2,contentHash:'a'.repeat(64)}];value.graphSlice.nodes=[node] as ScopedGraphSlice['graphSlice']['nodes'];
 value.derivedSummary={...value.derivedSummary!,text:'来源记录摘要（未验证）：1 项当前有支持记录；不代表客观成果或已执行结果。',entries:[{objectId:node.id,objectKind:'node',text:'合成来源项目 · Project',sourceRefs:[ref]}]} as NonNullable<ScopedGraphSlice['derivedSummary']>;
 return value;
}
it('indexes exact current source hashes and renders a locator to the existing evidence selection',()=>{
 const value=nonempty();expect(visibleGraph(value,{...initialGraphView,query:'a'.repeat(64)}).nodes.map(n=>n.id)).toEqual(['fact:derived']);
 const html=renderToStaticMarkup(React.createElement(GraphExplorer,{graph:value,resolve:async()=>undefined,onCurrentMessage:()=>undefined}));
 expect(html).toContain('data-derived-object-id="fact:derived"');expect(html).toContain('来源版本 2');expect(html).toContain('a'.repeat(64));
});
it('rejects stale or fabricated summary entries before rendering or searching',()=>{
 for(const mutate of [(value:ScopedGraphSlice)=>{value.derivedSummary!.graphRevision=9;},(value:ScopedGraphSlice)=>{value.derivedSummary!.entries[0]!.text='已完成';},(value:ScopedGraphSlice)=>{value.derivedSummary!.entries[0]!.sourceRefs=[];}]){
  const value=nonempty();mutate(value);expect(()=>visibleGraph(value,{...initialGraphView,query:'已完成'})).toThrow();
 }
});
