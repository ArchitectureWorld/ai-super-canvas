import { getControlPlane } from '@/server/control-plane-runtime';
import { v1ErrorResponse } from '@/server/http-error';
import { resolveFamilyActorContext } from '@/server/control-plane';
import { parseCanvasFamilyActorContext } from '@/server/family-actor-context';

import { makeV1StartRunHandler } from '../../../handlers';

export const runtime = 'nodejs';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ sessionId: string }> },
): Promise<Response> {
  try {
    parseCanvasFamilyActorContext(request.headers);
    const { sessionId } = await params;
    const controlPlane = await getControlPlane();
    const { service } = controlPlane;
    return makeV1StartRunHandler({
      service,
      loadActor: async (context) => {
        if (!context) throw new Error('Family context is required');
        return resolveFamilyActorContext(controlPlane.repository, context);
      },
    })(request, { sessionId });
  } catch (reason) {
    return v1ErrorResponse(reason, request);
  }
}
