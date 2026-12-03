import { getControlPlane } from '@/server/control-plane-runtime';
import { bootstrapLocalAlphaActorWith } from '@/server/local-alpha-actor';
import { v1ErrorResponse } from '@/server/http-error';
import { HttpError } from '@/app/api/control-plane/http';

import { makeV1BootstrapHandler } from '../../handlers';

export const runtime = 'nodejs';

export async function POST(request: Request): Promise<Response> {
  try {
    if (process.env.NODE_ENV !== 'test') {
      throw new HttpError(404, 'not_found', 'Resource not found');
    }
    const { service } = await getControlPlane();
    return makeV1BootstrapHandler({
      bootstrapActor: () => bootstrapLocalAlphaActorWith(service),
    })(request);
  } catch (reason) {
    return v1ErrorResponse(reason, request);
  }
}
