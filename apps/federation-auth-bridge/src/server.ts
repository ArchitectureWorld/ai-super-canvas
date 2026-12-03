import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';

import {
  AUTH_BRIDGE_PRODUCTION_IDS,
  createAuthBridgeConfigFromEnvironment,
  type AuthBridgeConfig,
} from './config.js';
import { parseFamilyEntryCookies } from './cookies.js';
import { readProtectedCredential } from './credential.js';
import { createFamilySessionClient } from './family-session-client.js';
import { startAuthBridgeUds } from './socket-lifecycle.js';

export interface AuthBridgeServerInput {
  config: AuthBridgeConfig;
  now?: () => Date;
  fetch?: typeof globalThis.fetch;
}

function send(response: ServerResponse, status: number, headers: Record<string, string> = {}): void {
  response.writeHead(status, { 'cache-control': 'no-store', ...headers });
  response.end();
}

function rawHeaderValues(request: IncomingMessage, name: string): string[] {
  const values: string[] = [];
  for (let index = 0; index < request.rawHeaders.length; index += 2) {
    if (request.rawHeaders[index]?.toLowerCase() === name) values.push(request.rawHeaders[index + 1] ?? '');
  }
  return values;
}

function rawHeader(request: IncomingMessage, name: string): string | undefined {
  const values = rawHeaderValues(request, name);
  if (values.length !== 1 || values[0]!.includes('\r') || values[0]!.includes('\n') || values[0]!.includes('\0')) return undefined;
  return values[0];
}

function unsafeRequestAllowed(request: IncomingMessage): boolean {
  const method = rawHeader(request, 'x-canvas-original-method');
  if (!method) return false;
  if (['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase())) return true;
  return rawHeader(request, 'x-canvas-original-origin') === 'https://gateway-host.tail000000.ts.net:3001'
    && rawHeader(request, 'x-canvas-original-host') === 'gateway-host.tail000000.ts.net:3001'
    && rawHeader(request, 'sec-fetch-site') === 'same-origin';
}

function invalidFraming(request: IncomingMessage): boolean {
  const contentLength = rawHeaderValues(request, 'content-length');
  const transferEncoding = rawHeaderValues(request, 'transfer-encoding');
  return transferEncoding.length !== 0
    || contentLength.length > 1
    || (contentLength.length === 1 && contentLength[0] !== '0');
}

export function createAuthBridgeServer(input: AuthBridgeServerInput): Server {
  const family = createFamilySessionClient({
    familyOrigin: input.config.familyOrigin,
    now: input.now,
    fetch: input.fetch,
    sessionTimeoutMs: input.config.sessionTimeoutMs,
    serviceTimeoutMs: input.config.serviceTimeoutMs,
  });

  return createServer(async (request, response) => {
    if (request.method !== 'GET') return send(response, 404);
    if (invalidFraming(request)) return send(response, 400);
    const path = request.url?.split('?', 1)[0];
    if (path !== '/session' && path !== '/ready') return send(response, 404);
    if (path === '/session' && !unsafeRequestAllowed(request)) {
      return send(response, 403, { 'x-canvas-family-clear-state': 'none' });
    }
    let cookie: string | undefined;
    if (path === '/session') {
      try {
        cookie = parseFamilyEntryCookies(rawHeader(request, 'cookie'));
      } catch {
        return send(response, 401, { 'x-canvas-family-clear-state': 'none' });
      }
    }
    let credential: string;
    try {
      credential = await readProtectedCredential(input.config.credentialPath);
    } catch {
      return send(response, path === '/session' ? 503 : 503, path === '/session' ? { 'x-canvas-family-clear-state': 'none' } : {});
    }
    try {
      if (path === '/ready') {
        await family.probe(credential);
        return send(response, 204);
      }
      const result = await family.session({ credential, cookie: cookie! });
      if ('clearState' in result) {
        return send(response, result.clearState === 'none' ? 503 : result.clearState === 'clear-all' ? 403 : 401, {
          'x-canvas-family-clear-state': result.clearState,
        });
      }
      return send(response, 204, result);
    } catch {
      return send(response, 503, path === '/session' ? { 'x-canvas-family-clear-state': 'none' } : {});
    }
  });
}

async function main(): Promise<void> {
  const config = createAuthBridgeConfigFromEnvironment();
  const server = createAuthBridgeServer({ config });
  const cleanup = await startAuthBridgeUds({ server, config, ids: AUTH_BRIDGE_PRODUCTION_IDS });
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    void cleanup().then(() => { process.exitCode = 0; }).catch(() => { process.exitCode = 1; });
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main().catch(() => process.exitCode = 1);
}
