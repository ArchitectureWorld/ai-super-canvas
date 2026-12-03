import {
  FAMILY_BROWSER_COOKIE_NAMES,
  FAMILY_ENTRY_COOKIE_NAMES,
} from '@ai-super-canvas/core';

const MAX_COOKIE_BYTES = 8_192;

function invalid(): never {
  throw new Error('AUTH_BRIDGE_COOKIE_INVALID');
}

function decodeCookieValue(value: string): string {
  try {
    const decoded = decodeURIComponent(value);
    if (
      decoded.length === 0
      || /[\0\r\n]/u.test(decoded)
      || /[\0\r\n]/u.test(value)
    ) invalid();
    return decoded;
  } catch {
    return invalid();
  }
}

export function parseFamilyEntryCookies(header: string | undefined): string {
  if (
    typeof header !== 'string'
    || Buffer.byteLength(header, 'utf8') > MAX_COOKIE_BYTES
    || /[\0\r\n]/u.test(header)
  ) invalid();

  const values = new Map<string, string>();
  for (const candidate of header.split(';')) {
    const separator = candidate.indexOf('=');
    if (separator <= 0) invalid();
    const name = candidate.slice(0, separator).trim();
    const encodedValue = candidate.slice(separator + 1).trim();
    if (!name || !encodedValue || name !== candidate.slice(0, separator).trim()) invalid();
    if ((FAMILY_BROWSER_COOKIE_NAMES as readonly string[]).includes(name)) {
      if (values.has(name)) invalid();
      values.set(name, decodeCookieValue(encodedValue));
    }
  }

  const entrySessionRef = values.get(FAMILY_ENTRY_COOKIE_NAMES.entrySessionRef);
  const entryToken = values.get(FAMILY_ENTRY_COOKIE_NAMES.entryToken);
  if (!entrySessionRef || !entryToken) invalid();
  return `${FAMILY_ENTRY_COOKIE_NAMES.entrySessionRef}=${encodeURIComponent(entrySessionRef)}; ${FAMILY_ENTRY_COOKIE_NAMES.entryToken}=${encodeURIComponent(entryToken)}`;
}
