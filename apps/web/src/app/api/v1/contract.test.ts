import type { ActorContext } from '@ai-super-canvas/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthorizationError } from '@ai-super-canvas/db';

import {
  bootstrapLocalAlphaActorWith,
  localAlphaAuthSubject,
} from '@/server/local-alpha-actor';

import {
  makeV1BootstrapHandler,
  makeV1CreateSessionHandler,
  makeV1RunEventsHandler,
  makeV1StartRunHandler,
} from './handlers';
import { POST as postLocalAlphaBootstrap } from './local-alpha/bootstrap/route';
import { POST as postOldWorkflowSession } from './workflows/[workflowId]/sessions/route';
import { POST as postOldControlPlaneSession } from '../control-plane/sessions/route';

const commandId = '550e8400-e29b-41d4-a716-446655440000';
const workflowId = '550e8400-e29b-41d4-a716-446655440001';
const agentBindingId = '550e8400-e29b-41d4-a716-446655440002';
const sessionId = '550e8400-e29b-41d4-a716-446655440003';
const runId = '550e8400-e29b-41d4-a716-446655440004';
const actor: ActorContext = {
  accountId: '550e8400-e29b-41d4-a716-446655440005',
  authSubject: 'local:local-owner',
};

function jsonRequest(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request('http://127.0.0.1:3000/api/v1/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

function familyHeaders(): Record<string, string> {
  return {
    'x-canvas-federation-verified': '1',
    'x-family-ai-context-ref': 'actor-context:v1-contract',
    'x-family-ai-family-ref': 'family:v1-contract',
    'x-family-ai-person-ref': 'person:v1-contract',
    'x-family-ai-device-ref': 'device:v1-contract',
    'x-family-ai-person-display-name-b64': '566h55CG5ZGY',
    'x-family-ai-family-display-name-b64': '5rWL6K-V5a625bqt',
    'x-family-ai-roles': 'owner,family_admin',
    'x-family-ai-assignment-version': '7',
    'x-family-ai-context-version': '3',
    'x-family-ai-context-expires-at': '2099-01-01T00:00:00.000Z',
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('v1 local-alpha actor boundary', () => {
  it('derives the actor only from APP_OWNER_ID and uses a replayable command UUID', async () => {
    const service = {
      bootstrapLocalAlpha: vi.fn(async (input: {
        authSubject: string;
        commandId: string;
        displayName?: string;
      }) => {
        void input;
        return {
          accountId: actor.accountId,
          agentId: 'agent-1',
          agentBindingId,
          workspaceId: 'workspace-1',
          workflowId,
          trunkRevisionId: 'revision-1',
        };
      }),
    };

    const first = await bootstrapLocalAlphaActorWith(service, {
      APP_OWNER_ID: ' local-owner ',
    });
    const second = await bootstrapLocalAlphaActorWith(service, {
      APP_OWNER_ID: 'local-owner',
    });

    expect(first.actor).toEqual(actor);
    expect(second.actor).toEqual(actor);
    expect(service.bootstrapLocalAlpha).toHaveBeenCalledTimes(2);
    const firstCommandId = service.bootstrapLocalAlpha.mock.calls[0]?.[0].commandId;
    const secondCommandId = service.bootstrapLocalAlpha.mock.calls[1]?.[0].commandId;
    expect(firstCommandId).toMatch(/^[0-9a-f-]{36}$/);
    expect(secondCommandId).toBe(firstCommandId);
    expect(localAlphaAuthSubject({})).toBe('local:local-owner');
  });

  it('makes local-alpha helpers unreachable in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const service = { bootstrapLocalAlpha: vi.fn() };

    expect(() => localAlphaAuthSubject({ APP_OWNER_ID: 'owner' }))
      .toThrow(AuthorizationError);
    await expect(bootstrapLocalAlphaActorWith(service, { APP_OWNER_ID: 'owner' }))
      .rejects.toBeInstanceOf(AuthorizationError);
    expect(service.bootstrapLocalAlpha).not.toHaveBeenCalled();
  });

  it('returns a fixed 404 from the local-alpha bootstrap endpoint in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const response = await postLocalAlphaBootstrap(jsonRequest({}));

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      error: { code: 'CANVAS_RESOURCE_NOT_FOUND' },
    });
  });
});

describe('retired internal-ID Session creation routes', () => {
  it.each([
    ['workflow route', (input: Request) => postOldWorkflowSession(input, {
      params: Promise.resolve({ workflowId }),
    })],
    ['control-plane route', (input: Request) => postOldControlPlaneSession(input)],
  ] as const)('returns production 404 before body or internal IDs on %s', async (
    _name,
    dispatch,
  ) => {
    vi.stubEnv('NODE_ENV', 'production');
    const input = jsonRequest({
      commandId,
      workflowId,
      agentBindingId,
      accountId: actor.accountId,
      title: 'forged',
    });
    const readBody = vi.spyOn(input, 'json');
    const response = await dispatch(input);
    expect(response.status).toBe(404);
    expect(readBody).not.toHaveBeenCalled();
  });
});

