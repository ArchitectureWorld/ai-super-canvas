import { describe, expect, it } from 'vitest';

import {
  AUTH_BRIDGE_PRODUCTION_IDS,
  createAuthBridgeConfig,
} from '../src/config.js';

describe('auth bridge configuration', () => {
  it('freezes the exact production endpoints and identities', () => {
    expect(AUTH_BRIDGE_PRODUCTION_IDS).toEqual({
      appUid: 1000,
      appGid: 1000,
      socketGid: 2001,
    });
    expect(createAuthBridgeConfig({
      credentialPath: '/run/secrets/canvas-service.token',
    })).toEqual({
      socketPath: '/run/canvas-federation-auth/session.sock',
      familyOrigin: 'http://family:8790',
      credentialPath: '/run/secrets/canvas-service.token',
      canvasPublicOrigin: 'https://gateway-host.tail000000.ts.net:3001',
      sessionTimeoutMs: 2000,
      serviceTimeoutMs: 3000,
    });
  });

  it.each([
    {},
    { credentialPath: 'relative.token' },
    { credentialPath: '/run/secrets/token', familyOrigin: 'https://family.example' },
    { credentialPath: '/run/secrets/token', extra: 'forbidden' },
  ])('rejects an unsafe or non-exact configuration', (input) => {
    expect(() => createAuthBridgeConfig(input)).toThrow('AUTH_BRIDGE_CONFIG_INVALID');
  });
});
