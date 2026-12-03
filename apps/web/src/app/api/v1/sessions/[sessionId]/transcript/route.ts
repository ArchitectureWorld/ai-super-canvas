import { getControlPlane } from '@/server/control-plane-runtime';
import { bootstrapLocalAlphaActorWith } from '@/server/local-alpha-actor';
import { v1ErrorResponse } from '@/server/http-error';
import { resolveFamilyActorContext } from '@/server/control-plane';
import { familyActorContextForRequest } from '@/server/family-actor-context';

import { makeV1TranscriptHandler } from '../../../handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ sessionId: string }> },
): Promise<Response> {
  try {
    familyActorContextForRequest(request);
    const { sessionId } = await params;
    const controlPlane = await getControlPlane();
    const { service } = controlPlane;
    return makeV1TranscriptHandler({
      service,
      loadActor: async (context) => context
        ? resolveFamilyActorContext(controlPlane.repository, context)
        : (await bootstrapLocalAlphaActorWith(service)).actor,
    })(request, { sessionId });
  } catch (reason) {
    return v1ErrorResponse(reason, request);
  }
}
