import {expect,it} from 'vitest';
import {selectMessageFork} from './message-fork-selection';
it('captures exact codepoints and the source revision displayed to the user',()=>{
 expect(selectMessageFork({id:'m',text:'中文🚀 exact',sourceSessionId:'session',inherited:false,sourceHash:'sha256:abc'},'session','revision',7,2,4)).toEqual({parentSessionId:'session',sourceMessageId:'m',sourceRevisionId:'revision',expectedTranscriptVersion:7,expectedSourceHash:'sha256:abc',exact:'🚀',start:2,end:3});
});
it('never forks an inherited message as if it belonged to the displayed child',()=>{
 expect(()=>selectMessageFork({id:'m',text:'source',sourceSessionId:'parent',inherited:true,sourceHash:'sha256:abc'},'child','revision',7,0,6)).toThrow('INHERITED_SOURCE');
});
it('rejects an incomplete Unicode symbol and mismatched source ownership',()=>{
 expect(()=>selectMessageFork({id:'m',text:'🚀',sourceSessionId:'s',inherited:false,sourceHash:'sha256:abc'},'s','r',1,0,1)).toThrow();
 expect(()=>selectMessageFork({id:'m',text:'ok',sourceSessionId:'other',inherited:false,sourceHash:'sha256:abc'},'s','r',1,0,2)).toThrow('INHERITED_SOURCE');
});
