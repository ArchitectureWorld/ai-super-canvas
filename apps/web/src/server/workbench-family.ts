import {workbenchDeviceCookies} from './workbench-device-session';
import {parseWorkbenchCookies,WorkbenchCookieError,type WorkbenchCookieIssue} from './workbench-cookie-parser';
import {inspectWorkbenchCookieNames,WorkbenchAuthError,safeFamilyAuthCode} from './workbench-auth-diagnostics';
import {parseFamilyIssuedHeaders,type TrustedFamilyActorContext} from '@ai-super-canvas/core';
import {createHash} from 'node:crypto';
import {isIP} from 'node:net';
import {attachmentRefSchema,canonicalIntegrationJson,projectTransferPrepareRequestSchema,projectTransferFinalizeRequestSchema,projectTransferReadRequestSchema,projectTransferSnapshotSchema,projectTransferMemberDirectorySchema,type ProjectTransferPrepareRequest,type ProjectTransferFinalizeRequest,type ProjectTransferReadRequest} from '@ai-super-canvas/core';
import {familyServiceOrigin} from './family-authorization';
import {processServiceOrigin} from './process-family-client';
export interface WorkbenchSession {authority?:TrustedFamilyActorContext;familyRef:string;personRef:string;contextRef:string;displayName:string;expiresAt:string}
export const workbenchCookies=parseWorkbenchCookies;
export function workbenchPublicOrigin(request:Request,configuredOrigin:string):string {
 const canonical=processServiceOrigin(configuredOrigin).origin;
 const lanValue=process.env.CANVAS_LAN_PUBLIC_ORIGIN;
 if(lanValue===undefined)return canonical;
 let lan:URL;
 try{
  lan=new URL(lanValue);
  if(lan.protocol!=='https:'||lan.origin!==lanValue||isIP(lan.hostname)!==4||! /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(lan.hostname))throw new Error();
 }catch{throw new Error('FORBIDDEN');}
 return request.headers.get('host')===lan.host?lan.origin:canonical;
}
export function assertWorkbenchWriteOrigin(request:Request,configuredOrigin:string,internalRequestOrigin=process.env.CANVAS_INTERNAL_REQUEST_ORIGIN):void {
 const origin=workbenchPublicOrigin(request,configuredOrigin);
 let adapterOrigin:string|undefined;
 if(internalRequestOrigin!==undefined){
  try{
   const adapter=new URL(internalRequestOrigin);
   if(!['http:','https:'].includes(adapter.protocol)||!['localhost','127.0.0.1','[::1]'].includes(adapter.hostname)||adapter.origin!==internalRequestOrigin)throw new Error();
   adapterOrigin=adapter.origin;
  }catch{throw new Error('FORBIDDEN');}
 }
 const incoming=new URL(request.url);const configured=new URL(origin);
 // Next's Node request adapter uses localhost internally; the public Host and Origin must still match exactly.
 const nextInternal=incoming.hostname==='localhost' && incoming.port===configured.port && incoming.protocol===configured.protocol && request.headers.get('host')===configured.host;
 // This address is pinned by server configuration, never inferred from caller forwarded headers.
 const configuredAdapter=adapterOrigin!==undefined&&incoming.origin===adapterOrigin&&request.headers.get('host')===configured.host;
 const proxyValue=process.env.CANVAS_PUBLIC_PROXY_REWRITTEN_ORIGIN;
 let proxyOrigin:string|undefined;
 if(proxyValue){
  try{
   const proxy=new URL(proxyValue);
   if(proxy.protocol!=='https:'||proxy.hostname!=='127.0.0.1'||!proxy.port||proxy.origin!==proxyValue)throw new Error();
   proxyOrigin=proxy.origin;
  }catch{throw new Error('FORBIDDEN');}
 }
 // Browser CSRF compatibility only: never an identity grant, never derived from forwarded headers.
 // The separately configured LAN entry continues to require its original exact Origin.
 const proxyBrowser=proxyOrigin!==undefined&&origin===processServiceOrigin(configuredOrigin).origin&&configured.protocol==='https:'&&request.headers.get('host')===configured.host&&request.headers.get('origin')===proxyOrigin&&request.headers.get('sec-fetch-site')==='same-origin'&&['cors','same-origin'].includes(request.headers.get('sec-fetch-mode')??'')&&request.headers.get('sec-fetch-dest')==='empty';
 if((request.headers.get('origin')!==origin&&!proxyBrowser) || (incoming.origin!==origin && !nextInternal && !configuredAdapter) || (request.headers.has('host')&&request.headers.get('host')!==configured.host))throw new Error('FORBIDDEN');
}
function permittedPath(method:string,path:string){
 if(method==='GET' && /^\/api\/v1\/personal-chats(?:\/chat:[a-z0-9._:-]+)?\?(?:agentRef=agent%3A[a-z0-9._%-]+&)?scope=personal(?:&limit=30(?:&beforeChatRef=chat%3A[a-z0-9._%-]+)?)?$/.test(path))return true;
 if(method==='POST' && (path==='/api/v1/personal-chats'||/^\/api\/v1\/personal-chats\/chat:[a-z0-9._:-]+\/work-conversions$/.test(path)))return true;
 if(method==='GET')return /^\/api\/v1\/(?:web-entry\/context|chat\?timezone=[A-Za-z0-9_%./+-]+(?:&agentRef=agent%3A[a-z0-9._%-]+)?|work-conversations|threads\/thread:[a-z0-9._:-]+\/messages|work-conversations\/work:[a-z0-9._:-]+\/execution-links)$/.test(path);
 if(method==='POST')return /^\/api\/v1\/(?:web-entry\/pairing\/claim|work-conversations|chat\/work-conversions|threads\/thread:[a-z0-9._:-]+\/messages|work-conversations\/work:[a-z0-9._:-]+\/execution-links)$/.test(path);
 return false;
}
export function createWorkbenchFamilyClient(options:{gatewayOrigin:string;privateFederationOrigin?:string;credential:()=>Promise<string>;fetch?:typeof fetch}) {
 const origin=familyServiceOrigin(options.gatewayOrigin,options.privateFederationOrigin);
 const network=options.fetch??fetch;
 async function call(path:string,init:RequestInit,timeout=30000,authSource:'family_session'|'family_pairing'|undefined=undefined){
  let response:Response;
  try {response=await network(new URL(path,origin),{...init,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(timeout)});}catch(error){if(authSource)throw new WorkbenchAuthError('UNAVAILABLE',{source:'family_transport',reason:error instanceof Error&&['TimeoutError','AbortError'].includes(error.name)?'timeout':'network'});throw new Error('UNAVAILABLE');}
  if(!response.ok){const code=response.status===401||response.status===403||response.status===404?'FORBIDDEN':response.status===409?'CONFLICT':response.status===400?'INVALID_REQUEST':'UNAVAILABLE';if(authSource)throw new WorkbenchAuthError(code,{source:authSource,reason:'upstream_rejected',familyStatus:response.status,familyCode:await safeFamilyAuthCode(response)});throw new Error(code);}
  return response;
 }
 function checkedCookies(raw:string,requireSession=true){
   try{return workbenchCookies(raw,requireSession);}catch(error){const names=inspectWorkbenchCookieNames(raw),issues:WorkbenchCookieIssue[]=error instanceof WorkbenchCookieError?error.issues:['cookie_invalid_syntax' as const];throw new WorkbenchAuthError('FORBIDDEN',{source:'cookie_preflight',reason:names.duplicateCookieNames?'duplicate_cookie_names':issues.includes('missing_session_cookie_names')?'missing_session_cookie_names':'malformed_cookie',cookieIssues:issues,...(error instanceof WorkbenchCookieError?{cookieFields:error.cookieFields}:{})});}
 }
 async function service(raw:string,path:string,body?:unknown){
  const cookie=workbenchCookies(raw),credential=await options.credential();
  if(!/^[\x21-\x7e]{16,4096}$/.test(credential))throw new Error('UNAVAILABLE');
  return call('/api/v1/federation/project-transfers/'+path,{method:body===undefined?'GET':'POST',headers:{cookie,authorization:'Bearer '+credential,...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
 }
 function parseCommand<T>(schema:{safeParse:(raw:unknown)=>{success:boolean;data?:T}},raw:unknown):T{const result=schema.safeParse(raw);if(!result.success)throw new Error('INVALID_REQUEST');return result.data!;}
 async function snapshot(response:Response,workflowId:string){
  const value=projectTransferSnapshotSchema.safeParse(await response.json());if(!value.success||value.data.workflowId!==workflowId)throw new Error('UNAVAILABLE');
  const {transferRef,messages,assets,snapshotHash}=value.data;
  if(snapshotHash!=='sha256:'+createHash('sha256').update(canonicalIntegrationJson({transferRef,workflowId,messages,assets})).digest('hex'))throw new Error('UNAVAILABLE');
  return value.data;
 }
 return {
  async deviceSession(raw:string,operation:'restore'|'logout'):Promise<Response>{
   const cookie=workbenchDeviceCookies(raw);
   return call(operation==='restore'?'/api/v1/web-entry/session/renew':'/api/v1/web-entry/device',{method:operation==='restore'?'POST':'DELETE',headers:{cookie,origin:origin.origin,'X-Family-AI-Web-Request':'1'}},5000,'family_session');
  },
  async transferMembers(raw:string){const response=await service(raw,'members');const parsed=projectTransferMemberDirectorySchema.safeParse(await response.json());if(!parsed.success)throw new Error('UNAVAILABLE');return parsed.data;},
  async prepareTransfer(raw:string,input:ProjectTransferPrepareRequest){const command=parseCommand(projectTransferPrepareRequestSchema,input);const value=await snapshot(await service(raw,'prepare',command),command.workflowId);if(canonicalIntegrationJson(value.messages.map(m=>m.messageRef))!==canonicalIntegrationJson(command.messageRefs))throw new Error('UNAVAILABLE');return value;},
  async finalizeTransfer(raw:string,input:ProjectTransferFinalizeRequest){const command=parseCommand(projectTransferFinalizeRequestSchema,input);const value=await snapshot(await service(raw,'finalize',command),command.workflowId);if(value.transferRef!==command.transferRef||value.state!=='ready')throw new Error('UNAVAILABLE');return value;},
  async readTransfer(raw:string,input:ProjectTransferReadRequest){const command=parseCommand(projectTransferReadRequestSchema,input);const value=await snapshot(await service(raw,'read',command),command.workflowId);if(value.transferRef!==command.transferRef||value.state!=='ready')throw new Error('UNAVAILABLE');return value;},
  async downloadTransfer(raw:string,input:ProjectTransferReadRequest & {attachmentRef:string}){const {attachmentRef,...read}=input;const command=parseCommand(projectTransferReadRequestSchema,read);if(!attachmentRefSchema.safeParse(attachmentRef).success)throw new Error('INVALID_REQUEST');return service(raw,'download',{...command,attachmentRef});},
  async session(raw:string):Promise<WorkbenchSession>{
   const cookie=checkedCookies(raw);
   const credential=await options.credential();
   if(!/^[\x21-\x7e]{16,4096}$/.test(credential))throw new WorkbenchAuthError('UNAVAILABLE',{source:'family_session',reason:'invalid_service_credential'});
   const response=await call('/api/v1/federation/session',{headers:{cookie,authorization:'Bearer '+credential}},5000,'family_session');
   try{
   const h=response.headers;const contextRef=h.get('x-family-ai-context-ref')??'';const familyRef=h.get('x-family-ai-family-ref')??'';const personRef=h.get('x-family-ai-person-ref')??'';const expiresAt=h.get('x-family-ai-context-expires-at')??'';
   if(h.get('x-family-ai-service-ref')!=='service:canvas'||!/^actor-context:[a-zA-Z0-9:_-]{1,220}$/.test(contextRef)||!/^family:[a-z0-9._:-]+$/.test(familyRef)||!/^person:[a-z0-9._:-]+$/.test(personRef)||!(Date.parse(expiresAt)>Date.now()))throw new Error('FORBIDDEN');
   const encoded=h.get('x-family-ai-person-display-name-b64')??'';
   if(encoded.length>430||!/^[A-Za-z0-9_-]+$/.test(encoded))throw new Error('UNAVAILABLE');
   const nameBytes=Buffer.from(encoded,'base64url');if(nameBytes.length>320||nameBytes.toString('base64url')!==encoded)throw new Error('UNAVAILABLE');let displayName:string;try{displayName=new TextDecoder('utf-8',{fatal:true}).decode(nameBytes);}catch{throw new Error('UNAVAILABLE');}
   const authority=h.has('x-family-ai-assignment-version')?parseFamilyIssuedHeaders(h):undefined;
   return {familyRef,personRef,contextRef,displayName,expiresAt,...(authority?{authority}:{})};
   }catch(error){throw new WorkbenchAuthError(error instanceof Error&&error.message==='FORBIDDEN'?'FORBIDDEN':'UNAVAILABLE',{source:'family_session',reason:'invalid_family_response',familyStatus:response.status});}
  },
  async attachment(raw:string,method:'GET'|'POST'|'PUT'|'DELETE',path:string,body?:Uint8Array|unknown,chunkSha256?:string):Promise<Response>{
   if(!(/^\/api\/v1\/attachments\/attachment:[a-z0-9][a-z0-9._:-]{1,380}$/.test(path)&&method==='GET')&&!(/^\/api\/v1\/attachments\/uploads(?:\/attachment:[a-z0-9][a-z0-9._:-]{1,380}(?:\/complete|\/chunks\/(?:[0-9]|1[0-9]|2[0-4]))?)?$/.test(path)&&method!=='GET'))throw new Error('INVALID_REQUEST');
   const reference=path.match(/attachment:[^/]+/);if(reference&&!attachmentRefSchema.safeParse(reference[0]).success)throw new Error('INVALID_REQUEST');
   const binary=method==='PUT';if(binary&&!/^[a-f0-9]{64}$/.test(chunkSha256??''))throw new Error('INVALID_REQUEST');
   return call(path,{method,headers:{cookie:workbenchCookies(raw),...(method!=='GET'?{origin:origin.origin,'X-Family-AI-Web-Request':'1'}:{}),...(method==='POST'?{'Content-Type':'application/json'}:{}),...(binary?{'Content-Type':'application/octet-stream','Content-Length':String((body as Uint8Array).byteLength),'X-Family-AI-Chunk-Sha256':chunkSha256!}:{})},...(body!==undefined?{body:binary?Buffer.from(body as Uint8Array):JSON.stringify(body)}:{})});
  },
  async entry(raw:string,method:'GET'|'POST',path:string,body?:unknown):Promise<Response>{
   if(!permittedPath(method,path))throw new Error('INVALID_REQUEST');
   // A fresh one-use code authorizes a new installation, independently of old browser credentials.
   const cookie=path==='/api/v1/web-entry/pairing/claim'?'':checkedCookies(raw);
   return call(path,{method,headers:{...(cookie?{cookie}:{}),...(method==='POST'?{'Content-Type':'application/json',origin:origin.origin,'X-Family-AI-Web-Request':'1'}: {})},...(body!==undefined?{body:JSON.stringify(body)}:{})},30000,path==='/api/v1/web-entry/pairing/claim'?'family_pairing':undefined);
  },
 };
}
