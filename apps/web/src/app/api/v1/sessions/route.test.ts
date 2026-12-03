import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthorizationError } from '@ai-super-canvas/db';

import { getControlPlane } from '@/server/control-plane-runtime';

import { POST } from './route';

vi.mock('@/server/control-plane-runtime', () => ({ getControlPlane: vi.fn() }));

const loadControlPlane = vi.mocked(getControlPlane);
const commandId = '550e8400-e29b-41d4-a716-446655440010';
const actor = {
  accountId: '550e8400-e29b-41d4-a716-446655440001',
  authSubject: 'family-person:person:route-session',
};
const resolveFamilyAccount = vi.fn(async () => actor);
const preparedSession = {
  workspaceId: '550e8400-e29b-41d4-a716-446655440020',
  workflowId: '550e8400-e29b-41d4-a716-446655440021',
  sessionId: '550e8400-e29b-41d4-a716-446655440022',
  nodeId: '550e8400-e29b-41d4-a716-446655440023',
  agentBindingId: '550e8400-e29b-41d4-a716-446655440024',
  status: 'active' as const,
};
const prepareFamilyRootSession = vi.fn(async () => preparedSession);
const agents = [{
  protocolVersion: 1 as const,
  agentRef: 'agent:unavailable',
  displayName: 'Unavailable',
  kind: 'agent' as const,
  runtime: 'hermes-local' as const,
  status: 'unavailable' as const,
  capabilities: ['chat'],
  system: false,
  observedAt: '2026-08-29T00:00:00.000Z',
}, {
  protocolVersion: 1 as const,
  agentRef: 'agent:jarvis',
  displayName: 'Jarvis',
  kind: 'agent' as const,
  runtime: 'hermes-local' as const,
  status: 'available' as const,
  capabilities: ['chat'],
  system: true,
  observedAt: '2026-08-29T00:00:00.000Z',
}];
const listAgents = vi.fn(async () => ({
  protocolVersion: 1 as const,
  scope: {
    serviceRef: 'service:canvas',
    product: 'canvas' as const,
    actorContextRef: 'actor-context:route-session',
    familyRef: 'family:route-session',
    personRef: 'person:route-session',
    assignmentVersion: 7,
    contextVersion: 3,
  },
  agents,
}));

function familyHeaders(): Record<string, string> {
  return {
    'x-canvas-federation-verified': '1',
    'x-family-ai-context-ref': 'actor-context:route-session',
    'x-family-ai-family-ref': 'family:route-session',
    'x-family-ai-person-ref': 'person:route-session',
    'x-family-ai-device-ref': 'device:route-session',
    'x-family-ai-person-display-name-b64': '566h55CG5ZGY',
    'x-family-ai-family-display-name-b64': '5rWL6K-V5a625bqt',
    'x-family-ai-roles': 'owner,family_admin',
    'x-family-ai-assignment-version': '7',
    'x-family-ai-context-version': '3',
    'x-family-ai-context-expires-at': '2099-01-01T00:00:00.000Z',
  };
}

function request(body: unknown, requestHeaders = familyHeaders()): Request {
  return new Request('https://canvas.test/api/v1/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...requestHeaders },
    body: JSON.stringify(body),
  });
}

describe('POST /api/v1/sessions', () => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'production');
    resolveFamilyAccount.mockClear();
    prepareFamilyRootSession.mockReset().mockResolvedValue(preparedSession);
    listAgents.mockClear();
    loadControlPlane.mockReset().mockResolvedValue({
      repository: { resolveFamilyAccount, prepareFamilyRootSession },
      familyTransport: { listAgents },
    } as never);
  });

  it('parses Family headers before body or control-plane access', async () => {
    const input = request({}, {});
    const readBody = vi.spyOn(input, 'json');
    const response = await POST(input);
    expect(response.status).toBe(401);
    expect(readBody).not.toHaveBeenCalled();
    expect(loadControlPlane).not.toHaveBeenCalled();
  });

  it.each([
    'accountId',
    'workspaceId',
    'workflowId',
    'agentBindingId',
    'providerKey',
    'modelKey',
  ])('rejects browser-controlled %s before client/repository dispatch', async (field) => {
    const response = await POST(request({
      commandId,
      agentRef: 'agent:jarvis',
      title: '主会话',
      [field]: 'forged',
    }));
    expect(response.status).toBe(400);
    expect(loadControlPlane).not.toHaveBeenCalled();
    expect(listAgents).not.toHaveBeenCalled();
    expect(prepareFamilyRootSession).not.toHaveBeenCalled();
  });

  it('does not default a missing Agent selection', async () => {
    const response = await POST(request({ commandId, title: '主会话' }));
    expect(response.status).toBe(400);
    expect(prepareFamilyRootSession).not.toHaveBeenCalled();
  });

  it.each(['agent:missing', 'agent:unavailable'])(
    'delegates new-command %s rejection to the transactional repository',
    async (agentRef) => {
      prepareFamilyRootSession.mockRejectedValueOnce(new AuthorizationError());
      const response = await POST(request({ commandId, agentRef, title: '主会话' }));
      expect(response.status).toBe(404);
      expect(prepareFamilyRootSession).toHaveBeenCalledOnce();
    },
  );

  it('lets an exact receipt replay complete before current availability drift', async () => {
    const response = await POST(request({
      commandId,
      agentRef: 'agent:unavailable',
      title: '主会话',
    }));
    expect(response.status).toBe(201);
    expect(prepareFamilyRootSession).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ selectedAgentRef: 'agent:unavailable' }),
    );
  });

  it('revalidates the explicitly selected available Agent then projects one Session', async () => {
    const response = await POST(request({
      commandId,
      agentRef: 'agent:jarvis',
      title: ' 主会话 ',
    }));
    expect(response.status).toBe(201);
    expect(listAgents).toHaveBeenCalledExactlyOnceWith({
      product: 'canvas',
      actorContextRef: 'actor-context:route-session',
      familyRef: 'family:route-session',
      personRef: 'person:route-session',
      assignmentVersion: 7,
      contextVersion: 3,
    });
    expect(prepareFamilyRootSession).toHaveBeenCalledExactlyOnceWith({
      actor,
      commandId,
      selectedAgentRef: 'agent:jarvis',
      title: '主会话',
      scope: {
        serviceRef: 'service:canvas',
        familyRef: 'family:route-session',
        personRef: 'person:route-session',
        assignmentVersion: 7,
        contextVersion: 3,
      },
      agents: agents.map((agent) => ({
        agentRef: agent.agentRef,
        displayName: agent.displayName,
        status: agent.status,
        capabilities: agent.capabilities,
        system: agent.system,
        observedAt: agent.observedAt,
      })),
    });
  });
});
