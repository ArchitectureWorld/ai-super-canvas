import {getWorkbenchAttachmentsHandler} from '@/server/workbench';
import {workbenchError} from '@/server/workbench-handlers';
export const runtime='nodejs';
async function handle(request:Request){try{return await (await getWorkbenchAttachmentsHandler())(request);}catch(error){return workbenchError(error);}}
export const POST=handle;export const PUT=handle;export const DELETE=handle;export const GET=handle;
