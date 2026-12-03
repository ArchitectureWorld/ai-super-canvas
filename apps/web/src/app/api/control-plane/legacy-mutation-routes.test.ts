import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getControlPlane,
  getLocalActorContext,
  localAuthSubject,
  resolveFamilyActorContext,
} from '@/server/control-plane';
import {
  familyActorContextForRequest,
  guardFamilyAccountProjection,
} from '@/server/family-actor-context';

import { POST as postBootstrap } from './bootstrap/route';
import { POST as postSessionRun } from './sessions/[sessionId]/runs/route';
import { POST as postSession } from './sessions/route';

vi.mock('@/server/control-plane', () => ({
  getControlPlane: vi.fn(),
  getLocalActorContext: vi.fn(),
  localAuthSubject: vi.fn(),
  resolveFamilyActorContext: vi.fn(),
}));

vi.mock('@/server/family-actor-context', async (importOriginal) => {
  const actual = await importOriginal<
    typeof import('@/server/family-actor-context')
  >();
  return {
    ...actual,
    familyActorContextForRequest: vi.fn(actual.familyActorContextForRequest),
    guardFamilyAccountProjection: vi.fn(actual.guardFamilyAccountProjection),
  };
});

const sessionId = '550e8400-e29b-41d4-a716-446655440004';
const actor = {
  accountId: '550e8400-e29b-41d4-a716-446655440003',
  authSubject: 'local:legacy-control-plane',
};
const startRun = vi.fn(async () => ({
  runId: '550e8400-e29b-41d4-a716-446655440005',
  status: 'queued' as const,
}));
const createRootSession = vi.fn(async () => ({
  sessionId,
  nodeId: '550e8400-e29b-41d4-a716-446655440006',
  status: 'active' as const,
}));
const bootstrapLocalAlpha = vi.fn();
const controlPlaneLoader = vi.mocked(getControlPlane);
const localActorLoader = vi.mocked(getLocalActorContext);
const localSubjectLoader = vi.mocked(localAuthSubject);
const familyActorResolver = vi.mocked(resolveFamilyActorContext);
const familyContextParser = vi.mocked(familyActorContextForRequest);
const familyProjectionGuard = vi.mocked(guardFamilyAccountProjection);

function familyHeaders(): Record<string, string> {
  return {
    'x-canvas-federation-verified': '1',
    'x-family-ai-context-ref': 'actor-context:legacy-retirement',
    'x-family-ai-family-ref': 'family:legacy-retirement',
    'x-family-ai-person-ref': 'person:legacy-retirement',
    'x-family-ai-device-ref': 'device:legacy-retirement',
    'x-family-ai-person-display-name-b64': '566h55CG5ZGY',
    'x-family-ai-family-display-name-b64': '5rWL6K-V5a625bqt',
    'x-family-ai-roles': 'owner,family_admin',
    'x-family-ai-assignment-version': '9',
    'x-family-ai-context-version': '3',
    'x-family-ai-context-expires-at': '2099-01-01T00:00:00.000Z',
  };
}

function mutationRequest(headers: Record<string, string>): Request {
  return new Request('http://canvas.test/api/control-plane/legacy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({
      commandId: '550e8400-e29b-41d4-a716-446655440000',
      workflowId: '550e8400-e29b-41d4-a716-446655440001',
      agentBindingId: '550e8400-e29b-41d4-a716-446655440002',
      idempotencyKey: 'legacy-retirement',
      title: 'legacy',
      content: 'must never be persisted',
    }),
  });
}

type LegacyMutationDispatch = (
  request: Request,
  readParams: () => number,
) => Promise<Response>;

const mutations: ReadonlyArray<readonly [string, LegacyMutationDispatch]> = [
  ['bootstrap POST', (request) => postBootstrap(request)],
  ['sessions POST', (request) => postSession(request)],
  ['sessions/:sessionId/runs POST', (request, readParams) => {
    const context = {} as { params: Promise<{ sessionId: string }> };
    Object.defineProperty(context, 'params', {
      get() {
        readParams();
        return Promise.resolve({ sessionId });
      },
    });
    return postSessionRun(request, context);
  }],
];

