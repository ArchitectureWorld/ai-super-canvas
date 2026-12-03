import {getWorkbenchHandler} from '@/server/workbench';import {workbenchError} from '@/server/workbench-handlers';
export const runtime='nodejs';
export async function POST(request:Request){try{return await (await getWorkbenchHandler())(request);}catch(error){return workbenchError(error);}}
