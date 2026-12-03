import type {SavedTrunkReceipt} from './trunk-draft';
/** An authorized same-scope project read was replaced by a newer project read. */
export class SupersededProjectRefresh extends Error {constructor(){super('SUPERSEDED_PROJECT_REFRESH');}}
export async function retainAcknowledgedReceipt<T>(receipt:T,refresh:Promise<unknown>,stillCurrent:()=>boolean):Promise<T|undefined>{
 try{await refresh;}catch(error){if(!(error instanceof SupersededProjectRefresh))throw error;}
 return stillCurrent()?receipt:undefined;
}

export function retainAcknowledgedSave(receipt:SavedTrunkReceipt,refresh:Promise<unknown>,stillCurrent:()=>boolean):Promise<SavedTrunkReceipt|undefined>{return retainAcknowledgedReceipt(receipt,refresh,stillCurrent);}
