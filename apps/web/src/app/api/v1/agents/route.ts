import { getControlPlane } from '@/server/control-plane-runtime';
import { resolveFamilyActorContext } from '@/server/control-plane';
import { parseCanvasFamilyActorContext } from '@/server/family-actor-context';
import { v1DataResponse, v1ErrorResponse } from '@/server/http-error';

export const runtime = 'nodejs';

export async function GET(request: Request): Promise<Response> {
  try {
    const context = parseCanvasFamilyActorContext(request.headers);
    const controlPlane = await getControlPlane();
    await resolveFamilyActorContext(controlPlane.repository, context);
    const list = await controlPlane.familyTransport.listAgents({
      product: 'canvas',
      actorContextRef: context.contextRef,
      familyRef: context.familyRef,
      personRef: context.personRef,
      assignmentVersion: context.assignmentVersion,
      contextVersion: context.contextVersion,
    });
    return v1DataResponse({
      identity: {
        personDisplayName: context.personDisplayName,
        familyDisplayName: context.familyDisplayName,
        familyRole: context.familyRole,
      },
      agents: list.agents.map((agent) => ({
        agentRef: agent.agentRef,
        displayName: agent.displayName,
        status: agent.status,
        capabilities: agent.capabilities,
        system: agent.system,
        observedAt: agent.observedAt,
      })),
    });
  } catch (reason) {
    return v1ErrorResponse(reason, request);
  }
}
