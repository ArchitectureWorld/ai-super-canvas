import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { FamilyAgentRuntime } from '../packages/ai/src';
import type {
  FamilyRunInvocationContext,
  FamilyTransportDispatchFacts,
} from '../packages/ai/src';
import { SessionService } from '../packages/control-plane/src';
import {
  ActiveRunConflictError,
  createPostgresControlPlaneRepository,
} from '../packages/db/src';
import {
  describeFamilySessionAvailability,
  RESULT_UNCERTAIN_GUIDANCE,
} from '../apps/web/src/components/server-session-state';
import type {
  FamilyFederationClient as FamilyFederationClientType,
} from '../apps/web/src/server/family-federation-client';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required for Family integration evidence');

type Repository = ReturnType<typeof createPostgresControlPlaneRepository>;

interface FixtureIdentity {
  serviceRef: string;
  actorContextRef: string;
  familyRef: string;
  personRef: string;
  agentRef: string;
  assignmentVersion: number;
  contextVersion: number;
}

interface FixtureInvocationBody {
  protocolVersion: 1;
  invocationRef: string;
  correlationRef: string;
  product: 'canvas';
  actorContextRef: string;
  agentRef: string;
  localSessionRef: string;
  externalSessionRef?: string;
  prompt: string;
  timeoutMs: number;
}

interface FixtureRecord {
  requestSha256: string;
  correlationRef: string;
  familyRef: string;
  personRef: string;
  agentRef: string;
  localSessionRef: string;
  externalSessionRef: string | null;
  status: 'accepted' | 'succeeded';
  completedAt: string | null;
  leaseExpiresAt: string | null;
  retryAfter: number | null;
}

type NextPostMode =
  | { kind: 'live' }
  | { kind: 'drop-no-record' }
  | { kind: 'drop-accepted'; leaseOffsetMs: number };

interface CanvasFamilySession {
  identity: FixtureIdentity;
  actor: { accountId: string; authSubject: string };
  sessionId: string;
}

interface PreparedDispatch {
  input: {
    actor: CanvasFamilySession['actor'];
    commandId: string;
    idempotencyKey: string;
    sessionId: string;
    content: string;
    family: {
      product: 'canvas';
      actorContextRef: string;
      familyRef: string;
      personRef: string;
    };
  };
  dispatch: FamilyTransportDispatchFacts;
  context: FamilyRunInvocationContext;
}

function opaqueRef(prefix: string): string {
  return `${prefix}:t-${randomUUID()}`;
}

function transientText(): string {
  return `fixture-${randomBytes(12).toString('hex')}`;
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function countSentinelValues(value: unknown, sentinelHashes: ReadonlySet<string>): number {
  if (typeof value === 'string') return sentinelHashes.has(sha256(value)) ? 1 : 0;
  if (Array.isArray(value)) {
    return value.reduce(
      (count, item) => count + countSentinelValues(item, sentinelHashes),
      0,
    );
  }
  if (value === null || typeof value !== 'object') return 0;
  return Object.values(value as Record<string, unknown>).reduce(
    (count, item) => count + countSentinelValues(item, sentinelHashes),
    0,
  );
}

function canonicalRequestHash(
  identity: FixtureIdentity,
  input: {
    invocationRef: string;
    correlationRef: string;
    agentRef: string;
    localSessionRef: string;
    requestedExternalSessionRef: string | null;
    prompt: string;
    timeoutMs: number;
  },
): string {
  const canonical = {
    protocolVersion: 1,
    invocationRef: input.invocationRef,
    correlationRef: input.correlationRef,
    serviceRef: identity.serviceRef,
    product: 'canvas',
    familyRef: identity.familyRef,
    personRef: identity.personRef,
    agentRef: input.agentRef,
    localSessionRef: input.localSessionRef,
    ...(input.requestedExternalSessionRef === null
      ? {}
      : { externalSessionRef: input.requestedExternalSessionRef }),
    prompt: input.prompt,
    timeoutMs: input.timeoutMs,
  };
  return sha256(JSON.stringify(canonical));
}

async function readBody(request: IncomingMessage): Promise<FixtureInvocationBody> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as FixtureInvocationBody;
}

function json(response: ServerResponse, value: unknown, status = 200): void {
  const encoded = JSON.stringify(value);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(encoded),
  });
  response.end(encoded);
}

