import { describe, expect, it } from 'vitest';
import { checkProductionReadinessWith } from './production-readiness';

describe('production readiness', () => {
  it('checks the database before constructing a fresh Family probe without creating a runtime', async () => {
    const events: string[] = [];
    const input = {
      loadRepository: async () => {
        events.push('load-database');
        return { checkReadiness: async (timeoutMs: number) => { events.push(`database:${timeoutMs}`); } };
      },
      createFamilyTransport: () => {
        events.push('create-transport');
        return { probeService: async () => { events.push('probe'); } };
      },
    };
    await checkProductionReadinessWith(input);
    await checkProductionReadinessWith(input);
    expect(events).toEqual([
      'load-database', 'database:1000', 'create-transport', 'probe',
      'load-database', 'database:1000', 'create-transport', 'probe',
    ]);
  });

  it('does not construct a Family client when the database fails', async () => {
    let transportCreated = false;
    await expect(checkProductionReadinessWith({
      loadRepository: async () => ({ checkReadiness: async () => { throw new Error('postgres://private'); } }),
      createFamilyTransport: () => { transportCreated = true; return { probeService: async () => undefined }; },
    })).rejects.toMatchObject({ component: 'database', message: 'Canvas is not ready' });
    expect(transportCreated).toBe(false);
  });

  it.each(['load', 'config', 'probe'])('sanitizes the %s failure with an accurate component', async (stage) => {
    const privateCause = new Error('/private/token=secret');
    try {
      await checkProductionReadinessWith({
        loadRepository: async () => {
          if (stage === 'load') throw privateCause;
          return { checkReadiness: async () => undefined };
        },
        createFamilyTransport: () => {
          if (stage === 'config') throw privateCause;
          return { probeService: async () => { throw privateCause; } };
        },
      });
      expect.fail('readiness must reject');
    } catch (error) {
      expect(error).toMatchObject({ component: stage === 'load' ? 'database' : 'federation', message: 'Canvas is not ready' });
      expect(error).not.toHaveProperty('cause');
      expect(JSON.stringify(error)).not.toContain('secret');
    }
  });
});
