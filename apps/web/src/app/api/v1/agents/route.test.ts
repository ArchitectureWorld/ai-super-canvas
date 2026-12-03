import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getControlPlane } from '@/server/control-plane-runtime';

import { GET } from './route';

vi.mock('@/server/control-plane-runtime', () => ({ getControlPlane: vi.fn() }));

const loadControlPlane = vi.mocked(getControlPlane);
const actor = {
  accountId: '550e8400-e29b-41d4-a716-446655440001',
  authSubject: 'family-person:person:route-agent-list',
};
const resolveFamilyAccount = vi.fn(async () => actor);
const listAgents = vi.fn(async () => ({
  protocolVersion: 1 as const,
  scope: {
    serviceRef: 'service:canvas',
    product: 'canvas' as const,
    actorContextRef: 'actor-context:route-agent-list',
    familyRef: 'family:route-agent-list',
    personRef: 'person:route-agent-list',
    assignmentVersion: 7,
    contextVersion: 3,
  },
  agents: [{
    protocolVersion: 1 as const,
    agentRef: 'agent:jarvis',
    displayName: 'Jarvis',
    kind: 'agent' as const,
    runtime: 'hermes-local' as const,
    status: 'available' as const,
    capabilities: ['chat'],
    system: true,
    observedAt: '2026-08-29T00:00:00.000Z',
  }],
}));

function headers(): Record<string, string> {
  return {
    'x-canvas-federation-verified': '1',
    'x-family-ai-context-ref': 'actor-context:route-agent-list',
    'x-family-ai-family-ref': 'family:route-agent-list',
    'x-family-ai-person-ref': 'person:route-agent-list',
    'x-family-ai-device-ref': 'device:route-agent-list',
    'x-family-ai-person-display-name-b64': '566h55CG5ZGY',
    'x-family-ai-family-display-name-b64': '5rWL6K-V5a625bqt',
    'x-family-ai-roles': 'owner,family_admin',
    'x-family-ai-assignment-version': '7',
    'x-family-ai-context-version': '3',
    'x-family-ai-context-expires-at': '2099-01-01T00:00:00.000Z',
  };
}

describe('GET /api/v1/agents', () => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'production');
    resolveFamilyAccount.mockClear();
    listAgents.mockClear();
    loadControlPlane.mockReset().mockResolvedValue({
      repository: { resolveFamilyAccount },
      familyTransport: { listAgents },
    } as never);
  });

  it.each([{}, { 'x-canvas-federation-verified': '1' }])(
    'rejects missing/partial Family headers before loading services',
    async (requestHeaders) => {
      const response = await GET(new Request('https://canvas.test/api/v1/agents', {
        headers: requestHeaders as Record<string, string>,
      }));
      expect(response.status).toBe(401);
      expect(loadControlPlane).not.toHaveBeenCalled();
      expect(resolveFamilyAccount).not.toHaveBeenCalled();
      expect(listAgents).not.toHaveBeenCalled();
    },
  );

  it('returns safe Family identity with descriptors and no authority refs', async () => {
    const response = await GET(new Request('https://canvas.test/api/v1/agents', {
      headers: headers(),
    }));
    expect(response.status).toBe(200);
    expect(resolveFamilyAccount).toHaveBeenCalledOnce();
    expect(listAgents).toHaveBeenCalledExactlyOnceWith({
      product: 'canvas',
      actorContextRef: 'actor-context:route-agent-list',
      familyRef: 'family:route-agent-list',
      personRef: 'person:route-agent-list',
      assignmentVersion: 7,
      contextVersion: 3,
    });
    const payload = await response.json();
    expect(payload).toEqual({
      ok: true,
      data: {
        identity: {
          personDisplayName: '管理员',
          familyDisplayName: '测试家庭',
          familyRole: 'owner',
        },
        agents: expect.any(Array),
      },
    });
    expect(JSON.stringify(payload)).not.toContain('actor-context:');
    expect(JSON.stringify(payload)).not.toContain('service:canvas');
    expect(JSON.stringify(payload)).not.toContain('person:route-agent-list');
    expect(JSON.stringify(payload)).not.toContain('family:route-agent-list');
  });
});
