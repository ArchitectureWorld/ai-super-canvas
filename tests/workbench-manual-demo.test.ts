import {expect,it} from 'vitest';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {structuredDocumentSchema} from '../packages/core/src/index';
import {prepareManualDemo,finishManualDemo,writeDemoRepository} from '../scripts/workbench-manual-demo';
const workflowId='11111111-1111-4111-8111-111111111111';
it('preloads a real-source pending document and anchored branch without invoking human review',async()=>{
 const calls:Array<Record<string,unknown>>=[];
 const post=async(input:Record<string,unknown>)=>{calls.push(input);switch(input.action){case 'create':return {workflowId};case 'prepare-test-session':return {sessionId:'configured-root'};case 'open':return {id:workflowId,rootSessionId:'original-bridge-root',trunkRevisionId:'revision',trunkText:'合成演示目标',blocks:[{id:'original-bridge-root',messages:[]},{id:'configured-root',runtime:'configured',messages:[{id:'assistant',role:'assistant',text:'Synthetic response'}]}]};case 'run':return {runId:'run'};case 'run-status':return {status:'succeeded'};case 'branch':return {sessionId:'branch'};case 'proposal-create':return {id:'proposal',status:'pending'};case 'code-import':return {sourceRevision:1};default:return {};}};
 const demo=await prepareManualDemo(post);expect(demo).toMatchObject({workflowId,proposalId:'proposal',branchSessionId:'branch',humanReview:'pending',realAgentVerified:false});
 const proposal=calls.find(c=>c.action==='proposal-create')!;expect(structuredDocumentSchema.parse(proposal.structuredDocument).blocks.map(b=>b.type)).toEqual(['text','figure','table','formula','claim','unknown']);expect(proposal.sourceMessageId).toBe('assistant');expect(demo.mainSessionId).toBe('configured-root');expect(calls.find(c=>c.action==='run')).toMatchObject({sessionId:'configured-root'});expect(calls.find(c=>c.action==='run')?.text).toContain('决定采用订单接口复核');expect(calls.find(c=>c.action==='run')?.text).toContain('合成、未经实证');expect(calls.some(c=>String(c.action).includes('accept')||c.action==='review'||c.action==='proposal-diff')).toBe(false);
 await finishManualDemo(post,demo,'codebase:demo');expect(calls.at(-1)).toMatchObject({action:'code-import',workflowId,sourceId:'codebase:demo'});
});
it('fails closed instead of publishing a document when a deterministic run fails',async()=>{
 const calls:string[]=[];await expect(prepareManualDemo(async(input)=>{calls.push(String(input.action));if(input.action==='create')return {workflowId};if(input.action==='prepare-test-session')return {sessionId:'root'};if(input.action==='open')return {rootSessionId:'bridge-root',blocks:[{id:'root',runtime:'configured',messages:[]}]};if(input.action==='run')return {runId:'run'};if(input.action==='run-status')return {status:'failed'};return {};})).rejects.toThrow('Demo run failed');expect(calls).not.toContain('proposal-create');
});
it('writes the small owned Python sample with cross-project HTTP and local calls',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'manual-demo-'));try{await writeDemoRepository(directory);const primary=await readFile(join(directory,'client/client.py'),'utf8');expect(primary).toContain("requests.get('/api/orders')");expect(primary).toContain('def normalize_orders(response):');expect(primary).toContain('return normalize_orders(response)');expect(await readFile(join(directory,'server/app.py'),'utf8')).toContain('return make_orders()');}finally{await rm(directory,{recursive:true,force:true});}
});

import {EventEmitter} from 'node:events';
import type {ChildProcess} from 'node:child_process';
import {vi} from 'vitest';
import {stopOwnedChild,fixtureEnvironment,runSetupStage,acquireSetupResource} from '../scripts/workbench-manual-lifecycle';
it('does not report owned child stopped until close follows a forced kill',async()=>{
 vi.useFakeTimers();try{const child=Object.assign(new EventEmitter(),{exitCode:null,signalCode:null,kill:vi.fn(()=>true)}) as unknown as ChildProcess;let stopped=false;const pending=stopOwnedChild(child,10).then(()=>{stopped=true;});await vi.advanceTimersByTimeAsync(10);expect(child.kill).toHaveBeenLastCalledWith('SIGKILL');expect(stopped).toBe(false);child.emit('close');await pending;expect(stopped).toBe(true);}finally{vi.useRealTimers();}
});
it('drops provider and user configuration from fixture child environment',()=>{expect(fixtureEnvironment({PATH:'/tool',HOME:'/home/test',OPENAI_API_KEY:'private',ANTHROPIC_API_KEY:'private',NODE_OPTIONS:'--require /private',PROVENANCE_FIXTURE_MODE:'three-service-http'})).toEqual({PATH:'/tool',HOME:'/home/test',PROVENANCE_FIXTURE_MODE:'three-service-http'});});
it('reports failure if the owned process never emits close after both signals',async()=>{
 vi.useFakeTimers();try{const child=Object.assign(new EventEmitter(),{exitCode:null,signalCode:null,kill:vi.fn(()=>true)}) as unknown as ChildProcess;const result=stopOwnedChild(child,10).catch(error=>error.message);await vi.advanceTimersByTimeAsync(20);expect(await result).toBe('Owned child did not exit');}finally{vi.useRealTimers();}
});

it('cancels a held non-HTTP setup stage and awaits both operation and SQL close settlement',async()=>{
 const controller=new AbortController();let rejectOperation!:(error:Error)=>void;let finishClose!:()=>void;
 const operation=new Promise<void>((_,reject)=>{rejectOperation=reject;});const close=new Promise<void>(resolve=>{finishClose=resolve;});const cancel=vi.fn(()=>{rejectOperation(new Error('connection destroyed'));return close;});
 let settled=false;const pending=runSetupStage(controller.signal,()=>operation,cancel).catch(error=>{settled=true;return error;});controller.abort(new Error('setup deadline'));await Promise.resolve();await Promise.resolve();expect(cancel).toHaveBeenCalledOnce();expect(settled).toBe(false);finishClose();expect((await pending).message).toBe('setup deadline');
});
it('closes a resource acquired after cancellation before it can open a listener',async()=>{
 const controller=new AbortController();let provide!:(value:{close:()=>Promise<void>})=>void;const resource={close:vi.fn(async()=>{})};const acquired=new Promise<typeof resource>(resolve=>{provide=resolve;});const listen=vi.fn();
 const pending=acquireSetupResource(controller.signal,()=>acquired,value=>value.close()).then(listen).catch(error=>error);controller.abort(new Error('setup cancelled'));provide(resource);expect((await pending).message).toBe('setup cancelled');expect(resource.close).toHaveBeenCalledOnce();expect(listen).not.toHaveBeenCalled();
});
it('never starts an initializer after setup has been cancelled',async()=>{
 const controller=new AbortController();controller.abort(new Error('already cancelled'));const operation=vi.fn(async()=>42);await expect(runSetupStage(controller.signal,operation,async()=>{})).rejects.toThrow('already cancelled');expect(operation).not.toHaveBeenCalled();
});

import {initializingRecord} from '../scripts/workbench-manual-lifecycle';
it('publishes early exact ownership without credentials before readiness',()=>{
 const record=initializingRecord(123,'run-id','/owned/output');expect(record).toEqual({event:'initializing',ownerPid:123,runId:'run-id',outputDirectory:'/owned/output',ownedRuntime:'/owned/output/owned-runtime.json'});expect(JSON.stringify(record)).not.toMatch(/token|credential|pairing/i);
});
