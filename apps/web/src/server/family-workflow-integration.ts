import 'server-only';

import type { ActorContext as CanvasActorContext } from '@ai-super-canvas/core';
import {
  AuthorizationError,
  type ControlPlaneRepository,
} from '@ai-super-canvas/db';
import { z } from 'zod';

const resourceRefSchema = z.object({
  schemaVersion: z.literal('resource-ref/1.0'),
  system: z.enum(['family-ai', 'super-canvas', 'me-system']),
  kind: z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/).max(64),
  id: z.string().regex(/^[a-z0-9][a-z0-9._:-]{0,127}$/),
  uri: z.url(),
}).strict().superRefine((value, context) => {
  if (value.uri !== `ai://${value.system}/${value.kind}/${value.id}`) {
    context.addIssue({ code: 'custom', path: ['uri'], message: 'ResourceRef uri mismatch' });
  }
});

const assetRefSchema = z.object({
  schemaVersion: z.literal('asset-ref/1.0'),
  asset: resourceRefSchema,
  fileName: z.string().min(1).max(255).regex(/^[^/\\]+$/),
  mediaType: z.string().min(3).max(127),
  sizeBytes: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  sensitivity: z.string().min(1).max(40),
  retrievalMode: z.literal('capability'),
}).strict();

export const familyActorSchema = z.object({
  schemaVersion: z.literal('actor-context/1.0'),
  actorKind: z.literal('person'),
  principal: resourceRefSchema,
  family: resourceRefSchema,
  entryAudience: z.literal('personal'),
  authStrength: z.enum(['session', 'device']),
  scopes: z.array(z.string()).min(1),
  requestId: z.string().regex(/^request:[A-Za-z0-9_-]{8,128}$/),
  issuedAt: z.iso.datetime({ offset: true }),
  expiresAt: z.iso.datetime({ offset: true }),
}).strict().superRefine((value, context) => {
  if (
    (value.principal.system !== 'family-ai')
    || value.principal.kind !== 'person'
    || value.family.system !== 'family-ai'
    || value.family.kind !== 'family'
    || !value.scopes.includes('canvas:session:write')
  ) {
    context.addIssue({ code: 'custom', message: 'Family ActorContext authority is invalid' });
  }
  const issuedAt = Date.parse(value.issuedAt);
  const expiresAt = Date.parse(value.expiresAt);
  const now = Date.now();
  if (
    issuedAt > now + 30_000
    || expiresAt <= now
    || expiresAt <= issuedAt
    || expiresAt - issuedAt > 5 * 60_000
  ) {
    context.addIssue({ code: 'custom', path: ['expiresAt'], message: 'ActorContext has expired' });
  }
});

const familyWorkSchema = z.object({
  schemaVersion: z.literal('family-work-to-canvas/1.1'),
  agentRef: z.string().regex(/^agent:[a-z0-9][a-z0-9._:-]{1,126}$/),
  sourceWork: resourceRefSchema,
  title: z.string().trim().min(1).max(160),
  goal: z.string().trim().min(1).max(4000),
  summary: z.string().max(12000),
  messageRefs: z.array(resourceRefSchema).max(100),
  assets: z.array(assetRefSchema).max(20),
  sourceSequence: z.number().int().nonnegative(),
  idempotencyKey: z.string().min(8).max(160),
}).strict().superRefine((value, context) => {
  if (value.sourceWork.system !== 'family-ai' || value.sourceWork.kind !== 'work') {
    context.addIssue({ code: 'custom', path: ['sourceWork'], message: 'sourceWork is invalid' });
  }
  value.messageRefs.forEach((ref, index) => {
    if (ref.system !== 'family-ai' || ref.kind !== 'message') {
      context.addIssue({ code: 'custom', path: ['messageRefs', index], message: 'message ref is invalid' });
    }
  });
});

export const familyWorkflowRequestSchema = z.object({
  actor: familyActorSchema,
  work: familyWorkSchema,
}).strict();

type FamilyWorkflowRequest = z.output<typeof familyWorkflowRequestSchema>;

