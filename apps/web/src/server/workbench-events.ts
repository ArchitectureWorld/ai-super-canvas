import {randomUUID} from 'node:crypto';
import {CanvasEventSourceSetChangedError} from '@ai-super-canvas/db';
import type {WorkbenchEventTermination,WorkbenchEventTerminationReason,WorkbenchEventPhase} from './workbench-event-diagnostics';
import {assertWorkbenchWriteOrigin,workbenchPublicOrigin,type WorkbenchSession} from './workbench-family';
import {workbenchError} from './workbench-handlers';
export interface WorkbenchEventSnapshot {sources:Array<{id:string;write:boolean}>;sequence:number;reset:boolean;events:Array<{id:string;sequence:number}>}
export interface WorkbenchEventBackend {open(cursor:string|null):Promise<WorkbenchEventSnapshot>;poll(sequence:number):Promise<WorkbenchEventSnapshot>;proof(eventId:string):Promise<{sources:WorkbenchEventSnapshot['sources'];visible:boolean}>}
interface Options {diagnostic?:(record:WorkbenchEventTermination)=>void|Promise<void>;publicOrigin:string;session:(cookie:string)=>Promise<WorkbenchSession>;backend:(revalidate:()=>Promise<WorkbenchSession>,workflowId:string)=>WorkbenchEventBackend}
class LeaseExpiredError extends Error {constructor(){super('FORBIDDEN');}}
class OpenTimeoutError extends Error {constructor(){super('UNAVAILABLE');}}
function failureReason(error:unknown):WorkbenchEventTerminationReason {return error instanceof LeaseExpiredError?'lease_expired':error instanceof OpenTimeoutError?'open_timeout':error instanceof CanvasEventSourceSetChangedError?'source_set_changed':error instanceof Error&&error.message==='FORBIDDEN'?'authorization_denied':'internal_error';}
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
function lost(before:WorkbenchEventSnapshot['sources'],after:WorkbenchEventSnapshot['sources']){const next=new Map(after.map(source=>[source.id,source.write]));return before.some(source=>!next.has(source.id)||(source.write&&!next.get(source.id)));}
/** Same-origin, metadata-only SSE. Every business frame gets a fresh proof; inactive streams also reauthorize. */
export function makeWorkbenchEventsHandler(options:Options){return async(request:Request):Promise<Response>=>{
 let requestId:string|undefined;let startedAt=0;let reported=false;let phase:WorkbenchEventPhase='open';
 const diagnose=(reason:WorkbenchEventTerminationReason)=>{if(reported||!requestId)return;reported=true;const endedAt=Date.now();try{const result=options.diagnostic?.({requestId,startedAt,endedAt,durationMs:Math.max(0,endedAt-startedAt),phase,reason});if(result)void result.catch(()=>{});}catch{/* Diagnostics cannot alter authority or transport behavior. */}};
 try{
 const headers=new Headers(request.headers);if(!headers.has('origin')&&headers.get('sec-fetch-site')==='same-origin')headers.set('origin',workbenchPublicOrigin(request,options.publicOrigin));assertWorkbenchWriteOrigin(new Request(request,{headers}),options.publicOrigin);
 const url=new URL(request.url);const workflowId=url.searchParams.get('workflowId');const cursor=request.headers.get('last-event-id');if(request.method!=='GET'||!workflowId||!uuid.test(workflowId)||url.searchParams.getAll('workflowId').length!==1||[...url.searchParams.keys()].some(key=>key!=='workflowId')||(cursor&&!uuid.test(cursor)))throw new Error('INVALID_REQUEST');
 requestId=randomUUID();startedAt=Date.now();
 const cookie=request.headers.get('cookie')??'';const initial=await options.session(cookie);if(!(Date.parse(initial.expiresAt)>Date.now()))throw new LeaseExpiredError();
 let leaseExpiresAt=Date.parse(initial.expiresAt);
 const revalidate=async()=>{const next=await options.session(cookie);if(next.familyRef!==initial.familyRef||next.personRef!==initial.personRef)throw new Error('FORBIDDEN');if(!(Date.parse(next.expiresAt)>Date.now()))throw new LeaseExpiredError();leaseExpiresAt=Date.parse(next.expiresAt);return next;};
 const backend=options.backend(revalidate,workflowId);let openTimer:ReturnType<typeof setTimeout>|undefined;let initialScope:WorkbenchEventSnapshot;try{initialScope=await Promise.race([backend.open(cursor),new Promise<never>((_,reject)=>{openTimer=setTimeout(()=>reject(new OpenTimeoutError()),25000);})]);}finally{clearTimeout(openTimer);}if(leaseExpiresAt<=Date.now())throw new LeaseExpiredError();phase='wait';
 let controller:ReadableStreamDefaultController<Uint8Array>;let closed=false;let sequence=initialScope.sequence;let sources=initialScope.sources;let pollTimer:ReturnType<typeof setTimeout>|undefined;let watchdog:ReturnType<typeof setTimeout>|undefined;let expiry:ReturnType<typeof setTimeout>|undefined;
 const encoder=new TextEncoder();
 const enqueue=(event:string,id?:string)=>{if(!closed)controller.enqueue(encoder.encode(`${id?`id: ${id}\n`:''}event: ${event}\ndata: {}\n\n`));};
 const cleanup=()=>{closed=true;clearTimeout(pollTimer);clearTimeout(watchdog);clearTimeout(expiry);request.signal.removeEventListener('abort',abort);};
 const terminate=(reason:WorkbenchEventTerminationReason)=>{if(closed)return;diagnose(reason);enqueue('authority-invalidated');cleanup();controller.close();};
 const abort=()=>{if(closed)return;diagnose('client_abort');cleanup();controller.close();};
 const healthy=()=>{clearTimeout(watchdog);watchdog=setTimeout(()=>terminate('watchdog'),25000);clearTimeout(expiry);expiry=setTimeout(()=>terminate('lease_expired'),Math.min(2147483647,Math.max(0,leaseExpiresAt-Date.now())));};
 const tick=async()=>{try{
  phase='poll';const snapshot=await backend.poll(sequence);if(closed)return;if(lost(sources,snapshot.sources)){terminate('source_rights_lost');return;}const expanded=JSON.stringify(sources)!==JSON.stringify(snapshot.sources);sources=snapshot.sources;healthy();
  for(const event of snapshot.events){if(event.sequence<=sequence)continue;phase='proof';const proof=await backend.proof(event.id);if(closed)return;if(lost(sources,proof.sources)){terminate('source_rights_lost');return;}sources=proof.sources;healthy();if(proof.visible){if((controller.desiredSize??0)<=-16){terminate('backpressure');return;}enqueue('workflow-changed',event.id);}sequence=Math.max(sequence,event.sequence);}
  sequence=Math.max(sequence,snapshot.sequence);if(expanded)enqueue('refresh');if(!closed){phase='wait';pollTimer=setTimeout(()=>void tick(),5000);}
 }catch(error){terminate(failureReason(error));}};
 const stream=new ReadableStream<Uint8Array>({start(value){controller=value;if(request.signal.aborted){abort();return;}request.signal.addEventListener('abort',abort,{once:true});enqueue('ready');enqueue('refresh');healthy();pollTimer=setTimeout(()=>void tick(),5000);},cancel(){if(!closed)diagnose('client_cancel');cleanup();}});
 return new Response(stream,{headers:{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store','X-Accel-Buffering':'no','X-Workbench-Person-Ref':initial.personRef}});
 }catch(error){diagnose(failureReason(error));return workbenchError(error);}};}