class DisposableFamilyFixture {
  readonly #credentialSha256: string;
  readonly #sentinelHashes: ReadonlySet<string>;
  readonly #contexts = new Map<string, FixtureIdentity & {
    active: boolean;
    entitled: boolean;
  }>();
  readonly #records = new Map<string, FixtureRecord>();
  readonly #postModes: NextPostMode[] = [];
  #recoveryBarrier: null | {
    target: number;
    arrived: number;
    promise: Promise<void>;
    release: () => void;
  } = null;
  #nextOutput: string | null = null;
  #server: ReturnType<typeof createServer> | null = null;

  origin = '';
  agentReads = 0;
  postCalls = 0;
  recoveryCalls = 0;
  brokerCalls = 0;
  continuationPosts = 0;
  conflicts = 0;
  revokedRejects = 0;
  existingResponses = 0;

  constructor(input: {
    credentialSha256: string;
    sentinelSha256s: readonly string[];
  }) {
    this.#credentialSha256 = input.credentialSha256;
    this.#sentinelHashes = new Set(input.sentinelSha256s);
  }

  async start(): Promise<void> {
    this.#server = createServer((request, response) => {
      void this.#handle(request, response).catch(() => {
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
    });
    await new Promise<void>((resolve, reject) => {
      this.#server!.once('error', reject);
      this.#server!.listen(0, '127.0.0.1', resolve);
    });
    const address = this.#server.address();
    if (!address || typeof address === 'string') throw new Error('Fixture address missing');
    this.origin = `http://127.0.0.1:${address.port}`;
  }

  async close(): Promise<void> {
    if (!this.#server) return;
    await new Promise<void>((resolve, reject) => {
      this.#server!.close((error) => error ? reject(error) : resolve());
    });
    this.#server = null;
  }

  reset(): void {
    this.#contexts.clear();
    this.#records.clear();
    this.#postModes.length = 0;
    this.agentReads = 0;
    this.postCalls = 0;
    this.recoveryCalls = 0;
    this.brokerCalls = 0;
    this.continuationPosts = 0;
    this.conflicts = 0;
    this.revokedRejects = 0;
    this.existingResponses = 0;
    this.#recoveryBarrier = null;
    this.#nextOutput = null;
  }

  createIdentity(): FixtureIdentity {
    const identity: FixtureIdentity = {
      serviceRef: opaqueRef('service'),
      actorContextRef: opaqueRef('actor-context'),
      familyRef: opaqueRef('family'),
      personRef: opaqueRef('person'),
      agentRef: opaqueRef('agent'),
      assignmentVersion: 1,
      contextVersion: 1,
    };
    this.#contexts.set(identity.actorContextRef, {
      ...identity,
      active: true,
      entitled: true,
    });
    return identity;
  }

  enqueue(mode: NextPostMode): void {
    this.#postModes.push(mode);
  }

  barrierNextRecoveries(target: number): void {
    let release = () => undefined;
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.#recoveryBarrier = { target, arrived: 0, promise, release };
  }

  useTransientOutput(value: string): void {
    this.#nextOutput = value;
  }

  revokeContext(contextRef: string): void {
    const context = this.#contexts.get(contextRef);
    if (context) context.active = false;
  }

  revokeEntitlement(contextRef: string): void {
    const context = this.#contexts.get(contextRef);
    if (context) context.entitled = false;
  }

  evidence(): {
    agentReads: number;
    postCalls: number;
    recoveryCalls: number;
    brokerCalls: number;
    continuationPosts: number;
    conflicts: number;
    revokedRejects: number;
    durableRecords: number;
    retainedSensitiveFields: number;
    retainedSentinelValues: number;
    existingResponses: number;
  } {
    const retainedSensitiveFields = [...this.#records.values()]
      .flatMap((record) => Object.keys(record))
      .filter((key) => /authorization|body|output|prompt|token/i.test(key)).length;
    const retainedSentinelValues = countSentinelValues({
      contexts: [...this.#contexts.values()],
      records: [...this.#records.values()],
      pendingModes: this.#postModes,
      pendingOutput: this.#nextOutput,
    }, this.#sentinelHashes);
    return {
      agentReads: this.agentReads,
      postCalls: this.postCalls,
      recoveryCalls: this.recoveryCalls,
      brokerCalls: this.brokerCalls,
      continuationPosts: this.continuationPosts,
      conflicts: this.conflicts,
      revokedRejects: this.revokedRejects,
      durableRecords: this.#records.size,
      retainedSensitiveFields,
      retainedSentinelValues,
      existingResponses: this.existingResponses,
    };
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const bearer = request.headers.authorization?.replace(/^Bearer /u, '') ?? '';
    if (sha256(bearer) !== this.#credentialSha256) {
      response.writeHead(401);
      response.end();
      return;
    }
    if (request.method === 'GET' && request.url === '/api/v1/federation/agents') {
      this.agentReads += 1;
      const context = this.#context(request.headers['x-family-ai-context-ref']);
      if (!context) return this.#revoked(response);
      return json(response, {
        protocolVersion: 1,
        scope: {
          serviceRef: context.serviceRef,
          product: 'canvas',
          actorContextRef: context.actorContextRef,
          familyRef: context.familyRef,
          personRef: context.personRef,
          assignmentVersion: context.assignmentVersion,
          contextVersion: context.contextVersion,
        },
        agents: [{
          protocolVersion: 1,
          agentRef: context.agentRef,
          displayName: 'Disposable Agent',
          kind: 'agent',
          runtime: 'hermes-local',
          status: 'available',
          capabilities: ['chat'],
          system: false,
          observedAt: new Date().toISOString(),
        }],
      });
    }
    if (request.method === 'POST' && request.url === '/api/v1/federation/invocations') {
      this.postCalls += 1;
      const body = await readBody(request);
      const context = this.#context(body.actorContextRef);
      if (!context || body.agentRef !== context.agentRef) return this.#revoked(response);
      const requestSha256 = canonicalRequestHash(context, {
        invocationRef: body.invocationRef,
        correlationRef: body.correlationRef,
        agentRef: body.agentRef,
        localSessionRef: body.localSessionRef,
        requestedExternalSessionRef: body.externalSessionRef ?? null,
        prompt: body.prompt,
        timeoutMs: body.timeoutMs,
      });
      const existing = this.#records.get(body.invocationRef);
      if (existing) {
        if (existing.requestSha256 !== requestSha256) {
          this.conflicts += 1;
          return json(response, { error: 'conflict' }, 409);
        }
        this.existingResponses += 1;
        return json(response, this.#status(existing, context));
      }
      const mode = this.#postModes.shift() ?? { kind: 'live' as const };
      if (mode.kind === 'drop-no-record') {
        response.destroy();
        return;
      }
      if (body.externalSessionRef !== undefined) this.continuationPosts += 1;
      this.brokerCalls += 1;
      if (mode.kind === 'drop-accepted') {
        const leaseExpiresAt = new Date(Date.now() + mode.leaseOffsetMs).toISOString();
        this.#records.set(body.invocationRef, {
          requestSha256,
          correlationRef: body.correlationRef,
          familyRef: context.familyRef,
          personRef: context.personRef,
          agentRef: body.agentRef,
          localSessionRef: body.localSessionRef,
          externalSessionRef: body.externalSessionRef ?? null,
          status: 'accepted',
          completedAt: null,
          leaseExpiresAt,
          retryAfter: Math.max(1, Math.ceil((Date.parse(leaseExpiresAt) - Date.now()) / 1000)),
        });
        response.destroy();
        return;
      }
      const completedAt = new Date().toISOString();
      const externalSessionRef = body.externalSessionRef ?? opaqueRef('external-session');
      const record: FixtureRecord = {
        requestSha256,
        correlationRef: body.correlationRef,
        familyRef: context.familyRef,
        personRef: context.personRef,
        agentRef: body.agentRef,
        localSessionRef: body.localSessionRef,
        externalSessionRef,
        status: 'succeeded',
        completedAt,
        leaseExpiresAt: null,
        retryAfter: null,
      };
      this.#records.set(body.invocationRef, record);
      const output = this.#nextOutput ?? transientText();
      this.#nextOutput = null;
      return json(response, {
        protocolVersion: 1,
        scope: this.#scope(context, body.agentRef, body.localSessionRef),
        correlationRef: body.correlationRef,
        result: {
          protocolVersion: 1,
          invocationRef: body.invocationRef,
          correlationRef: body.correlationRef,
          status: 'succeeded',
          output,
          completedAt,
          externalSessionRef,
        },
      });
    }
    if (
      request.method === 'GET'
      && request.url?.startsWith('/api/v1/federation/invocations/')
    ) {
      this.recoveryCalls += 1;
      const context = this.#context(request.headers['x-family-ai-context-ref']);
      if (!context) return this.#revoked(response);
      const invocationRef = decodeURIComponent(
        request.url.slice('/api/v1/federation/invocations/'.length),
      );
      const record = this.#records.get(invocationRef);
      if (
        !record
      ) {
        await this.#waitRecoveryBarrier();
        response.writeHead(404);
        response.end();
        return;
      }
      if (
        request.headers['x-family-ai-agent-ref'] !== record.agentRef
        || request.headers['x-family-ai-local-session-ref'] !== record.localSessionRef
      ) {
        response.writeHead(404);
        response.end();
        return;
      }
      return json(response, this.#status(record, context, invocationRef));
    }
    response.writeHead(404);
    response.end();
  }

  #context(value: string | string[] | undefined) {
    if (typeof value !== 'string') return null;
    const context = this.#contexts.get(value);
    return context?.active && context.entitled ? context : null;
  }

  async #waitRecoveryBarrier(): Promise<void> {
    const barrier = this.#recoveryBarrier;
    if (!barrier) return;
    barrier.arrived += 1;
    if (barrier.arrived >= barrier.target) {
      barrier.release();
      this.#recoveryBarrier = null;
    }
    await barrier.promise;
  }

  #revoked(response: ServerResponse): void {
    this.revokedRejects += 1;
    response.writeHead(404);
    response.end();
  }

  #scope(context: FixtureIdentity, agentRef: string, localSessionRef: string) {
    return {
      serviceRef: context.serviceRef,
      product: 'canvas' as const,
      actorContextRef: context.actorContextRef,
      familyRef: context.familyRef,
      personRef: context.personRef,
      agentRef,
      localSessionRef,
    };
  }

  #status(record: FixtureRecord, context: FixtureIdentity, invocationRef?: string) {
    const base = {
      protocolVersion: 1 as const,
      invocationRef: invocationRef ?? [...this.#records.entries()]
        .find(([, candidate]) => candidate === record)?.[0] ?? opaqueRef('invocation'),
      correlationRef: record.correlationRef,
      scope: this.#scope(context, record.agentRef, record.localSessionRef),
    };
    if (record.status === 'accepted') {
      return {
        ...base,
        status: 'accepted' as const,
        leaseExpiresAt: record.leaseExpiresAt!,
        retryAfter: record.retryAfter!,
      };
    }
    return {
      ...base,
      status: 'succeeded' as const,
      externalSessionRef: record.externalSessionRef!,
      completedAt: record.completedAt!,
      outputAvailable: false as const,
    };
  }
}

