import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getControlPlane } from '@/server/control-plane-runtime';

import { POST } from './route';

vi.mock('@/server/control-plane-runtime', () => ({ getControlPlane: vi.fn() }));

const loadControlPlane = vi.mocked(getControlPlane);
const startRun = vi.fn(async () => ({
  runId: '88888888-8888-4888-8888-888888888888',
  status: 'queued' as const,
}));
const resolveFamilyAccount = vi.fn(async () => ({
  accountId: '11111111-1111-4111-8111-111111111111',
  authSubject: 'family-person:person:run-route',
}));
const sessionId = '77777777-7777-4777-8777-777777777777';

function headers(): Record<string, string> {
  return {
    'x-canvas-federation-verified': '1',
    'x-family-ai-context-ref': 'actor-context:run-route',
    'x-family-ai-family-ref': 'family:run-route',
    'x-family-ai-person-ref': 'person:run-route',
    'x-family-ai-device-ref': 'device:run-route',
    'x-family-ai-person-display-name-b64': '566h55CG5ZGY',
    'x-family-ai-family-display-name-b64': '5rWL6K-V5a625bqt',
    'x-family-ai-roles': 'owner,family_admin',
    'x-family-ai-assignment-version': '7',
    'x-family-ai-context-version': '3',
    'x-family-ai-context-expires-at': '2099-01-01T00:00:00.000Z',
  };
}

function request(content: string): Request {
  return new Request(`https://canvas.test/api/v1/sessions/${sessionId}/runs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers() },
    body: JSON.stringify({
      commandId: '22222222-2222-4222-8222-222222222222',
      idempotencyKey: 'family-run-route-0001',
      content,
    }),
  });
}

describe('POST /api/v1/sessions/:sessionId/runs prompt boundary', () => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'production');
    startRun.mockClear();
    resolveFamilyAccount.mockClear();
    loadControlPlane.mockReset().mockResolvedValue({
      service: { startRun },
      repository: { resolveFamilyAccount },
    } as never);
  });

  it('passes a spaced prompt to SessionService without trimming', async () => {
    const response = await POST(request('  exact prompt  '), {
      params: Promise.resolve({ sessionId }),
    });
    expect(response.status).toBe(202);
    expect(startRun).toHaveBeenCalledWith(expect.objectContaining({
      content: '  exact prompt  ',
    }));
  });

  it('accepts exactly 12000 prompt code units', async () => {
    const content = ` ${'x'.repeat(11_998)} `;
    const response = await POST(request(content), {
      params: Promise.resolve({ sessionId }),
    });
    expect(response.status).toBe(202);
    expect(startRun).toHaveBeenCalledWith(expect.objectContaining({ content }));
  });

  it.each([' '.repeat(12), 'x'.repeat(12_001)])(
    'rejects blank/oversize prompt before SessionService',
    async (content) => {
      const response = await POST(request(content), {
        params: Promise.resolve({ sessionId }),
      });
      expect(response.status).toBe(400);
      expect(startRun).not.toHaveBeenCalled();
    },
  );
});
