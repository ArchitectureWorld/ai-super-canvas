import {expect,it} from 'vitest';
import {armSessionOpen,claimSessionOpen,settleSessionOpen} from './workbench-session-open-intent';

const target={personRef:'person:fixture',workflowId:'workflow-a',sessionId:'child'};
const dest={kind:'native-canvas' as const,personRef:target.personRef,workflowId:target.workflowId,generation:7,read:3};
const opened={id:target.workflowId,blocks:[{id:'root'},{id:target.sessionId}]};
const fresh={personRef:target.personRef,generation:7,read:3,opened};
const start=()=>armSessionOpen(target);
const take=()=>{const hit=claimSessionOpen(start(),dest);if(!hit)throw new Error('Fixture must claim a verified destination');return hit;};

it('opens the exact child once after fresh authorized project hydration',()=>{
 const ticket=take();
 const first=settleSessionOpen(ticket,ticket,fresh);
 expect(first).toEqual({state:null,result:{kind:'open',sessionId:'child'}});
 expect(settleSessionOpen(first.state,ticket,fresh)).toEqual({state:null,result:{kind:'none'}});
});
it('does not claim on ME, shared-only, or an explicit deep link',()=>{
 for(const kind of ['other','shared-only','explicit-source'] as const)
  expect(claimSessionOpen(start(),{...dest,kind})).toBe(null);
});
it('does not claim another project or person',()=>{
 expect(claimSessionOpen(start(),{...dest,workflowId:'workflow-b'})).toBe(null);
 expect(claimSessionOpen(start(),{...dest,personRef:'person:other'})).toBe(null);
});
it('does not re-claim a consumed pending intent',()=>{
 expect(claimSessionOpen(take(),dest)).toBe(null);
});
it('uses neutral missing only for an authorized matching project without the exact requested block',()=>{
 const ticket=take();
 expect(settleSessionOpen(ticket,ticket,{...fresh,opened:{...opened,blocks:[{id:'same-title-but-different-id'}]}})).toEqual({state:null,result:{kind:'missing'}});
});
it('treats absent authorization or a different hydrated project as none, not missing',()=>{
 const ticket=take();
 expect(settleSessionOpen(ticket,ticket,{...fresh,opened:null})).toEqual({state:null,result:{kind:'none'}});
 expect(settleSessionOpen(ticket,ticket,{...fresh,opened:{...opened,id:'workflow-b'}})).toEqual({state:null,result:{kind:'none'}});
});
it('rejects stale hydrate read, navigation generation, and changed actor',()=>{
 const ticket=take();
 for(const attempt of [{...fresh,read:4},{...fresh,generation:8},{...fresh,personRef:'person:other'}])
  expect(settleSessionOpen(ticket,ticket,attempt)).toEqual({state:null,result:{kind:'none'}});
});
it('an older load cannot consume or clear a newer claimed ticket',()=>{
 const old=take();
 const newer=claimSessionOpen(armSessionOpen({...target,sessionId:'new-child'}),{...dest,generation:8})!;
 expect(settleSessionOpen(newer,old,fresh)).toEqual({state:newer,result:{kind:'none'}});
 expect(settleSessionOpen(newer,newer,{...fresh,generation:8,opened:{...opened,blocks:[{id:'new-child'}]}})).toEqual({state:null,result:{kind:'open',sessionId:'new-child'}});
});
