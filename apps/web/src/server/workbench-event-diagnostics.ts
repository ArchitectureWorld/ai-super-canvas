/** Process-private diagnostics. No route, browser payload, identity or upstream error text. */
export type WorkbenchEventTerminationReason = 'authorization_denied' | 'source_set_changed' | 'source_rights_lost' | 'lease_expired' | 'watchdog' | 'internal_error' | 'backpressure' | 'open_timeout' | 'client_abort' | 'client_cancel';
export type WorkbenchEventPhase = 'open' | 'poll' | 'proof' | 'wait';
export interface WorkbenchEventTermination extends Record<string,unknown> {
 requestId:string;startedAt:number;endedAt:number;durationMs:number;phase:WorkbenchEventPhase;reason:WorkbenchEventTerminationReason;
}
const reasons=new Set<unknown>(['authorization_denied','source_set_changed','source_rights_lost','lease_expired','watchdog','internal_error','backpressure','open_timeout','client_abort','client_cancel']);
const phases=new Set<unknown>(['open','poll','proof','wait']);
const capacity=64,retentionMs=600000;
/** One timer for the whole bounded store; expired records are removed even without reads. */
export function createWorkbenchEventDiagnostics(){
 const entries:Array<{record:WorkbenchEventTermination;expiresAt:number}>=[];
 let timer:ReturnType<typeof setTimeout>|undefined;
 const purge=()=>{const now=Date.now();while(entries[0]&&entries[0].expiresAt<=now)entries.shift();};
 const schedule=()=>{clearTimeout(timer);timer=undefined;if(entries[0]){timer=setTimeout(()=>{purge();schedule();},Math.max(0,entries[0].expiresAt-Date.now()));timer.unref?.();}};
 const record=(input:Record<string,unknown>)=>{
  if(typeof input.requestId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(input.requestId)||!reasons.has(input.reason)||!phases.has(input.phase)||![input.startedAt,input.endedAt,input.durationMs].every(value=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0))return;
  purge();entries.push({record:{requestId:input.requestId,startedAt:input.startedAt as number,endedAt:input.endedAt as number,durationMs:input.durationMs as number,phase:input.phase as WorkbenchEventPhase,reason:input.reason as WorkbenchEventTerminationReason},expiresAt:Date.now()+retentionMs});
  if(entries.length>capacity)entries.shift();schedule();
 };
 return {record,read:()=>{purge();schedule();return entries.map(entry=>({...entry.record}));}};
}
// Same-process debugger/operator access only. Restart discards this bounded memory.
export const workbenchEventDiagnostics=createWorkbenchEventDiagnostics();
