import {expect,it} from 'vitest';
import {cleanupTemporaryFixture} from '../scripts/workbench-fixture-cleanup';
it('removes temporary credentials even when database deletion fails and reports the failed step',async()=>{
 const completed:string[]=[];
 const failures=await cleanupTemporaryFixture([{name:'database',run:()=>{throw new Error('offline');}},{name:'credentials',run:()=>{completed.push('removed');}}]);
 expect(completed).toEqual(['removed']);expect(failures).toEqual(['database']);
});
it('continues service and database cleanup after a service close failure without exposing errors',async()=>{
 const completed:string[]=[];
 const failures=await cleanupTemporaryFixture([{name:'Canvas',run:()=>{throw new Error('private error details');}},{name:'ME',run:()=>{completed.push('ME');}},{name:'database',run:()=>{completed.push('database');}},{name:'credentials',run:()=>{completed.push('credentials');}}]);
 expect(completed).toEqual(['ME','database','credentials']);expect(failures).toEqual(['Canvas']);
});
