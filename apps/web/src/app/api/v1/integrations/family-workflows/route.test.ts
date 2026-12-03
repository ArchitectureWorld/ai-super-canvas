import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getControlPlane } from '@/server/control-plane-runtime';
import {
  createFamilyWorkflowIntegration,
  familyActorSchema,
  familyWorkflowRequestSchema,
  isTrustedFamilyIntegrationRequest,
} from '@/server/family-workflow-integration';

import { DELETE } from './[workflowId]/route';
import { POST } from './route';

vi.mock('@/server/control-plane-runtime', () => ({
  getControlPlane: vi.fn(),
}));

vi.mock('@/server/family-workflow-integration', () => ({
  createFamilyWorkflowIntegration: vi.fn(),
  familyActorSchema: { parse: vi.fn() },
  familyWorkflowRequestSchema: { safeParse: vi.fn() },
  isTrustedFamilyIntegrationRequest: vi.fn(),
}));

const controlPlaneLoader = vi.mocked(getControlPlane);
const createIntegration = vi.mocked(createFamilyWorkflowIntegration);
const trustedRequest = vi.mocked(isTrustedFamilyIntegrationRequest);
const parseCreateBody = vi.mocked(familyWorkflowRequestSchema.safeParse);
const parseDeleteActor = vi.mocked(familyActorSchema.parse);
const resolvedActor = {
  accountId: '11111111-1111-4111-8111-111111111111',
  authSubject: 'family-person:person:family-workflow-route',
};
const resolveFamilyAccount = vi.fn(async () => resolvedActor);
const listAgents = vi.fn(async () => ({
  scope: {
    serviceRef: 'service:canvas',
    product: 'canvas',
    actorContextRef: 'actor-context:family-workflow-route',
    familyRef: 'family:family-workflow-route',
    personRef: 'person:family-workflow-route',
    assignmentVersion: 7,
    contextVersion: 3,
  },
  agents: [{ agentRef: 'agent:jarvis', status: 'available' }],
}));
const revokeFamilyWorkflow = vi.fn(async () => ({
  workflowId: '550e8400-e29b-41d4-a716-446655440000',
  status: 'revoked' as const,
}));

function familyHeaders(): Record<string, string> {
  return {
    'x-canvas-federation-verified': '1',
    'x-family-ai-context-ref': 'actor-context:family-workflow-route',
    'x-family-ai-family-ref': 'family:family-workflow-route',
    'x-family-ai-person-ref': 'person:family-workflow-route',
    'x-family-ai-device-ref': 'device:family-workflow-route',
    'x-family-ai-person-display-name-b64': '566h55CG5ZGY',
    'x-family-ai-family-display-name-b64': '5rWL6K-V5a625bqt',
    'x-family-ai-roles': 'owner,family_admin',
    'x-family-ai-assignment-version': '7',
    'x-family-ai-context-version': '3',
    'x-family-ai-context-expires-at': '2099-01-01T00:00:00.000Z',
  };
}

function request(headers: Record<string, string>): Request {
  return new Request('https://canvas.test/api/v1/integrations/family-workflows', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ actor: { principal: { id: 'forged' } } }),
  });
}

async function errorCode(response: Response): Promise<string> {
  return ((await response.json()) as { error: { code: string } }).error.code;
}

describe('Family workflow routes use the shared Family identity boundary', () => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'production');
    trustedRequest.mockReset().mockReturnValue(true);
    parseCreateBody.mockReset().mockReturnValue({
      success: true,
      data: {} as never,
    });
    parseDeleteActor.mockReset().mockReturnValue({
      principal: { uri: 'family://forged' },
    } as never);
    resolveFamilyAccount.mockClear();
    listAgents.mockClear();
    revokeFamilyWorkflow.mockClear();
    controlPlaneLoader.mockReset().mockResolvedValue({
      repository: { resolveFamilyAccount, revokeFamilyWorkflow },
      familyTransport: { listAgents },
      service: {},
    } as never);
    createIntegration.mockReset();
    createIntegration.mockResolvedValue({ schemaVersion: 'family-workflow-result/1.0' } as never);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ['missing', {}, 401, 'FAMILY_CONTEXT_INVALID'],
    [
      'partial',
      { 'x-canvas-federation-verified': '1' },
      401,
      'FAMILY_CONTEXT_INVALID',
    ],
  ] as const)('stops POST with %s headers before body/service dispatch', async (
    _label,
    headers,
    status,
    code,
  ) => {
    const input = request(headers);
    const readBody = vi.spyOn(input, 'json');
    const response = await POST(input);

    expect(response.status).toBe(status);
    expect(await errorCode(response)).toBe(code);
    expect(readBody).not.toHaveBeenCalled();
    expect(trustedRequest).not.toHaveBeenCalled();
    expect(parseCreateBody).not.toHaveBeenCalled();
    expect(controlPlaneLoader).not.toHaveBeenCalled();
    expect(resolveFamilyAccount).not.toHaveBeenCalled();
    expect(createIntegration).not.toHaveBeenCalled();
  });

  it('revalidates current Family authority and dispatches the server-owned projection', async () => {
    const input = request(familyHeaders());
    const response = await POST(input);
    expect(response.status).toBe(201);
    expect(listAgents).toHaveBeenCalledExactlyOnceWith({
      product: 'canvas',
      actorContextRef: 'actor-context:family-workflow-route',
      familyRef: 'family:family-workflow-route',
      personRef: 'person:family-workflow-route',
      assignmentVersion: 7,
      contextVersion: 3,
    });
    expect(createIntegration).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        actor: resolvedActor,
        familyContext: {
          familyRef: 'family:family-workflow-route',
          personRef: 'person:family-workflow-route',
        },
      }),
      expect.anything(),
    );
  });

  it.each([
    ['missing', {}, 401, 'FAMILY_CONTEXT_INVALID'],
    [
      'partial',
      { 'x-canvas-federation-verified': '1' },
      401,
      'FAMILY_CONTEXT_INVALID',
    ],
  ] as const)('stops DELETE with %s headers before body/repository dispatch', async (
    _label,
    headers,
    status,
    code,
  ) => {
    const input = request(headers);
    const readBody = vi.spyOn(input, 'json');
    const response = await DELETE(input, {
      params: Promise.resolve({ workflowId: '550e8400-e29b-41d4-a716-446655440000' }),
    });

    expect(response.status).toBe(status);
    expect(await errorCode(response)).toBe(code);
    expect(readBody).not.toHaveBeenCalled();
    expect(trustedRequest).not.toHaveBeenCalled();
    expect(parseDeleteActor).not.toHaveBeenCalled();
    expect(controlPlaneLoader).not.toHaveBeenCalled();
  });

  it('uses the server-resolved Family Actor for DELETE authority', async () => {
    const input = request(familyHeaders());
    const response = await DELETE(input, {
      params: Promise.resolve({ workflowId: '550e8400-e29b-41d4-a716-446655440000' }),
    });
    expect(response.status).toBe(200);
    expect(resolveFamilyAccount).toHaveBeenCalledOnce();
    expect(revokeFamilyWorkflow).toHaveBeenCalledWith(expect.objectContaining({
      actor: resolvedActor,
      principalUri: 'family://forged',
    }));
  });
});
