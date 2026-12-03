import {expect,it} from 'vitest';
import {mergeRunStatus,runPresentation,SessionComposerDraft} from './session-run-state';
const status=(extra:Record<string,unknown>={})=>({runId:'run-a',sessionId:'session-a',status:'running',previousRunId:null,cancellation:null,events:[],nextAfter:0,terminal:null,...extra});
it('a cancellation ACK leaves a running session active until the real terminal DTO',()=>{const run=mergeRunStatus(null,status({cancellation:{phase:'acknowledged',outcome:'accepted'}}));expect(runPresentation(run)).toEqual({label:'停止请求已接受，等待运行终态',active:true,retry:false});expect(runPresentation(mergeRunStatus(run,status({status:'cancelled',terminal:{status:'cancelled' as const},nextAfter:1,events:[{sequence:1,eventType:'run.cancelled',payload:{},occurredAt:'now'}]})))).toEqual({label:'已取消',active:false,retry:true});});
it('replayed partial output is deduplicated and never presented as a completed message',()=>{const page=status({nextAfter:2,events:[{sequence:1,eventType:'model.output.delta',payload:{text:'part'},occurredAt:'now'},{sequence:2,eventType:'model.output.delta',payload:{text:'ial'},occurredAt:'now'}]});const run=mergeRunStatus(mergeRunStatus(null,page),page);expect(run.partialText).toBe('partial');expect(run.events).toHaveLength(2);expect(runPresentation(run).active).toBe(true);});
it('late responses from another session/run cannot replace the current trace',()=>{const run=mergeRunStatus(null,status());expect(()=>mergeRunStatus(run,status({sessionId:'session-b'}))).toThrow('RUN_SCOPE_MISMATCH');expect(()=>mergeRunStatus(run,status({runId:'run-b'}))).toThrow('RUN_SCOPE_MISMATCH');});
it('retry lineage is visible while success is never eligible for retry',()=>{const run=mergeRunStatus(null,status({runId:'new-run',previousRunId:'old-run',status:'succeeded',terminal:{status:'succeeded' as const}}));expect(run.previousRunId).toBe('old-run');expect(runPresentation(run).retry).toBe(false);});
const storage=()=>{const entries=new Map<string,string>();return {getItem:(key:string)=>entries.get(key)??null,setItem:(key:string,value:string)=>{entries.set(key,value);},removeItem:(key:string)=>{entries.delete(key);}};};
it('session drafts are isolated and an accepted send never clears new typing',()=>{const store=storage();const a=new SessionComposerDraft(store,'person','project','a');const b=new SessionComposerDraft(store,'person','project','b');const submitted=a.edit('send');a.edit('new typing');b.edit('other');a.acknowledge(submitted.version);expect(a.read()?.text).toBe('new typing');expect(b.read()?.text).toBe('other');expect(new SessionComposerDraft(store,'other-person','project','a').read()).toBeNull();});
it('a revoked or replaced draft cannot be recreated or cleared by a late ACK',()=>{const store=storage();const a=new SessionComposerDraft(store,'person','project','a');const submitted=a.edit('secret');a.clear();expect(a.acknowledge(submitted.version)).toBeNull();a.edit('replacement');expect(a.acknowledge(submitted.version)?.text).toBe('replacement');});
it('a late lower-cursor running response cannot erase terminal state or partial trace',()=>{const terminal=mergeRunStatus(null,status({status:'cancelled',terminal:{status:'cancelled' as const},nextAfter:5,events:[{sequence:4,eventType:'model.output.delta',payload:{text:'kept'},occurredAt:'now'},{sequence:5,eventType:'run.cancelled',payload:{},occurredAt:'now'}]}));const late=mergeRunStatus(terminal,status({nextAfter:1}));expect(late.status).toBe('cancelled');expect(late.terminal).toBe(true);expect(late.nextAfter).toBe(5);expect(late.partialText).toBe('kept');});
it('terminal state cannot regress even when a later response reports an equal cursor',()=>{const terminal=mergeRunStatus(null,status({status:'succeeded',terminal:{status:'succeeded' as const},nextAfter:2}));expect(mergeRunStatus(terminal,status({nextAfter:2})).status).toBe('succeeded');});
it('an unavailable or malformed local draft never crashes the authorized composer',()=>{const store=storage();const draft=new SessionComposerDraft(store,'person','project','a');store.setItem(draft.key,'{bad');expect(draft.read()).toBeNull();expect(new SessionComposerDraft({getItem:()=>{throw new Error('blocked');},setItem:()=>{},removeItem:()=>{}},'p','w','s').read()).toBeNull();});

it.each(['succeeded','failed','cancelled'])('a persisted %s run is inactive before terminal trace hydration',statusValue=>{const run=mergeRunStatus(null,status({status:statusValue}));expect(runPresentation(run).active).toBe(false);expect(runPresentation(run).retry).toBe(statusValue!=='succeeded');expect(run.terminal).toBe(false);});
it('renders confirmed Family cancelled terminal without calling every failed run cancelled',()=>{
 const cancelled=mergeRunStatus(null,status({runtimeKind:'family-federation',status:'failed',terminal:{status:'failed'},cancellation:{phase:'acknowledged',outcome:'accepted'}}));
 expect(runPresentation(cancelled).label).toBe('已取消');
 expect(runPresentation({...cancelled,cancellation:{phase:'unknown'}}).label).toBe('运行失败');
 expect(runPresentation({...cancelled,cancellation:{phase:'acknowledged',outcome:'already-terminal'}}).label).toBe('运行失败');
});
it('keeps requested cancellation and unknown outcome active until an actual terminal',()=>{
 for(const phase of ['requested','dispatched','unknown']){const view=runPresentation(mergeRunStatus(null,status({runtimeKind:'family-federation',cancellation:{phase}})));expect(view.active).toBe(true);expect(view.label).not.toBe('已取消');}
});
it('accepts a confirmed cancellation receipt after terminal hydration without regressing terminal state',()=>{
 const old=mergeRunStatus(null,status({runtimeKind:'family-federation',status:'failed',terminal:{status:'failed'},nextAfter:3,cancellation:{phase:'dispatched'}}));
 const updated=mergeRunStatus(old,status({runtimeKind:'family-federation',status:'failed',terminal:{status:'failed'},nextAfter:3,cancellation:{phase:'acknowledged',outcome:'accepted'}}));
 expect(runPresentation(updated).label).toBe('已取消');
});
it('marks a local stop request without inventing cancellation or overwriting a terminal receipt',async()=>{
 const {markCancellationRequest}=await import('./session-run-state');
 const running=mergeRunStatus(null,status());
 const pending=markCancellationRequest(running,'requested');expect(pending.status).toBe('running');expect(runPresentation(pending).label).toContain('已请求停止');
 expect(runPresentation(markCancellationRequest(pending,'unknown')).label).toBe('停止结果尚未确认');
 const terminal=mergeRunStatus(null,status({status:'succeeded',terminal:{status:'succeeded'}}));expect(markCancellationRequest(terminal,'unknown')).toBe(terminal);
});
