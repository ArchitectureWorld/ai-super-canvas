import {parseWorkbenchCookies} from './workbench-cookie-parser';
import {WorkbenchAuthError} from './workbench-auth-diagnostics';
import {validatedPairingCookies} from './workbench-pairing-cookies';
const deviceNames=new Set(['family_ai_web_device_ref','family_ai_web_device_credential']);
export function workbenchDeviceCookies(raw:string):string{
 const selected=raw.split(';').filter(part=>deviceNames.has(part.split('=',1)[0]!.trim())).join(';');
 try{const result=parseWorkbenchCookies(selected,false);if(![...deviceNames].every(name=>result.split(';').some(part=>part.trim().startsWith(name+'='))))throw Error();return result;}
 catch{throw new WorkbenchAuthError('FORBIDDEN',{source:'cookie_preflight',reason:'malformed_cookie'});}
}
/** Family is the sole authority; no cookie is forwarded until issuance/revocation is confirmed. */
export async function deviceSessionReply(response:Response,operation:'restore'|'logout',secure:boolean):Promise<Response>{
 let values:string[];
 if(operation==='restore')values=validatedPairingCookies(new Response(null,{status:204,headers:response.headers}),secure);
 else{
  let body:unknown;try{body=await response.json();}catch{throw Error('UNAVAILABLE');}
  if(!body||typeof body!=='object'||!('status'in body)||body.status!=='revoked')throw Error('UNAVAILABLE');
  values=['family_ai_web_device_ref','family_ai_web_device_credential','family_ai_web_entry_session_ref','family_ai_web_entry_token'].map(name=>`${name}=; Path=/; HttpOnly; SameSite=Strict; Priority=High; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${secure?'; Secure':''}`);
 }
 const headers=new Headers({'Cache-Control':'no-store'});for(const value of values)headers.append('Set-Cookie',value);return new Response(null,{status:204,headers});
}
