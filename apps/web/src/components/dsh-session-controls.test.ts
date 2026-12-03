import {it,expect} from 'vitest';
import {sessionRuntimeControls} from './dsh-session-controls';
it('disables cancellation until each Family session has fresh runtime evidence',()=>{
 expect(sessionRuntimeControls(['a','b'],undefined)).toEqual({cancelDisabledSessionIds:['a','b'],dshSessionIds:[]});
});
it('keeps Hermes controls while marking DSH as final-message-only',()=>{
 expect(sessionRuntimeControls(['a','b'],[{sessionId:'a',agentRef:'agent:hermes-one',runtime:'hermes-local',capabilities:['chat','session-resume']},{sessionId:'b',agentRef:'agent:dsh-two',runtime:'dsh-local'}])).toEqual({cancelDisabledSessionIds:['b'],dshSessionIds:['b']});
});
it('does not infer DSH authority from an agent name or stale unknown runtime',()=>{
 expect(sessionRuntimeControls(['a','b'],[{sessionId:'a',agentRef:'agent:dsh-name-only'},{sessionId:'b',agentRef:'agent:other',runtime:'future'}])).toEqual({cancelDisabledSessionIds:['a','b'],dshSessionIds:[]});
});
it('requires explicit DSH cancellation while preserving existing Hermes controls',()=>{
 const rows=[{sessionId:'a',agentRef:'agent:dsh-a',runtime:'dsh-local',capabilities:['chat','cancel']},{sessionId:'b',agentRef:'agent:hermes-b',runtime:'hermes-local',capabilities:['chat']}];
 expect(sessionRuntimeControls(['a','b'],rows)).toEqual({cancelDisabledSessionIds:[],dshSessionIds:['a']});
});
it('fails closed when a DSH roster lacks cancellation capabilities',()=>{
 expect(sessionRuntimeControls(['a'],[{sessionId:'a',agentRef:'agent:dsh-a',runtime:'dsh-local'}]).cancelDisabledSessionIds).toEqual(['a']);
});

it('does not grant unknown runtimes cancellation even with an unrecognized capability list',()=>{expect(sessionRuntimeControls(['a'],[{sessionId:'a',agentRef:'agent:future',runtime:'future',capabilities:['cancel']}]).cancelDisabledSessionIds).toEqual(['a']);});

it('fails closed for an ambiguous session row, regardless of roster order',()=>{
 const a={sessionId:'shared',agentRef:'agent:dsh-a',runtime:'dsh-local',capabilities:['chat','cancel']};
 const b={sessionId:'shared',agentRef:'agent:hermes-b',runtime:'hermes-local',capabilities:['chat']};
 const independent={sessionId:'other',agentRef:'agent:dsh-c',runtime:'dsh-local',capabilities:['cancel']};
 for(const rows of [[a,b,independent],[b,a,independent],[a,b,a,independent]]) {
  expect(sessionRuntimeControls(['shared','other'],rows)).toEqual({cancelDisabledSessionIds:['shared'],dshSessionIds:['other']});
 }
});
