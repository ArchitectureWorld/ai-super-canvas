import {expect,it,vi,afterEach} from 'vitest';
import {makeWorkbenchEventsHandler,type WorkbenchEventSnapshot} from './workbench-events';
const id='11111111-1111-4111-8111-111111111111';
const eventId='22222222-2222-4222-8222-222222222222';
afterEach(()=>{vi.useRealTimers();vi.unstubAllEnvs();});
function fixture(diagnostic?:(record:Record<string,unknown>)=>void){let forbidden=false;let failed=false;let reads=0;let proofReads=0;let pending=false;let event=false;let hidden=false;let writable=true;let lease=60000;const snapshot=():WorkbenchEventSnapshot=>({sources:hidden?[]:[{id,write:writable}],sequence:event?1:0,reset:false,events:event?[{id:eventId,sequence:1}]:[]});
 const handler=makeWorkbenchEventsHandler({diagnostic,publicOrigin:'http://127.0.0.1:34000',session:async()=>({familyRef:'family:fixture',personRef:'person:fixture',contextRef:'actor-context:fixture',expiresAt:new Date(Date.now()+lease).toISOString(),displayName:'Fixture'}),backend:()=>({open:async()=>{if(pending)await new Promise(()=>{});if(forbidden)throw new Error('FORBIDDEN');return {...snapshot(),events:[]};},poll:async()=>{reads++;if(failed)throw new Error('PRIVATE secret internal exception');if(pending)await new Promise(()=>{});if(forbidden)throw new Error('FORBIDDEN');return snapshot();},proof:async()=>{proofReads++;if(forbidden)throw new Error('FORBIDDEN');return {sources:snapshot().sources,visible:true};}})});
 const request=(origin='http://127.0.0.1:34000')=>new Request(`http://127.0.0.1:34000/api/workbench/events?workflowId=${id}`,{headers:{origin}});return {handler,request,fail:()=>{failed=true;},setForbidden:()=>{forbidden=true;},setPending:()=>{pending=true;},setEvent:()=>{event=true;},hide:()=>{hidden=true;},readonly:()=>{writable=false;},expires:(milliseconds:number)=>{lease=milliseconds;},counts:()=>({reads,proofReads})};}
async function frame(reader:ReadableStreamDefaultReader<Uint8Array>){const next=await reader.read();return next.done?'EOF':new TextDecoder().decode(next.value);}
it('opens a LAN same-origin EventSource without an Origin header and still rejects cross-entry origins',async()=>{
 vi.useFakeTimers();vi.stubEnv('CANVAS_LAN_PUBLIC_ORIGIN','https://10.80.110.84:18444');vi.stubEnv('CANVAS_INTERNAL_REQUEST_ORIGIN','https://localhost:3001');const f=fixture();
 const request=new Request(`https://localhost:3001/api/workbench/events?workflowId=${id}`,{headers:{host:'10.80.110.84:18444','sec-fetch-site':'same-origin'}});
 const response=await f.handler(request);expect(response.status).toBe(200);const reader=response.body!.getReader();expect(await frame(reader)).toContain('ready');await reader.cancel();
 expect((await f.handler(new Request(request,{headers:{host:'10.80.110.84:18444',origin:'http://127.0.0.1:34000'}}))).status).toBe(403);
});
it('rejects foreign origins and revoked initial authorization before opening a stream',async()=>{const f=fixture();expect((await f.handler(f.request('https://foreign.example'))).status).toBe(403);f.setForbidden();expect((await f.handler(f.request())).status).toBe(403);});
it('rechecks every emitted event and sends metadata only',async()=>{vi.useFakeTimers();const f=fixture();const response=await f.handler(f.request());const reader=response.body!.getReader();expect(await frame(reader)).toContain('ready');expect(await frame(reader)).toContain('refresh');f.setEvent();await vi.advanceTimersByTimeAsync(5000);const data=await frame(reader);expect(data).toContain(`id: ${eventId}`);expect(data).toContain('event: workflow-changed');expect(data).toContain('data: {}');expect(data).not.toContain(id);expect(f.counts().proofReads).toBe(1);await reader.cancel();});
it('terminates a revoked connection without waiting for a new business event',async()=>{vi.useFakeTimers();const f=fixture();const reader=(await f.handler(f.request())).body!.getReader();await frame(reader);await frame(reader);f.setForbidden();await vi.advanceTimersByTimeAsync(5000);expect(await frame(reader)).toContain('authority-invalidated');expect(await frame(reader)).toBe('EOF');expect(vi.getTimerCount()).toBe(0);});
it('terminates when a previously readable source disappears',async()=>{vi.useFakeTimers();const f=fixture();const reader=(await f.handler(f.request())).body!.getReader();await frame(reader);await frame(reader);f.hide();await vi.advanceTimersByTimeAsync(5000);expect(await frame(reader)).toContain('authority-invalidated');expect(await frame(reader)).toBe('EOF');});
it('closes hung checks within the 25-second successful-auth watchdog and cancels timers',async()=>{vi.useFakeTimers();const f=fixture();const reader=(await f.handler(f.request())).body!.getReader();await frame(reader);await frame(reader);f.setPending();await vi.advanceTimersByTimeAsync(25000);expect(await frame(reader)).toContain('authority-invalidated');expect(await frame(reader)).toBe('EOF');expect(vi.getTimerCount()).toBe(0);});
it('client cancellation cancels all future checks',async()=>{vi.useFakeTimers();const f=fixture();const reader=(await f.handler(f.request())).body!.getReader();await frame(reader);await reader.cancel();await vi.advanceTimersByTimeAsync(60000);expect(f.counts()).toEqual({reads:0,proofReads:0});expect(vi.getTimerCount()).toBe(0);});

