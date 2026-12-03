import { createHash } from 'node:crypto';
import { FamilyWorkflowConflictError } from '@ai-super-canvas/db';
import { z } from 'zod';
import {
  familyActorContextSchema, familyWorkToCanvasSchema,
  canvasWorkflowIntegrationResponseSchema, canonicalIntegrationJson,
  workAuthorizationVerifyRequestSchema, workAuthorizationVerificationSchema,
  type FamilyWorkToCanvas, type WorkAuthorizationVerifyRequest,
  type WorkAuthorizationVerification,
} from '@ai-super-canvas/core';
import { HttpError, errorResponse, noStoreJson, parseJson } from './http';

const bodySchema = z.object({ actor: familyActorContextSchema, work: familyWorkToCanvasSchema }).strict();
function familyErrorResponse(reason: unknown): Response {
  if(reason instanceof Error && reason.message==='INVALID_ATTACHMENT_REFERENCE')return errorResponse(new HttpError(400,'invalid_attachment_reference','Unsupported attachment reference'));
  return errorResponse(reason instanceof FamilyWorkflowConflictError
    ? new HttpError(409, reason.code.toLowerCase(), 'Family workflow command conflicts with existing state')
    : reason);
}
export interface FamilyWorkflowHandlerDependencies {
  verify: (request: WorkAuthorizationVerifyRequest) => Promise<unknown>;
  create: (input: { actor: WorkAuthorizationVerification['actor']; work: FamilyWorkToCanvas }) => Promise<unknown>;
  revoke: (input: { actor: WorkAuthorizationVerification['actor']; workflowId: string; sourceWorkUri: string }) => Promise<void>;
}

export function makeFamilyWorkflowRevokeHandler(dependencies: FamilyWorkflowHandlerDependencies) {
  return async (request: Request, context: { workflowId: string }): Promise<Response> => {
    try {
      const workflowId = z.uuid().parse(context.workflowId);
      const body = await parseJson(request, z.object({ actor: familyActorContextSchema }).strict());
      const grant = workAuthorizationVerifyRequestSchema.safeParse({ protocolVersion: 1, authorizationRef: request.headers.get('X-Family-Authorization-Ref'), operation: 'revoke', payloadHash: createHash('sha256').update(canonicalIntegrationJson({ actor: body.actor, workflowId })).digest('hex') });
      if (!grant.success) throw new HttpError(403, 'authorization_required', 'Family authorization required');
      let proof: WorkAuthorizationVerification;
      try { proof = workAuthorizationVerificationSchema.parse(await dependencies.verify(grant.data)); }
      catch { throw new HttpError(403, 'authorization_invalid', 'Family authorization denied'); }
      if (proof.actor.product !== 'canvas' || body.actor.actorKind !== 'person' || body.actor.entryAudience !== 'personal' || !body.actor.scopes.includes('canvas:session:write') || body.actor.principal.system !== 'family-ai' || body.actor.principal.kind !== 'person' || body.actor.principal.id !== proof.actor.personRef || body.actor.family?.id !== proof.actor.familyRef) throw new HttpError(403, 'authorization_scope_mismatch', 'Family authorization denied');
      await dependencies.revoke({ actor: proof.actor, workflowId, sourceWorkUri: proof.sourceWork.uri });
      return noStoreJson({ revoked: true });
    } catch (reason) { return familyErrorResponse(reason); }
  };
}

/** Live Family authority is checked on every request, before any receipt lookup. */
export function makeFamilyWorkflowHandler(dependencies: FamilyWorkflowHandlerDependencies) {
  return async (request: Request): Promise<Response> => {
    try {
      const body = await parseJson(request, bodySchema);
      const grant = workAuthorizationVerifyRequestSchema.safeParse({
        protocolVersion: 1,
        authorizationRef: request.headers.get('X-Family-Authorization-Ref'),
        operation: 'create',
        payloadHash: createHash('sha256').update(canonicalIntegrationJson(body)).digest('hex'),
      });
      if (!grant.success) throw new HttpError(403, 'authorization_required', 'Family authorization required');
      let proof: WorkAuthorizationVerification;
      try {
        proof = workAuthorizationVerificationSchema.parse(await dependencies.verify(grant.data));
      } catch {
        throw new HttpError(403, 'authorization_invalid', 'Family authorization denied');
      }
      if (proof.actor.product !== 'canvas'
        || body.actor.actorKind !== 'person'
        || body.actor.entryAudience !== 'personal'
        || !body.actor.scopes.includes('canvas:session:write')
        || body.actor.principal.system !== 'family-ai'
        || body.actor.principal.kind !== 'person'
        || body.actor.principal.id !== proof.actor.personRef
        || body.actor.family?.id !== proof.actor.familyRef
        || body.work.sourceWork.uri !== proof.sourceWork.uri
        || body.work.sourceSequence !== proof.sourceSequence) {
        throw new HttpError(403, 'authorization_scope_mismatch', 'Family authorization denied');
      }
      const result = canvasWorkflowIntegrationResponseSchema.parse(await dependencies.create({ actor: proof.actor, work: body.work }));
      return noStoreJson(result, { status: 201 });
    } catch (reason) {
      return familyErrorResponse(reason);
    }
  };
}
