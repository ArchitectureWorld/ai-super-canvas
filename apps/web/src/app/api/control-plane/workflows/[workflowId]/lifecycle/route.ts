import {getControlPlane,getLocalActorContext} from '@/server/control-plane';
import {makeLifecycleHandler} from '../../../handlers';
import {errorResponse,parseUuid} from '../../../http';
export const runtime='nodejs';export const dynamic='force-dynamic';
export async function POST(request:Request,{params}:{params:Promise<{workflowId:string}>}):Promise<Response>{try{const {workflowId}=await params;const id=parseUuid(workflowId);const [controlPlane,actor]=await Promise.all([getControlPlane(),getLocalActorContext()]);return makeLifecycleHandler({service:controlPlane.service,actor})(request,{workflowId:id});}catch(reason){return errorResponse(reason);}}
