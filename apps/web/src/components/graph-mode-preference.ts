import {overviewStorageKey} from './project-overview-state';
export type GraphMode='2d'|'3d';
const key=(personRef:string)=>overviewStorageKey(personRef)?'workbench-graph-mode:'+personRef:null;
export function readGraphModePreference(storage:Pick<Storage,'getItem'>,personRef:string):GraphMode {
 try{const name=key(personRef);const value=name?storage.getItem(name):null;return value==='3d'?'3d':'2d';}catch{return '2d';}
}
export function writeGraphModePreference(storage:Pick<Storage,'setItem'>,personRef:string,mode:GraphMode):void {
 try{const name=key(personRef);if(name&&(mode==='2d'||mode==='3d'))storage.setItem(name,mode);}catch{/* Display preferences remain available in memory. */}
}
