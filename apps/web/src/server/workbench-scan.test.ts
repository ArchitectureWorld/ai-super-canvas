import {createHash} from 'node:crypto';
import {canonicalIntegrationJson,canvasProcessSnapshotSchema} from '@ai-super-canvas/core';
import {processScanPagePayloadHash} from '@ai-super-canvas/db';
import {snapshotScanManifest,receiptPage} from './process-scan-validation';
import {expect,it} from 'vitest';
import {makeWorkbenchHandler,type WorkbenchHandlerOptions} from './workbench-handlers';
const workflowId='00000000-0000-4000-8000-000000000001',sessionId='00000000-0000-4000-8000-000000000002',eventId='00000000-0000-4000-8000-000000000003';
const sourceId=`canvas:session:${sessionId}`,commandKey='00000000-0000-4000-8000-000000000004';
const snapshot={protocolVersion:1,workflowId,sessionId,sourceId,sourceRevision:1,baseSourceRevision:null,transcriptVersion:1,title:'Old',coverage:'complete',contentHash:'a'.repeat(64),messages:[{messageId:sessionId,ordinal:0,role:'user',text:'Old',occurredAt:'2026-10-03T00:00:00Z'}]};
const {contentHash:ignored,...snapshotBody}=snapshot;void ignored;snapshot.contentHash=createHash('sha256').update(canonicalIntegrationJson(snapshotBody)).digest('hex');
const imported={protocolVersion:1,eventId,sourceId,sourceRevision:1,contentHash:snapshot.contentHash,runId:'run:fixture',candidateCount:0};
const header=snapshotScanManifest(canvasProcessSnapshotSchema.parse(snapshot),eventId,'b'.repeat(64));
const manifest={...header,pageOffset:0,pagePayloadHash:processScanPagePayloadHash(receiptPage(canvasProcessSnapshotSchema.parse(snapshot),header,0))};
const completed={...manifest,state:'completed',receivedCount:1,importReceipt:imported,comparison:{status:'not_compared',reason:'no_baseline'}};
function setup(receipt:unknown=completed){let fingerprint='b'.repeat(64);let dispatched=false;let changeAfter=false;const calls:string[]=[];let denySource=false;let swapSource=false;const family={session:async()=>{calls.push('family');if(dispatched&&changeAfter)fingerprint='d'.repeat(64);return {familyRef:'family:fixture',personRef:'person:fixture',displayName:'Fixture',contextRef:'actor-context:fixture',expiresAt:'2027-01-01T00:00:00Z'};},entry:async()=>{if(denySource&&dispatched)throw new Error('FORBIDDEN');return Response.json({});}};
 const options:WorkbenchHandlerOptions={publicOrigin:'http://127.0.0.1:3000',family,repository:()=>({list:async()=>[],open:async()=>{calls.push('project');if(denySource&&dispatched)throw new Error('FORBIDDEN');return {id:workflowId,sourceWorkUri:swapSource&&dispatched?'ai://family-ai/work/other':'ai://family-ai/work/original',sourceConversion:null} as never;},reserve:async()=>{throw new Error('UNAVAILABLE');}}),syncFingerprint:async()=>{calls.push('fingerprint');return fingerprint;},process:async(kind)=>{calls.push(kind);if(kind==='scanSnapshot')return Response.json({eventId,snapshot});if(kind==='scanDispatch'){dispatched=true;return Response.json(receipt);}return Response.json({error:'wrong route'},{status:503});}};
 return {handler:makeWorkbenchHandler(options),calls,historical:()=>{fingerprint='e'.repeat(64);},race:()=>{changeAfter=true;},revoke:()=>{denySource=true;},swap:()=>{swapSource=true;}};}
function request(){return new Request('http://127.0.0.1:3000/api/workbench',{method:'POST',headers:{origin:'http://127.0.0.1:3000','content-type':'application/json'},body:JSON.stringify({action:'sync',workflowId,sessionId,expectedTranscriptVersion:2,commandKey})});}
it('uses explicit scan dispatch, preserves predecessor revision and checks Canvas last after all Family awaits',async()=>{const f=setup();const response=await f.handler(request());expect(response.status).toBe(200);expect(await response.json()).toEqual(completed);expect(f.calls).toContain('scanSnapshot');expect(f.calls).toContain('scanDispatch');expect(f.calls.at(-1)).toBe('fingerprint');});
it('projects historical completion only to its exact existing nested import receipt',async()=>{const f=setup();f.historical();expect(await (await f.handler(request())).json()).toEqual(imported);});
it('never projects old pending authority to success',async()=>{const f=setup({...manifest,state:'pending',progress:{receivedCount:1,nextOffset:1,nextCursor:null}});f.historical();expect((await f.handler(request())).status).toBe(403);});
it('denies epoch changes in the wrapper final Family await',async()=>{const f=setup();f.race();expect((await f.handler(request())).status).toBe(403);});
it('rechecks mounted source after dispatch and denies stale source authorization',async()=>{const f=setup();f.revoke();expect((await f.handler(request())).status).toBe(403);});
it.each([{...completed,sourceRevision:2},{...imported,eventId:commandKey},{...imported,state:'pending'}])('rejects mismatched or mixed strict receipt instead of exposing it',async bad=>{const f=setup(bad);expect((await f.handler(request())).status).toBe(503);});

it('denies a source mount replaced during dispatch even when the replacement is authorized',async()=>{const f=setup();f.swap();expect((await f.handler(request())).status).toBe(403);});

it.each([{...completed,title:'forged'},{...manifest,scanId:'00000000-0000-4000-8000-000000000098',state:'pending',progress:{receivedCount:1,nextOffset:1,nextCursor:null}}])('binds every immutable scan field and deterministic attempt again at BFF',async bad=>{const f=setup(bad);expect((await f.handler(request())).status).toBe(503);});
