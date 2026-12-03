import { describe, expect, it, vi } from 'vitest';

import { makeReadyHandler } from './handler';
import { ProductionReadinessError } from '@/server/production-readiness';

describe('ready handler', () => {
  it('returns a no-store ready response only after aggregate readiness succeeds', async () => {
    const checkReadiness = vi.fn(async () => undefined);
    const handler = makeReadyHandler({ checkReadiness });

    const response = await handler();

    expect(checkReadiness).toHaveBeenCalledExactlyOnceWith();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    await expect(response.json()).resolves.toEqual({
      status: 'ready',
      database: 'ready',
      federation: 'ready',
    });
  });

  it('returns a sanitized no-store unavailable response when the probe fails', async () => {
    const secret = 'postgres://canvas:super-secret@database/canvas';
    const handler = makeReadyHandler({
      checkReadiness: vi.fn(async () => {
        throw new Error(secret);
      }),
    });

    const response = await handler();
    const body = await response.text();

    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(JSON.parse(body)).toEqual({
      status: 'not-ready',
      database: 'unavailable',
      federation: 'unavailable',
    });
    expect(body).not.toContain(secret);
  });

  it('reports a Family failure after a ready database without exposing a cause', async () => {
    const handler = makeReadyHandler({ checkReadiness: async () => { throw new ProductionReadinessError('federation'); } });
    const response = await handler();
    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
    await expect(response.json()).resolves.toEqual({ status: 'not-ready', database: 'ready', federation: 'unavailable' });
  });
});
