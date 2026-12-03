export type RuntimeLifecycleState='pending'|'dormant'|'restoring'|'active'|'reconciling';
export interface RuntimeLifecycleView {state:RuntimeLifecycleState; supported:boolean;phase?:string;operationId?:string|null}
export function lifecycleMutationBlocked(view?:RuntimeLifecycleView|null):boolean {return !!view&&view.state!=='active';}
export function lifecyclePresentation(view:RuntimeLifecycleView):{label:string;sleep:boolean;wake:boolean} {
 if(!view.supported)return {label:'当前运行服务不支持安全休眠与恢复',sleep:false,wake:false};
 switch(view.state){
 case 'active':return {label:'运行资源已就绪',sleep:true,wake:false};
 case 'dormant':return {label:'已休眠',sleep:false,wake:true};
 case 'restoring':return {label:'正在恢复，等待运行资源确认',sleep:false,wake:false};
 case 'reconciling':return {label:'运行资源状态待核实，尚未确认完成',sleep:false,wake:false};
 default:return {label:'正在休眠，等待运行资源确认',sleep:false,wake:false};
 }
}
export interface RuntimeLifecycleReceipt {commandKey:string;operationId:string;workflowId:string;scope:'project'|'session';operation:'sleep'|'wake';phase:RuntimeLifecycleState;sessions:Array<{sessionId:string;state:RuntimeLifecycleState}>}
export function mergeLifecycleReceipt(previous:RuntimeLifecycleReceipt|null,next:RuntimeLifecycleReceipt):RuntimeLifecycleReceipt{
 if(previous&&(previous.workflowId!==next.workflowId||previous.operationId!==next.operationId||previous.scope!==next.scope||previous.operation!==next.operation))throw new Error('LIFECYCLE_SCOPE_MISMATCH');
 if(previous&&(previous.phase==='dormant'||previous.phase==='active'))return previous;
 return next;
}
export function currentLifecycleView(projection:RuntimeLifecycleView|undefined,receipt?:RuntimeLifecycleReceipt,sessionId?:string):RuntimeLifecycleView|undefined {void receipt;void sessionId;return projection;}
export function lifecycleNeedsRead(projection:RuntimeLifecycleView|undefined,receipt?:RuntimeLifecycleReceipt):boolean {if(!projection?.operationId)return false;if(receipt&&receipt.operationId!==projection.operationId)return false;return !receipt||!['active','dormant'].includes(receipt.phase)||!['active','dormant'].includes(projection.state);}
