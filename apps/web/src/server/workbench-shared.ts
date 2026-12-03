import type {ProjectTransferPrepareRequest} from '@ai-super-canvas/core';
import type {SharedProjectRepository} from '@ai-super-canvas/db';
import type {createWorkbenchFamilyClient} from './workbench-family';
/** Never return a durable receipt before current target and source authorization. */
export async function transferSelectedProjectContent(input:{
 repository:Pick<SharedProjectRepository,'reserveTransfer'|'recordPrepared'|'publishTransfer'>;
 family:Pick<ReturnType<typeof createWorkbenchFamilyClient>,'prepareTransfer'|'finalizeTransfer'>;
 authorize:()=>Promise<unknown>;cookie:string;command:ProjectTransferPrepareRequest;
}){
 await input.authorize();
 const source=await input.family.prepareTransfer(input.cookie,input.command);
 const receipt=await input.repository.reserveTransfer(input.command);
 await input.repository.recordPrepared(receipt.id,source);
 const ready=await input.family.finalizeTransfer(input.cookie,{schemaVersion:'project-transfer/1.0',workflowId:input.command.workflowId,transferRef:source.transferRef,commandKey:input.command.commandKey});
 const published=await input.repository.publishTransfer(receipt.id,ready);
 await input.authorize();
 return published;
}
