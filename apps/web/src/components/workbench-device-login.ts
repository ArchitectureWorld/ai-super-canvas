/** Browser-only coordination. No credential value is exposed to JavaScript. */
export const deviceLoginLockName='family-workbench-device-session-v1';
export const deviceLogoutMarker='family-workbench-device-logged-out-v1';
export type DeviceLoginLock=<T>(work:()=>Promise<T>)=>Promise<T>;
interface Diagnostic{source?:string;reason?:string;familyStatus?:number;familyCode?:string;deviceCookieNames?:number;cookieIssues?:string[];cookieFields?:Array<{field:string;issues:string[]}>}
export function canRestoreDeviceSession(value:unknown):boolean{
 if(!value||typeof value!=='object')return false;const d=value as Diagnostic;
 if(d.source==='family_session')return d.familyStatus===401&&['ENTRY_SESSION_EXPIRED','ENTRY_SESSION_INVALID'].includes(d.familyCode??'');
 if(d.source!=='cookie_preflight'||d.deviceCookieNames!==2)return false;
 if(d.reason==='missing_session_cookie_names')return (d.cookieIssues??[]).every(issue=>issue==='missing_session_cookie_names');
 return d.reason==='malformed_cookie'&&!!d.cookieFields?.length&&d.cookieFields.every(field=>['session_ref','session_token'].includes(field.field)&&field.issues.every(issue=>issue==='empty_cookie_value'))&&(d.cookieIssues??[]).every(issue=>['empty_cookie_value','missing_session_cookie_names'].includes(issue));
}
export function browserDeviceLoginLock():DeviceLoginLock|undefined{
 if(typeof navigator==='undefined'||!navigator.locks)return;
 return work=>navigator.locks.request(deviceLoginLockName,work);
}
export async function readRememberedSession<T>({read,restore,lock,blocked}:{read:()=>Promise<T>;restore:()=>Promise<unknown>;lock?:DeviceLoginLock;blocked:()=>boolean}):Promise<T>{
 const check=()=>{if(blocked())throw Error('DEVICE_LOGIN_LOCKED');};check();
 try{const session=await read();check();return session;}catch(error){if(!canRestoreDeviceSession((error as {diagnostic?:unknown})?.diagnostic))throw error;}
 if(!lock)throw Error('DEVICE_RESTORE_UNAVAILABLE');
 return lock(async()=>{
  check();try{const session=await read();check();return session;}catch(error){if(!canRestoreDeviceSession((error as {diagnostic?:unknown})?.diagnostic))throw error;}
  check();await restore();check();const session=await read();check();return session;
 });
}
export async function logoutRememberedDevice({lock,block,revoke}:{lock?:DeviceLoginLock;block:()=>void;revoke:()=>Promise<unknown>}):Promise<void>{
 block();if(!lock)throw Error('DEVICE_RESTORE_UNAVAILABLE');await lock(async()=>{await revoke();});
}
