const sessionNames=['family_ai_web_entry_session_ref','family_ai_web_entry_token']as const;
const deviceNames=['family_ai_web_device_ref','family_ai_web_device_credential']as const;
const names=[...sessionNames,...deviceNames];
const fields=['session_ref','session_token','device_ref','device_credential']as const;
export type WorkbenchCookieIssue='missing_session_cookie_names'|'duplicate_cookie_names'|'missing_cookie_separator'|'empty_cookie_value'|'cookie_length_exceeded'|'cookie_control_character'|'cookie_non_ascii'|'cookie_noncanonical_spacing'|'cookie_invalid_syntax'|'cookie_invalid_encoding'|'cookie_decoded_control_character'|'cookie_decoded_non_ascii'|'cookie_decoded_invalid_syntax';
export interface WorkbenchCookieNames{sessionCookieNames:number;deviceCookieNames:number;duplicateCookieNames:boolean}
export interface WorkbenchCookieFieldIssues{field:typeof fields[number];issues:WorkbenchCookieIssue[]}
function recognized(raw:string){return raw.split(';').map(segment=>{const at=segment.indexOf('=');return{segment,at,name:(at<0?segment:segment.slice(0,at)).trim()};}).filter(pair=>names.some(name=>name===pair.name));}
function counts(pairs:ReturnType<typeof recognized>):WorkbenchCookieNames{const unique=new Set(pairs.map(pair=>pair.name));return{sessionCookieNames:sessionNames.filter(name=>unique.has(name)).length,deviceCookieNames:deviceNames.filter(name=>unique.has(name)).length,duplicateCookieNames:unique.size!==pairs.length};}
/** Read recognized names only, including bare names. Never return values or raw headers. */
export function inspectWorkbenchCookieNames(raw:string):WorkbenchCookieNames{return counts(recognized(raw));}
export class WorkbenchCookieError extends Error{constructor(readonly issues:WorkbenchCookieIssue[],readonly cookieFields:WorkbenchCookieFieldIssues[]){super('FORBIDDEN');this.name='WorkbenchCookieError';}}
/** Canonical Family-issued credentials: retain encoded bytes and only trim pair-boundary layout whitespace. */
export function parseWorkbenchCookies(raw:string,requireSession=true):string{
 const pairs=recognized(raw),issues=new Set<WorkbenchCookieIssue>(),perField=new Map<typeof fields[number],Set<WorkbenchCookieIssue>>(),seen=new Set<string>(),normalized:string[]=[];
 for(const pair of pairs){const field=fields[names.findIndex(name=>name===pair.name)]!;const fieldIssues=perField.get(field)??new Set<WorkbenchCookieIssue>();perField.set(field,fieldIssues);const add=(issue:WorkbenchCookieIssue)=>{issues.add(issue);fieldIssues.add(issue);};
  if(seen.has(pair.name))add('duplicate_cookie_names');seen.add(pair.name);
  const text=pair.segment.replace(/^[ \t]+|[ \t]+$/g,''),at=text.indexOf('=');
  if(/[\x00-\x1f\x7f]/.test(text))add('cookie_control_character');if(/[^\x00-\x7f]/.test(text))add('cookie_non_ascii');
  if(at<0){add('missing_cookie_separator');continue;}
  const name=text.slice(0,at),value=text.slice(at+1);if(name!==pair.name||/^[ \t]/.test(value))add('cookie_noncanonical_spacing');
  if(!value)add('empty_cookie_value');if(text.length>12000)add('cookie_length_exceeded');
  if(value&&!/^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]+$/.test(value))add('cookie_invalid_syntax');
  if(text.length<=12000){try{const decoded=decodeURIComponent(value);if(/[\x00-\x1f\x7f]/.test(decoded))add('cookie_decoded_control_character');if(/[^\x00-\x7f]/.test(decoded))add('cookie_decoded_non_ascii');if(decoded&&!/^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]+$/.test(decoded))add('cookie_decoded_invalid_syntax');}catch{add('cookie_invalid_encoding');}}
  normalized.push(name+'='+value);
 }
 if(requireSession&&sessionNames.some(name=>!seen.has(name)))issues.add('missing_session_cookie_names');
 if(issues.size)throw new WorkbenchCookieError([...issues],[...perField].filter(([,set])=>set.size).map(([field,set])=>({field,issues:[...set]})));
 return normalized.join('; ');
}
