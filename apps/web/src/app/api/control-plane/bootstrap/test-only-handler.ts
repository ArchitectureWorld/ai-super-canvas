import {
  getControlPlane,
  localAuthSubject,
} from '@/server/control-plane';
import { guardFamilyAccountProjection } from '@/server/family-actor-context';

import { makeBootstrapHandler } from '../handlers';
import { errorResponse } from '../http';

export async function postBootstrapForTest(request: Request): Promise<Response> {
  try {
    guardFamilyAccountProjection(request);
    const authSubject = localAuthSubject();
    const controlPlane = await getControlPlane();
    return makeBootstrapHandler({
      service: controlPlane.service,
      authSubject,
    })(request);
  } catch (reason) {
    return errorResponse(reason);
  }
}
