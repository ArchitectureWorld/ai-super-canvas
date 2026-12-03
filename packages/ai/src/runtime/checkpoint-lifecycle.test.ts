import {expect,it} from 'vitest';
import {DeterministicFakeRuntime} from './deterministic-fake';
import type {RuntimeAdapter} from './contract';
const binding={canvasAgentBindingId:'binding-checkpoint',isolationKey:'checkpoint-test'};
const model={providerKey:'fake',modelKey:'deterministic-v1'};
const toolPolicy={allowedToolKeys:[],deniedToolKeys:[],approvalRequiredToolKeys:[]};
const input={binding,canvasSessionId:'same-canvas-session',model,toolPolicy,context:[]};
it('restores a released same Canvas Session with a fresh external identity',async()=>{
 const runtime=new DeterministicFakeRuntime();const old=await runtime.createSession({...input,commandId:'create'});
 const snapshot=await runtime.exportSnapshot({...input,commandId:'export',externalSessionRef:old.externalSessionRef});
 await runtime.shutdown({binding,reason:'test'});
 const restored=await runtime.restoreSnapshot({...input,commandId:'restore-intent-1',snapshot});
 expect(restored.externalSessionRef).not.toBe(old.externalSessionRef);
 expect(await runtime.restoreSnapshot({...input,commandId:'restore-intent-1',snapshot})).toEqual(restored);
 await expect(runtime.restoreSnapshot({...input,commandId:'restore-intent-1',snapshot:{...snapshot,payload:[{canvasMessageId:'changed',role:'user',content:'changed'}]}})).rejects.toMatchObject({code:'transcript_conflict'});
});
it('releases only the selected Session and truthfully replays release',async()=>{
 const runtime=new DeterministicFakeRuntime();const a=await runtime.createSession({...input,commandId:'a'});
 const b=await runtime.createSession({...input,canvasSessionId:'sibling',commandId:'b'});
 const release=(runtime as RuntimeAdapter & {releaseSession:(value:unknown)=>Promise<unknown>}).releaseSession.bind(runtime);
 const command={binding,canvasSessionId:input.canvasSessionId,externalSessionRef:a.externalSessionRef,commandId:'release-a'};
 expect(await release(command)).toMatchObject({outcome:'released'});expect(await release(command)).toMatchObject({outcome:'released'});
 expect(await runtime.loadSession({binding,canvasSessionId:'sibling',externalSessionRef:b.externalSessionRef,commandId:'load-b'})).toEqual(b);
 await expect(runtime.loadSession({...command,commandId:'load-a'})).rejects.toMatchObject({code:'session_not_found'});
});
it('never permits release command reuse across runtime operations',async()=>{
 const runtime=new DeterministicFakeRuntime();const a=await runtime.createSession({...input,commandId:'create-first'});
 await runtime.releaseSession({...input,externalSessionRef:a.externalSessionRef,commandId:'release-owned'});
 await expect(runtime.createSession({...input,commandId:'release-owned'})).rejects.toMatchObject({code:'transcript_conflict'});
 await runtime.shutdown({binding,reason:'test'});
 await expect(runtime.restoreSnapshot({...input,commandId:'release-owned',snapshot:{format:'fake-json',version:'1',payload:[]}})).rejects.toMatchObject({code:'transcript_conflict'});
});
it('preserves three distinct references over two real per-Session cycles',async()=>{
 const runtime=new DeterministicFakeRuntime();const original=await runtime.createSession({...input,commandId:'cycle-create'});const snapshot={format:'fake-json',version:'1',payload:[]};
 await runtime.releaseSession({...input,externalSessionRef:original.externalSessionRef,commandId:'cycle-release-1'});
 const first=await runtime.restoreSnapshot({...input,commandId:'cycle-restore-1',snapshot});
 await runtime.releaseSession({...input,externalSessionRef:first.externalSessionRef,commandId:'cycle-release-2'});
 await expect(runtime.restoreSnapshot({...input,commandId:'cycle-restore-1',snapshot})).rejects.toMatchObject({code:'session_not_found'});
 const second=await runtime.restoreSnapshot({...input,commandId:'cycle-restore-2',snapshot});expect(new Set([original.externalSessionRef,first.externalSessionRef,second.externalSessionRef]).size).toBe(3);
});
