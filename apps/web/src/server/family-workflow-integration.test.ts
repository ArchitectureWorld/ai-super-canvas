import { describe, expect, it, vi } from 'vitest';

import {
  createFamilyWorkflowIntegration,
  familyWorkflowRequestSchema,
  isTrustedFamilyIntegrationRequest,
} from './family-workflow-integration';

const resource = (system: string, kind: string, id: string) => ({
  schemaVersion: 'resource-ref/1.0',
  system,
  kind,
  id,
  uri: `ai://${system}/${kind}/${id}`,
});

const payload = () => ({
  actor: {
    schemaVersion: 'actor-context/1.0',
    actorKind: 'person',
    principal: resource('family-ai', 'person', 'person:master'),
    family: resource('family-ai', 'family', 'family:default'),
    entryAudience: 'personal',
    authStrength: 'session',
    scopes: ['canvas:session:write'],
    requestId: 'request:01JFAMILYACTOR',
    issuedAt: new Date(Date.now() - 1000).toISOString(),
    expiresAt: new Date(Date.now() + 240_000).toISOString(),
  },
  work: {
    schemaVersion: 'family-work-to-canvas/1.1',
    agentRef: 'agent:jarvis',
    sourceWork: resource('family-ai', 'work', 'work:one'),
    title: '照明工作',
    goal: '完成照明方案',
    summary: '当前已确认范围。',
    messageRefs: [resource('family-ai', 'message', 'message:one')],
    assets: [],
    sourceSequence: 42,
    idempotencyKey: 'work-one-canvas-42',
  },
});

describe('Family Work integration application', () => {
  it('allows the private Canvas service name only behind the explicit container flag', () => {
    const previous = process.env.CANVAS_ALLOW_CONTAINER_SERVICE;
    try {
      delete process.env.CANVAS_ALLOW_CONTAINER_SERVICE;
      expect(isTrustedFamilyIntegrationRequest(new Request(
        'http://canvas:3000/api/v1/integrations/family-workflows',
      ))).toBe(false);
      process.env.CANVAS_ALLOW_CONTAINER_SERVICE = 'true';
      expect(isTrustedFamilyIntegrationRequest(new Request(
        'http://canvas:3000/api/v1/integrations/family-workflows',
      ))).toBe(true);
      expect(isTrustedFamilyIntegrationRequest(new Request(
        'http://127.0.0.1:3000/api/v1/integrations/family-workflows',
      ))).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.CANVAS_ALLOW_CONTAINER_SERVICE;
      else process.env.CANVAS_ALLOW_CONTAINER_SERVICE = previous;
    }
  });

  it('projects the explicit Family Agent and creates one local Workflow root without Runtime', async () => {
    const actor = {
      accountId: '11111111-1111-4111-8111-111111111111',
      authSubject: 'family-person:person:master',
    };
    const projectFamilyAgentSelection = vi.fn(async () => ({
      workspaceId: '44444444-4444-4444-8444-444444444444',
      workflowId: '55555555-5555-4555-8555-555555555555',
      agentBindingId: '33333333-3333-4333-8333-333333333333',
    }));
    const prepareFamilyWorkflow = vi.fn(async () => ({
      integrationId: '99999999-9999-4999-8999-999999999999',
      workflowId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      rootSessionCommandId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      rootSessionId: null,
      status: 'prepared' as const,
    }));
    const createFamilyWorkflowRootSession = vi.fn(async (input) => ({
      integrationId: input.integrationId,
      workflowId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      rootSessionCommandId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      rootSessionId: '88888888-8888-4888-8888-888888888888',
      status: 'ready' as const,
    }));

    const result = await createFamilyWorkflowIntegration({
      actor,
      familyContext: {
        familyRef: 'family:default',
        personRef: 'person:master',
      },
      agentList: {
        scope: {
          serviceRef: 'service:canvas',
          familyRef: 'family:default',
          personRef: 'person:master',
          assignmentVersion: 7,
          contextVersion: 3,
        },
        agents: [{
          agentRef: 'agent:jarvis',
          displayName: 'Jarvis',
          status: 'available',
          capabilities: ['chat'],
          system: true,
          observedAt: '2026-08-29T00:00:00.000Z',
        }],
      },
      repository: {
        projectFamilyAgentSelection,
        prepareFamilyWorkflow,
        createFamilyWorkflowRootSession,
      },
      publicBaseUrl: 'http://127.0.0.1:3000',
    }, familyWorkflowRequestSchema.parse(payload()));

    expect(result).toEqual({
      schemaVersion: 'family-workflow-result/1.0',
      workflow: resource('super-canvas', 'workflow', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
      rootSession: resource('super-canvas', 'session', '88888888-8888-4888-8888-888888888888'),
      deepLink: 'http://127.0.0.1:3000/session-alpha/88888888-8888-4888-8888-888888888888',
    });
    expect(projectFamilyAgentSelection).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      actor,
      selectedAgentRef: 'agent:jarvis',
    }));
    expect(createFamilyWorkflowRootSession).toHaveBeenCalledExactlyOnceWith({
      actor,
      integrationId: '99999999-9999-4999-8999-999999999999',
    });
  });

  it('rejects expired, unscoped, or mismatched Family refs', () => {
    const expired = payload();
    expired.actor.expiresAt = new Date(Date.now() - 1000).toISOString();
    expect(() => familyWorkflowRequestSchema.parse(expired)).toThrow();
    const forged = payload();
    forged.work.sourceWork.uri = 'ai://family-ai/work/work:forged';
    expect(() => familyWorkflowRequestSchema.parse(forged)).toThrow();
  });
});
