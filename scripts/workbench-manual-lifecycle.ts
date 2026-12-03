import {join} from 'node:path';
import type {ChildProcess} from 'node:child_process';
/** Wait for actual exit, including after escalation; never equate kill() with exit. */
export async function stopOwnedChild(child:ChildProcess|undefined,graceMs=5000){
 if(!child||child.exitCode!==null||child.signalCode!==null)return;
 await new Promise<void>((resolve,reject)=>{
  let force:ReturnType<typeof setTimeout>|undefined;
  const finish=()=>{clearTimeout(grace);clearTimeout(force);child.off('close',finish);resolve();};
  const grace=setTimeout(()=>{child.kill('SIGKILL');force=setTimeout(()=>{child.off('close',finish);reject(new Error('Owned child did not exit'));},graceMs);},graceMs);
  child.once('close',finish);child.kill('SIGTERM');
 });
}
export function fixtureEnvironment(input:Record<string,string|undefined>):Record<string,string>{const allowed=new Set(['PATH','HOME','USER','LOGNAME','LANG','LC_ALL','TMPDIR','PYTHONDONTWRITEBYTECODE','PYTHONPATH','PROVENANCE_FIXTURE_MODE','PROVENANCE_PYTHON','PROVENANCE_NODE24']);return Object.fromEntries(Object.entries(input).filter((entry):entry is [string,string]=>allowed.has(entry[0])&&entry[1]!==undefined));}
/** Cancellation terminates the owned stage resource; await both the stage and
 * its cancellation before allowing outer cleanup. No detached race winner. */
export async function runSetupStage<T>(signal:AbortSignal,operation:()=>Promise<T>,cancel:()=>Promise<unknown>):Promise<T>{
 signal.throwIfAborted();let cancellation:Promise<void>|undefined;let cancelFailure:unknown;
 const abort=()=>{cancellation=Promise.resolve().then(cancel).then(()=>{},error=>{cancelFailure=error;});};
 signal.addEventListener('abort',abort,{once:true});
 let outcome:{value:T}|{error:unknown};
 try{outcome={value:await operation()};}
 catch(error){outcome={error};}
 finally{signal.removeEventListener('abort',abort);await cancellation;}
 if(cancelFailure!==undefined)throw cancelFailure;signal.throwIfAborted();if('error' in outcome)throw outcome.error;return outcome.value;
}
/** Local acquisition may resolve after an abort. Dispose it before returning
 * control, so a caller cannot start a listener on a late acquired app. */
export async function acquireSetupResource<T>(signal:AbortSignal,acquire:()=>Promise<T>,dispose:(resource:T)=>Promise<unknown>):Promise<T>{
 signal.throwIfAborted();const resource=await acquire();if(signal.aborted){await dispose(resource);signal.throwIfAborted();}return resource;
}
export function initializingRecord(ownerPid:number,runId:string,outputDirectory:string){return {event:'initializing' as const,ownerPid,runId,outputDirectory,ownedRuntime:join(outputDirectory,'owned-runtime.json')};}