it('bounds the first pending authority/database open to 25 seconds',async()=>{vi.useFakeTimers();const f=fixture();f.setPending();const response=f.handler(f.request());await vi.advanceTimersByTimeAsync(25000);expect((await response).status).toBe(503);expect(vi.getTimerCount()).toBe(0);});

it('write permission loss also closes an otherwise readable stream',async()=>{vi.useFakeTimers();const f=fixture();const reader=(await f.handler(f.request())).body!.getReader();await frame(reader);await frame(reader);f.readonly();await vi.advanceTimersByTimeAsync(5000);expect(await frame(reader)).toContain('authority-invalidated');expect(await frame(reader)).toBe('EOF');});
it('short issuer leases terminate before the next poll and expired initial identities are denied',async()=>{vi.useFakeTimers();const f=fixture();f.expires(1000);const reader=(await f.handler(f.request())).body!.getReader();await frame(reader);await frame(reader);await vi.advanceTimersByTimeAsync(1000);expect(await frame(reader)).toContain('authority-invalidated');expect(await frame(reader)).toBe('EOF');f.expires(-1);expect((await f.handler(f.request())).status).toBe(403);expect(vi.getTimerCount()).toBe(0);});
it('repeated backend events do not duplicate business frames',async()=>{vi.useFakeTimers();const f=fixture();const reader=(await f.handler(f.request())).body!.getReader();await frame(reader);await frame(reader);f.setEvent();await vi.advanceTimersByTimeAsync(5000);expect(await frame(reader)).toContain('workflow-changed');await vi.advanceTimersByTimeAsync(5000);expect(f.counts().proofReads).toBe(1);await reader.cancel();});

// Removing a terminal branch's diagnostic must fail these assertions; causes are never injected.
it.each([
 ['authorization_denied','setForbidden',5000,'poll'],
 ['source_rights_lost','hide',5000,'poll'],
 ['watchdog','setPending',25000,'poll'],
 ['lease_expired','expires',1000,'wait'],
 ['internal_error','fail',5000,'poll'],
] as const)('records actual %s termination privately with request timing',async(reason,action,delay,phase)=>{
 vi.useFakeTimers();const records:Record<string,unknown>[]=[];const f=fixture(record=>records.push(record));
 if(action==='expires')f.expires(delay);
 const started=Date.now();const response=await f.handler(f.request());const reader=response.body!.getReader();
 await frame(reader);await frame(reader);if(action!=='expires')f[action]();
 await vi.advanceTimersByTimeAsync(delay);
 expect(await frame(reader)).toBe('event: authority-invalidated\ndata: {}\n\n');expect(await frame(reader)).toBe('EOF');
 expect(records).toHaveLength(1);expect(records[0]).toMatchObject({reason,phase,startedAt:started,endedAt:started+delay,durationMs:delay});
 expect(records[0]!.requestId).toMatch(/^[a-f0-9-]{36}$/);expect(Object.keys(records[0]!).sort()).toEqual(['durationMs','endedAt','phase','reason','requestId','startedAt']);
 expect(JSON.stringify(records)).not.toMatch(/PRIVATE|secret|fixture|actor-context|11111111/);expect(response.headers.get('X-Workbench-Diagnostic')).toBeNull();expect(vi.getTimerCount()).toBe(0);
});
it('isolates diagnostic sink failure from the unchanged invalidation frame and cleanup',async()=>{
 vi.useFakeTimers();const f=fixture(()=>{throw new Error('sink unavailable');});const reader=(await f.handler(f.request())).body!.getReader();await frame(reader);await frame(reader);f.setForbidden();await vi.advanceTimersByTimeAsync(5000);expect(await frame(reader)).toBe('event: authority-invalidated\ndata: {}\n\n');expect(await frame(reader)).toBe('EOF');expect(vi.getTimerCount()).toBe(0);
});

