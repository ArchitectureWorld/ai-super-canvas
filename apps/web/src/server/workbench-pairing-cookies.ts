import {parseWorkbenchCookies} from './workbench-cookie-parser';
const names=new Set(['family_ai_web_entry_session_ref','family_ai_web_entry_token','family_ai_web_device_ref','family_ai_web_device_credential']);
/** Validate the entire issuance before forwarding any browser credential. */
export function validatedPairingCookies(response:Response,secureRequired:boolean):string[]{
 try{
  const values=response.headers.getSetCookie();
  if(response.status!==204||values.length!==4)throw Error();
  const seen=new Set<string>(),pairs:string[]=[];
  for(const value of values){
   const [pair,...parts]=value.split(';').map(part=>part.trim());
   const at=pair!.indexOf('='),name=pair!.slice(0,at);
   if(at<1||!names.has(name)||seen.has(name))throw Error();
   seen.add(name);pairs.push(pair!);
   const attrs=new Map<string,string>();
   for(const part of parts){const i=part.indexOf('='),key=(i<0?part:part.slice(0,i)).toLowerCase(),v=i<0?'':part.slice(i+1);if(attrs.has(key)||!['path','httponly','samesite','priority','max-age','secure'].includes(key))throw Error();attrs.set(key,v);}
   if(attrs.get('path')!=='/'||!attrs.has('httponly')||attrs.get('httponly')!==''||attrs.get('samesite')?.toLowerCase()!=='strict'||attrs.get('priority')?.toLowerCase()!=='high'||(secureRequired&&!attrs.has('secure'))||(attrs.has('secure')&&attrs.get('secure')!==''))throw Error();
   const device=name.startsWith('family_ai_web_device_');
   if(device?attrs.get('max-age')!=='31536000':attrs.has('max-age'))throw Error();
  }
  parseWorkbenchCookies(pairs.join('; '));
  return values;
 }catch{throw new Error('UNAVAILABLE');}
}
