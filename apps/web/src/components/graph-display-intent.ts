export interface GraphDisplayScope {epoch:number;personRef:string;workflowId:string;graphNamespace?:'me_brain'|'me_who'}
export class SupersededGraphRefresh extends Error {constructor(){super('SUPERSEDED_GRAPH_REFRESH');}}
function sameScope(a:GraphDisplayScope|null,b:GraphDisplayScope){return !!a&&a.epoch===b.epoch&&a.personRef===b.personRef&&a.workflowId===b.workflowId&&(a.graphNamespace??'me_brain')===(b.graphNamespace??'me_brain');}
export class GraphDisplayIntent<T> {
 private intent:GraphDisplayScope|null=null;
 private version=0;
 projectRefreshStarted(){this.version++;}
 invalidate(){this.intent=null;this.version++;}
 wants(scope:GraphDisplayScope){return sameScope(this.intent,scope);}
 async request(scope:GraphDisplayScope,load:()=>Promise<T>,current:()=>boolean,publish:(value:T)=>void){if(!current())throw new Error('STALE_VIEW');this.intent={...scope};return this.read(scope,load,current,publish);}
 async afterProject(scope:GraphDisplayScope,load:()=>Promise<T>,current:()=>boolean,publish:(value:T)=>void):Promise<T|undefined>{if(!this.wants(scope))return undefined;return this.read(scope,load,current,publish);}
 private async read(scope:GraphDisplayScope,load:()=>Promise<T>,current:()=>boolean,publish:(value:T)=>void){const token=++this.version;try{const result=await load();if(!current())throw new Error('STALE_VIEW');if(token!==this.version)throw new SupersededGraphRefresh();publish(result);return result;}catch(error){const forbidden=error instanceof Error&&error.message==='FORBIDDEN';if(current()&&sameScope(this.intent,scope)&&(token===this.version||forbidden))this.invalidate();throw error;}}
}
export async function retainAuthorizedProject<T>(project:T,refreshGraph:()=>Promise<unknown>,current:()=>boolean,report:(error:Error)=>void):Promise<T>{try{await refreshGraph();}catch(error){if(!current())throw new Error('STALE_VIEW');if(!(error instanceof Error)||error.message!=='UNAVAILABLE')throw error;report(error);}if(!current())throw new Error('STALE_VIEW');return project;}
export async function graphNetworkRequest<T>(action:string,network:()=>Promise<T>):Promise<T>{try{return await network();}catch(error){const fetchFailure=error instanceof TypeError&&['Failed to fetch','fetch failed','NetworkError when attempting to fetch resource.','Load failed'].includes(error.message);const aborted=error instanceof DOMException&&['AbortError','TimeoutError'].includes(error.name);if(action==='graph'&&(fetchFailure||aborted))throw new Error('UNAVAILABLE',{cause:error});throw error;}}
/** A short personal proof never extends simply because the view stays mounted. */
export class WhoAuthorityLifetime {
 private generation=0;
 private timer:ReturnType<typeof setTimeout>|undefined;
 invalidate(){this.generation++;if(this.timer!==undefined)clearTimeout(this.timer);this.timer=undefined;}
 arm(expiresAt:string,current:()=>boolean,clear:()=>void){
  this.invalidate();const ticket=this.generation;const remaining=Date.parse(expiresAt)-Date.now();
  if(!Number.isFinite(remaining)||remaining<=0||remaining>60_000){if(current())clear();return;}
  this.timer=setTimeout(()=>{this.timer=undefined;if(ticket===this.generation&&current())clear();},remaining);
 }
}
