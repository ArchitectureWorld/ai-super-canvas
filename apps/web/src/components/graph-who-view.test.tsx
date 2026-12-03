import {expect,it} from 'vitest';
import {scopedWhoGraphSliceSchema} from '@ai-super-canvas/core';
import golden from '../server/fixtures/who-synthetic-prospective.json';
import {combinedGraph,visibleGraph,initialGraphView} from './graph-view-model';
import {codeEvidenceDisplayScope} from './graph-evidence-panel';
const graph=scopedWhoGraphSliceSchema.parse(golden.slices[1]);
it('keeps the reviewed Who graph in its distinct namespace for both display views',()=>{
 const display=combinedGraph(graph);
 expect(display.nodes).toHaveLength(3);expect(display.edges).toHaveLength(2);
 expect(display.nodes.every(n=>n.graph==='me_who')).toBe(true);
 expect(visibleGraph(graph,initialGraphView).nodes).toHaveLength(3);
 const forged=structuredClone(graph);forged.graphSlice.nodes[0]!.properties.subject_root_id='who:user:'+'f'.repeat(64);
 expect(()=>combinedGraph(forged)).toThrow();
});
it('separates evidence lifecycle keys by graph domain and trusted subject',()=>{
 const sameIdsBrain={...graph,graphSlice:{...graph.graphSlice,graph:'me_brain' as const}};
 expect(codeEvidenceDisplayScope(graph)).not.toBe(codeEvidenceDisplayScope(sameIdsBrain as never));
 expect(codeEvidenceDisplayScope(graph)).not.toBe(codeEvidenceDisplayScope({...graph,subjectRootId:'who:user:'+'f'.repeat(64)}));
});
it('routes private Who evidence through the selected object proof without a generic source fallback',async()=>{
 const {graphEvidenceResolver}=await import('./graph-evidence-panel');
 const request={workflowId:graph.workflowId,sessionId:'fixture',sourceId:'fixture',sourceRevision:1,sourceHash:'a'.repeat(64),messageId:'fixture',messageHash:'b'.repeat(64),transcriptOrdinal:0,role:'user' as const};
 let generic=0;let protectedReads=0;
 const resolve=async()=>{generic++;return undefined;};
 const selector={kind:'node' as const,id:graph.graphSlice.nodes[0]!.id};
 const protectedResolve=async(value:import('./graph-evidence-panel').ExactEvidenceRequest,selected:import('../server/who-evidence').WhoEvidenceSelection)=>{expect(value).toEqual(request);expect(selected).toEqual(selector);protectedReads++;return undefined;};
 await expect(graphEvidenceResolver('me_who',selector,resolve)(request)).rejects.toThrow('WHO_EVIDENCE_UNAVAILABLE');
 await expect(graphEvidenceResolver('me_who',undefined,resolve,protectedResolve)(request)).rejects.toThrow('WHO_EVIDENCE_UNAVAILABLE');
 await graphEvidenceResolver('me_who',selector,resolve,protectedResolve)(request);
 expect(generic).toBe(0);expect(protectedReads).toBe(1);
 await graphEvidenceResolver('me_brain',selector,resolve,protectedResolve)(request);expect(generic).toBe(1);
});
