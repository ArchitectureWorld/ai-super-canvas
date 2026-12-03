import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { v1ErrorResponse } from './http-error';

import {
  FamilyAccountProjectionRequiredError,
  FamilyActorContextError,
  familyActorContextForRequest,
  guardFamilyAccountProjection,
  parseCanvasFamilyActorContext,
} from './family-actor-context';

const NOW = new Date('2026-08-29T00:00:00.000Z');

function validHeaders(overrides: Record<string, string> = {}): Headers {
  return new Headers({
    'x-canvas-federation-verified': '1',
    'x-family-ai-context-ref': 'actor-context:canvas-test',
    'x-family-ai-family-ref': 'family:canvas-test',
    'x-family-ai-person-ref': 'person:canvas-test',
    'x-family-ai-device-ref': 'device:canvas-test',
    'x-family-ai-person-display-name-b64': '566h55CG5ZGY',
    'x-family-ai-family-display-name-b64': '5rWL6K-V5a625bqt',
    'x-family-ai-roles': 'owner,family_admin',
    'x-family-ai-assignment-version': '7',
    'x-family-ai-context-version': '3',
    'x-family-ai-context-expires-at': '2026-08-29T00:00:30.000Z',
    ...overrides,
  });
}

describe('Canvas Family actor context wrapper', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('returns the shared trusted projection and ignores query identity', () => {
    const request = new Request(
      'https://canvas.test/api/v1/session?personRef=person:forged&email=forged@example.test',
      { headers: validHeaders() },
    );

    expect(parseCanvasFamilyActorContext(request.headers, () => NOW)).toEqual({
      contextRef: 'actor-context:canvas-test',
      familyRef: 'family:canvas-test',
      personRef: 'person:canvas-test',
      deviceRef: 'device:canvas-test',
      personDisplayName: '管理员',
      familyDisplayName: '测试家庭',
      familyRole: 'owner',
      roles: ['owner', 'family_admin'],
      assignmentVersion: 7,
      contextVersion: 3,
      expiresAt: '2026-08-29T00:00:30.000Z',
    });
  });

  it.each([
    ['missing marker', new Headers()],
    ['invalid shared projection', validHeaders({
      'x-family-ai-roles': 'owner,root',
    })],
  ])('maps %s to the existing sanitized Web error', (_label, headers) => {
    expect(() => parseCanvasFamilyActorContext(headers, () => NOW))
      .toThrow(FamilyActorContextError);
  });

  it('allows no-header fallback only in test and fails closed for partial test headers', () => {
    const noHeaders = new Request('https://canvas.test/api/v1/session');
    expect(familyActorContextForRequest(noHeaders, { NODE_ENV: 'test' })).toBeNull();
    expect(() => familyActorContextForRequest(
      noHeaders,
      { NODE_ENV: 'production' },
    )).toThrow(FamilyActorContextError);

    expect(() => familyActorContextForRequest(new Request(
      'https://canvas.test/api/v1/session',
      { headers: { 'x-canvas-federation-verified': '1' } },
    ), { NODE_ENV: 'test' })).toThrow(FamilyActorContextError);
  });

  it('keeps projection guard behavior unchanged in production and test', () => {
    const noHeaders = new Request('https://canvas.test/api/v1/session');
    expect(guardFamilyAccountProjection(noHeaders, { NODE_ENV: 'test' })).toBeNull();
    expect(() => guardFamilyAccountProjection(noHeaders, { NODE_ENV: 'production' }))
      .toThrow(FamilyActorContextError);
    expect(() => guardFamilyAccountProjection(
      new Request('https://canvas.test/api/v1/session', { headers: validHeaders() }),
      { NODE_ENV: 'production' },
    )).toThrow(FamilyAccountProjectionRequiredError);
  });

  it.each([
    [new FamilyActorContextError(), 401, 'FAMILY_CONTEXT_INVALID', 'authorization', false],
    [
      new FamilyAccountProjectionRequiredError(),
      503,
      'FAMILY_ACCOUNT_PROJECTION_REQUIRED',
      'availability',
      true,
    ],
  ] as const)('maps Family failures to one sanitized v1 envelope', async (
    reason,
    status,
    code,
    category,
    retryable,
  ) => {
    const response = v1ErrorResponse(reason, new Request('https://canvas.test/api/v1'));
    const raw = response.clone();
    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      error: {
        code,
        category,
        retryable,
        requestId: expect.stringMatching(/^request:/),
      },
    });
    expect(await raw.text()).not.toContain('actor-context');
  });
});