export function isTrustedFamilyIntegrationRequest(request: Request): boolean {
  const url = new URL(request.url);
  const authority = request.headers.get('host') ?? url.host;
  const hostname = authority.startsWith('[')
    ? authority.slice(1, authority.indexOf(']'))
    : authority.split(':', 1)[0];
  return ['127.0.0.1', 'localhost', '::1'].includes(hostname ?? '')
    || (
      process.env.CANVAS_ALLOW_CONTAINER_SERVICE === 'true'
      && hostname === 'canvas'
    );
}

export async function createFamilyWorkflowIntegration(
  dependencies: {
    actor: CanvasActorContext;
    familyContext: { familyRef: string; personRef: string };
    agentList: {
      scope: {
        serviceRef: string;
        familyRef: string;
        personRef: string;
        assignmentVersion: number;
        contextVersion: number;
      };
      agents: Array<{
        agentRef: string;
        displayName: string;
        status: 'available' | 'unavailable' | 'disabled';
        capabilities: readonly string[];
        system: boolean;
        observedAt: string;
      }>;
    };
    repository: Pick<
      ControlPlaneRepository,
      | 'projectFamilyAgentSelection'
      | 'prepareFamilyWorkflow'
      | 'createFamilyWorkflowRootSession'
    >;
    publicBaseUrl: string;
  },
  raw: FamilyWorkflowRequest,
) {
  const request = familyWorkflowRequestSchema.parse(raw);
  if (
    request.actor.principal.id !== dependencies.familyContext.personRef
    || request.actor.family.id !== dependencies.familyContext.familyRef
    || dependencies.agentList.scope.personRef !== dependencies.familyContext.personRef
    || dependencies.agentList.scope.familyRef !== dependencies.familyContext.familyRef
  ) {
    throw new AuthorizationError();
  }
  const selected = dependencies.agentList.agents.find(
    (agent) => agent.agentRef === request.work.agentRef,
  );
  if (!selected || selected.status !== 'available') throw new AuthorizationError();
  const projected = await dependencies.repository.projectFamilyAgentSelection({
    actor: dependencies.actor,
    selectedAgentRef: request.work.agentRef,
    scope: dependencies.agentList.scope,
    agents: dependencies.agentList.agents,
  });
  const prepared = await dependencies.repository.prepareFamilyWorkflow({
    actor: dependencies.actor,
    workspaceId: projected.workspaceId,
    agentBindingId: projected.agentBindingId,
    principalUri: `ai://family-ai/person/${dependencies.familyContext.personRef}`,
    sourceWork: request.work.sourceWork,
    title: request.work.title,
    goal: request.work.goal,
    summary: request.work.summary,
    messageRefs: request.work.messageRefs,
    assets: request.work.assets,
    sourceSequence: request.work.sourceSequence,
    idempotencyKey: request.work.idempotencyKey,
  });
  const ready = await dependencies.repository.createFamilyWorkflowRootSession({
    actor: dependencies.actor,
    integrationId: prepared.integrationId,
  });
  const rootSessionId = ready.rootSessionId;
  if (!rootSessionId) throw new Error('Family Workflow root Session is missing');
  const baseUrl = new URL(dependencies.publicBaseUrl);
  if (
    !['http:', 'https:'].includes(baseUrl.protocol)
    || baseUrl.username
    || baseUrl.password
    || baseUrl.search
    || baseUrl.hash
  ) {
    throw new Error('Canvas public base URL is invalid');
  }
  return {
    schemaVersion: 'family-workflow-result/1.0' as const,
    workflow: {
      schemaVersion: 'resource-ref/1.0' as const,
      system: 'super-canvas' as const,
      kind: 'workflow',
      id: ready.workflowId,
      uri: `ai://super-canvas/workflow/${ready.workflowId}`,
    },
    rootSession: {
      schemaVersion: 'resource-ref/1.0' as const,
      system: 'super-canvas' as const,
      kind: 'session',
      id: rootSessionId,
      uri: `ai://super-canvas/session/${rootSessionId}`,
    },
    deepLink: new URL(`/session-alpha/${rootSessionId}`, baseUrl).toString(),
  };
}
