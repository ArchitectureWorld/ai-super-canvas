import {
  getControlPlane,
  getLocalActorContext,
  resolveFamilyActorContext,
} from '@/server/control-plane';
import { familyActorContextForRequest } from '@/server/family-actor-context';

import { makeCreateSessionHandler } from '../handlers';
import { errorResponse } from '../http';

export async function postSessionForTest(request: Request): Promise<Response> {
  try {
    const familyContext = familyActorContextForRequest(request);
    const controlPlane = await getControlPlane();
    const actor = familyContext
      ? await resolveFamilyActorContext(controlPlane.repository, familyContext)
      : await getLocalActorContext();
    return makeCreateSessionHandler({
      service: controlPlane.service,
      actor,
    })(request);
  } catch (reason) {
    return errorResponse(reason);
  }
}
