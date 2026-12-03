import { parseJson, parseUuid } from '@/app/api/control-plane/http';
import { getControlPlane } from '@/server/control-plane-runtime';
import { bootstrapLocalAlphaActorWith } from '@/server/local-alpha-actor';
import {
  createSessionArtifact,
  createSessionArtifactRequestSchema,
} from '@/server/session-artifacts';
import { v1DataResponse, v1ErrorResponse } from '@/server/http-error';
import { familyActorContextForRequest } from '@/server/family-actor-context';
import { resolveFamilyActorContext } from '@/server/control-plane';

export const runtime = 'nodejs';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ sessionId: string }> },
): Promise<Response> {
  try {
    const familyContext = familyActorContextForRequest(request);
    const { sessionId } = await params;
    const parsedSessionId = parseUuid(sessionId);
    const body = await parseJson(request, createSessionArtifactRequestSchema);
    const controlPlane = await getControlPlane();
    const actor = familyContext
      ? await resolveFamilyActorContext(controlPlane.repository, familyContext)
      : (await bootstrapLocalAlphaActorWith(controlPlane.service)).actor;
    const artifact = await createSessionArtifact(
      controlPlane.repository,
      actor,
      parsedSessionId,
      body,
    );
    return v1DataResponse(artifact, { status: 201 });
  } catch (reason) {
    return v1ErrorResponse(reason, request);
  }
}
