import {getProcessIntegrationHandlers} from '@/server/process-integrations';
import {processIntegrationUnavailable} from '@/server/process-integration-handlers';
export const runtime='nodejs';
export async function POST(request:Request):Promise<Response>{
 try{return await getProcessIntegrationHandlers().documentEvidence(request);}
 catch{return processIntegrationUnavailable();}
}
