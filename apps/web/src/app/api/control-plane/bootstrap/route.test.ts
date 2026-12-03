import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  getControlPlane,
  localAuthSubject,
} from '@/server/control-plane';
import { guardFamilyAccountProjection } from '@/server/family-actor-context';

import { POST } from './route';

vi.mock('@/server/control-plane', () => ({
  getControlPlane: vi.fn(),
  localAuthSubject: vi.fn(),
}));

vi.mock('@/server/family-actor-context', async (importOriginal) => {
  const actual = await importOriginal<
    typeof import('@/server/family-actor-context')
  >();
  return {
    ...actual,
    guardFamilyAccountProjection: vi.fn(),
  };
});

const commandId = '550e8400-e29b-41d4-a716-446655440000';
const controlPlaneLoader = vi.mocked(getControlPlane);
const localSubjectLoader = vi.mocked(localAuthSubject);
const familyGuard = vi.mocked(guardFamilyAccountProjection);

function familyHeaders(): Record<string, string> {
  return {
    'x-canvas-federation-verified': '1',
    'x-family-ai-context-ref': 'actor-context:bootstrap-route',
    'x-family-ai-family-ref': 'family:bootstrap-route',
    'x-family-ai-person-ref': 'person:bootstrap-route',
    'x-family-ai-device-ref': 'device:bootstrap-route',
    'x-family-ai-person-display-name-b64': '566h55CG5ZGY',
    'x-family-ai-family-display-name-b64': '5rWL6K-V5a625bqt',
    'x-family-ai-roles': 'owner,family_admin',
    'x-family-ai-assignment-version': '7',
    'x-family-ai-context-version': '3',
    'x-family-ai-context-expires-at': '2099-01-01T00:00:00.000Z',
  };
}

function bootstrapRequest(headers: Record<string, string> = {}) {
  return new Request('http://127.0.0.1:3000/api/control-plane/bootstrap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ commandId }),
  });
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe('legacy control-plane bootstrap route', () => {
  it.each([
    ['missing Family headers', {}],
    ['valid Family headers', familyHeaders()],
  ])('returns fixed production 404 before every legacy loader for %s', async (
    _description,
    headers,
  ) => {
    vi.stubEnv('NODE_ENV', 'production');
    const bootstrapLocalAlpha = vi.fn();
    controlPlaneLoader.mockResolvedValue({
      service: { bootstrapLocalAlpha },
    } as never);
    localSubjectLoader.mockReturnValue('local:legacy');
    const request = bootstrapRequest(headers);
    const bodyReader = vi.spyOn(request, 'json');

    const response = await POST(request);

    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('no-store');
    await expect(response.json()).resolves.toEqual({
      error: {
        code: 'not_found',
        message: 'Resource not found',
        retryable: false,
      },
    });
    expect(familyGuard).not.toHaveBeenCalled();
    expect(localSubjectLoader).not.toHaveBeenCalled();
    expect(controlPlaneLoader).not.toHaveBeenCalled();
    expect(bodyReader).not.toHaveBeenCalled();
    expect(bootstrapLocalAlpha).not.toHaveBeenCalled();
  });

  it('retains the injected local bootstrap contract only in tests', async () => {
    vi.stubEnv('NODE_ENV', 'test');
    const bootstrapLocalAlpha = vi.fn(async () => ({
      accountId: 'account-1',
      agentId: 'agent-1',
      agentBindingId: 'binding-1',
      workspaceId: 'workspace-1',
      workflowId: 'workflow-1',
      trunkRevisionId: 'revision-1',
    }));
    controlPlaneLoader.mockResolvedValue({
      service: { bootstrapLocalAlpha },
    } as never);
    localSubjectLoader.mockReturnValue('local:legacy');
    const request = bootstrapRequest();
    const bodyReader = vi.spyOn(request, 'json');

    const response = await POST(request);

    expect(response.status).toBe(200);
    expect(familyGuard).toHaveBeenCalledExactlyOnceWith(request);
    expect(localSubjectLoader).toHaveBeenCalledOnce();
    expect(controlPlaneLoader).toHaveBeenCalledOnce();
    expect(bodyReader).toHaveBeenCalledOnce();
    expect(bootstrapLocalAlpha).toHaveBeenCalledExactlyOnceWith({
      commandId,
      authSubject: 'local:legacy',
      displayName: '本地测试用户',
    });
  });
});
