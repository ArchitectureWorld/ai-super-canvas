import {
  EXPECTED_CANVAS_FEDERATION_SERVICE,
  FAMILY_ISSUED_HEADER_NAMES,
  parseFamilyIssuedHeaders,
} from '@ai-super-canvas/core';

import type { AuthBridgeConfig } from './config.js';

export type FamilyClearState = 'none' | 'clear-session' | 'clear-all';

export interface FamilySessionClient {
  session(input: { credential: string; cookie: string }): Promise<
    | Record<string, string>
    | { clearState: FamilyClearState }
  >;
  probe(credential: string): Promise<void>;
}

interface ClientOptions {
  familyOrigin: AuthBridgeConfig['familyOrigin'];
  now?: () => Date;
  fetch?: typeof globalThis.fetch;
  sessionTimeoutMs?: number;
  serviceTimeoutMs?: number;
}

const MAX_RESPONSE_BYTES = 16 * 1024;
const EXPIRED_COOKIE_SUFFIX = '; Path=/; HttpOnly; SameSite=Strict; Priority=High; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure';
const CLEAR_SESSION_NAMES = [
  'family_ai_web_entry_session_ref',
  'family_ai_web_entry_token',
] as const;
const CLEAR_ALL_NAMES = [
  'family_ai_web_device_ref',
  'family_ai_web_device_credential',
  ...CLEAR_SESSION_NAMES,
] as const;

function protocolFailure(): never {
  throw new Error('AUTH_BRIDGE_FAMILY_PROTOCOL_INVALID');
}

function headersByteLength(headers: Headers): number {
  let length = 0;
  for (const [name, value] of headers) length += Buffer.byteLength(name) + Buffer.byteLength(value) + 4;
  return length;
}

function abortAfter(timeoutMs: number): { signal: AbortSignal; cancel(): void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return { signal: controller.signal, cancel: () => clearTimeout(timer) };
}

async function responseText(response: Response): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        protocolFailure();
      }
      chunks.push(next.value);
    }
  } catch {
    protocolFailure();
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), size));
}

function getSetCookie(response: Response): string[] {
  const values = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [];
  return values;
}

function exactClearCookies(values: readonly string[], names: readonly string[]): boolean {
  if (values.length !== names.length) return false;
  const expected = new Set(names.map((name) => `${name}=${EXPIRED_COOKIE_SUFFIX}`));
  return values.every((value) => expected.delete(value)) && expected.size === 0;
}

async function clearState(response: Response): Promise<FamilyClearState> {
  const body = await responseText(response);
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return 'none';
  }
  if (
    typeof parsed !== 'object'
    || parsed === null
    || Object.keys(parsed).sort().join(',') !== 'category,code,message,retryable'
    || typeof (parsed as { code?: unknown }).code !== 'string'
    || typeof (parsed as { category?: unknown }).category !== 'string'
    || typeof (parsed as { message?: unknown }).message !== 'string'
    || typeof (parsed as { retryable?: unknown }).retryable !== 'boolean'
  ) return 'none';
  const code = (parsed as { code: string }).code;
  const cookies = getSetCookie(response);
  if (
    response.status === 401
    && (code === 'ENTRY_SESSION_INVALID' || code === 'ENTRY_SESSION_EXPIRED')
    && exactClearCookies(cookies, CLEAR_SESSION_NAMES)
  ) return 'clear-session';
  if (
    response.status === 403
    && code === 'DEVICE_REVOKED'
    && exactClearCookies(cookies, CLEAR_ALL_NAMES)
  ) return 'clear-all';
  return 'none';
}

interface TimedResponse { response: Response; cancel(): void; }

async function fetchFamily(
  fetcher: typeof globalThis.fetch,
  timeoutMs: number,
  url: string,
  headers: HeadersInit,
): Promise<TimedResponse> {
  const timeout = abortAfter(timeoutMs);
  try {
    return { response: await fetcher(url, {
      method: 'GET',
      headers,
      redirect: 'error',
      signal: timeout.signal,
    }), cancel: timeout.cancel };
  } catch {
    timeout.cancel();
    throw new Error('AUTH_BRIDGE_FAMILY_UNAVAILABLE');
  }
}

function issuedHeaders(response: Response, now: () => Date): Record<string, string> {
  if (headersByteLength(response.headers) > MAX_RESPONSE_BYTES) protocolFailure();
  const allowed = new Set([...FAMILY_ISSUED_HEADER_NAMES, 'x-family-ai-service-ref']);
  for (const [name] of response.headers) {
    if (name.startsWith('x-family-ai-') && !allowed.has(name)) protocolFailure();
  }
  if (response.headers.get('x-family-ai-service-ref') !== EXPECTED_CANVAS_FEDERATION_SERVICE.serviceRef) {
    protocolFailure();
  }
  const parsed = parseFamilyIssuedHeaders(response.headers, now);
  if (Date.parse(parsed.expiresAt) > now().getTime() + 65_000) protocolFailure();
  const values: Record<string, string> = {};
  for (const name of FAMILY_ISSUED_HEADER_NAMES) {
    const value = response.headers.get(name);
    if (typeof value !== 'string') protocolFailure();
    values[name] = value;
  }
  return values;
}

export function createFamilySessionClient(options: ClientOptions): FamilySessionClient {
  const fetcher = options.fetch ?? globalThis.fetch;
  const now = options.now ?? (() => new Date());
  const sessionTimeoutMs = options.sessionTimeoutMs ?? 2_000;
  const serviceTimeoutMs = options.serviceTimeoutMs ?? 3_000;
  const sessionUrl = `${options.familyOrigin}/api/v1/federation/session`;
  const probeUrl = `${options.familyOrigin}/api/v1/federation/service`;

  return {
    async session(input) {
      const timed = await fetchFamily(fetcher, sessionTimeoutMs, sessionUrl, {
        authorization: `Bearer ${input.credential}`,
        cookie: input.cookie,
      });
      try {
        if (timed.response.status !== 204) return { clearState: await clearState(timed.response) };
        if ((await responseText(timed.response)) !== '') protocolFailure();
        return issuedHeaders(timed.response, now);
      } finally { timed.cancel(); }
    },
    async probe(credential) {
      const timed = await fetchFamily(fetcher, serviceTimeoutMs, probeUrl, {
        authorization: `Bearer ${credential}`,
      });
      try {
      const response = timed.response;
      if (response.status !== 200 || response.headers.get('cache-control') !== 'no-store' || response.headers.get('content-type') !== 'application/json; charset=utf-8') protocolFailure();
      const body = await responseText(response);
      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch {
        return protocolFailure();
      }
      if (
        typeof parsed !== 'object'
        || parsed === null
        || Object.keys(parsed).sort().join(',') !== 'product,protocolVersion,serviceRef,status'
        || (parsed as { protocolVersion?: unknown }).protocolVersion !== 1
        || (parsed as { serviceRef?: unknown }).serviceRef !== EXPECTED_CANVAS_FEDERATION_SERVICE.serviceRef
        || (parsed as { product?: unknown }).product !== EXPECTED_CANVAS_FEDERATION_SERVICE.product
        || (parsed as { status?: unknown }).status !== 'active'
      ) protocolFailure();
      } finally { timed.cancel(); }
    },
  };
}
