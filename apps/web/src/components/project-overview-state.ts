import type {ProjectOverview} from '@ai-super-canvas/core';
export interface OverviewPreferences {version:1;query:string;selectedWorkflowId:string|null}
export type OverviewView={status:'loading'}|{status:'error';message:string}|{status:'ready';data:ProjectOverview};
export const emptyOverviewPreferences=():OverviewPreferences=>({version:1,query:'',selectedWorkflowId:null});
const prefix='workbench-project-overview:';
const personPattern=/^person:[a-z0-9][a-z0-9._:-]{1,126}$/;
const workflowPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function validPreferences(value:unknown):value is OverviewPreferences {if(!value||typeof value!=='object'||Array.isArray(value))return false;const item=value as Record<string,unknown>;return Object.keys(item).length===3&&item.version===1&&typeof item.query==='string'&&item.query.length<=160&&(item.selectedWorkflowId===null||typeof item.selectedWorkflowId==='string'&&workflowPattern.test(item.selectedWorkflowId));}
export function overviewStorageKey(personRef:string):string|null{return personPattern.test(personRef)?prefix+personRef:null;}
export function readOverviewPreferences(storage:Pick<Storage,'getItem'>,personRef:string):OverviewPreferences {try{const key=overviewStorageKey(personRef);const value=key?JSON.parse(storage.getItem(key)??'null'):null;return validPreferences(value)?value:emptyOverviewPreferences();}catch{return emptyOverviewPreferences();}}
export function writeOverviewPreferences(storage:Pick<Storage,'setItem'>,personRef:string,value:OverviewPreferences):void {try{const key=overviewStorageKey(personRef);if(key&&validPreferences(value))storage.setItem(key,JSON.stringify(value));}catch{/* Preferences are optional; storage cannot block project navigation. */}}
export function clearOverviewPreferences(storage:Pick<Storage,'length'|'key'|'removeItem'>):void {try{for(let i=storage.length-1;i>=0;i--){const key=storage.key(i);if(key?.startsWith(prefix))storage.removeItem(key);}}catch{/* In-memory protected preferences are cleared by the caller. */}}
export function reconcileOverviewPreferences(value:OverviewPreferences,data:ProjectOverview):OverviewPreferences {if(!validPreferences(value))return emptyOverviewPreferences();if(value.selectedWorkflowId&&!data.projects.some(project=>project.workflowId===value.selectedWorkflowId))return {...value,selectedWorkflowId:null};return value;}
export class OverviewReadIntent {
 private ticket=0;
 invalidate(){this.ticket++;}
 async read<T>({load,current,publish,pending,failed,forbidden}:{load:()=>Promise<T>;current:()=>boolean;publish:(value:T)=>void;pending:()=>void;failed:(error:unknown)=>void;forbidden:()=>void}):Promise<void>{if(!current())return;const ticket=++this.ticket;pending();try{const value=await load();if(current()&&ticket===this.ticket)publish(value);}catch(error){if(!current())return;if(error instanceof Error&&error.message==='FORBIDDEN'){this.invalidate();forbidden();}else if(ticket===this.ticket)failed(error);}}
}

export interface NavigationClick {defaultPrevented?:boolean;button?:number;ctrlKey?:boolean;metaKey?:boolean;shiftKey?:boolean;altKey?:boolean;currentTarget?:{target?:string;hasAttribute?:(name:string)=>boolean}}
/** Cleanup belongs only to navigation that actually leaves this browsing context. */
export function isCurrentPageNavigationClick(event?:NavigationClick):boolean {if(!event)return true;if(event.defaultPrevented||event.button!==undefined&&event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return false;const target=event.currentTarget?.target;if(target&&target.toLowerCase()!=='_self')return false;return !event.currentTarget?.hasAttribute?.('download');}
