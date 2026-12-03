import {expect,it} from 'vitest';
import type {WorkbenchProject} from '@ai-super-canvas/db';
import {projectWorkbenchCanvas,canvasCodePointSelection} from './workbench-projection';
const project:WorkbenchProject={id:'project',title:'Title',sourceWorkUri:'ai://family-ai/work/work:fixture',rootSessionId:'root',trunkRevisionId:'revision',trunkVersion:3,trunkText:'中文🚀 exact',blocks:[{id:'root',nodeId:'root-node',title:'Unconfigured',bindingId:'binding',runtime:'unconfigured',transcriptVersion:0,anchorId:null,messages:[]},{id:'child',nodeId:'child-node',title:'Branch',bindingId:'binding',runtime:'configured',transcriptVersion:2,anchorId:'anchor',messages:[{id:'real-message',role:'assistant',text:'Persisted result',ordinal:1}]}],anchors:[{id:'anchor',sourceRevisionId:'revision',exact:'🚀',start:2,end:3}]};
it('projects server identities, revisions and messages without inventing conclusions or fake evidence',()=>{
 const state=projectWorkbenchCanvas(project);expect(state.trunk.currentRevisionId).toBe('revision');expect(state.messages).toEqual([expect.objectContaining({id:'real-message',branchId:'child',content:'Persisted result'})]);expect(state.anchors[0]!.selector).toMatchObject({exact:'🚀',start:2,end:3,positionUnit:'unicode-code-point'});expect(state.cards).toEqual([]);expect(state.commandReceipts).toEqual([]);
});
it('converts browser UTF16 selection to precise Unicode codepoints and rejects partial surrogate selections',()=>{
 expect(canvasCodePointSelection(project.trunkText,2,4)).toEqual({exact:'🚀',start:2,end:3});expect(()=>canvasCodePointSelection(project.trunkText,2,3)).toThrow();
});
