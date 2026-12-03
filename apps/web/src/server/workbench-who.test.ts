import {expect,it,vi} from 'vitest';
import {makeWorkbenchHandler,type WorkbenchHandlerOptions} from './workbench-handlers';
import golden from './fixtures/who-synthetic-prospective.json';
const slice=golden.slices[0]!;const workflowId=slice.workflowId;
const candidate=slice.candidates.find(c=>c.payload.type==='Preference')!;
const a=candidate.payload.source_refs[0]!.source_anchor.value;
const anchor={workflowId,sessionId:a.session_id,sourceId:a.source_id,sourceRevision:a.source_revision,sourceHash:a.snapshot_hash,messageId:a.message_id,messageHash:a.message_hash,transcriptOrdinal:a.transcript_ordinal,role:a.role};
function request(body:unknown){return new Request('http://127.0.0.1:34000/api/workbench',{method:'POST',headers:{origin:'http://127.0.0.1:34000','Content-Type':'application/json',cookie:'fixture-cookie'},body:JSON.stringify(body)});}
function setup(){
 let person='person:fixture';let deny=false;let sourceWorkUri='ai://family-ai/work/work:fixture';
 const read=vi.fn(async(input:unknown)=>({...input as object,text:'Synthetic exact source text',occurredAt:'2026-10-06T00:00:00Z'}));
 const process=vi.fn<NonNullable<WorkbenchHandlerOptions['process']>>(async(kind,req)=>{
  if(deny)return Response.json({error:'FORBIDDEN'},{status:403});
  const body=await req.json();
  if(kind==='whoIntent')return Response.json({authorizationRef:'work-authorization:'+'a'.repeat(64),expiresAt:new Date(Date.now()+30_000).toISOString()});
  if(kind==='whoGraph'){expect(req.headers.get('X-Family-Authorization-Ref')).toBe('work-authorization:'+'a'.repeat(64));expect(body.graphNamespace).toBe('me_who');return Response.json(slice);}
  throw new Error('Unexpected process path');
 });
 const handler=makeWorkbenchHandler({publicOrigin:'http://127.0.0.1:34000',family:{session:async()=>({familyRef:'family:fixture',personRef:person,displayName:'Synthetic',contextRef:'actor-context:fixture',expiresAt:new Date(Date.now()+60_000).toISOString()}),entry:async()=>Response.json({conversations:[{workConversationRef:'work:fixture',lastSequence:2}]})},repository:()=>({open:async()=>({id:workflowId,sourceWorkUri,blocks:[]}),list:async()=>[],reserve:async()=>({})}),process,evidence:()=>({evidence:read})} as unknown as WorkbenchHandlerOptions);
 return {handler,process,read,revoke:()=>{deny=true;},changePerson:()=>{person='person:foreign';},changeWork:()=>{sourceWorkUri='ai://family-ai/work/work:foreign';}};
}
it('mints fresh personal proof and returns explicit private slice with authority expiry',async()=>{
 const s=setup();const response=await s.handler(request({action:'who-graph',workflowId}));
 expect(response.status).toBe(200);expect(await response.json()).toMatchObject({slice,expiresAt:expect.any(String)});
 expect(s.process.mock.calls.map(c=>c[0])).toEqual(['whoIntent','whoGraph']);
});
it('requires exact selected Who candidate support before reading source text',async()=>{
 const s=setup();const selected={kind:'candidate',id:candidate.changeId};
 expect((await s.handler(request({action:'who-evidence',graphNamespace:'me_who',selection:selected,...anchor}))).status).toBe(200);
 expect(s.read).toHaveBeenCalledTimes(1);expect(s.process.mock.calls.map(c=>c[0])).toEqual(['whoIntent','whoGraph','whoGraph']);
 expect((await s.handler(request({action:'who-evidence',graphNamespace:'me_who',selection:{...selected,id:'candidate:foreign'},...anchor}))).status).toBe(403);
 expect(s.read).toHaveBeenCalledTimes(1);
 expect((await s.handler(request({action:'who-evidence',graphNamespace:'me_who',selection:selected,...anchor,sourceRevision:anchor.sourceRevision+1}))).status).toBe(403);
 expect(s.read).toHaveBeenCalledTimes(1);
});
it('denies revoked proof and discards source response when identity changes during evidence',async()=>{
 const s=setup();s.revoke();expect((await s.handler(request({action:'who-graph',workflowId}))).status).toBe(403);
 const next=setup();next.read.mockImplementation(async()=>{next.changePerson();return {text:'PRIVATE',occurredAt:'2026-10-06T00:00:00Z'};});
 const response=await next.handler(request({action:'who-evidence',graphNamespace:'me_who',selection:{kind:'candidate',id:candidate.changeId},...anchor}));
 expect(response.status).toBe(403);expect(await response.text()).not.toContain('PRIVATE');
});

it.each(['proof-revoked','proof-expired','work-changed'])('rejects late raw source text after %s',async kind=>{
 const s=setup();const originalNow=Date.now();let now=originalNow;
 const clock=vi.spyOn(Date,'now').mockImplementation(()=>now);
 try{
  s.read.mockImplementation(async()=>{if(kind==='proof-revoked')s.revoke();if(kind==='proof-expired')now=originalNow+31_000;if(kind==='work-changed')s.changeWork();return {text:'LATE_PRIVATE_SOURCE',occurredAt:'2026-10-06T00:00:00Z'};});
  const response=await s.handler(request({action:'who-evidence',graphNamespace:'me_who',selection:{kind:'candidate',id:candidate.changeId},...anchor}));
  expect(response.status).toBe(403);expect(await response.text()).not.toContain('LATE_PRIVATE_SOURCE');
 }finally{clock.mockRestore();}
});
