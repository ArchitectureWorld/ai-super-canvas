import { describe, expect, it } from 'vitest';

import {
  EXPECTED_CANVAS_FEDERATION_SERVICE,
  FAMILY_BROWSER_COOKIE_NAMES,
  FAMILY_ENTRY_COOKIE_NAMES,
  FAMILY_ISSUED_HEADER_NAMES,
  parseCanvasTrustedHeaders,
  parseFamilyIssuedHeaders,
} from './trusted-ingress';

const NOW = new Date('2026-08-29T00:00:00.000Z');

type HeaderValues = Record<string, unknown>;

const VALID_ISSUED_HEADERS: HeaderValues = {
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
};

function headerReader(
  overrides: HeaderValues = {},
  omitted: readonly string[] = [],
): { get(name: string): unknown } {
  const values = { ...VALID_ISSUED_HEADERS, ...overrides };
  for (const name of omitted) delete values[name];
  return {
    get(name: string): unknown {
      return Object.hasOwn(values, name) ? values[name] : null;
    },
  };
}

const EXPECTED_CONTEXT = {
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
};

describe('trusted Family ingress contract', () => {
  it('publishes the exact immutable Cookie, header, and Canvas service boundary', () => {
    expect(FAMILY_ENTRY_COOKIE_NAMES).toEqual({
      entrySessionRef: 'family_ai_web_entry_session_ref',
      entryToken: 'family_ai_web_entry_token',
    });
    expect(FAMILY_BROWSER_COOKIE_NAMES).toEqual([
      'family_ai_web_device_ref',
      'family_ai_web_device_credential',
      'family_ai_web_entry_session_ref',
      'family_ai_web_entry_token',
    ]);
    expect(FAMILY_ISSUED_HEADER_NAMES).toEqual([
      'x-family-ai-context-ref',
      'x-family-ai-family-ref',
      'x-family-ai-person-ref',
      'x-family-ai-device-ref',
      'x-family-ai-person-display-name-b64',
      'x-family-ai-family-display-name-b64',
      'x-family-ai-roles',
      'x-family-ai-assignment-version',
      'x-family-ai-context-version',
      'x-family-ai-context-expires-at',
    ]);
    expect(EXPECTED_CANVAS_FEDERATION_SERVICE).toEqual({
      serviceRef: 'service:canvas',
      product: 'canvas',
    });
    expect(Object.isFrozen(FAMILY_ENTRY_COOKIE_NAMES)).toBe(true);
    expect(Object.isFrozen(FAMILY_BROWSER_COOKIE_NAMES)).toBe(true);
    expect(Object.isFrozen(FAMILY_ISSUED_HEADER_NAMES)).toBe(true);
    expect(Object.isFrozen(EXPECTED_CANVAS_FEDERATION_SERVICE)).toBe(true);
  });

  it('parses the exact ten Family-issued headers without requiring a Canvas marker', () => {
    expect(parseFamilyIssuedHeaders(headerReader(), () => NOW)).toEqual(
      EXPECTED_CONTEXT,
    );
  });

  it('preserves a valid non-BMP UTF-8 display name', () => {
    expect(parseFamilyIssuedHeaders(headerReader({
      'x-family-ai-person-display-name-b64': '8J-YgOaIkOWRmA',
    }), () => NOW).personDisplayName).toBe('😀成员');
  });

  it('requires the exact Canvas verified marker in addition to all ten headers', () => {
    expect(parseCanvasTrustedHeaders(headerReader({
      'x-canvas-federation-verified': '1',
    }), () => NOW)).toEqual(EXPECTED_CONTEXT);

    expect(() => parseCanvasTrustedHeaders(headerReader(), () => NOW)).toThrow();
    expect(() => parseCanvasTrustedHeaders(headerReader({
      'x-canvas-federation-verified': 'true',
    }), () => NOW)).toThrow();
    expect(() => parseCanvasTrustedHeaders(headerReader({
      'x-canvas-federation-verified': '1',
    }, ['x-family-ai-person-ref']), () => NOW)).toThrow();
  });

  it.each(FAMILY_ISSUED_HEADER_NAMES)(
    'rejects an absent Family-issued %s',
    (name) => {
      expect(() => parseFamilyIssuedHeaders(
        headerReader({}, [name]),
        () => NOW,
      )).toThrow();
    },
  );

  it.each([
    ['folded scalar', 'x-family-ai-device-ref', 'device:one, device:two'],
    ['malformed context ref', 'x-family-ai-context-ref', 'context:bad'],
    ['malformed family ref', 'x-family-ai-family-ref', 'family:/private'],
    ['malformed Person ref', 'x-family-ai-person-ref', 'person:UPPER'],
    ['malformed Device ref', 'x-family-ai-device-ref', 'device:x'],
    ['unknown role', 'x-family-ai-roles', 'owner,root'],
    ['duplicate role', 'x-family-ai-roles', 'owner,owner'],
    ['multiple base roles', 'x-family-ai-roles', 'owner,adult'],
    ['noncanonical role order', 'x-family-ai-roles', 'family_admin,owner'],
    ['role whitespace', 'x-family-ai-roles', 'owner, family_admin'],
    ['zero version', 'x-family-ai-assignment-version', '0'],
    ['leading-zero version', 'x-family-ai-assignment-version', '07'],
    ['signed version', 'x-family-ai-assignment-version', '+7'],
    ['decimal version', 'x-family-ai-assignment-version', '7.0'],
    ['unsafe version', 'x-family-ai-assignment-version', '9007199254740992'],
    ['noncanonical Person display', 'x-family-ai-person-display-name-b64', '566h55CG5ZGY='],
    ['invalid Family UTF-8', 'x-family-ai-family-display-name-b64', '_w'],
    ['zero context version', 'x-family-ai-context-version', '0'],
    ['offset timestamp', 'x-family-ai-context-expires-at', '2026-08-29T08:00:30.000+08:00'],
    ['timestamp without milliseconds', 'x-family-ai-context-expires-at', '2026-08-29T00:00:30Z'],
    ['expired timestamp', 'x-family-ai-context-expires-at', '2026-08-28T23:59:59.999Z'],
  ])('rejects %s', (_label, name, value) => {
    expect(() => parseFamilyIssuedHeaders(
      headerReader({ [name]: value }),
      () => NOW,
    )).toThrow();
  });

  it('rejects array-shaped values without string coercion', () => {
    expect(() => parseFamilyIssuedHeaders(headerReader({
      'x-family-ai-person-ref': ['person:one', 'person:two'],
    }), () => NOW)).toThrow();
  });

  it.each([
    ['x-family-ai-person-ref', ' person:canvas-test'],
    ['x-family-ai-family-ref', 'family:canvas-test '],
    ['x-family-ai-context-expires-at', '2026-08-29T00:00:30.000Z '],
  ])('rejects raw whitespace ambiguity in %s', (name, value) => {
    expect(() => parseFamilyIssuedHeaders(
      headerReader({ [name]: value }),
      () => NOW,
    )).toThrow();
  });
});
