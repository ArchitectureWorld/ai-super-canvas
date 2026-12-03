import { workAuthorizationVerifyRequestSchema, type WorkAuthorizationVerifyRequest } from '@ai-super-canvas/core';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

export async function readProtectedFamilyCredential(path: string): Promise<string> {
  if (!isAbsolute(path)) throw new Error('FAMILY_AUTHORIZATION_UNAVAILABLE');
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const state = await file.stat();
    if (!state.isFile() || state.uid !== process.getuid?.() || (state.mode & 0o777) !== 0o600 || state.nlink !== 1 || state.size > 4097) throw new Error('Invalid protected file');
    const raw = await file.readFile('utf8');
    const credential = raw.endsWith('\n') ? raw.slice(0, -1) : raw;
    if (!/^[\x21-\x7e]{16,4096}$/.test(credential)) throw new Error('Invalid credential');
    return credential;
  } catch {
    throw new Error('FAMILY_AUTHORIZATION_UNAVAILABLE');
  } finally { await file?.close(); }
}

/** The sole cleartext container peer is pinned to the existing private federation configuration. */
export function familyServiceOrigin(value: string, privateFederationOrigin?: string): URL {
  const origin = new URL(value);
  if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) throw new Error('FAMILY_AUTHORIZATION_UNAVAILABLE');
  const privatePeer = origin.origin === 'http://family:8790' && privateFederationOrigin === origin.origin;
  if (origin.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname) && !privatePeer) throw new Error('FAMILY_AUTHORIZATION_UNAVAILABLE');
  return origin;
}

export function createFamilyAuthorizationVerifier(options: {
  gatewayOrigin: string;
  privateFederationOrigin?: string;
  credential: () => Promise<string>;
  fetch?: typeof fetch;
}) {
  const origin = familyServiceOrigin(options.gatewayOrigin, options.privateFederationOrigin);
  return async (grant: WorkAuthorizationVerifyRequest): Promise<unknown> => {
    const input = workAuthorizationVerifyRequestSchema.parse(grant);
    const credential = await options.credential();
    if (!/^[\x21-\x7e]{16,4096}$/.test(credential)) throw new Error('FAMILY_AUTHORIZATION_UNAVAILABLE');
    const response = await (options.fetch ?? fetch)(new URL('/api/v1/federation/work-authorizations/verify', origin), {
      method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json', authorization: `Bearer ${credential}` },
      body: JSON.stringify(input),
    });
    if (!response.ok) throw new Error('FAMILY_AUTHORIZATION_DENIED');
    return response.json();
  };
}
