import {expect,it,vi} from 'vitest';
import type {createProcessSql} from '@ai-super-canvas/db';
import {DeterministicFakeRuntime} from '@ai-super-canvas/ai';
const state=vi.hoisted(()=>({runtime:null as unknown}));
vi.mock('@ai-super-canvas/control-plane',()=>({RunEventPump:class{},SessionService:class{constructor(_repository:unknown,runtime:unknown){state.runtime=runtime;}}}));
vi.mock('@ai-super-canvas/db',()=>({createPostgresControlPlaneRepository:()=>({loadSessionSnapshot:async()=>({})})}));
import {createWorkbenchFixtureExecution} from './workbench-fixture';
it('retains a step permission issued before the stream enters its first hold',async()=>{
 const sessionId='11111111-1111-4111-8111-111111111111',workflowId='22222222-2222-4222-8222-222222222222';const identity={familyRef:'family:step',personRef:'person:owner'};const actor={accountId:'account',authSubject:JSON.stringify(identity)};const sql=(async()=>[{id:'account'}]) as unknown as ReturnType<typeof createProcessSql>;
 const execution=createWorkbenchFixtureExecution('postgres://test:isolated@localhost/canvas_s1_workbench_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',sql,identity);const runtime=state.runtime as DeterministicFakeRuntime;const binding={canvasAgentBindingId:'binding:step',isolationKey:'isolated-step'};const model={providerKey:'fake',modelKey:'deterministic-v1'};const toolPolicy={allowedToolKeys:[],deniedToolKeys:[],approvalRequiredToolKeys:[]};const session=await runtime.createSession({commandId:'create-step',binding,canvasSessionId:sessionId,model,toolPolicy,context:[]});const run=await runtime.startRun({commandId:'start-step',idempotencyKey:'step',binding,canvasSessionId:sessionId,canvasRunId:'run:step',externalSessionRef:session.externalSessionRef,expectedHistoryDigest:session.historyDigest!,prompt:{canvasMessageId:'message:step',role:'user',content:'prompt'},model,toolPolicy,context:[]});
 await execution.control!(actor,{action:'test-run-control',workflowId,sessionId,mode:'hold'});await execution.control!(actor,{action:'test-run-control',workflowId,sessionId,mode:'step'});const iterator=runtime.streamRunEvents({binding,canvasRunId:'run:step',externalRunRef:run.externalRunRef})[Symbol.asyncIterator]();let resolved=false;const next=iterator.next().then(event=>{resolved=true;return event;});
 try{for(let turn=0;turn<12;turn++)await Promise.resolve();expect(resolved).toBe(true);expect((await next).value?.type).toBe('run.accepted');}finally{await execution.control!(actor,{action:'test-run-control',workflowId,sessionId,mode:'release'});await next;await iterator.return?.();}
});