beforeEach(() => {
  vi.clearAllMocks();
  controlPlaneLoader.mockResolvedValue({
    service: { bootstrapLocalAlpha, createRootSession, startRun },
    repository: {},
  } as never);
  localActorLoader.mockResolvedValue(actor);
  localSubjectLoader.mockReturnValue(actor.authSubject);
  familyActorResolver.mockResolvedValue(actor);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('retired legacy control-plane mutation routes', () => {
  it.each(['production', 'development'] as const)(
    'returns fixed 404 before every mutation input or loader in %s',
    async (environment) => {
      vi.stubEnv('NODE_ENV', environment);
      for (const [, dispatch] of mutations) {
        for (const headers of [{}, familyHeaders()]) {
          const request = mutationRequest(headers);
          const readJson = vi.spyOn(request, 'json');
          const readText = vi.spyOn(request, 'text');
          const readHeader = vi.spyOn(request.headers, 'get');
          let paramsRead = 0;

          const response = await dispatch(request, () => ++paramsRead);

          expect(response.status).toBe(404);
          expect(response.headers.get('cache-control')).toBe('no-store');
          await expect(response.json()).resolves.toEqual({
            error: {
              code: 'not_found',
              message: 'Resource not found',
              retryable: false,
            },
          });
          expect(paramsRead).toBe(0);
          expect(readJson).not.toHaveBeenCalled();
          expect(readText).not.toHaveBeenCalled();
          expect(readHeader).not.toHaveBeenCalled();
        }
      }

      expect(familyContextParser).not.toHaveBeenCalled();
      expect(familyProjectionGuard).not.toHaveBeenCalled();
      expect(localSubjectLoader).not.toHaveBeenCalled();
      expect(localActorLoader).not.toHaveBeenCalled();
      expect(familyActorResolver).not.toHaveBeenCalled();
      expect(controlPlaneLoader).not.toHaveBeenCalled();
      expect(bootstrapLocalAlpha).not.toHaveBeenCalled();
      expect(createRootSession).not.toHaveBeenCalled();
      expect(startRun).not.toHaveBeenCalled();
    },
  );

  it('retains the legacy Session route contract only in exact test', async () => {
    vi.stubEnv('NODE_ENV', 'test');
    const request = new Request('http://canvas.test/api/control-plane/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        commandId: '550e8400-e29b-41d4-a716-446655440000',
        workflowId: '550e8400-e29b-41d4-a716-446655440001',
        agentBindingId: '550e8400-e29b-41d4-a716-446655440002',
        title: 'legacy',
      }),
    });

    const response = await postSession(request);

    expect(response.status).toBe(201);
    expect(localActorLoader).toHaveBeenCalledOnce();
    expect(controlPlaneLoader).toHaveBeenCalledOnce();
    expect(createRootSession).toHaveBeenCalledExactlyOnceWith({
      actor,
      commandId: '550e8400-e29b-41d4-a716-446655440000',
      workflowId: '550e8400-e29b-41d4-a716-446655440001',
      agentBindingId: '550e8400-e29b-41d4-a716-446655440002',
      title: 'legacy',
    });
  });

  it('keeps the production route surface free of legacy mutation loaders', async () => {
    const root = fileURLToPath(new URL('.', import.meta.url));
    const routeFiles = (await readdir(root, { recursive: true }))
      .filter((path) => path.endsWith('route.ts'))
      .sort();
    const inventory: string[] = [];
    const forbidden = /bootstrapLocalAlpha|DeterministicFake|getControlPlane|getLocalActorContext|localAuthSubject|resolveFamilyActorContext|familyActorContextForRequest|guardFamilyAccountProjection/;

    for (const path of routeFiles) {
      const source = await readFile(`${root}/${path}`, 'utf8');
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        const exportedMutation = new RegExp(
          `export (?:(?:async )?function ${method}\\b|const ${method}\\b)`,
        );
        if (exportedMutation.test(source)) {
          inventory.push(`${path}:${method}`);
          expect(source).not.toMatch(forbidden);
        }
      }
    }

    expect(inventory).toEqual([
      'bootstrap/route.ts:POST',
      'sessions/[sessionId]/runs/route.ts:POST',
      'sessions/route.ts:POST',
    ]);
  });
});
