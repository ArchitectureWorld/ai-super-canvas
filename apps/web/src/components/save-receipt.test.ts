import {expect,it} from 'vitest';
import {retainAcknowledgedSave,retainAcknowledgedReceipt,SupersededProjectRefresh} from './save-receipt';
const receipt={trunkRevisionId:'saved-r2',revisionNumber:2};
it('returns the actual successful save receipt when a same-scope display refresh is superseded',async()=>{expect(await retainAcknowledgedSave(receipt,Promise.reject(new SupersededProjectRefresh()),()=>true)).toBe(receipt);});
it('a later refreshed revision cannot replace the saved receipt',async()=>{expect(await retainAcknowledgedSave(receipt,Promise.resolve({trunkRevisionId:'remote-r3'}),()=>true)).toBe(receipt);});
it('never returns a receipt to a departed or invalidated scope',async()=>{expect(await retainAcknowledgedSave(receipt,Promise.reject(new SupersededProjectRefresh()),()=>false)).toBeUndefined();});
it('does not swallow a revoked or unknown failed refresh',async()=>{for(const code of ['FORBIDDEN','UNAVAILABLE','STALE_VIEW'])await expect(retainAcknowledgedSave(receipt,Promise.reject(new Error(code)),()=>true)).rejects.toThrow(code);});

it('retains exact branch and fork Session receipts only for the still-authorized scope',async()=>{for(const receipt of [{sessionId:'created-branch'},{sessionId:'created-native-fork'}]){expect(await retainAcknowledgedReceipt(receipt,Promise.reject(new SupersededProjectRefresh()),()=>true)).toBe(receipt);expect(await retainAcknowledgedReceipt(receipt,Promise.reject(new SupersededProjectRefresh()),()=>false)).toBeUndefined();for(const code of ['FORBIDDEN','STALE_VIEW','UNAVAILABLE'])await expect(retainAcknowledgedReceipt(receipt,Promise.reject(new Error(code)),()=>true)).rejects.toThrow(code);}});
