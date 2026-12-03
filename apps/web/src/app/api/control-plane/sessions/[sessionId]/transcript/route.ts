import {
  getControlPlane,
  getLocalActorContext,
} from '@/server/control-plane';

import { makeTranscriptHandler } from '../../../handlers';
import { errorResponse, parseUuid } from '../../../http';
import { familyActorContextForRequest } from '@/server/family-actor-context';
import { resolveFamilyActorContext } from '@/server/control-plane';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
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
    return makeTranscriptHandler({
      service: controlPlane.service,
      actor,
    })({ sessionId: validatedSessionId });
  } catch (reason) {
    return errorResponse(reason);
  }
}
