import {makeFamilyWorkflowRevokeHandler} from '@/app/api/control-plane/family-workflow-handlers';
import {getFamilyWorkflowDependencies} from '@/server/family-workflows';
import { HttpError, parseUuid } from '@/app/api/control-plane/http';
import { getControlPlane } from '@/server/control-plane-runtime';
import {
  familyActorSchema,
  isTrustedFamilyIntegrationRequest,
} from '@/server/family-workflow-integration';
import { v1DataResponse, v1ErrorResponse } from '@/server/http-error';
import { parseCanvasFamilyActorContext } from '@/server/family-actor-context';
import { resolveFamilyActorContext } from '@/server/control-plane';

export const runtime = 'nodejs';

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ workflowId: string }> },
): Promise<Response> {
  try {
    if(request.headers.has('X-Family-Authorization-Ref')&&!request.headers.has('x-canvas-federation-verified')){
      if(!isTrustedFamilyIntegrationRequest(request))throw new HttpError(403,'forbidden_origin','Internal integration requires loopback');
      const {workflowId}=await params;return makeFamilyWorkflowRevokeHandler(getFamilyWorkflowDependencies())(request,{workflowId});
    }
    const familyContext = parseCanvasFamilyActorContext(request.headers);
    if (!isTrustedFamilyIntegrationRequest(request)) {
      throw new HttpError(403, 'forbidden_origin', 'Internal integration requires loopback');
    }
    const { workflowId } = await params;
    let value: unknown;
    try {
      value = await request.json();
    } catch {
      throw new HttpError(400, 'malformed_json', 'Request body must be valid JSON');
    }
    const actor = familyActorSchema.parse(value);
    const controlPlane = await getControlPlane();
    const resolved = await resolveFamilyActorContext(
      controlPlane.repository,
      familyContext,
    );
    const result = await controlPlane.repository.revokeFamilyWorkflow({
      actor: resolved,
      principalUri: actor.principal.uri,
      workflowId: parseUuid(workflowId),
    });
    return v1DataResponse({ schemaVersion: 'family-workflow-revocation/1.0', ...result });
  } catch (reason) {
    return v1ErrorResponse(reason, request);
  }
}
