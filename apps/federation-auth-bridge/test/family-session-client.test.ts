import { describe, expect, it } from 'vitest';

import { createFamilySessionClient } from '../src/family-session-client.js';

const headers = {
  'x-family-ai-context-ref': 'actor-context:canvas-test',
  'x-family-ai-family-ref': 'family:canvas-test',
  'x-family-ai-person-ref': 'person:canvas-test',
  'x-family-ai-device-ref': 'device:canvas-test',
  'x-family-ai-person-display-name-b64': '566h55CG5ZGY',
  'x-family-ai-family-display-name-b64': '5rWL6K-V5a625bqt',
  'x-family-ai-roles': 'owner,family_admin',
  'x-family-ai-assignment-version': '7',
  'x-family-ai-context-version': '3',
  'x-family-ai-context-expires-at': '2026-09-06T00:00:30.000Z',
  'x-family-ai-service-ref': 'service:canvas',
};

describe('Family HTTP session and service-probe client', () => {
  it('sends only Bearer plus Entry Cookies and returns only ten validated Actor headers', async () => {
    let request: Request | undefined;
    const client = createFamilySessionClient({
      familyOrigin: 'http://family:8790',
      now: () => new Date('2026-09-06T00:00:00.000Z'),
      fetch: async (input, init) => {
        request = new Request(input, init);
        return new Response(null, { status: 204, headers });
      },
    });

    await expect(client.session({
      credential: 'canvas-service-token-123456',
      cookie: 'family_ai_web_entry_session_ref=entry%3Aone; family_ai_web_entry_token=entry-token',
    })).resolves.toEqual(Object.fromEntries(Object.entries(headers).slice(0, 10)));
    expect(request?.url).toBe('http://family:8790/api/v1/federation/session');
    expect(request?.headers.get('authorization')).toBe('Bearer canvas-service-token-123456');
    expect(request?.headers.get('cookie')).toContain('entry_session_ref');
    expect(request?.headers.get('cookie')).not.toContain('device_');
  });

  it('maps only verified Family expiry signals to a clear-state', async () => {
    const client = createFamilySessionClient({
      familyOrigin: 'http://family:8790',
      fetch: async () => new Response(JSON.stringify({
        code: 'ENTRY_SESSION_INVALID', category: 'permission', message: 'sanitized', retryable: false,
      }), {
        status: 401,
        headers: [
          ['set-cookie', 'family_ai_web_entry_session_ref=; Path=/; HttpOnly; SameSite=Strict; Priority=High; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure'],
          ['set-cookie', 'family_ai_web_entry_token=; Path=/; HttpOnly; SameSite=Strict; Priority=High; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure'],
        ],
      }),
    });

    await expect(client.session({ credential: 'canvas-service-token-123456', cookie: 'family_ai_web_entry_session_ref=one; family_ai_web_entry_token=two' }))
      .resolves.toMatchObject({ clearState: 'clear-session' });
  });

  it('rejects an extra Family identity header instead of projecting it', async () => {
    const client = createFamilySessionClient({
      familyOrigin: 'http://family:8790',
      fetch: async () => new Response(null, { status: 204, headers: {
        ...headers,
        'x-family-ai-extra-identity': 'forged',
      } }),
    });
    await expect(client.session({
      credential: 'canvas-service-token-123456',
      cookie: 'family_ai_web_entry_session_ref=one; family_ai_web_entry_token=two',
    })).rejects.toThrow('AUTH_BRIDGE_FAMILY_PROTOCOL_INVALID');
  });
});
