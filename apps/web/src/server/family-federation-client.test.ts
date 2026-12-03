import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { execFileSync } from 'node:child_process';
import { constants } from 'node:fs';
import { chmod, link, mkdtemp, open, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RuntimeAdapterError } from '@ai-super-canvas/ai';

vi.mock('server-only', () => ({}));

import {
  FamilyFederationClient,
  FamilyFederationClientError,
  readFamilyServiceCredential,
} from './family-federation-client';

const token = 'canvas-service-token-123456';
const authority = {
  product: 'canvas' as const,
  actorContextRef: 'actor-context:canvas-client',
  familyRef: 'family:canvas-client',
  personRef: 'person:canvas-client',
  assignmentVersion: 7,
  contextVersion: 3,
  expectedServiceRef: 'service:canvas',
};
const dispatch = {
  runId: '550e8400-e29b-41d4-a716-446655440010',
  invocationRef: 'invocation:canvas-client',
  correlationRef: 'correlation:canvas-client',
  requestSha256: 'b0b1a4772507680a05178c9d6f819cc00bcd3fa3bdc071d2c92f72ebb5d53c81',
  serviceRef: authority.expectedServiceRef,
  product: 'canvas' as const,
  familyRef: authority.familyRef,
  personRef: authority.personRef,
  agentRef: 'agent:jarvis',
  localSessionRef: 'local-session:550e8400-e29b-41d4-a716-446655440011',
  requestedExternalSessionRef: null,
  prompt: '  exact prompt  ',
  timeoutMs: 30_000,
  requestedAt: '2026-08-29T00:00:00.000Z',
  uncertainUntil: '2026-08-29T00:01:05.000Z',
};
const context = {
  product: 'canvas' as const,
  actorContextRef: authority.actorContextRef,
  familyRef: authority.familyRef,
  familyPersonRef: authority.personRef,
  agentRef: dispatch.agentRef,
  localSessionRef: dispatch.localSessionRef,
};

const agentList = {
  protocolVersion: 1 as const,
  scope: {
    serviceRef: dispatch.serviceRef,
    product: 'canvas' as const,
    actorContextRef: authority.actorContextRef,
    familyRef: authority.familyRef,
    personRef: authority.personRef,
    assignmentVersion: authority.assignmentVersion,
    contextVersion: authority.contextVersion,
  },
  agents: [{
    protocolVersion: 1 as const,
    agentRef: dispatch.agentRef,
    displayName: 'Jarvis',
    kind: 'agent' as const,
    runtime: 'hermes-local' as const,
    status: 'available' as const,
    capabilities: ['chat'],
    system: true,
    observedAt: '2026-08-29T00:00:00.000Z',
  }],
};

const liveResponse = {
  protocolVersion: 1 as const,
  scope: {
    serviceRef: dispatch.serviceRef,
    product: 'canvas' as const,
    actorContextRef: context.actorContextRef,
    familyRef: context.familyRef,
    personRef: context.familyPersonRef,
    agentRef: context.agentRef,
    localSessionRef: context.localSessionRef,
  },
  correlationRef: dispatch.correlationRef,
  result: {
    protocolVersion: 1 as const,
    invocationRef: dispatch.invocationRef,
    correlationRef: dispatch.correlationRef,
    status: 'succeeded' as const,
    output: 'Family reply',
    completedAt: '2026-08-29T00:00:02.000Z',
    externalSessionRef: 'external-session:canvas-client',
  },
};

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

async function listen(handler: Handler): Promise<{
  origin: string;
  close(): Promise<void>;
}> {
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing fixture address');
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    }),
  };
}

function json(response: ServerResponse, body: unknown, status = 200): void {
  const encoded = JSON.stringify(body);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(encoded),
  });
  response.end(encoded);
}

