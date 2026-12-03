import {getControlPlane,getLocalActorContext} from '@/server/control-plane';
import {makeLifecycleStatusHandler} from '../../../../handlers';
import {errorResponse} from '../../../../http';
export const runtime='nodejs';export const dynamic='force-dynamic';
export async function GET(_request:Request,{params}:{params:Promise<{workflowId:string;operationId:string}>}):Promise<Response>{try{const input=await params;const [controlPlane,actor]=await Promise.all([getControlPlane(),getLocalActorContext()]);return makeLifecycleStatusHandler({service:controlPlane.service,actor})(input);}catch(reason){return errorResponse(reason);}}
