import {
  getControlPlane,
  getLocalActorContext,
} from '@/server/control-plane';

import { makeRunEventsHandler } from '../../../handlers';
import { errorResponse, parseUuid } from '../../../http';
import { familyActorContextForRequest } from '@/server/family-actor-context';
import { resolveFamilyActorContext } from '@/server/control-plane';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ runId: string }> },
): Promise<Response> {
  try {
    const familyContext = familyActorContextForRequest(request);
    const { runId } = await params;
    const validatedRunId = parseUuid(runId);
    const controlPlane = await getControlPlane();
    const actor = familyContext
      ? await resolveFamilyActorContext(controlPlane.repository, familyContext)
      : await getLocalActorContext();
    return makeRunEventsHandler({
      service: controlPlane.service,
      actor,
    })(request, { runId: validatedRunId });
  } catch (reason) {
    return errorResponse(reason);
  }
}
