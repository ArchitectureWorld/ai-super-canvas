export interface SavedTrunkReceipt {trunkRevisionId:string;revisionNumber:number}
export interface TrunkDraftValue {text:string;baseRevisionId:string;version:string}
export class TrunkDraft {
 readonly key:string;
 constructor(private readonly storage:Pick<Storage,'getItem'|'setItem'|'removeItem'>,person:string,project:string){this.key=`workbench-trunk-draft:${person}:${project}`;}
 read():TrunkDraftValue|null{try{const value=JSON.parse(this.storage.getItem(this.key)??'null');return value&&typeof value.text==='string'&&typeof value.baseRevisionId==='string'&&typeof value.version==='string'?value:null;}catch{return null;}}
 edit(text:string,baseRevisionId:string):TrunkDraftValue{const previous=this.read();const value={text,baseRevisionId:previous?.baseRevisionId??baseRevisionId,version:`${previous?.version.split(':')[0]??crypto.randomUUID()}:${crypto.randomUUID()}`};this.storage.setItem(this.key,JSON.stringify(value));return value;}
 acknowledge(version:string,receipt:SavedTrunkReceipt):TrunkDraftValue|null{if(!receipt||typeof receipt.trunkRevisionId!=='string'||!Number.isSafeInteger(receipt.revisionNumber)||receipt.revisionNumber<1)throw new Error('INVALID_SAVE_RECEIPT');const revision=receipt.trunkRevisionId;const current=this.read();if(!current)return null;if(current.version.split(':')[0]!==version.split(':')[0])return current;if(current.version===version){this.clear();return null;}const updated={...current,baseRevisionId:revision};this.storage.setItem(this.key,JSON.stringify(updated));return updated;}
 clear():void{this.storage.removeItem(this.key);}
}
