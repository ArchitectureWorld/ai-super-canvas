import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ControlPlaneApplicationError } from '@ai-super-canvas/control-plane';

import { getControlPlane } from '@/server/control-plane-runtime';

import { POST } from './route';

vi.mock('@/server/control-plane-runtime', () => ({ getControlPlane: vi.fn() }));

const loadControlPlane = vi.mocked(getControlPlane);
const runId = '88888888-8888-4888-8888-888888888888';
const actor = {
  accountId: '550e8400-e29b-41d4-a716-446655440001',
  authSubject: 'family-person:person:retry-route',
};
const resolveFamilyAccount = vi.fn(async () => actor);
const retryFamilyRunAfterNoRecord = vi.fn(async () => ({
  runId,
  status: 'succeeded' as const,
}));

function familyHeaders(): Record<string, string> {
  return {
    'x-canvas-federation-verified': '1',
    'x-family-ai-context-ref': 'actor-context:retry-route',
    'x-family-ai-family-ref': 'family:retry-route',
    'x-family-ai-person-ref': 'person:retry-route',
    'x-family-ai-device-ref': 'device:retry-route',
    'x-family-ai-person-display-name-b64': '566h55CG5ZGY',
    'x-family-ai-family-display-name-b64': '5rWL6K-V5a625bqt',
    'x-family-ai-roles': 'owner,family_admin',
    'x-family-ai-assignment-version': '7',
    'x-family-ai-context-version': '3',
    'x-family-ai-context-expires-at': '2099-01-01T00:00:00.000Z',
  };
}

function request(body: unknown, headers = familyHeaders()): Request {
  return new Request('https://canvas.test/api/v1/runs/retry', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

describe('POST /api/v1/runs/retry', () => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'production');
    retryFamilyRunAfterNoRecord.mockClear();
    resolveFamilyAccount.mockClear();
    loadControlPlane.mockReset().mockResolvedValue({
      repository: { resolveFamilyAccount },
      service: { retryFamilyRunAfterNoRecord },
    } as never);
  });

  it('rejects missing Family context before body or service loading', async () => {
    const input = request({ runId, confirmSameRequest: true }, {});
    const readBody = vi.spyOn(input, 'json');
    const response = await POST(input);
    expect(response.status).toBe(401);
    expect(readBody).not.toHaveBeenCalled();
    expect(loadControlPlane).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { runId },
    { runId, confirmSameRequest: false },
    { runId, confirmSameRequest: true, prompt: 'forged' },
    { runId, confirmSameRequest: true, familyRef: 'family:forged' },
  ])('rejects missing/forged confirmation body before service dispatch', async (body) => {
    const response = await POST(request(body));
    expect(response.status).toBe(400);
    expect(retryFamilyRunAfterNoRecord).not.toHaveBeenCalled();
  });

  it('passes only server-owned actor/scope and explicit same-request confirmation', async () => {
    const response = await POST(request({ runId, confirmSameRequest: true }));
    expect(response.status).toBe(202);
    expect(retryFamilyRunAfterNoRecord).toHaveBeenCalledExactlyOnceWith({
      actor,
      runId,
      confirmSameRequest: true,
      family: {
        product: 'canvas',
        actorContextRef: 'actor-context:retry-route',
        familyRef: 'family:retry-route',
        personRef: 'person:retry-route',
      },
    });
    await expect(response.json()).resolves.toEqual({
      ok: true,
      data: { runId, status: 'succeeded' },
    });
  });

  it('returns one fixed safe conflict when confirmed retry is unavailable', async () => {
    retryFamilyRunAfterNoRecord.mockRejectedValueOnce(
      new ControlPlaneApplicationError(
        'family_retry_not_available',
        'private retry detail',
        false,
      ),
    );
    const response = await POST(request({ runId, confirmSameRequest: true }));
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      error: {
        code: 'FAMILY_RETRY_NOT_AVAILABLE',
        message: '当前请求不能安全重试。',
        retryable: false,
      },
    });
  });
});
