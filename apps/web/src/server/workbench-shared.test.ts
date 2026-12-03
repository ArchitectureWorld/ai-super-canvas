import {expect,it,vi} from 'vitest';
import {transferSelectedProjectContent} from './workbench-shared';
const command={schemaVersion:'project-transfer/1.0' as const,workflowId:'a544aaed-83e9-405a-970e-15866bb182f4',commandKey:'e742f720-9b7a-4610-9a1c-623f17104bcb',agentRef:'agent:fixture',messageRefs:['message:selected']};
it('rechecks source before every durable replay and resumes all prepared phases',async()=>{
 const order:string[]=[];const prepared={transferRef:'project-transfer:fixture',state:'prepared'};const ready={...prepared,state:'ready'};
 const repository={reserveTransfer:vi.fn(async()=>{order.push('reserve');return {id:'receipt',phase:'ready'};}),recordPrepared:vi.fn(async()=>{order.push('prepared');}),publishTransfer:vi.fn(async()=>{order.push('publish');return {snapshot:ready};})};
 const family={prepareTransfer:vi.fn(async()=>{order.push('source');return prepared;}),finalizeTransfer:vi.fn(async()=>{order.push('finalize');return ready;})};
 const authorize=vi.fn(async()=>{order.push('authorize');});
 expect(await transferSelectedProjectContent({repository,family,authorize,cookie:'synthetic',command} as never)).toEqual({snapshot:ready});
 expect(order).toEqual(['authorize','source','reserve','prepared','finalize','publish','authorize']);
 family.prepareTransfer.mockRejectedValueOnce(new Error('FORBIDDEN'));
 await expect(transferSelectedProjectContent({repository,family,authorize,cookie:'synthetic',command} as never)).rejects.toThrow('FORBIDDEN');expect(repository.reserveTransfer).toHaveBeenCalledTimes(1);
});
