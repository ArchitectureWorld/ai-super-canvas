import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {bindCanvasBlenderAdmission as admit} from './postgres-admission.mjs';
function fixture(){
 const runId=randomUUID(),sessionId=randomUUID(), actor={accountId:randomUUID(),authSubject:'fixture-subject'};
 const workflowId=randomUUID(),workspaceId=randomUUID(),runtimeId=randomUUID();
 let allowed=true,enrolled=true,enabled=true,author=actor.accountId,state='queued',old;
 const order=[];
 const tx=async (chunks,...p)=>{
  const s=chunks.join('$');
  if(s.includes('JOIN messages')){order.push('run');assert.deepEqual(p,[sessionId,runId]);return [{state,actor_account_id:author,workflow_id:workflowId}];}
  if(s.includes('FROM canvas_blender_enrollments')){order.push('enrollment');assert.deepEqual(p,[runtimeId]);return enrolled?[{id:runtimeId}]:[];}
  if(s.includes('FROM canvas_blender_attempts')){order.push('lookup');assert.deepEqual(p,[runId]);return old?[old]:[];}
  if(s.includes('INSERT INTO canvas_blender_attempts')){
   order.push('persist');const [run_id,session_id,workspace_id,workflow_id,account_id,auth_subject,attempt_id,enrollment_id,issued_at,expires_at]=p;
   old={run_id,session_id,workspace_id,workflow_id,account_id,auth_subject,attempt_id,enrollment_id,issued_at,expires_at};return [old];
  }
  throw new Error('unexpected query');
 };
 const input={tx,actor,runId,sessionId,clock:()=>1000,authorizeCanvasSession:async(x,a,s,o)=>{
  assert.equal(x,tx);assert.equal(a,actor);assert.equal(s,sessionId);assert.deepEqual(o,{lock:true,write:true});order.push('auth');
  return allowed?{workflow_id:workflowId,workspace_id:workspaceId}:null;
 },resolveAssignedBlenderRuntime:async (_,{actor:a,sessionId:s,scope})=>{
  assert.equal(actor,a);assert.equal(s,sessionId);assert.equal(scope.workflow_id,workflowId);order.push('resolve');
  return {enabled,capability:'blender.binary-result.v1',enrollmentId:runtimeId};
 }};
 return {input,order,configure({allow=true,live=true,enable=true,owner=actor.accountId,phase='queued'}={}){allowed=allow;enrolled=live;enabled=enable;author=owner;state=phase},
  changeOrigin(){old.auth_subject='other';}};
}
test('existing session permission precedes run/enrollment locks; original trigger binds actor, stable retry does not extend lease',async()=>{
 const x=fixture();
 const first=await admit(x.input);
 assert.deepEqual(x.order,['auth','resolve','run','enrollment','lookup','persist']);
 assert.equal(first.expiresAt,new Date(121000).toISOString());
 const again=await admit({...x.input,clock:()=>999999});
 assert.deepEqual(first,again);
 assert.equal(x.order.filter(o=>o==='persist').length,1);
});
test('deny unscoped, absent host, foreign trigger or revoked enrollment before persisting',async()=>{
 for(const mode of [{allow:false},{enable:false},{live:false},{owner:randomUUID()},{phase:'succeeded'}]){
   const f=fixture();f.configure(mode);await assert.rejects(admit(f.input),{status:404});assert.ok(!f.order.includes('persist'));
 }
});
test('mismatched historical subject cannot acquire or extend an old binding',async()=>{
 const x=fixture();await admit(x.input);x.changeOrigin();
 await assert.rejects(admit(x.input),{status:404});
});
test('unbounded and invalid TTL fail before touching storage',async()=>{
 for(const ttlMs of [0,300001,NaN]){const f=fixture();await assert.rejects(admit({...f.input,ttlMs}),{status:404});assert.deepEqual(f.order,[]);}
});
