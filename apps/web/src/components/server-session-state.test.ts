import { afterEach, describe, expect, it, vi } from 'vitest';

import * as controlPlaneClient from '@/lib/control-plane-client';
import {
  ControlPlaneClientError,
  createFamilySession,
  getFamilyAgents,
  getSessionTranscript,
  retryFamilyRun,
} from '@/lib/control-plane-client';

import {
  canSubmitSessionMessage,
  canCreateFamilySession,
  blocksFamilySessionTurns,
  describeFamilySessionAvailability,
  isResultUnavailableEvent,
  mergeRunEventPage,
  nextStableCommandId,
  RESULT_UNCERTAIN_GUIDANCE,
  RESULT_UNAVAILABLE_STATUS,
  FAMILY_RETRY_AVAILABLE_GUIDANCE,
  type BrowserRunEvent,
} from './server-session-state';

const event = (sequence: number): BrowserRunEvent => ({
  sequence,
  eventType: sequence === 3 ? 'run.completed' : 'message.delta',
  payload: {},
  occurredAt: `2026-08-27T00:00:0${sequence}.000Z`,
});

describe('server Session browser state', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('deduplicates overlapping event pages and advances only monotonically', () => {
    const first = mergeRunEventPage([], 0, {
      events: [event(1), event(2)],
      nextAfter: 2,
      terminal: null,
    });
    const second = mergeRunEventPage(first.events, first.nextAfter, {
      events: [event(2), event(3)],
      nextAfter: 3,
      terminal: { status: 'succeeded' },
    });

    expect(second.events.map(({ sequence }) => sequence)).toEqual([1, 2, 3]);
    expect(second.nextAfter).toBe(3);
    expect(second.terminal).toEqual({ status: 'succeeded' });
  });

  it('fails closed when the server cursor regresses', () => {
    expect(() => mergeRunEventPage([event(2)], 2, {
      events: [],
      nextAfter: 1,
      terminal: null,
    })).toThrow('Run event cursor regressed');
  });

  it('allows sending only for an idle available Session with content', () => {
    expect(canSubmitSessionMessage({
      busy: false,
      content: ' 继续 ',
      hasActiveRun: false,
      hasReconciliation: false,
      runtimeAvailability: 'available',
    })).toBe(true);
    expect(canSubmitSessionMessage({
      busy: false,
      content: '继续',
      hasActiveRun: false,
      hasReconciliation: false,
      runtimeAvailability: 'unavailable',
    })).toBe(false);
    expect(canSubmitSessionMessage({
      busy: false,
      content: '继续',
      hasActiveRun: true,
      hasReconciliation: false,
      runtimeAvailability: 'available',
    })).toBe(false);
  });

  it('never defaults to the first Agent and requires an explicit available selection', () => {
    const agents = [{
      agentRef: 'agent:first', displayName: 'First', status: 'available' as const,
      capabilities: ['chat'], system: false, observedAt: '2026-08-29T00:00:00.000Z',
    }, {
      agentRef: 'agent:second', displayName: 'Second', status: 'unavailable' as const,
      capabilities: ['chat'], system: false, observedAt: '2026-08-29T00:00:00.000Z',
    }];
    expect(canCreateFamilySession({ agents, selectedAgentRef: '', busy: false })).toBe(false);
    expect(canCreateFamilySession({
      agents,
      selectedAgentRef: 'agent:second',
      busy: false,
    })).toBe(false);
    expect(canCreateFamilySession({
      agents,
      selectedAgentRef: 'agent:first',
      busy: false,
    })).toBe(true);
  });

  it('reuses one stable Session command across retry until selection changes', () => {
    const generate = vi.fn(() => '11111111-1111-4111-8111-111111111111');
    const first = nextStableCommandId(null, generate);
    const retry = nextStableCommandId(first, generate);
    expect(retry).toBe(first);
    expect(generate).toHaveBeenCalledOnce();
  });

  it('recognizes only the persisted result-unavailable gap signal', () => {
    expect(isResultUnavailableEvent({
      sequence: 1,
      eventType: 'run.result_unavailable',
      payload: { status: 'result_unavailable' },
      occurredAt: '2026-08-29T00:00:00.000Z',
    })).toBe(true);
    expect(RESULT_UNCERTAIN_GUIDANCE).toBe(
      '上次调用结果仍不确定。为避免重复执行，不能继续此会话；你可以明确新建一个 Canvas 会话，旧请求不会重放。',
    );
  });

  it('keeps historical gaps non-blocking and blocks only current Family uncertainty', () => {
    const gap = {
      kind: 'family_result_unavailable' as const,
      runId: '88888888-8888-4888-8888-888888888888',
      createdAt: '2026-08-29T00:00:00.000Z',
    };
    expect(blocksFamilySessionTurns({
      gaps: [gap],
      reconciliationState: null,
    })).toBe(false);
    expect(blocksFamilySessionTurns({
      gaps: [gap],
      reconciliationState: {
        kind: 'family-result-uncertain',
        message: 'safe',
      },
    })).toBe(true);
  });

  it.each([
    ['persisted-gap', 'refresh'],
    ['run-event', 'event'],
    ['direct-response', 'direct response'],
  ] as const)('uses nonblocking unavailable copy for %s on %s', (
    resultUnavailableSource,
    _journey,
  ) => {
    void _journey;
    expect(describeFamilySessionAvailability({
      reconciliationState: null,
      resultUnavailableSource,
    })).toEqual({
      blocksTurns: false,
      status: '回复未恢复，会话可继续。',
    });
    expect(RESULT_UNAVAILABLE_STATUS).toBe('回复未恢复，会话可继续。');
  });

  it('keeps current Family uncertainty blocking even with an unavailable reply signal', () => {
    expect(describeFamilySessionAvailability({
      reconciliationState: {
        kind: 'family-result-uncertain',
        message: 'safe',
      },
      resultUnavailableSource: 'run-event',
    })).toEqual({ blocksTurns: true, status: '上次结果仍不确定' });
    expect(RESULT_UNCERTAIN_GUIDANCE).toBe(
      '上次调用结果仍不确定。为避免重复执行，不能继续此会话；你可以明确新建一个 Canvas 会话，旧请求不会重放。',
    );
  });

  it('uses distinct confirmed-retry guidance without replaying browser prompt', async () => {
    expect(FAMILY_RETRY_AVAILABLE_GUIDANCE).toBe(
      'Family AI 未找到上次请求记录。你可以确认重试完全相同的请求；Canvas 不会从浏览器重新发送提示词。',
    );
    expect(describeFamilySessionAvailability({
      reconciliationState: {
        kind: 'family-retry-available',
        message: 'safe',
      },
      resultUnavailableSource: null,
    })).toEqual({ blocksTurns: false, status: '可确认重试上次请求' });
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      ok: true,
      data: { runId: '88888888-8888-4888-8888-888888888888', status: 'succeeded' },
    }), { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    await retryFamilyRun({ runId: '88888888-8888-4888-8888-888888888888' });
    expect(fetchMock).toHaveBeenCalledOnce();
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/runs/retry');
    expect(JSON.parse(String(init.body))).toEqual({
      runId: '88888888-8888-4888-8888-888888888888',
      confirmSameRequest: true,
    });
    expect(String(init.body)).not.toMatch(/prompt|content|familyRef|personRef|contextRef/);
  });

  it('strictly loads safe Agents and rejects extra/private fields', async () => {
    const safeAgent = {
      agentRef: 'agent:jarvis', displayName: 'Jarvis', status: 'available',
      capabilities: ['chat'], system: true, observedAt: '2026-08-29T00:00:00.000Z',
    };
    const identity = {
      personDisplayName: '管理员',
      familyDisplayName: '测试家庭',
      familyRole: 'owner',
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        ok: true, data: { identity, agents: [safeAgent] },
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        ok: true, data: { identity, agents: [{ ...safeAgent, private: 'secret' }] },
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        ok: true,
        data: {
          identity: { ...identity, personRef: 'person:private' },
          agents: [safeAgent],
        },
      }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(getFamilyAgents()).resolves.toEqual({ identity, agents: [safeAgent] });
    await expect(getFamilyAgents()).rejects.toMatchObject({ code: 'CANVAS_INVALID_RESPONSE' });
    await expect(getFamilyAgents()).rejects.toMatchObject({ code: 'CANVAS_INVALID_RESPONSE' });
  });

  it('strictly loads persisted transcript gaps and rejects private gap fields', async () => {
    const transcript = {
      sessionId: '77777777-7777-4777-8777-777777777777',
      status: 'active',
      messages: [],
      gaps: [{
        kind: 'family_result_unavailable',
        runId: '88888888-8888-4888-8888-888888888888',
        createdAt: '2026-08-29T00:00:00.000Z',
      }],
      activeRun: null,
      reconciliationState: null,
      runtimeAvailability: 'available',
    };
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, data: transcript })))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        ok: true,
        data: {
          ...transcript,
          gaps: [{ ...transcript.gaps[0], externalSessionRef: 'private' }],
        },
      }))));
    await expect(getSessionTranscript(transcript.sessionId)).resolves.toEqual(transcript);
    await expect(getSessionTranscript(transcript.sessionId)).rejects.toMatchObject({
      code: 'CANVAS_INVALID_RESPONSE',
    });
  });

  it('creates a Family Session with allowed fields only', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      ok: true,
      data: { sessionId: '77777777-7777-4777-8777-777777777777', status: 'active' },
    }), { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);
    await createFamilySession({
      commandId: '11111111-1111-4111-8111-111111111111',
      agentRef: 'agent:jarvis',
      title: '主会话',
    });
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/sessions');
    expect(JSON.parse(String(init.body))).toEqual({
      commandId: '11111111-1111-4111-8111-111111111111',
      agentRef: 'agent:jarvis',
      title: '主会话',
    });
  });

  it.each([
    ['FAMILY_CONTEXT_INVALID', 'Family AI 登录已失效，请重新进入。'],
    ['FAMILY_AI_UNAVAILABLE', 'Family AI 暂时不可用，请稍后重试。'],
    ['CANVAS_RESOURCE_NOT_FOUND', '尚未分配这个 Agent，或它已不可用。'],
    ['FAMILY_RETRY_NOT_AVAILABLE', '当前请求不能安全重试。'],
  ])('maps %s to fixed safe copy and never renders hostile server detail', async (
    code,
    message,
  ) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      ok: false,
      error: {
        code,
        category: 'internal',
        message: 'HTTP SQL Profile Provider /secret/path agent:private SAFE_INTERNAL_CODE',
        retryable: false,
        requestId: 'request:safe',
      },
    }), { status: 503 })));
    const failure = await getFamilyAgents().catch((reason: unknown) => reason);
    expect(failure).toBeInstanceOf(ControlPlaneClientError);
    expect((failure as Error).message).toBe(message);
    expect((failure as Error).message).not.toMatch(/HTTP|SQL|Profile|Provider|\/secret|agent:/);
  });

  it('does not export legacy allocation or internal-ID Session clients', () => {
    expect(controlPlaneClient).not.toHaveProperty('bootstrapLocalAlpha');
    expect(controlPlaneClient).not.toHaveProperty('createRootSession');
  });
});
