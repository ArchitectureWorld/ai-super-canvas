import { parseUuid } from '@/app/api/control-plane/http';
import { getControlPlane } from '@/server/control-plane-runtime';
import { v1DataResponse, v1ErrorResponse } from '@/server/http-error';
import { parseCanvasFamilyActorContext } from '@/server/family-actor-context';
import { resolveFamilyActorContext } from '@/server/control-plane';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ sessionId: string }> },
): Promise<Response> {
  try {
    const familyContext = parseCanvasFamilyActorContext(request.headers);
    const { sessionId } = await params;
    const parsedSessionId = parseUuid(sessionId);
    const controlPlane = await getControlPlane();
    const actor = await resolveFamilyActorContext(
      controlPlane.repository,
      familyContext,
    );
    const source = await controlPlane.repository.getFamilyWorkflowSource({
      actor,
      sessionId: parsedSessionId,
    });
    if (!source) {
      return new Response(null, {
        status: 204,
        headers: { 'Cache-Control': 'no-store' },
      });
    }
    return v1DataResponse({
      schemaVersion: 'family-workflow-source/1.0',
      ...source,
    });
  } catch (reason) {
    return v1ErrorResponse(reason, request);
  }
}
