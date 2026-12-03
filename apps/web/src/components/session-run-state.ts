export interface RunTraceEvent {sequence:number;eventType:string;payload:unknown;occurredAt:string}
export interface RunStatusDTO {familyRecoveryAvailable?:boolean;runtimeKind?:string;runId:string;sessionId:string;status:string;previousRunId:string|null;cancellation:null|{phase:string;outcome?:string};events:RunTraceEvent[];nextAfter:number;terminal:null|{status:'succeeded'|'failed'|'cancelled'}}
export interface SessionRunState extends Omit<RunStatusDTO,'terminal'> {terminal:boolean;partialText:string}
export function mergeRunStatus(previous:SessionRunState|null,next:RunStatusDTO):SessionRunState{
 if(previous&&(previous.runId!==next.runId||previous.sessionId!==next.sessionId))throw new Error('RUN_SCOPE_MISMATCH');
 if(previous?.terminal){if(next.nextAfter>=previous.nextAfter&&next.status===previous.status&&next.cancellation?.phase==='acknowledged')return {...previous,cancellation:next.cancellation};return previous;}
 if(previous&&next.nextAfter<previous.nextAfter)return previous;
 const events=new Map((previous?.events??[]).map(event=>[event.sequence,event]));for(const event of next.events)if(!events.has(event.sequence))events.set(event.sequence,event);
 const ordered=[...events.values()].sort((a,b)=>a.sequence-b.sequence);return {...next,terminal:Boolean(next.terminal),events:ordered,nextAfter:Math.max(previous?.nextAfter??0,next.nextAfter),partialText:ordered.filter(event=>event.eventType==='model.output.delta').map(event=>{const payload=event.payload as {text?:unknown}|null;return typeof payload?.text==='string'?payload.text:'';}).join('')};
}
export function runPresentation(run:SessionRunState):{label:string;active:boolean;retry:boolean}{
 if(run.runtimeKind==='family-federation'&&run.status==='failed'&&run.cancellation?.phase==='acknowledged'&&run.cancellation.outcome==='accepted')return {label:'已取消',active:false,retry:true};
 if(run.terminal||['succeeded','failed','cancelled'].includes(run.status))return {label:({succeeded:'已完成',failed:'运行失败',cancelled:'已取消'} as Record<string,string>)[run.status]??'运行已结束',active:false,retry:run.status==='failed'||run.status==='cancelled'};
 const label=run.cancellation?({requested:'已请求停止，等待运行终态',dispatched:'正在发送停止请求',acknowledged:'停止请求已接受，等待运行终态',unknown:'停止结果尚未确认',not_applied:'停止请求未生效'} as Record<string,string>)[run.cancellation.phase]:null;
 return {label:label??({queued:'运行已接受，等待开始',running:'正在生成',waiting_approval:'等待审批',reconciling:'正在核对运行状态'} as Record<string,string>)[run.status]??'运行进行中',active:true,retry:false};
}
export interface ComposerDraft {text:string;version:string}
export class SessionComposerDraft {
 readonly key:string;constructor(private storage:Pick<Storage,'getItem'|'setItem'|'removeItem'>,person:string,project:string,session:string){this.key=`workbench-session-draft:${person}:${project}:${session}`;}
 read():ComposerDraft|null{try{const raw=this.storage.getItem(this.key);if(!raw)return null;const draft=JSON.parse(raw);return draft&&typeof draft.text==='string'&&typeof draft.version==='string'?draft:null;}catch{return null;}}
 edit(text:string):ComposerDraft{const draft={text,version:crypto.randomUUID()};this.storage.setItem(this.key,JSON.stringify(draft));return draft;}
 acknowledge(version:string):ComposerDraft|null{const current=this.read();if(current?.version===version){this.clear();return null;}return current;}
 clear(){this.storage.removeItem(this.key);}
}

/** Local request progress is not an execution terminal acknowledgement. */
export function markCancellationRequest(run:SessionRunState,phase:'requested'|'unknown'):SessionRunState {
 if(!runPresentation(run).active)return run;
 return {...run,cancellation:{phase}};
}