async function body(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

describe('FamilyFederationClient credential and HTTP boundary', () => {
  let directory: string;
  let credentialPath: string;
  const closeFixtures: Array<() => Promise<void>> = [];

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'canvas-family-client-'));
    credentialPath = join(directory, 'service.token');
    await writeFile(credentialPath, token, { mode: 0o600 });
  });

  afterEach(async () => {
    await Promise.all(closeFixtures.splice(0).map((close) => close()));
    await rm(directory, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it.each([
    ['relative path', 'relative.token'],
    ['NUL path', '/tmp/token\0suffix'],
  ])('rejects an unsafe %s before fetch', async (_name, path) => {
    expect(() => new FamilyFederationClient({
      origin: 'https://family.example',
      credentialPath: path,
    })).toThrow(FamilyFederationClientError);
  });

  it('requires a regular current-UID single-link exact-0600 bounded credential', async () => {
    await expect(readFamilyServiceCredential(directory)).rejects.toBeInstanceOf(
      FamilyFederationClientError,
    );
    await chmod(credentialPath, 0o640);
    await expect(readFamilyServiceCredential(credentialPath)).rejects.toBeInstanceOf(
      FamilyFederationClientError,
    );
    await chmod(credentialPath, 0o600);
    await expect(readFamilyServiceCredential(credentialPath, () => process.getuid!() + 1))
      .rejects.toBeInstanceOf(FamilyFederationClientError);

    const hardlink = join(directory, 'hardlink.token');
    await link(credentialPath, hardlink);
    await expect(readFamilyServiceCredential(credentialPath)).rejects.toBeInstanceOf(
      FamilyFederationClientError,
    );
    await rm(hardlink);

    const symlinkPath = join(directory, 'symlink.token');
    await symlink(credentialPath, symlinkPath);
    await expect(readFamilyServiceCredential(symlinkPath)).rejects.toBeInstanceOf(
      FamilyFederationClientError,
    );
  });

  it('rejects FIFO credentials without waiting for a writer', async () => {
    const fifo = join(directory, 'credential.fifo');
    execFileSync('mkfifo', [fifo]);
    const pending = readFamilyServiceCredential(fifo).then(() => 'accepted', () => 'rejected');
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      pending,
      new Promise<string>((resolve) => { timer = setTimeout(() => resolve('blocked'), 500); }),
    ]);
    clearTimeout(timer);
    if (outcome === 'blocked') {
      // Release an incorrect blocking open before failing; the suite must not leak an fs worker.
      const writer = await open(fifo, constants.O_WRONLY | constants.O_NONBLOCK);
      await writer.close();
      await pending;
    }
    expect(outcome).toBe('rejected');
  });

  it('rejects special permission bits even when rw permission bits are 0600', async () => {
    await chmod(credentialPath, 0o4600);
    await expect(readFamilyServiceCredential(credentialPath)).rejects.toMatchObject({ code: 'FAMILY_FEDERATION_CREDENTIAL_INVALID' });
  });

  it.each([
    ['too short', '123456789012345'],
    ['too large', 'x'.repeat(4097)],
    ['whitespace', 'canvas service token'],
    ['newline', 'canvas-service-token\n'],
    ['control', `canvas-service-${String.fromCharCode(1)}-token`],
    ['non ASCII', 'canvas-service-token-密钥'],
  ])('rejects %s credential content', async (_name, content) => {
    await writeFile(credentialPath, content, { mode: 0o600 });
    await expect(readFamilyServiceCredential(credentialPath)).rejects.toBeInstanceOf(
      FamilyFederationClientError,
    );
  });

  it.each([
    'relative',
    'ftp://family.example',
    'https://test-user:test-password@family.example',
    'https://family.example/base',
    'https://family.example/?query=1',
    'https://family.example/#fragment',
  ])('rejects unsafe Family origin %s', (origin) => {
    expect(() => new FamilyFederationClient({ origin, credentialPath }))
      .toThrow(FamilyFederationClientError);
  });

  it('accepts an independently named DSH descriptor without pretending it is Hermes', async () => {
    const fixture = await listen((_request,response) => json(response,{...agentList,agents:[{...agentList.agents[0],agentRef:'agent:dsh-owner',runtime:'dsh-local',system:false,capabilities:['chat','session-resume']}]}));
    closeFixtures.push(fixture.close);
    const client = new FamilyFederationClient({origin:fixture.origin,credentialPath});
    const list = await client.listAgents(authority);
    expect(list.agents[0]).toMatchObject({agentRef:'agent:dsh-owner',runtime:'dsh-local'});
  });

  it('reads the token for only one request and serializes no config or secret', async () => {
    const authorizations: Array<string | undefined> = [];
    const fixture = await listen((request, response) => {
      authorizations.push(request.headers.authorization);
      json(response, agentList);
    });
    closeFixtures.push(fixture.close);
    const client = new FamilyFederationClient({
      origin: fixture.origin,
      credentialPath,
    });

    await client.listAgents(authority);
    await writeFile(credentialPath, 'replacement-service-token-123', { mode: 0o600 });
    await client.listAgents(authority);

    expect(authorizations).toEqual([
      `Bearer ${token}`,
      'Bearer replacement-service-token-123',
    ]);
    expect(JSON.stringify(client)).toBe('{}');
  });

  it('probes only the compile-time Canvas service with Bearer auth and no person session', async () => {
    const observed: Array<{ method?: string; url?: string; headers: IncomingMessage['headers']; body: string }> = [];
    const fixture = await listen((request, response) => {
      void body(request).then((content) => {
        observed.push({ method: request.method, url: request.url, headers: request.headers, body: content });
        response.setHeader('Cache-Control', 'no-store');
        json(response, { protocolVersion: 1, serviceRef: 'service:canvas', product: 'canvas', status: 'active' });
      });
    });
    closeFixtures.push(fixture.close);
    const client = new FamilyFederationClient({ origin: fixture.origin, credentialPath });
    await expect(client.probeService()).resolves.toEqual({
      protocolVersion: 1, serviceRef: 'service:canvas', product: 'canvas', status: 'active',
    });
    expect(observed).toHaveLength(1);
    expect(observed[0]).toMatchObject({ method: 'GET', url: '/api/v1/federation/service', body: '' });
    expect(observed[0]!.headers.authorization).toBe(`Bearer ${token}`);
    expect(observed[0]!.headers.cookie).toBeUndefined();
    expect(observed[0]!.headers['x-family-ai-context-ref']).toBeUndefined();
  });

  it.each([
    ['another active Canvas service', { protocolVersion: 1, serviceRef: 'service:other', product: 'canvas', status: 'active' }],
    ['valid ME service', { protocolVersion: 1, serviceRef: 'service:me', product: 'me', status: 'active' }],
    ['revoked service', { protocolVersion: 1, serviceRef: 'service:canvas', product: 'canvas', status: 'revoked' }],
    ['extra private property', { protocolVersion: 1, serviceRef: 'service:canvas', product: 'canvas', status: 'active', private: token }],
  ])('rejects service probe for %s', async (_name, payload) => {
    const fixture = await listen((_request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      json(response, payload);
    });
    closeFixtures.push(fixture.close);
    const client = new FamilyFederationClient({ origin: fixture.origin, credentialPath });
    await expect(client.probeService()).rejects.toMatchObject({ code: 'FAMILY_FEDERATION_PROTOCOL_INVALID' });
  });

  it('rechecks a changed credential on each probe and rejects newly unauthorized content', async () => {
    const authorizations: Array<string | undefined> = [];
    const fixture = await listen((request, response) => {
      authorizations.push(request.headers.authorization);
      response.setHeader('Cache-Control', 'no-store');
      json(response, { protocolVersion: 1, serviceRef: 'service:canvas', product: 'canvas', status: 'active' },
        request.headers.authorization === `Bearer ${token}` ? 200 : 401);
    });
    closeFixtures.push(fixture.close);
    const client = new FamilyFederationClient({ origin: fixture.origin, credentialPath });
    await client.probeService();
    await writeFile(credentialPath, 'different-service-token-123456');
    await expect(client.probeService()).rejects.toBeInstanceOf(FamilyFederationClientError);
    expect(authorizations).toEqual([`Bearer ${token}`, 'Bearer different-service-token-123456']);
  });

  it.each([
    ['non-200 success', 201, 'application/json; charset=utf-8', 'no-store'],
    ['wrong MIME', 200, 'text/html', 'no-store'],
    ['cacheable response', 200, 'application/json; charset=utf-8', 'public'],
    ['redirect', 302, 'application/json; charset=utf-8', 'no-store'],
    ['revoked credential', 401, 'application/json; charset=utf-8', 'no-store'],
    ['unavailable Family', 503, 'application/json; charset=utf-8', 'no-store'],
  ] as const)('fails the service probe for %s', async (_name, status, contentType, cacheControl) => {
    const fixture = await listen((_request, response) => {
      response.writeHead(status, { 'Content-Type': contentType, 'Cache-Control': cacheControl, Location: '/redirect' });
      response.end(JSON.stringify({ protocolVersion: 1, serviceRef: 'service:canvas', product: 'canvas', status: 'active' }));
    });
    closeFixtures.push(fixture.close);
    const client = new FamilyFederationClient({ origin: fixture.origin, credentialPath });
    await expect(client.probeService()).rejects.toBeInstanceOf(FamilyFederationClientError);
  });

  it('rejects a missing or unsafe credential before sending a service probe', async () => {
    let calls = 0;
    const fixture = await listen((_request, response) => { calls += 1; json(response, {}); });
    closeFixtures.push(fixture.close);
    const client = new FamilyFederationClient({ origin: fixture.origin, credentialPath });
    await chmod(credentialPath, 0o644);
    await expect(client.probeService()).rejects.toMatchObject({ code: 'FAMILY_FEDERATION_CREDENTIAL_INVALID' });
    await rm(credentialPath);
    await expect(client.probeService()).rejects.toMatchObject({ code: 'FAMILY_FEDERATION_CREDENTIAL_INVALID' });
    expect(calls).toBe(0);
  });

  it('keeps the service probe deadline active while consuming a stalled response body', async () => {
    const fixture = await listen((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.write('{');
    });
    closeFixtures.push(fixture.close);
    const client = new FamilyFederationClient({ origin: fixture.origin, credentialPath, requestTimeoutMs: 50 });
    await expect(client.probeService()).rejects.toBeInstanceOf(FamilyFederationClientError);
  });

  it('cancels a rejected probe response instead of retaining a stalled upstream connection', async () => {
    let responseUnderTest: ServerResponse | undefined;
    let closed = false;
    const fixture = await listen((_request, response) => {
      responseUnderTest = response;
      response.once('close', () => { closed = true; });
      response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
      response.write('invalid and never ending');
    });
    closeFixtures.push(fixture.close);
    const client = new FamilyFederationClient({ origin: fixture.origin, credentialPath });
    try {
      await expect(client.probeService()).rejects.toBeInstanceOf(FamilyFederationClientError);
      await expect.poll(() => closed, { timeout: 500 }).toBe(true);
    } finally {
      responseUnderTest?.destroy();
    }
  });

  it('sends only scoped headers and an exact invocation body', async () => {
    const seen: Array<{ url?: string; method?: string; headers: IncomingMessage['headers']; body: string }> = [];
    const fixture = await listen((request, response) => {
      void body(request).then((requestBody) => {
        seen.push({ url: request.url, method: request.method, headers: request.headers, body: requestBody });
        json(response, liveResponse);
      });
    });
    closeFixtures.push(fixture.close);
    const client = new FamilyFederationClient({
      origin: fixture.origin,
      credentialPath,
      requestTimeoutMs: 100,
    });
    await client.invoke({ context, dispatch });

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      url: '/api/v1/federation/invocations',
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json; charset=utf-8',
      },
    });
    expect(JSON.parse(seen[0]!.body)).toEqual({
      protocolVersion: 1,
      invocationRef: dispatch.invocationRef,
      correlationRef: dispatch.correlationRef,
      product: 'canvas',
      actorContextRef: context.actorContextRef,
      agentRef: dispatch.agentRef,
      localSessionRef: dispatch.localSessionRef,
      prompt: dispatch.prompt,
      timeoutMs: dispatch.timeoutMs,
    });
  });

  it('rejects hostile outbound intent before credential read or HTTP POST', async () => {
    let requests = 0;
    const fixture = await listen((_request, response) => {
      requests += 1;
      json(response, liveResponse);
    });
    closeFixtures.push(fixture.close);
    await chmod(credentialPath, 0o000);
    const client = new FamilyFederationClient({ origin: fixture.origin, credentialPath });
    await expect(client.invoke({
      context,
      dispatch: { ...dispatch, prompt: '   ' },
    })).rejects.toBeInstanceOf(RuntimeAdapterError);
    expect(requests).toBe(0);
  });

  it('maps existing POST and recovery GET without replaying an invocation', async () => {
    const methods: string[] = [];
    const accepted = {
      protocolVersion: 1 as const,
      invocationRef: dispatch.invocationRef,
      correlationRef: dispatch.correlationRef,
      scope: liveResponse.scope,
      status: 'accepted' as const,
      leaseExpiresAt: '2026-08-29T00:00:30.000Z',
      retryAfter: 2,
    };
    const succeeded = {
      protocolVersion: 1 as const,
      invocationRef: dispatch.invocationRef,
      correlationRef: dispatch.correlationRef,
      scope: liveResponse.scope,
      status: 'succeeded' as const,
      externalSessionRef: liveResponse.result.externalSessionRef,
      completedAt: liveResponse.result.completedAt,
      outputAvailable: false as const,
    };
    const fixture = await listen((request, response) => {
      methods.push(request.method ?? '');
      if (request.method === 'POST') json(response, accepted);
      else json(response, succeeded);
    });
    closeFixtures.push(fixture.close);
    const client = new FamilyFederationClient({ origin: fixture.origin, credentialPath });
    await expect(client.invoke({ context, dispatch })).resolves.toEqual({
      kind: 'existing',
      status: accepted,
    });
    await expect(client.recover({ context, dispatch })).resolves.toEqual(succeeded);
    expect(methods).toEqual(['POST', 'GET']);
  });

  it('maps a scoped recovery 404 to not_found without a POST', async () => {
    const methods: string[] = [];
    const fixture = await listen((request, response) => {
      methods.push(request.method ?? '');
      response.writeHead(404);
      response.end();
    });
    closeFixtures.push(fixture.close);
    const client = new FamilyFederationClient({ origin: fixture.origin, credentialPath });
    await expect(client.recover({ context, dispatch })).resolves.toEqual({ status: 'not_found' });
    expect(methods).toEqual(['GET']);
  });

  it.each([
    ['serviceRef', { ...liveResponse.scope, serviceRef: 'service:other' }],
    ['product', { ...liveResponse.scope, product: 'me' as 'canvas' }],
    ['actorContextRef', { ...liveResponse.scope, actorContextRef: 'actor-context:other' }],
    ['familyRef', { ...liveResponse.scope, familyRef: 'family:other' }],
    ['personRef', { ...liveResponse.scope, personRef: 'person:other' }],
    ['agentRef', { ...liveResponse.scope, agentRef: 'agent:other' }],
    ['localSessionRef', {
      ...liveResponse.scope,
      localSessionRef: 'local-session:550e8400-e29b-41d4-a716-446655440099',
    }],
  ])('rejects invocation %s scope mismatch at the HTTP client boundary', async (
    _field,
    scope,
  ) => {
    const fixture = await listen((_request, response) => json(response, {
      ...liveResponse,
      scope,
    }));
    closeFixtures.push(fixture.close);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const client = new FamilyFederationClient({ origin: fixture.origin, credentialPath });
    await expect(client.invoke({ context, dispatch })).rejects.toBeInstanceOf(
      FamilyFederationClientError,
    );
    const logs = JSON.stringify(logged.mock.calls);
    expect(logs).not.toContain(token);
    expect(logs).not.toContain(dispatch.prompt);
    expect(logs).not.toContain(liveResponse.result.output);
  });

  it.each([
    ['redirect', (response: ServerResponse) => {
      response.writeHead(302, { Location: '/private' }); response.end();
    }],
    ['wrong MIME', (response: ServerResponse) => {
      response.writeHead(200, { 'Content-Type': 'application/json' }); response.end('{}');
    }],
    ['oversize', (response: ServerResponse) => {
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end('x'.repeat(65_537));
    }],
    ['truncated', (response: ServerResponse) => {
      response.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': '100',
      });
      response.end('{}');
    }],
  ] as const)('fails closed for %s responses', async (_name, respond) => {
    const fixture = await listen((_request, response) => respond(response));
    closeFixtures.push(fixture.close);
    const client = new FamilyFederationClient({
      origin: fixture.origin,
      credentialPath,
      requestTimeoutMs: 100,
    });
    await expect(client.listAgents(authority)).rejects.toBeInstanceOf(
      FamilyFederationClientError,
    );
  });

  it('aborts a request at the configured deadline', async () => {
    const fixture = await listen(() => undefined);
    closeFixtures.push(fixture.close);
    const client = new FamilyFederationClient({
      origin: fixture.origin,
      credentialPath,
      requestTimeoutMs: 25,
    });
    await expect(client.listAgents(authority)).rejects.toMatchObject({
      code: 'FAMILY_FEDERATION_UNAVAILABLE',
    });
  });

  it.each([
    ['extra field', { ...agentList, private: token }],
    ['service', { ...agentList, scope: { ...agentList.scope, serviceRef: 'service:other' } }],
    ['product', { ...agentList, scope: { ...agentList.scope, product: 'me' } }],
    ['context', { ...agentList, scope: { ...agentList.scope, actorContextRef: 'actor-context:other' } }],
    ['family', { ...agentList, scope: { ...agentList.scope, familyRef: 'family:other' } }],
    ['person', { ...agentList, scope: { ...agentList.scope, personRef: 'person:other' } }],
    ['assignment rollback', { ...agentList, scope: { ...agentList.scope, assignmentVersion: 6 } }],
    ['context rollback', { ...agentList, scope: { ...agentList.scope, contextVersion: 2 } }],
  ])('rejects Agent list %s mismatch without logging secrets', async (_name, payload) => {
    const fixture = await listen((_request, response) => json(response, payload));
    closeFixtures.push(fixture.close);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const client = new FamilyFederationClient({ origin: fixture.origin, credentialPath });
    await expect(client.listAgents(authority)).rejects.toBeInstanceOf(
      FamilyFederationClientError,
    );
    expect(JSON.stringify(logged.mock.calls)).not.toContain(token);
  });
});
