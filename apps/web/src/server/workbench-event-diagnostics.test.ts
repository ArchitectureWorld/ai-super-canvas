import {afterEach,expect,it,vi} from 'vitest';
import {createWorkbenchEventDiagnostics} from './workbench-event-diagnostics';
const create=createWorkbenchEventDiagnostics;
afterEach(()=>vi.useRealTimers());
const record=(i:number)=>({requestId:'00000000-0000-4000-8000-'+String(i).padStart(12,'0'),startedAt:Date.now()-1,endedAt:Date.now(),durationMs:1,phase:'poll',reason:'internal_error'});
it('bounds capacity, strips extra fields and prevents mutation through records or reads',()=>{
 vi.useFakeTimers();const store=create();for(let i=0;i<70;i++)store.record({...record(i),cookie:'PRIVATE',sources:['private']});
 const saved=store.read() as Array<Record<string,unknown>>;expect(saved).toHaveLength(64);expect(saved[0]!.requestId).toBe(record(6).requestId);expect(JSON.stringify(saved)).not.toMatch(/cookie|sources|PRIVATE/);
 saved[0]!.reason='PRIVATE';saved.length=0;expect(store.read()[0]!.reason).toBe('internal_error');expect(store.read()).toHaveLength(64);
 vi.advanceTimersByTime(600000);expect(store.read()).toEqual([]);expect(vi.getTimerCount()).toBe(0);
});
it('physically expires entries while idle using at most one timer and can restart after expiry',()=>{
 vi.useFakeTimers();const store=create();store.record(record(1));vi.advanceTimersByTime(300000);store.record(record(2));expect(vi.getTimerCount()).toBe(1);
 vi.advanceTimersByTime(300000);expect(store.read().map(r=>r.requestId)).toEqual([record(2).requestId]);expect(vi.getTimerCount()).toBe(1);
 vi.advanceTimersByTime(300000);expect(vi.getTimerCount()).toBe(0);expect(store.read()).toEqual([]);store.record(record(3));expect(store.read()).toHaveLength(1);vi.advanceTimersByTime(600000);expect(vi.getTimerCount()).toBe(0);
});
it('rejects non-allowlisted reasons, phases and request ids without retaining raw input',()=>{
 vi.useFakeTimers();const store=create();store.record({...record(1),requestId:'person:private'});store.record({...record(2),reason:'PRIVATE'});store.record({...record(3),phase:'PRIVATE'});store.record({...record(4),endedAt:NaN});expect(store.read()).toEqual([]);expect(vi.getTimerCount()).toBe(0);
});
