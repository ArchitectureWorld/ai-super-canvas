export const FAMILY_ENTRY_COOKIE_NAMES = Object.freeze({
  entrySessionRef: 'family_ai_web_entry_session_ref',
  entryToken: 'family_ai_web_entry_token',
} as const);

export const EXPECTED_CANVAS_FEDERATION_SERVICE = Object.freeze({
  serviceRef: 'service:canvas',
  product: 'canvas',
} as const);

export const FAMILY_BROWSER_COOKIE_NAMES = Object.freeze([
  'family_ai_web_device_ref',
  'family_ai_web_device_credential',
  FAMILY_ENTRY_COOKIE_NAMES.entrySessionRef,
  FAMILY_ENTRY_COOKIE_NAMES.entryToken,
] as const);

export const FAMILY_ISSUED_HEADER_NAMES = Object.freeze([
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
] as const);

export interface TrustedFamilyActorContext {
  contextRef: string;
  familyRef: string;
  personRef: string;
  deviceRef: string;
  personDisplayName: string;
  familyDisplayName: string;
  familyRole: 'owner' | 'adult' | 'child' | 'elder';
  roles: readonly string[];
  assignmentVersion: number;
  contextVersion: number;
  expiresAt: string;
}

type HeaderReader = {
  get(name: string): unknown;
};

const roleOrder = [
  'owner',
  'adult',
  'child',
  'elder',
  'family_admin',
] as const;
const roleIndexes = new Map(roleOrder.map((role, index) => [role, index]));

function invalid(): never {
  throw new Error('Trusted Family actor context is invalid');
}

function scalar(headers: HeaderReader, name: string): string {
  const value = headers.get(name);
  if (
    typeof value !== 'string'
    || value.length === 0
    || value !== value.trim()
    || value.includes(',')
  ) {
    return invalid();
  }
  return value;
}

function reference(headers: HeaderReader, name: string, prefix: string): string {
  const value = scalar(headers, name);
  if (!new RegExp(`^${prefix}:[a-z0-9][a-z0-9._:-]{1,126}$`).test(value)) {
    return invalid();
  }
  return value;
}

function parseRoles(headers: HeaderReader): {
  roles: readonly string[];
  familyRole: TrustedFamilyActorContext['familyRole'];
} {
  const value = headers.get('x-family-ai-roles');
  if (typeof value !== 'string' || value.length === 0 || value !== value.trim()) {
    return invalid();
  }
  const parsed = value.split(',');
  let previousIndex = -1;
  const seen = new Set<string>();
  for (const role of parsed) {
    const index = roleIndexes.get(role as (typeof roleOrder)[number]);
    if (
      index === undefined
      || seen.has(role)
      || role !== role.trim()
      || index <= previousIndex
    ) {
      return invalid();
    }
    seen.add(role);
    previousIndex = index;
  }
  const baseRoles = parsed.filter((role) => role !== 'family_admin');
  if (baseRoles.length !== 1) return invalid();
  return {
    roles: parsed,
    familyRole: baseRoles[0] as TrustedFamilyActorContext['familyRole'],
  };
}

function positiveVersion(headers: HeaderReader, name: string): number {
  const value = scalar(headers, name);
  if (!/^[1-9][0-9]*$/.test(value)) return invalid();
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || String(parsed) !== value) {
    return invalid();
  }
  return parsed;
}

function decodeCanonicalBase64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) {
    return invalid();
  }
  const base64 = value
    .replaceAll('-', '+')
    .replaceAll('_', '/')
    .padEnd(value.length + ((4 - (value.length % 4)) % 4), '=');
  let binary: string;
  try {
    binary = atob(base64);
  } catch {
    return invalid();
  }
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  let canonicalSource = '';
  for (const byte of bytes) canonicalSource += String.fromCharCode(byte);
  const canonical = btoa(canonicalSource)
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '');
  if (canonical !== value) return invalid();
  return bytes;
}

function displayName(headers: HeaderReader, name: string): string {
  const value = scalar(headers, name);
  let decoded: string;
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(
      decodeCanonicalBase64Url(value),
    );
  } catch {
    return invalid();
  }
  if (
    decoded.length < 1
    || decoded.length > 80
    || decoded !== decoded.trim()
    || [...decoded].some((character) => {
      const codePoint = character.codePointAt(0)!;
      return codePoint <= 31
        || (codePoint >= 127 && codePoint <= 159)
        || (codePoint >= 0xD800 && codePoint <= 0xDFFF);
    })
  ) {
    return invalid();
  }
  return decoded;
}

function expiresAt(headers: HeaderReader, now: () => Date): string {
  const value = scalar(headers, 'x-family-ai-context-expires-at');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
    return invalid();
  }
  const timestamp = Date.parse(value);
  if (
    !Number.isFinite(timestamp)
    || new Date(timestamp).toISOString() !== value
    || timestamp <= now().getTime()
  ) {
    return invalid();
  }
  return value;
}

export function parseFamilyIssuedHeaders(
  headers: HeaderReader,
  now: () => Date = () => new Date(),
): TrustedFamilyActorContext {
  const parsedRoles = parseRoles(headers);
  return {
    contextRef: reference(headers, 'x-family-ai-context-ref', 'actor-context'),
    familyRef: reference(headers, 'x-family-ai-family-ref', 'family'),
    personRef: reference(headers, 'x-family-ai-person-ref', 'person'),
    deviceRef: reference(headers, 'x-family-ai-device-ref', 'device'),
    personDisplayName: displayName(
      headers,
      'x-family-ai-person-display-name-b64',
    ),
    familyDisplayName: displayName(
      headers,
      'x-family-ai-family-display-name-b64',
    ),
    familyRole: parsedRoles.familyRole,
    roles: parsedRoles.roles,
    assignmentVersion: positiveVersion(headers, 'x-family-ai-assignment-version'),
    contextVersion: positiveVersion(headers, 'x-family-ai-context-version'),
    expiresAt: expiresAt(headers, now),
  };
}

export function parseCanvasTrustedHeaders(
  headers: HeaderReader,
  now: () => Date = () => new Date(),
): TrustedFamilyActorContext {
  if (scalar(headers, 'x-canvas-federation-verified') !== '1') return invalid();
  return parseFamilyIssuedHeaders(headers, now);
}
