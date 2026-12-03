import {createHash} from 'node:crypto';
import {z} from 'zod';
import {canonicalIntegrationJson,canvasProcessScanManifestSchema,canvasProcessScanPageSchema,canvasProcessScanReceiptSchema,processImportReceiptSchema,processScanCursorInput,type CanvasProcessSnapshot,type CanvasProcessScanManifest,type CanvasProcessScanPage} from '@ai-super-canvas/core';
import {processScanAttemptId,processScanPagePayloadHash,PROCESS_SCAN_PAGE_SIZE} from '@ai-super-canvas/db';
export const processSyncReceiptSchema=z.union([processImportReceiptSchema,canvasProcessScanReceiptSchema]);
export function snapshotScanManifest(snapshot:CanvasProcessSnapshot,eventId:string,authorizationFingerprint:string):CanvasProcessScanManifest{
 const {messages,coverage,...header}=snapshot;void coverage;
 return canvasProcessScanManifestSchema.parse({...header,eventId,scanId:processScanAttemptId(eventId,authorizationFingerprint),authorizationFingerprint,scanMode:'full_snapshot',scanScope:'session_transcript',parserVersion:'canvas-process/1',expectedCount:messages.length,pageSize:PROCESS_SCAN_PAGE_SIZE});
}
export function scanManifest(page:CanvasProcessScanPage):CanvasProcessScanManifest{
 return canvasProcessScanManifestSchema.parse(Object.fromEntries(Object.keys(canvasProcessScanManifestSchema.shape).map(key=>[key,page[key as keyof CanvasProcessScanPage]])));
}
/** Pure reconstruction authenticates historical receipt digests; it never grants authority or submits old work. */
export function receiptPage(snapshot:CanvasProcessSnapshot,manifest:CanvasProcessScanManifest,offset:number):CanvasProcessScanPage{
 const cursor=(position:number)=>createHash('sha256').update(processScanCursorInput(manifest,position)).digest('hex');
 const messages=snapshot.messages.slice(offset,offset+manifest.pageSize),end=offset+messages.length,terminal=end===manifest.expectedCount;
 return canvasProcessScanPageSchema.parse({...manifest,offset,cursor:offset===0?null:cursor(offset),nextCursor:terminal?null:cursor(end),messages,coverage:terminal?'complete':'partial',completionMarker:terminal,truncated:false});
}
export function validateScanReceipt(raw:unknown,snapshot:CanvasProcessSnapshot,current:CanvasProcessScanManifest){
 const receipt=processSyncReceiptSchema.parse(raw);
 const {contentHash,...body}=snapshot;
 if(createHash('sha256').update(canonicalIntegrationJson(body)).digest('hex')!==contentHash)throw new Error('INVALID_RECEIPT');
 if(receipt.eventId!==current.eventId||receipt.sourceId!==snapshot.sourceId||receipt.sourceRevision!==snapshot.sourceRevision||receipt.contentHash!==snapshot.contentHash)throw new Error('INVALID_RECEIPT');
 if(!('state' in receipt))return receipt;
 const stored=canvasProcessScanManifestSchema.parse(Object.fromEntries(Object.keys(canvasProcessScanManifestSchema.shape).map(key=>[key,receipt[key as keyof typeof receipt]])));
 for(const key of Object.keys(current) as Array<keyof CanvasProcessScanManifest>){
  if(receipt.state==='completed'&&(key==='scanId'||key==='authorizationFingerprint'))continue;
  if(stored[key]!==current[key])throw new Error('INVALID_RECEIPT');
 }
 if(stored.scanId!==processScanAttemptId(stored.eventId,stored.authorizationFingerprint))throw new Error('INVALID_RECEIPT');
 const page=receiptPage(snapshot,stored,receipt.pageOffset);
 if(receipt.pagePayloadHash!==processScanPagePayloadHash(page))throw new Error('INVALID_RECEIPT');
 if(receipt.state==='pending'&&receipt.progress.nextCursor!==page.nextCursor)throw new Error('INVALID_RECEIPT');
 return receipt;
}
