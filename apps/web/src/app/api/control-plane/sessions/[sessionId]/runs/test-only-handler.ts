import {
  getControlPlane,
  getLocalActorContext,
  resolveFamilyActorContext,
} from '@/server/control-plane';
import { familyActorContextForRequest } from '@/server/family-actor-context';

import { makeStartRunHandler } from '../../../handlers';
import { errorResponse, parseUuid } from '../../../http';

export async function postSessionRunForTest(
  request: Request,
  { params }: { params: Promise<{ sessionId: string }> },
): Promise<Response> {
  try {
    const familyContext = familyActorContextForRequest(request);
    const { sessionId } = await params;
    const validatedSessionId = parseUuid(sessionId);
    const controlPlane = await getControlPlane();
    const actor = familyContext
      ? await resolveFamilyActorContext(controlPlane.repository, familyContext)
      : await getLocalActorContext();
    return makeStartRunHandler({
      service: controlPlane.service,
      actor,
    })(request, { sessionId: validatedSessionId });
  } catch (reason) {
    return errorResponse(reason);
  }
}