describe('Family lazy Runtime disposable cross-boundary evidence', () => {
  const repository = createPostgresControlPlaneRepository(databaseUrl);
  let credentialDirectory: string;
  let credentialPath: string;
  let fixture: DisposableFamilyFixture;
  let client: FamilyFederationClientType;
  let appRequire: ReturnType<typeof createRequire>;
  let serverOnlyPath = '';
  let originalServerOnlyModule: NodeJS.Module | undefined;
  let privatePrompt = '';
  let privateOutput = '';
  let ClientError: typeof import(
    '../apps/web/src/server/family-federation-client'
  ).FamilyFederationClientError;

  beforeAll(async () => {
    appRequire = createRequire(new URL('../apps/web/package.json', import.meta.url));
    serverOnlyPath = appRequire.resolve('server-only');
    originalServerOnlyModule = appRequire.cache[serverOnlyPath];
    const Module = appRequire('node:module').Module as typeof import('node:module').Module;
    const serverOnlyStub = new Module(serverOnlyPath);
    serverOnlyStub.filename = serverOnlyPath;
    serverOnlyStub.loaded = true;
    serverOnlyStub.exports = {};
    appRequire.cache[serverOnlyPath] = serverOnlyStub;
    const familyClientModule = await import(
      '../apps/web/src/server/family-federation-client'
    );
    credentialDirectory = await mkdtemp(join(tmpdir(), 'canvas-family-evidence-'));
    credentialPath = join(credentialDirectory, 'service.credential');
    const credential = randomBytes(32).toString('hex');
    privatePrompt = transientText();
    privateOutput = transientText();
    await writeFile(credentialPath, credential, { mode: 0o600 });
    await chmod(credentialPath, 0o600);
    fixture = new DisposableFamilyFixture({
      credentialSha256: sha256(credential),
      sentinelSha256s: [credential, privatePrompt, privateOutput].map(sha256),
    });
    await fixture.start();
    client = new familyClientModule.FamilyFederationClient({
      origin: fixture.origin,
      credentialPath,
      requestTimeoutMs: 1_000,
    });
    ClientError = familyClientModule.FamilyFederationClientError;
  });

  beforeEach(async () => {
    fixture.reset();
    await repository.resetTestData();
  });

  afterAll(async () => {
    await fixture?.close();
    await repository.close();
    if (credentialDirectory) {
      await rm(credentialDirectory, { recursive: true, force: true });
    }
    if (serverOnlyPath) {
      if (originalServerOnlyModule) {
        appRequire.cache[serverOnlyPath] = originalServerOnlyModule;
      } else {
        delete appRequire.cache[serverOnlyPath];
      }
    }
  });

  async function createCanvasSession(
    identity = fixture.createIdentity(),
  ): Promise<CanvasFamilySession> {
    const list = await client.listAgents({
      product: 'canvas',
      actorContextRef: identity.actorContextRef,
      familyRef: identity.familyRef,
      personRef: identity.personRef,
      assignmentVersion: identity.assignmentVersion,
      contextVersion: identity.contextVersion,
      expectedServiceRef: identity.serviceRef,
    });
    const actor = await repository.resolveFamilyAccount({
      familyPersonRef: identity.personRef,
      familyRef: identity.familyRef,
      personDisplayName: 'Disposable Person',
      familyDisplayName: 'Disposable Family',
      familyRole: 'owner',
      contextVersion: identity.contextVersion,
      familyStatus: 'active',
    });
    const root = await repository.prepareFamilyRootSession({
      actor,
      commandId: randomUUID(),
      selectedAgentRef: identity.agentRef,
      title: 'Disposable Session',
      scope: {
        serviceRef: list.scope.serviceRef,
        familyRef: list.scope.familyRef,
        personRef: list.scope.personRef,
        assignmentVersion: list.scope.assignmentVersion,
        contextVersion: list.scope.contextVersion,
      },
      agents: list.agents.map((agent) => ({
        agentRef: agent.agentRef,
        displayName: agent.displayName,
        status: agent.status,
        capabilities: agent.capabilities,
        system: agent.system,
        observedAt: agent.observedAt,
      })),
    });
    return { identity, actor, sessionId: root.sessionId };
  }

  function runInput(session: CanvasFamilySession) {
    return {
      actor: session.actor,
      commandId: randomUUID(),
      idempotencyKey: `fixture-${randomUUID()}`,
      sessionId: session.sessionId,
      content: privatePrompt,
      family: {
        product: 'canvas' as const,
        actorContextRef: session.identity.actorContextRef,
        familyRef: session.identity.familyRef,
        personRef: session.identity.personRef,
      },
    };
  }

  async function prepareDispatch(
    session: CanvasFamilySession,
    requestedAt = new Date().toISOString(),
  ): Promise<PreparedDispatch> {
    const input = runInput(session);
    const prepared = await repository.prepareRun(input);
    const dispatch = await repository.beginFamilyDispatch({
      actor: session.actor,
      runId: prepared.runId,
      requestedAt,
    });
    return {
      input,
      dispatch,
      context: {
        product: 'canvas',
        actorContextRef: session.identity.actorContextRef,
        familyRef: session.identity.familyRef,
        familyPersonRef: session.identity.personRef,
        agentRef: dispatch.agentRef,
        localSessionRef: dispatch.localSessionRef,
      },
    };
  }

  function service(
    targetRepository: Repository = repository,
    now: () => Date = () => new Date(),
  ) {
    let pumpStarts = 0;
    return {
      value: new SessionService(
        targetRepository,
        new FamilyAgentRuntime(client),
        {
          start(): 'started' {
            pumpStarts += 1;
            return 'started';
          },
        },
        client,
        now,
      ),
      pumpStarts: () => pumpStarts,
    };
  }

  it('binds lazily and continues through the same external Family Session', async () => {
    fixture.useTransientOutput(privateOutput);
    const session = await createCanvasSession();
    const controlPlane = service();
    await expect(controlPlane.value.startRun(runInput(session))).resolves.toMatchObject({
      status: 'succeeded',
    });
    await expect(controlPlane.value.startRun(runInput(session))).resolves.toMatchObject({
      status: 'succeeded',
    });

    const transcript = await controlPlane.value.getSessionTranscript({
      actor: session.actor,
      sessionId: session.sessionId,
    });
    expect(transcript.messages.map((message) => message.role)).toEqual([
      'user', 'assistant', 'user', 'assistant',
    ]);
    expect(transcript.gaps).toEqual([]);
    expect(controlPlane.pumpStarts()).toBe(0);
    const stored = await repository.loadSessionSnapshot({
      actor: session.actor,
      sessionId: session.sessionId,
    });
    expect(stored.familySession).toBe(true);
    expect(stored.runtimeRef?.status).toBe('active');
    expect(Boolean(stored.runtimeRef?.externalSessionRef)).toBe(true);
    expect(fixture.evidence()).toMatchObject({
      postCalls: 2,
      brokerCalls: 2,
      continuationPosts: 1,
      retainedSensitiveFields: 0,
      retainedSentinelValues: 0,
    });
  });

  it('replays a bound successful Family command after restart without another POST', async () => {
    fixture.useTransientOutput(privateOutput);
    const session = await createCanvasSession();
    const input = runInput(session);
    const first = await service().value.startRun(input);
    expect(first).toMatchObject({ status: 'succeeded', runId: expect.any(String) });
    const beforeRestart = fixture.evidence();

    const restartedRepository = createPostgresControlPlaneRepository(databaseUrl);
    try {
      const replay = await service(restartedRepository).value.startRun(input);
      expect(replay).toMatchObject({ status: 'succeeded', runId: first.runId });
    } finally {
      await restartedRepository.close();
    }
    expect(fixture.evidence()).toMatchObject({
      postCalls: beforeRestart.postCalls,
      brokerCalls: beforeRestart.brokerCalls,
      retainedSensitiveFields: 0,
      retainedSentinelValues: 0,
    });
  });

  it('deduplicates same-ref POSTs and rejects canonical mismatch before Broker', async () => {
    fixture.useTransientOutput(privateOutput);
    const session = await createCanvasSession();
    const prepared = await prepareDispatch(session);
    const outcomes = await Promise.all([
      client.invoke({ context: prepared.context, dispatch: prepared.dispatch }),
      client.invoke({ context: prepared.context, dispatch: prepared.dispatch }),
    ]);
    expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(['existing', 'live']);
    expect(fixture.evidence()).toMatchObject({
      postCalls: 2,
      brokerCalls: 1,
      durableRecords: 1,
      retainedSensitiveFields: 0,
      retainedSentinelValues: 0,
    });

    const driftedPrompt = transientText();
    const driftedDispatch = {
      ...prepared.dispatch,
      prompt: driftedPrompt,
      requestSha256: canonicalRequestHash(session.identity, {
        ...prepared.dispatch,
        prompt: driftedPrompt,
      }),
    };
    await expect(client.invoke({
      context: prepared.context,
      dispatch: driftedDispatch,
    })).rejects.toBeInstanceOf(ClientError);
    expect(fixture.evidence()).toMatchObject({
      postCalls: 3,
      brokerCalls: 1,
      conflicts: 1,
      retainedSensitiveFields: 0,
      retainedSentinelValues: 0,
    });
  });

  it('covers active/expired recovery, strict no-record windows, manual retry and revocation', async () => {
    fixture.useTransientOutput(privateOutput);
    const active = await prepareDispatch(await createCanvasSession());
    fixture.enqueue({ kind: 'drop-accepted', leaseOffsetMs: 60_000 });
    await expect(client.invoke({ context: active.context, dispatch: active.dispatch }))
      .rejects.toBeInstanceOf(ClientError);
    const activeStatus = await client.recover({
      context: active.context,
      dispatch: active.dispatch,
    });
    expect(activeStatus).toMatchObject({ status: 'accepted', retryAfter: expect.any(Number) });
    if (activeStatus.status !== 'accepted') throw new Error('accepted status required');
    expect(Date.parse(activeStatus.leaseExpiresAt)).toBeGreaterThan(Date.now());
    await repository.reconcileFamilyRun({
      actor: active.input.actor,
      runId: active.dispatch.runId,
      recovery: activeStatus,
    });

    const expired = await prepareDispatch(await createCanvasSession());
    fixture.enqueue({ kind: 'drop-accepted', leaseOffsetMs: -60_000 });
    await expect(client.invoke({ context: expired.context, dispatch: expired.dispatch }))
      .rejects.toBeInstanceOf(ClientError);
    const expiredStatus = await client.recover({
      context: expired.context,
      dispatch: expired.dispatch,
    });
    expect(expiredStatus).toMatchObject({ status: 'accepted', retryAfter: 1 });
    if (expiredStatus.status !== 'accepted') throw new Error('accepted status required');
    expect(Date.parse(expiredStatus.leaseExpiresAt)).toBeLessThan(Date.now());
    await repository.reconcileFamilyRun({
      actor: expired.input.actor,
      runId: expired.dispatch.runId,
      recovery: expiredStatus,
    });

    const beforeWindow = await prepareDispatch(await createCanvasSession());
    fixture.enqueue({ kind: 'drop-no-record' });
    await expect(client.invoke({
      context: beforeWindow.context,
      dispatch: beforeWindow.dispatch,
    })).rejects.toBeInstanceOf(ClientError);
    expect(await client.recover({
      context: beforeWindow.context,
      dispatch: beforeWindow.dispatch,
    })).toEqual({ status: 'not_found' });
    expect(Date.now()).toBeLessThan(Date.parse(beforeWindow.dispatch.uncertainUntil));
    await repository.reconcileFamilyRun({
      actor: beforeWindow.input.actor,
      runId: beforeWindow.dispatch.runId,
      recovery: { status: 'not_found', observedAt: new Date().toISOString() },
    });
    const beforeRetryCounts = fixture.evidence();
    const confirmedBefore = {
      actor: beforeWindow.input.actor,
      runId: beforeWindow.dispatch.runId,
      confirmSameRequest: true,
      family: beforeWindow.input.family,
    };
    await expect(service(repository, () => new Date(
      Date.parse(beforeWindow.dispatch.uncertainUntil) - 1,
    )).value.retryFamilyRunAfterNoRecord(confirmedBefore)).rejects.toMatchObject({
      code: 'family_retry_not_available',
    });
    await expect(service(repository, () => new Date(
      beforeWindow.dispatch.uncertainUntil,
    )).value.retryFamilyRunAfterNoRecord(confirmedBefore)).rejects.toMatchObject({
      code: 'family_retry_not_available',
    });
    expect(fixture.evidence()).toMatchObject({
      postCalls: beforeRetryCounts.postCalls,
      recoveryCalls: beforeRetryCounts.recoveryCalls,
      brokerCalls: beforeRetryCounts.brokerCalls,
    });

    const afterWindow = await prepareDispatch(
      await createCanvasSession(),
      new Date(Date.now() - 200_000).toISOString(),
    );
    fixture.enqueue({ kind: 'drop-no-record' });
    await expect(client.invoke({
      context: afterWindow.context,
      dispatch: afterWindow.dispatch,
    })).rejects.toBeInstanceOf(ClientError);
    expect(await client.recover({
      context: afterWindow.context,
      dispatch: afterWindow.dispatch,
    })).toEqual({ status: 'not_found' });
    expect(Date.now()).toBeGreaterThan(Date.parse(afterWindow.dispatch.uncertainUntil));
    await repository.reconcileFamilyRun({
      actor: afterWindow.input.actor,
      runId: afterWindow.dispatch.runId,
      recovery: { status: 'not_found', observedAt: new Date().toISOString() },
    });
    await expect(service(repository, () => new Date(
      Date.parse(afterWindow.dispatch.uncertainUntil) + 1,
    )).value.retryFamilyRunAfterNoRecord({
      actor: afterWindow.input.actor,
      runId: afterWindow.dispatch.runId,
      confirmSameRequest: true,
      family: afterWindow.input.family,
    })).resolves.toMatchObject({ status: 'succeeded' });

    const entitlementRevoked = await prepareDispatch(await createCanvasSession());
    fixture.revokeEntitlement(entitlementRevoked.context.actorContextRef);
    const brokerBeforeRevocation = fixture.evidence().brokerCalls;
    await expect(client.invoke({
      context: entitlementRevoked.context,
      dispatch: entitlementRevoked.dispatch,
    })).rejects.toBeInstanceOf(ClientError);
    const contextRevoked = await prepareDispatch(await createCanvasSession());
    fixture.revokeContext(contextRevoked.context.actorContextRef);
    await expect(client.invoke({
      context: contextRevoked.context,
      dispatch: contextRevoked.dispatch,
    })).rejects.toBeInstanceOf(ClientError);
    expect(fixture.evidence()).toMatchObject({
      postCalls: 7,
      recoveryCalls: 5,
      brokerCalls: brokerBeforeRevocation,
      revokedRejects: 2,
      retainedSensitiveFields: 0,
      retainedSentinelValues: 0,
    });
  });

  it('lets Family same-ref authority collapse a cross-instance retry race', async () => {
    fixture.useTransientOutput(privateOutput);
    const prepared = await prepareDispatch(
      await createCanvasSession(),
      new Date(Date.now() - 200_000).toISOString(),
    );
    fixture.enqueue({ kind: 'drop-no-record' });
    await expect(client.invoke({
      context: prepared.context,
      dispatch: prepared.dispatch,
    })).rejects.toBeInstanceOf(ClientError);
    expect(await client.recover({
      context: prepared.context,
      dispatch: prepared.dispatch,
    })).toEqual({ status: 'not_found' });
    await repository.reconcileFamilyRun({
      actor: prepared.input.actor,
      runId: prepared.dispatch.runId,
      recovery: { status: 'not_found', observedAt: new Date().toISOString() },
    });
    const retryInput = {
      actor: prepared.input.actor,
      runId: prepared.dispatch.runId,
      confirmSameRequest: true,
      family: prepared.input.family,
    };
    const clock = () => new Date(Date.parse(prepared.dispatch.uncertainUntil) + 1);
    fixture.barrierNextRecoveries(2);
    const results = await Promise.allSettled([
      service(repository, clock).value.retryFamilyRunAfterNoRecord(retryInput),
      service(repository, clock).value.retryFamilyRunAfterNoRecord({ ...retryInput }),
    ]);
    expect(results.some((result) => result.status === 'fulfilled')).toBe(true);
    expect(fixture.evidence()).toMatchObject({
      postCalls: 3,
      recoveryCalls: 3,
      brokerCalls: 1,
      existingResponses: 1,
      retainedSensitiveFields: 0,
      retainedSentinelValues: 0,
    });
  });

  it('recovers after Canvas finalize failure and restart without another POST', async () => {
    fixture.useTransientOutput(privateOutput);
    const session = await createCanvasSession();
    const input = runInput(session);
    const faultRepository = createPostgresControlPlaneRepository(databaseUrl, {
      afterFamilyFinalizeWrite(step) {
        if (step === 'assistant-message') throw new Error('injected-finalize-failure');
      },
    });
    try {
      await expect(service(faultRepository).value.startRun(input))
        .rejects.toThrow('injected-finalize-failure');
    } finally {
      await faultRepository.close();
    }
    expect(fixture.evidence()).toMatchObject({
      postCalls: 1,
      recoveryCalls: 0,
      brokerCalls: 1,
      retainedSensitiveFields: 0,
      retainedSentinelValues: 0,
    });

    const restartedRepository = createPostgresControlPlaneRepository(databaseUrl);
    let recoveredRunId = '';
    try {
      const recovered = await service(restartedRepository).value.startRun(input);
      expect(recovered).toMatchObject({
        status: 'result_unavailable',
      });
      recoveredRunId = recovered.runId;
      const transcript = await service(restartedRepository).value.getSessionTranscript({
        actor: session.actor,
        sessionId: session.sessionId,
      });
      expect(transcript.messages.map((message) => message.role)).toEqual(['user']);
      expect(transcript.gaps).toHaveLength(1);
      expect(describeFamilySessionAvailability({
        reconciliationState: transcript.reconciliationState,
        resultUnavailableSource: 'persisted-gap',
      })).toEqual({ blocksTurns: false, status: '回复未恢复，会话可继续。' });
    } finally {
      await restartedRepository.close();
    }
    const reboundRepository = createPostgresControlPlaneRepository(databaseUrl);
    try {
      await expect(service(reboundRepository).value.startRun(input)).resolves.toMatchObject({
        runId: recoveredRunId,
        status: 'result_unavailable',
      });
    } finally {
      await reboundRepository.close();
    }
    expect(fixture.evidence()).toMatchObject({
      postCalls: 1,
      recoveryCalls: 1,
      brokerCalls: 1,
      retainedSensitiveFields: 0,
      retainedSentinelValues: 0,
    });
  });

  it('keeps expired accepted work blocking and permits only an explicit new Session', async () => {
    const session = await createCanvasSession();
    const controlPlane = service();
    fixture.enqueue({ kind: 'drop-accepted', leaseOffsetMs: -60_000 });
    const input = runInput(session);
    const started = await controlPlane.value.startRun(input);
    expect(started).toMatchObject({
      status: 'reconciling',
    });
    const transcript = await controlPlane.value.getSessionTranscript({
      actor: session.actor,
      sessionId: session.sessionId,
    });
    expect(transcript.reconciliationState).toMatchObject({
      kind: 'family-result-uncertain',
    });
    expect(describeFamilySessionAvailability({
      reconciliationState: transcript.reconciliationState,
      resultUnavailableSource: null,
    })).toEqual({ blocksTurns: true, status: '上次结果仍不确定' });
    expect(RESULT_UNCERTAIN_GUIDANCE).toContain('旧请求不会重放');
    await expect(controlPlane.value.startRun(runInput(session)))
      .rejects.toBeInstanceOf(ActiveRunConflictError);

    const dispatch = await repository.getFamilyDispatchFacts({
      actor: session.actor,
      runId: started.runId,
    });
    await expect(service(repository, () => new Date(
      Date.parse(dispatch.uncertainUntil) + 1,
    )).value.retryFamilyRunAfterNoRecord({
      actor: session.actor,
      runId: started.runId,
      confirmSameRequest: true,
      family: input.family,
    })).resolves.toMatchObject({ status: 'reconciling' });

    const replacement = await createCanvasSession(session.identity);
    expect(replacement.sessionId).not.toBe(session.sessionId);
    expect(fixture.evidence()).toMatchObject({
      postCalls: 1,
      recoveryCalls: 2,
      brokerCalls: 1,
      retainedSensitiveFields: 0,
      retainedSentinelValues: 0,
    });
  });
});