it('records an expired issuer lease during real poll revalidation as expiry, not authorization denial',async()=>{
 vi.useFakeTimers();const records:Record<string,unknown>[]=[];let expired=false;
 const handler=makeWorkbenchEventsHandler({diagnostic:r=>{records.push(r);},publicOrigin:'http://127.0.0.1:34000',session:async()=>({familyRef:'family:fixture',personRef:'person:fixture',contextRef:'actor-context:fixture',expiresAt:new Date(Date.now()+(expired?-1:60000)).toISOString(),displayName:'Fixture'}),backend:revalidate=>({open:async()=>({sources:[],sequence:0,reset:false,events:[]}),poll:async()=>{expired=true;await revalidate();return {sources:[],sequence:0,reset:false,events:[]};},proof:async()=>({sources:[],visible:false})})});
 const reader=(await handler(new Request(`http://127.0.0.1:34000/api/workbench/events?workflowId=${id}`,{headers:{origin:'http://127.0.0.1:34000'}}))).body!.getReader();await frame(reader);await frame(reader);await vi.advanceTimersByTimeAsync(5000);expect(await frame(reader)).toContain('authority-invalidated');expect(await frame(reader)).toBe('EOF');expect(records).toMatchObject([{reason:'lease_expired',phase:'poll'}]);expect(vi.getTimerCount()).toBe(0);
});
it('records open timeout privately without exposing diagnostics in the unauthorized response',async()=>{
 vi.useFakeTimers();const records:Record<string,unknown>[]=[];const f=fixture(r=>records.push(r));f.setPending();const pending=f.handler(f.request());await vi.advanceTimersByTimeAsync(25000);const response=await pending;expect(response.status).toBe(503);expect(await response.json()).toEqual({error:'UNAVAILABLE'});expect(records).toMatchObject([{reason:'open_timeout',phase:'open'}]);expect(vi.getTimerCount()).toBe(0);
});
it('records client cancellation once without sending a server authority invalidation',async()=>{
 vi.useFakeTimers();const records:Record<string,unknown>[]=[];const f=fixture(r=>records.push(r));const reader=(await f.handler(f.request())).body!.getReader();await frame(reader);await frame(reader);await reader.cancel();await vi.advanceTimersByTimeAsync(60000);expect(records).toMatchObject([{reason:'client_cancel',phase:'wait'}]);expect(records).toHaveLength(1);expect(vi.getTimerCount()).toBe(0);
});

