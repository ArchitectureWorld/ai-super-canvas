import {getControlPlane,getLocalActorContext} from '@/server/control-plane';
import {makeCancelRunHandler} from '../../../handlers';
import {errorResponse,parseUuid} from '../../../http';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function POST(request:Request,{params}:{params:Promise<{runId:string}>}):Promise<Response>{
 try{const {runId}=await params;const validated=parseUuid(runId);const [controlPlane,actor]=await Promise.all([getControlPlane(),getLocalActorContext()]);return makeCancelRunHandler({service:controlPlane.service,actor})(request,{runId:validated});}catch(reason){return errorResponse(reason);}
}
