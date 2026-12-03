/** Data-only replay identity. Current server authorization is never cached here. */
export interface SyncIntentInput {epoch:number;personRef:string;workflowId:string;sessionId:string;mountIdentity:string;expectedTranscriptVersion:number;commandKey:string}
export interface SyncIntentData extends SyncIntentInput {
 readonly payload:{action:'sync';workflowId:string;sessionId:string;expectedTranscriptVersion:number;commandKey:string};
 remainingCalls:number;needsRecovery:boolean;recovering:boolean;
}
export interface SyncIntentTicket {intent:SyncIntentData;generation:number;hardGeneration:number}
export class SyncBudgetExhausted extends Error {}
export class ProcessSyncIntent {
 intent:SyncIntentData|null=null;
 private generation=0;
 private hardGeneration=0;
 begin(input:SyncIntentInput):SyncIntentTicket {
  const prior=this.intent;
  if(prior&&(prior.epoch!==input.epoch||prior.personRef!==input.personRef||prior.workflowId!==input.workflowId||prior.sessionId!==input.sessionId||prior.mountIdentity!==input.mountIdentity))this.destroy();
  this.generation++;
  this.intent={...input,payload:{action:'sync',workflowId:input.workflowId,sessionId:input.sessionId,expectedTranscriptVersion:input.expectedTranscriptVersion,commandKey:input.commandKey},remainingCalls:10,needsRecovery:false,recovering:false};
  return {intent:this.intent,generation:this.generation,hardGeneration:this.hardGeneration};
 }
 /** A denial stays relevant across newer display intents in the same hard scope. */
 hardCurrent(ticket:SyncIntentTicket):boolean {return ticket.hardGeneration===this.hardGeneration;}
 current(ticket:SyncIntentTicket):boolean {return this.hardCurrent(ticket)&&this.intent===ticket.intent&&this.generation===ticket.generation;}
 refresh():void {this.generation++;if(this.intent)this.intent.needsRecovery=true;}
 destroy():void {this.generation++;this.hardGeneration++;this.intent=null;}
 recover():SyncIntentTicket|null {
  const intent=this.intent;if(!intent||!intent.needsRecovery||intent.recovering)return null;
  intent.needsRecovery=false;intent.recovering=true;return {intent,generation:this.generation,hardGeneration:this.hardGeneration};
 }
 finish(ticket:SyncIntentTicket):boolean {
  if(this.intent!==ticket.intent)return false;
  ticket.intent.recovering=false;return ticket.intent.needsRecovery;
 }
 consume(ticket:SyncIntentTicket):void {
  if(!this.current(ticket)||ticket.intent.remainingCalls<=0)throw new SyncBudgetExhausted();
  ticket.intent.remainingCalls--;
 }
}
