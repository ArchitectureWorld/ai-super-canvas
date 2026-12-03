import {makeFamilyWorkflowHandler} from '@/app/api/control-plane/family-workflow-handlers';
import {getFamilyWorkflowDependencies} from '@/server/family-workflows';
import { HttpError } from '@/app/api/control-plane/http';
import { getControlPlane } from '@/server/control-plane-runtime';
import {
  createFamilyWorkflowIntegration,
  familyWorkflowRequestSchema,
  isTrustedFamilyIntegrationRequest,
} from '@/server/family-workflow-integration';
import { v1DataResponse, v1ErrorResponse } from '@/server/http-error';
import { parseCanvasFamilyActorContext } from '@/server/family-actor-context';
import { resolveFamilyActorContext } from '@/server/control-plane';

export const runtime = 'nodejs';

export async function POST(request: Request): Promise<Response> {
  try {
    if(request.headers.has('X-Family-Authorization-Ref')&&!request.headers.has('x-canvas-federation-verified')){
      if(!isTrustedFamilyIntegrationRequest(request))throw new HttpError(403,'forbidden_origin','Internal integration requires loopback');
      return makeFamilyWorkflowHandler(getFamilyWorkflowDependencies())(request);
    }
    const familyContext = parseCanvasFamilyActorContext(request.headers);
    if (!isTrustedFamilyIntegrationRequest(request)) {
      throw new HttpError(403, 'forbidden_origin', 'Internal integration requires loopback');
    }
    let value: unknown;
    try {
      value = await request.json();
    } catch {
      throw new HttpError(400, 'malformed_json', 'Request body must be valid JSON');
    }
    const parsed = familyWorkflowRequestSchema.safeParse(value);
    if (!parsed.success) {
      throw new HttpError(400, 'invalid_request', 'Request validation failed');
    }
    const controlPlane = await getControlPlane();
    const actor = await resolveFamilyActorContext(
      controlPlane.repository,
      familyContext,
    );
    const list = await controlPlane.familyTransport.listAgents({
      product: 'canvas',
      actorContextRef: familyContext.contextRef,
      familyRef: familyContext.familyRef,
      personRef: familyContext.personRef,
      assignmentVersion: familyContext.assignmentVersion,
      contextVersion: familyContext.contextVersion,
    });
    const publicBaseUrl = process.env.CANVAS_PUBLIC_BASE_URL?.trim()
      || new URL(request.url).origin;
    const result = await createFamilyWorkflowIntegration({
      actor,
      familyContext: {
        familyRef: familyContext.familyRef,
        personRef: familyContext.personRef,
      },
      agentList: {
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
      },
      repository: controlPlane.repository,
      publicBaseUrl,
    }, parsed.data);
    return v1DataResponse(result, { status: 201 });
  } catch (reason) {
    return v1ErrorResponse(reason, request);
  }
}
