import { getControlPlane } from '@/server/control-plane-runtime';
import { bootstrapLocalAlphaActorWith } from '@/server/local-alpha-actor';
import { v1ErrorResponse } from '@/server/http-error';
import { resolveFamilyActorContext } from '@/server/control-plane';
import { familyActorContextForRequest } from '@/server/family-actor-context';
import { HttpError } from '@/app/api/control-plane/http';

import { makeV1CreateSessionHandler } from '../../../handlers';

export const runtime = 'nodejs';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ workflowId: string }> },
): Promise<Response> {
  if (process.env.NODE_ENV !== 'test') {
    return v1ErrorResponse(
      new HttpError(404, 'not_found', 'Resource not found'),
      request,
    );
  }
  try {
    familyActorContextForRequest(request);
    const { workflowId } = await params;
    const controlPlane = await getControlPlane();
    const { service } = controlPlane;
    return makeV1CreateSessionHandler({
      service,
      loadActor: async (context) => context
        ? resolveFamilyActorContext(controlPlane.repository, context)
        : (await bootstrapLocalAlphaActorWith(service)).actor,
    })(request, { workflowId });
  } catch (reason) {
    return v1ErrorResponse(reason, request);
  }
}
