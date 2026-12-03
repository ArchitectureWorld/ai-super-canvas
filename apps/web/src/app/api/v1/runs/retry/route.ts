import { z } from 'zod';

import { parseJson } from '@/app/api/control-plane/http';
import { resolveFamilyActorContext } from '@/server/control-plane';
import { getControlPlane } from '@/server/control-plane-runtime';
import { parseCanvasFamilyActorContext } from '@/server/family-actor-context';
import { v1DataResponse, v1ErrorResponse } from '@/server/http-error';

export const runtime = 'nodejs';

const ConfirmFamilyRetrySchema = z.object({
  runId: z.uuid(),
  confirmSameRequest: z.literal(true),
}).strict();

export async function POST(request: Request): Promise<Response> {
  try {
    const context = parseCanvasFamilyActorContext(request.headers);
    const body = await parseJson(request, ConfirmFamilyRetrySchema);
    const controlPlane = await getControlPlane();
    const actor = await resolveFamilyActorContext(controlPlane.repository, context);
    const result = await controlPlane.service.retryFamilyRunAfterNoRecord({
      actor,
      runId: body.runId,
      confirmSameRequest: body.confirmSameRequest,
      family: {
        product: 'canvas',
        actorContextRef: context.contextRef,
        familyRef: context.familyRef,
        personRef: context.personRef,
      },
    });
    return v1DataResponse(result, { status: 202 });
  } catch (reason) {
    return v1ErrorResponse(reason, request);
  }
}