describe('v1 persisted Session HTTP contract', () => {
  it('fails closed before actor/service dispatch in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const service = {
      createRootSession: vi.fn(async () => ({
        sessionId,
        nodeId: 'node-1',
        status: 'active' as const,
      })),
    };
    const loadActor = vi.fn(async () => actor);
    const handler = makeV1CreateSessionHandler({ service, loadActor });
    const body = { commandId, agentBindingId, title: '主会话' };

    for (const [headers, status, code] of [
      [{}, 401, 'FAMILY_CONTEXT_INVALID'],
      [{ 'x-canvas-federation-verified': '1' }, 401, 'FAMILY_CONTEXT_INVALID'],
    ] as const) {
      const response = await handler(
        jsonRequest(body, headers),
        { workflowId },
      );
      expect(response.status).toBe(status);
      await expect(response.json()).resolves.toMatchObject({
        ok: false,
        error: { code },
      });
    }
    expect(loadActor).not.toHaveBeenCalled();
    expect(service.createRootSession).not.toHaveBeenCalled();

    const verified = await handler(
      jsonRequest(body, familyHeaders()),
      { workflowId },
    );
    expect(verified.status).toBe(201);
    expect(loadActor).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      personRef: 'person:v1-contract',
      personDisplayName: '管理员',
      familyDisplayName: '测试家庭',
      contextVersion: 3,
    }));
    expect(service.createRootSession).toHaveBeenCalledOnce();
  });

  it('accepts only an empty bootstrap body and returns the public envelope', async () => {
    const bootstrapActor = vi.fn(async () => ({
      actor,
      bootstrap: {
        accountId: actor.accountId,
        agentId: 'agent-1',
        agentBindingId,
        workspaceId: 'workspace-1',
        workflowId,
        trunkRevisionId: 'revision-1',
      },
    }));
    const handler = makeV1BootstrapHandler({ bootstrapActor });

    const response = await handler(jsonRequest({}));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      data: expect.objectContaining({ workflowId, agentBindingId }),
    });
    expect(bootstrapActor).toHaveBeenCalledOnce();

    const forged = await handler(jsonRequest({ accountId: actor.accountId }));
    expect(forged.status).toBe(400);
    await expect(forged.json()).resolves.toMatchObject({
      ok: false,
      error: {
        code: 'CANVAS_INVALID_REQUEST',
        category: 'validation',
        retryable: false,
        requestId: expect.stringMatching(/^request:/),
      },
    });
  });

  it('takes workflow and actor identity from trusted server boundaries', async () => {
    const service = {
      createRootSession: vi.fn(async () => ({
        sessionId,
        nodeId: 'node-1',
        status: 'active' as const,
      })),
    };
    const handler = makeV1CreateSessionHandler({
      service,
      loadActor: async () => actor,
    });

    const response = await handler(jsonRequest({
      commandId,
      agentBindingId,
      title: ' 主会话 ',
    }), { workflowId });

    expect(response.status).toBe(201);
    expect(service.createRootSession).toHaveBeenCalledExactlyOnceWith({
      actor,
      commandId,
      workflowId,
      agentBindingId,
      title: '主会话',
    });

    const forged = await handler(jsonRequest({
      commandId,
      agentBindingId,
      title: '主会话',
      accountId: actor.accountId,
    }), { workflowId });
    expect(forged.status).toBe(400);
  });

  it('requires an idempotency key of at least eight characters', async () => {
    const service = {
      startRun: vi.fn(async () => ({ runId, status: 'queued' as const })),
    };
    const handler = makeV1StartRunHandler({
      service,
      loadActor: async () => actor,
    });

    const invalid = await handler(jsonRequest({
      commandId,
      idempotencyKey: 'short',
      content: '你好',
    }), { sessionId });
    expect(invalid.status).toBe(400);
    expect(service.startRun).not.toHaveBeenCalled();

    const valid = await handler(jsonRequest({
      commandId,
      idempotencyKey: 'message-0001',
      content: '你好',
    }), { sessionId });
    expect(valid.status).toBe(202);
    expect(service.startRun).toHaveBeenCalledExactlyOnceWith({
      actor,
      commandId,
      idempotencyKey: 'message-0001',
      content: '你好',
      sessionId,
    });
  });

  it('passes only the current Family request authority into Run dispatch', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const service = {
      startRun: vi.fn(async () => ({ runId, status: 'queued' as const })),
    };
    const handler = makeV1StartRunHandler({
      service,
      loadActor: async () => actor,
    });
    const response = await handler(jsonRequest({
      commandId,
      idempotencyKey: 'family-message-0001',
      content: '你好',
    }, familyHeaders()), { sessionId });
    expect(response.status).toBe(202);
    expect(service.startRun).toHaveBeenCalledExactlyOnceWith({
      actor,
      commandId,
      idempotencyKey: 'family-message-0001',
      content: '你好',
      sessionId,
      family: {
        product: 'canvas',
        actorContextRef: 'actor-context:v1-contract',
        familyRef: 'family:v1-contract',
        personRef: 'person:v1-contract',
      },
    });
  });

  it('passes bounded event pagination to SessionService', async () => {
    const service = {
      getRunEvents: vi.fn(async () => ({
        events: [],
        nextAfter: 9,
        terminal: null,
      })),
    };
    const handler = makeV1RunEventsHandler({
      service,
      loadActor: async () => actor,
    });

    const response = await handler(
      new Request(`http://127.0.0.1:3000/api/v1/runs/${runId}/events?after=9&limit=100`),
      { runId },
    );

    expect(response.status).toBe(200);
    expect(service.getRunEvents).toHaveBeenCalledExactlyOnceWith({
      actor,
      runId,
      after: 9,
      limit: 100,
    });
  });
});
