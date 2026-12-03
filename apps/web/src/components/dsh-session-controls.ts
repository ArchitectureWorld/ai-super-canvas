/** UI hints only: the server remains authoritative for every operation. */
export function sessionRuntimeControls(sessionIds:readonly string[],rows:readonly {sessionId:string;agentRef:string;runtime?:string;capabilities?:readonly string[]}[]|undefined){
 const byId=new Map<string,NonNullable<typeof rows>[number]>();
 const ambiguous=new Set<string>();
 for(const row of rows??[]){
  if(byId.has(row.sessionId)||ambiguous.has(row.sessionId)){byId.delete(row.sessionId);ambiguous.add(row.sessionId);continue;}
  byId.set(row.sessionId,row);
 }
 return {
  cancelDisabledSessionIds:sessionIds.filter(id=>{const row=byId.get(id);return !row||(row.runtime!=='hermes-local'&&(row.runtime!=='dsh-local'||!Array.isArray(row.capabilities)||!row.capabilities.includes('cancel')));}),
  dshSessionIds:sessionIds.filter(id=>byId.get(id)?.runtime==='dsh-local'),
 };
}
