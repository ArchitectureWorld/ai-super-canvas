import {getWorkbenchEventsHandler} from '../../../../server/workbench';
import {workbenchError} from '../../../../server/workbench-handlers';
export const dynamic='force-dynamic';
export const runtime='nodejs';
export async function GET(request:Request){try{return await(await getWorkbenchEventsHandler())(request);}catch(error){return workbenchError(error);}}
