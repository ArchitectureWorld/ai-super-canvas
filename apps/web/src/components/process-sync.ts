import {z} from 'zod';
import {processImportReceiptSchema,canvasProcessScanReceiptSchema} from '@ai-super-canvas/core';
const receiptSchema=z.union([processImportReceiptSchema,canvasProcessScanReceiptSchema]);
export type SyncFeedback={state:'pending'}|{state:'completed';missingCount?:number};
/** Each request renews server authorization and dispatches at most one page.
 * Durable predecessor selection belongs to the server; browser intent is only an optimization. */
export async function synchronizeProcess(options:{workflowId:string;sessionId:string;expectedTranscriptVersion:number;request:()=>Promise<unknown>;current:()=>boolean}):Promise<SyncFeedback|undefined>{
 let previous:z.infer<typeof receiptSchema>|undefined;
 const seen=new Set<string>();
 for(let request=0;request<10;request++){
  if(!options.current())return;
  const raw=await options.request();
  if(!options.current())return;
  const receipt=receiptSchema.parse(raw);
  if(receipt.sourceId!==`canvas:session:${options.sessionId}`||receipt.sourceRevision>options.expectedTranscriptVersion)throw new Error('INVALID_RECEIPT');
  if('state' in receipt&&(receipt.workflowId!==options.workflowId||receipt.sessionId!==options.sessionId))throw new Error('INVALID_RECEIPT');
  if(previous){
   if(receipt.sourceRevision<previous.sourceRevision)throw new Error('INVALID_RECEIPT');
   if(receipt.sourceRevision===previous.sourceRevision&&(receipt.eventId!==previous.eventId||receipt.contentHash!==previous.contentHash))throw new Error('INVALID_RECEIPT');
   if(receipt.sourceRevision>previous.sourceRevision&&'state' in previous&&previous.state==='pending')throw new Error('INVALID_RECEIPT');
  }
  if(!('state' in receipt)||receipt.state==='completed'){
   if(receipt.sourceRevision===options.expectedTranscriptVersion)return 'state' in receipt&&receipt.comparison.status==='compared'?{state:'completed',missingCount:receipt.comparison.missingMessageIds.length}:{state:'completed'};
  }
  const key=JSON.stringify(receipt);
  if(seen.has(key))return {state:'pending'};
  seen.add(key);previous=receipt;
 }
 return {state:'pending'};
}
