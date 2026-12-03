import { z } from 'zod';

import { parseJson } from '@/app/api/control-plane/http';
import { resolveFamilyActorContext } from '@/server/control-plane';
import { getControlPlane } from '@/server/control-plane-runtime';
import { parseCanvasFamilyActorContext } from '@/server/family-actor-context';
import { v1DataResponse, v1ErrorResponse } from '@/server/http-error';

export const runtime = 'nodejs';

const CreateFamilySessionSchema = z.object({
  commandId: z.uuid(),
  agentRef: z.string().regex(/^agent:[a-z0-9][a-z0-9._:-]{1,126}$/),
  title: z.string().trim().min(1).max(160),
}).strict();

export async function POST(request: Request): Promise<Response> {
  try {
    const context = parseCanvasFamilyActorContext(request.headers);
    const body = await parseJson(request, CreateFamilySessionSchema);
    const controlPlane = await getControlPlane();
    const actor = await resolveFamilyActorContext(controlPlane.repository, context);
    const list = await controlPlane.familyTransport.listAgents({
      product: 'canvas',
      actorContextRef: context.contextRef,
      familyRef: context.familyRef,
      personRef: context.personRef,
      assignmentVersion: context.assignmentVersion,
      contextVersion: context.contextVersion,
    });
    const prepared = await controlPlane.repository.prepareFamilyRootSession({
      actor,
      commandId: body.commandId,
      selectedAgentRef: body.agentRef,
      title: body.title,
      scope: {
        serviceRef: list.scope.serviceRef,
        familyRef: list.scope.familyRef,
        personRef: list.scope.personRef,
        assignmentVersion: list.scope.assignmentVersion,
        contextVersion: list.scope.contextVersion,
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
    return v1DataResponse({
      sessionId: prepared.sessionId,
      status: prepared.status,
    }, { status: 201 });
  } catch (reason) {
    return v1ErrorResponse(reason, request);
  }
}