it('records actual proof source loss separately from a hung proof watchdog',async()=>{
 vi.useFakeTimers();for(const pending of [false,true]){const records:Record<string,unknown>[]=[];
 const f=fixture();const handler=makeWorkbenchEventsHandler({diagnostic:r=>{records.push(r);},publicOrigin:'http://127.0.0.1:34000',session:async()=>({familyRef:'family:fixture',personRef:'person:fixture',contextRef:'actor-context:fixture',expiresAt:new Date(Date.now()+60000).toISOString(),displayName:'Fixture'}),backend:()=>({open:async()=>({sources:[{id,write:true}],sequence:0,reset:false,events:[]}),poll:async()=>({sources:[{id,write:true}],sequence:1,reset:false,events:[{id:eventId,sequence:1}]}),proof:async()=>{if(pending)await new Promise(()=>{});return {sources:[],visible:true};}})});
 const reader=(await handler(f.request())).body!.getReader();await frame(reader);await frame(reader);await vi.advanceTimersByTimeAsync(pending?30000:5000);expect(await frame(reader)).toContain('authority-invalidated');expect(await frame(reader)).toBe('EOF');expect(records).toMatchObject([{reason:pending?'watchdog':'source_rights_lost',phase:'proof'}]);expect(vi.getTimerCount()).toBe(0);
 }
});
it('reports a late rejected poll only once after watchdog closure',async()=>{
 vi.useFakeTimers();const records:Record<string,unknown>[]=[];let reject!:(reason:Error)=>void;const f=fixture();
 const handler=makeWorkbenchEventsHandler({diagnostic:r=>{records.push(r);},publicOrigin:'http://127.0.0.1:34000',session:async()=>({familyRef:'family:fixture',personRef:'person:fixture',contextRef:'actor-context:fixture',expiresAt:new Date(Date.now()+60000).toISOString(),displayName:'Fixture'}),backend:()=>({open:async()=>({sources:[],sequence:0,reset:false,events:[]}),poll:()=>new Promise((_,no)=>{reject=no;}),proof:async()=>({sources:[],visible:false})})});
 const reader=(await handler(f.request())).body!.getReader();await frame(reader);await frame(reader);await vi.advanceTimersByTimeAsync(25000);expect(await frame(reader)).toContain('authority-invalidated');expect(await frame(reader)).toBe('EOF');reject(new Error('FORBIDDEN'));await vi.advanceTimersByTimeAsync(0);expect(records).toHaveLength(1);expect(records[0]!.reason).toBe('watchdog');expect(vi.getTimerCount()).toBe(0);
});
it('records client abort without adding a server invalidation frame',async()=>{
 vi.useFakeTimers();const records:Record<string,unknown>[]=[];const f=fixture(r=>records.push(r));const abort=new AbortController();const request=new Request(f.request(),{signal:abort.signal});const reader=(await f.handler(request)).body!.getReader();await frame(reader);await frame(reader);abort.abort();expect(await frame(reader)).toBe('EOF');expect(records).toMatchObject([{reason:'client_abort',phase:'wait'}]);expect(vi.getTimerCount()).toBe(0);
});

it('records the actual slow-consumer branch without emitting diagnostic fields',async()=>{
 vi.useFakeTimers();const records:Record<string,unknown>[]=[];const f=fixture();
 const handler=makeWorkbenchEventsHandler({diagnostic:r=>{records.push(r);},publicOrigin:'http://127.0.0.1:34000',session:async()=>({familyRef:'family:fixture',personRef:'person:fixture',contextRef:'actor-context:fixture',expiresAt:new Date(Date.now()+60000).toISOString(),displayName:'Fixture'}),backend:()=>({open:async()=>({sources:[],sequence:0,reset:false,events:[]}),poll:async()=>({sources:[],sequence:30,reset:false,events:Array.from({length:30},(_,i)=>({id:eventId,sequence:i+1}))}),proof:async()=>({sources:[],visible:true})})});
 const response=await handler(f.request());await vi.advanceTimersByTimeAsync(5000);expect(records).toMatchObject([{reason:'backpressure',phase:'proof'}]);expect(records).toHaveLength(1);const wire=await response.text();expect(wire).toContain('event: authority-invalidated\ndata: {}\n\n');expect(wire).not.toMatch(/backpressure|requestId|reason|startedAt/);expect(vi.getTimerCount()).toBe(0);
});
it('keeps initial lease expiry private and does not record rejected foreign origins',async()=>{
 vi.useFakeTimers();const records:Record<string,unknown>[]=[];const f=fixture(r=>records.push(r));expect((await f.handler(f.request('https://foreign.example'))).status).toBe(403);expect(records).toEqual([]);f.expires(-1);const response=await f.handler(f.request());expect(response.status).toBe(403);expect(await response.json()).toEqual({error:'FORBIDDEN'});expect(records).toMatchObject([{reason:'lease_expired',phase:'open'}]);expect(vi.getTimerCount()).toBe(0);
});
it('contains rejected async diagnostic sinks without unhandled rejections',async()=>{
 vi.useFakeTimers();const f=fixture(async()=>{throw new Error('PRIVATE sink failure');});const reader=(await f.handler(f.request())).body!.getReader();await frame(reader);await frame(reader);f.setForbidden();await vi.advanceTimersByTimeAsync(5000);expect(await frame(reader)).toContain('authority-invalidated');expect(await frame(reader)).toBe('EOF');expect(vi.getTimerCount()).toBe(0);
});
