import { describe, expect, it, vi } from 'vitest';

import {
  RuntimeAdapterError,
  RuntimeCapabilityError,
  type StartRuntimeRunInput,
} from './contract';
import {
  FamilyAgentRuntime,
  mapFamilyLiveResponseToRuntimeEvents,
  parseFamilyTransportInvocationResponse,
  parseFamilyTransportInvocationStatus,
  parseFamilyTransportInvokeOutcome,
} from './family-agent-runtime';
import type {
  FamilyFederationTransport,
  FamilyTransportDispatchFacts,
  FamilyTransportInvocationResponse,
  FamilyTransportInvocationStatus,
} from './family-federation-transport';

const binding = {
  canvasAgentBindingId: '77777777-7777-4777-8777-777777777777',
  isolationKey: 'family-agent:agent:jarvis',
  runtimeKind: 'family-federation' as const,
};

const context = {
  product: 'canvas' as const,
  actorContextRef: 'actor-context:live-1',
  familyRef: 'family:one',
  familyPersonRef: 'person:one',
  agentRef: 'agent:jarvis',
  localSessionRef: 'local-session:77777777-7777-4777-8777-777777777777',
};

const dispatch: FamilyTransportDispatchFacts = {
  runId: '88888888-8888-4888-8888-888888888888',
  invocationRef: 'invocation:one',
  correlationRef: 'correlation:one',
  requestSha256: '75d24761d5035f481d271ff7c21fea870f1fc98c831c645fdad822d00c4c4af7',
  serviceRef: 'service:canvas',
  product: 'canvas',
  familyRef: 'family:one',
  personRef: 'person:one',
  agentRef: 'agent:jarvis',
  localSessionRef: 'local-session:77777777-7777-4777-8777-777777777777',
  requestedExternalSessionRef: null,
  prompt: '  exact prompt  ',
  timeoutMs: 30_000,
  requestedAt: '2026-08-29T00:00:00.000Z',
  uncertainUntil: '2026-08-29T00:01:05.000Z',
};

const liveResponse: FamilyTransportInvocationResponse = {
  protocolVersion: 1,
  scope: {
    serviceRef: dispatch.serviceRef,
    product: 'canvas',
    actorContextRef: context.actorContextRef,
    familyRef: context.familyRef,
    personRef: context.familyPersonRef,
    agentRef: context.agentRef,
    localSessionRef: context.localSessionRef,
  },
  correlationRef: dispatch.correlationRef,
  result: {
    protocolVersion: 1,
    invocationRef: dispatch.invocationRef,
    correlationRef: dispatch.correlationRef,
    status: 'succeeded',
    output: 'Family reply',
    completedAt: '2026-08-29T00:00:02.000Z',
    externalSessionRef: 'external-session:one',
  },
};

const existingStatus: FamilyTransportInvocationStatus = {
  protocolVersion: 1,
  invocationRef: dispatch.invocationRef,
  correlationRef: dispatch.correlationRef,
  scope: liveResponse.scope,
  status: 'accepted',
  leaseExpiresAt: '2026-08-29T00:00:30.000Z',
  retryAfter: 2,
};

function input(overrides: Partial<{
  binding: typeof binding;
  canvasRunId: string;
  canvasSessionId: string;
  idempotencyKey: string;
  externalSessionRef: string | null;
  expectedHistoryDigest: null;
  prompt: StartRuntimeRunInput['prompt'];
  model: StartRuntimeRunInput['model'];
  toolPolicy: StartRuntimeRunInput['toolPolicy'];
  family: {
    context: typeof context;
    dispatch: FamilyTransportDispatchFacts;
  };
}> = {}): StartRuntimeRunInput {
  return {
    commandId: 'command-1',
    idempotencyKey: dispatch.invocationRef,
    binding,
    canvasRunId: dispatch.runId,
    canvasSessionId: '77777777-7777-4777-8777-777777777777',
    externalSessionRef: dispatch.requestedExternalSessionRef,
    expectedHistoryDigest: null,
    prompt: {
      canvasMessageId: 'message-1',
      role: 'user',
      content: dispatch.prompt,
    },
    model: { providerKey: 'family', modelKey: 'family-managed' },
    toolPolicy: {
      allowedToolKeys: [],
      deniedToolKeys: [],
      approvalRequiredToolKeys: [],
    },
    context: [],
    family: { context, dispatch },
    ...overrides,
  };
}

function transportWithInvoke(
  outcome: Awaited<ReturnType<FamilyFederationTransport['invoke']>>,
): FamilyFederationTransport & { invoke: ReturnType<typeof vi.fn> } {
  return {
    invoke: vi.fn(async () => outcome),
    recover: vi.fn(async () => ({ status: 'not_found' as const })),
  };
}

describe('FamilyAgentRuntime', () => {
  it('sends exact first-call and continuation scope through the injected port', async () => {
    const transport = transportWithInvoke({ kind: 'live', response: liveResponse });
    const runtime = new FamilyAgentRuntime(transport);

    await expect(runtime.startRun(input())).resolves.toEqual({
      acceptedAt: liveResponse.result.completedAt,
      completion: { kind: 'family-live', response: liveResponse },
    });
    expect(transport.invoke).toHaveBeenCalledWith({ context, dispatch });
    expect(transport.invoke.mock.calls[0]?.[0].dispatch.requestedExternalSessionRef).toBeNull();

    const continuation = {
      ...dispatch,
      invocationRef: 'invocation:two',
      correlationRef: 'correlation:two',
      runId: '99999999-9999-4999-8999-999999999999',
      requestSha256: 'b1415d86e777fc554430cab63a56832103f4058ea16deea6b454726b8bad5b5f',
      requestedExternalSessionRef: 'external-session:one',
    };
    const continuedResponse = {
      ...liveResponse,
      correlationRef: continuation.correlationRef,
      result: {
        ...liveResponse.result,
        invocationRef: continuation.invocationRef,
        correlationRef: continuation.correlationRef,
      },
    };
    transport.invoke.mockResolvedValueOnce({ kind: 'live', response: continuedResponse });
    await runtime.startRun(input({
      canvasRunId: continuation.runId,
      idempotencyKey: continuation.invocationRef,
      externalSessionRef: continuation.requestedExternalSessionRef,
      family: { context, dispatch: continuation },
    }));
    expect(transport.invoke.mock.calls[1]?.[0].dispatch.requestedExternalSessionRef)
      .toBe('external-session:one');
  });

  it('maps a strict live response to bounded immediate events without private scope fields', () => {
    expect(mapFamilyLiveResponseToRuntimeEvents(input(), liveResponse)).toEqual([
      {
        type: 'run.accepted',
        eventId: 'family:invocation:one:accepted',
        canvasSessionId: '77777777-7777-4777-8777-777777777777',
        canvasRunId: '88888888-8888-4888-8888-888888888888',
        occurredAt: dispatch.requestedAt,
      },
      {
        type: 'message.completed',
        eventId: 'family:invocation:one:message',
        canvasSessionId: '77777777-7777-4777-8777-777777777777',
        canvasRunId: '88888888-8888-4888-8888-888888888888',
        occurredAt: liveResponse.result.completedAt,
        role: 'assistant',
        content: 'Family reply',
      },
      {
        type: 'run.completed',
        eventId: 'family:invocation:one:terminal',
        canvasSessionId: '77777777-7777-4777-8777-777777777777',
        canvasRunId: '88888888-8888-4888-8888-888888888888',
        occurredAt: liveResponse.result.completedAt,
      },
    ]);
    expect(JSON.stringify(mapFamilyLiveResponseToRuntimeEvents(input(), liveResponse)))
      .not.toContain(context.actorContextRef);
  });

  it('returns existing status for recovery without synthesizing assistant output', async () => {
    const transport = transportWithInvoke({ kind: 'existing', status: existingStatus });
    const runtime = new FamilyAgentRuntime(transport);
    await expect(runtime.startRun(input())).resolves.toEqual({
      acceptedAt: dispatch.requestedAt,
      completion: { kind: 'family-existing', status: existingStatus },
    });
    expect(JSON.stringify(await runtime.startRun(input()))).not.toContain('Family reply');
  });

  it.each([
    ['familyRef', { ...context, familyRef: 'family:other' }],
    ['personRef', { ...context, familyPersonRef: 'person:other' }],
    ['agentRef', { ...context, agentRef: 'agent:other' }],
    ['localSessionRef', { ...context, localSessionRef: 'local-session:other' }],
  ])('rejects %s scope mismatch before returning events', async (_field, wrongContext) => {
    const transport = transportWithInvoke({ kind: 'live', response: liveResponse });
    const runtime = new FamilyAgentRuntime(transport);
    await expect(runtime.startRun(input({ family: { context: wrongContext, dispatch } })))
      .rejects.toBeInstanceOf(RuntimeAdapterError);
    expect(transport.invoke).not.toHaveBeenCalled();
  });

  it.each([
    ['wrong requestSha256', {
      ...dispatch,
      requestSha256: '0'.repeat(64),
    }],
    ['uncertainUntil too early', {
      ...dispatch,
      uncertainUntil: '2026-08-29T00:01:04.999Z',
    }],
    ['uncertainUntil too late', {
      ...dispatch,
      uncertainUntil: '2026-08-29T00:01:05.001Z',
    }],
    ['uncertainUntil noncanonical', {
      ...dispatch,
      uncertainUntil: '2026-08-29T00:01:05+00:00',
    }],
  ])('rejects %s before invoke/recover or event mapping', async (_name, invalidDispatch) => {
    const transport = transportWithInvoke({ kind: 'live', response: liveResponse });
    const badInput = input({ family: { context, dispatch: invalidDispatch } });
    await expect(new FamilyAgentRuntime(transport).startRun(badInput))
      .rejects.toMatchObject({
        code: 'context_rejected',
        message: 'Family invocation intent is invalid',
        operationEffect: 'not-applied',
      });
    expect(transport.invoke).not.toHaveBeenCalled();
    expect(transport.recover).not.toHaveBeenCalled();
    expect(() => mapFamilyLiveResponseToRuntimeEvents(badInput, liveResponse))
      .toThrowError('Family invocation intent is invalid');
  });

  it.each([
    ['scope serviceRef', { ...liveResponse, scope: { ...liveResponse.scope, serviceRef: 'service:other' } }],
    ['scope product', { ...liveResponse, scope: { ...liveResponse.scope, product: 'other' as 'canvas' } }],
    ['scope actorContextRef', { ...liveResponse, scope: { ...liveResponse.scope, actorContextRef: 'actor-context:other' } }],
    ['scope familyRef', { ...liveResponse, scope: { ...liveResponse.scope, familyRef: 'family:other' } }],
    ['scope personRef', { ...liveResponse, scope: { ...liveResponse.scope, personRef: 'person:other' } }],
    ['scope agentRef', { ...liveResponse, scope: { ...liveResponse.scope, agentRef: 'agent:other' } }],
    ['scope localSessionRef', { ...liveResponse, scope: { ...liveResponse.scope, localSessionRef: 'local-other' } }],
    ['response correlation', { ...liveResponse, correlationRef: 'correlation:other' }],
    ['result invocation', {
      ...liveResponse,
      result: { ...liveResponse.result, invocationRef: 'invocation:other' },
    }],
    ['result correlation', {
      ...liveResponse,
      result: { ...liveResponse.result, correlationRef: 'correlation:other' },
    }],
  ])('rejects a live response with mismatched %s', async (_field, response) => {
    const transport = transportWithInvoke({ kind: 'live', response });
    await expect(new FamilyAgentRuntime(transport).startRun(input()))
      .rejects.toMatchObject({ code: 'protocol_error', operationEffect: 'unknown' });
    expect(transport.invoke).toHaveBeenCalledTimes(1);
  });

  it('rejects an existing recovery status with mismatched full scope', async () => {
    const transport = transportWithInvoke({
      kind: 'existing',
      status: { ...existingStatus, scope: { ...existingStatus.scope, agentRef: 'agent:other' } },
    });
    await expect(new FamilyAgentRuntime(transport).startRun(input()))
      .rejects.toMatchObject({ code: 'protocol_error', operationEffect: 'unknown' });
    expect(transport.invoke).toHaveBeenCalledTimes(1);
  });

  it.each(['live', 'existing'] as const)(
    'rejects a continuation %s result that changes the authoritative external Session ref',
    async (kind) => {
      const continuationDispatch = {
        ...dispatch,
        requestedExternalSessionRef: 'external-session:authoritative',
        requestSha256: '5905131fe62be00a1ba954725723c4373a88744a66c1ca7e84e2698987fce38c',
      };
      const continuationInput = input({
        externalSessionRef: continuationDispatch.requestedExternalSessionRef,
        family: { context, dispatch: continuationDispatch },
      });
      const outcome = kind === 'live'
        ? {
            kind: 'live' as const,
            response: {
              ...liveResponse,
              result: {
                ...liveResponse.result,
                externalSessionRef: 'external-session:drift',
              },
            },
          }
        : {
            kind: 'existing' as const,
            status: {
              protocolVersion: 1 as const,
              invocationRef: dispatch.invocationRef,
              correlationRef: dispatch.correlationRef,
              scope: liveResponse.scope,
              status: 'succeeded' as const,
              externalSessionRef: 'external-session:drift',
              completedAt: liveResponse.result.completedAt,
              outputAvailable: false as const,
            },
          };
      await expect(new FamilyAgentRuntime(transportWithInvoke(outcome)).startRun(continuationInput))
        .rejects.toMatchObject({ code: 'protocol_error', operationEffect: 'unknown' });
    },
  );

  it.each([
    ['outcome extra key', { kind: 'live', response: liveResponse, private: 'secret' }],
    ['invalid discriminant', { kind: 'private', response: liveResponse }],
    ['response extra key', { kind: 'live', response: { ...liveResponse, private: 'secret' } }],
    ['scope extra key', {
      kind: 'live',
      response: { ...liveResponse, scope: { ...liveResponse.scope, private: 'secret' } },
    }],
    ['result extra key', {
      kind: 'live',
      response: { ...liveResponse, result: { ...liveResponse.result, private: 'secret' } },
    }],
    ['existing output', { kind: 'existing', status: { ...existingStatus, output: 'secret' } }],
    ['existing private field', {
      kind: 'existing',
      status: { ...existingStatus, private: 'secret' },
    }],
  ])('strictly rejects hostile %s', (_name, hostileOutcome) => {
    expect(() => parseFamilyTransportInvokeOutcome(hostileOutcome)).toThrow(RuntimeAdapterError);
  });

  it.each([
    ['service ref', { ...liveResponse, scope: { ...liveResponse.scope, serviceRef: 'service-no-colon' } }],
    ['actor context ref', {
      ...liveResponse,
      scope: { ...liveResponse.scope, actorContextRef: 'actor-context:' },
    }],
    ['invocation ref', {
      ...liveResponse,
      result: { ...liveResponse.result, invocationRef: '../invocation' },
    }],
    ['external session ref', {
      ...liveResponse,
      result: { ...liveResponse.result, externalSessionRef: 'external-session:UPPER' },
    }],
    ['canonical completion timestamp', {
      ...liveResponse,
      result: { ...liveResponse.result, completedAt: '2026-08-29T00:00:02+00:00' },
    }],
    ['blank output', {
      ...liveResponse,
      result: { ...liveResponse.result, output: '   ' },
    }],
    ['oversize output', {
      ...liveResponse,
      result: { ...liveResponse.result, output: 'x'.repeat(12_001) },
    }],
  ])('rejects invalid live %s', (_name, hostileResponse) => {
    expect(() => parseFamilyTransportInvocationResponse(hostileResponse))
      .toThrow(RuntimeAdapterError);
  });

  it('preserves nonblank live output exactly while rebuilding safe DTOs', () => {
    const injected = {
      ...liveResponse,
      scope: { ...liveResponse.scope },
      result: { ...liveResponse.result, output: '  exact output  ' },
    };
    const parsed = parseFamilyTransportInvocationResponse(injected);
    expect(parsed).toEqual(injected);
    expect(parsed).not.toBe(injected);
    expect(parsed.scope).not.toBe(injected.scope);
    expect(parsed.result).not.toBe(injected.result);
    expect(parsed.result.output).toBe('  exact output  ');
  });

  it.each([
    ['accepted noncanonical lease', {
      ...existingStatus,
      leaseExpiresAt: '2026-08-29T00:00:30+00:00',
    }],
    ['accepted zero retry', { ...existingStatus, retryAfter: 0 }],
    ['accepted fractional retry', { ...existingStatus, retryAfter: 1.5 }],
    ['accepted external ref', { ...existingStatus, externalSessionRef: 'external-session:one' }],
    ['succeeded missing external', {
      protocolVersion: 1,
      invocationRef: dispatch.invocationRef,
      correlationRef: dispatch.correlationRef,
      scope: liveResponse.scope,
      status: 'succeeded',
      completedAt: liveResponse.result.completedAt,
      outputAvailable: false,
    }],
    ['succeeded output', {
      protocolVersion: 1,
      invocationRef: dispatch.invocationRef,
      correlationRef: dispatch.correlationRef,
      scope: liveResponse.scope,
      status: 'succeeded',
      externalSessionRef: liveResponse.result.externalSessionRef,
      completedAt: liveResponse.result.completedAt,
      outputAvailable: false,
      output: 'private result',
    }],
    ['failed unsafe code', {
      protocolVersion: 1,
      invocationRef: dispatch.invocationRef,
      correlationRef: dispatch.correlationRef,
      scope: liveResponse.scope,
      status: 'failed',
      completedAt: liveResponse.result.completedAt,
      errorCode: 'raw secret',
    }],
  ])('rejects invalid recovery status: %s', (_name, hostileStatus) => {
    expect(() => parseFamilyTransportInvocationStatus(hostileStatus))
      .toThrow(RuntimeAdapterError);
  });

  it('returns rebuilt completion DTOs that cannot be mutated through transport objects', async () => {
    const injected = structuredClone(liveResponse);
    const transport = transportWithInvoke({ kind: 'live', response: injected });
    const completion = await new FamilyAgentRuntime(transport).startRun(input());
    expect(completion.completion?.kind).toBe('family-live');
    if (completion.completion?.kind !== 'family-live') throw new Error('missing live completion');
    expect(completion.completion.response).not.toBe(injected);
    injected.result.output = 'mutated after return';
    expect(completion.completion.response.result.output).toBe('Family reply');
  });

  it('maps any transport throw to one sanitized fixed Runtime error', async () => {
    const secret = 'https://family.invalid/token=raw-secret body={prompt:private}';
    const transport: FamilyFederationTransport = {
      invoke: vi.fn(async () => { throw new Error(secret); }),
      recover: vi.fn(async () => ({ status: 'not_found' as const })),
    };
    const failure = await new FamilyAgentRuntime(transport).startRun(input()).catch(
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({
      code: 'runtime_unavailable',
      message: 'Family Agent runtime is unavailable',
      retryable: true,
      operationEffect: 'unknown',
    });
    expect(failure).toBeInstanceOf(RuntimeAdapterError);
    expect(JSON.stringify(failure)).not.toContain(secret);
    expect(String(failure)).not.toContain('raw-secret');
    expect((failure as Error).cause).toBeUndefined();
  });

  it.each([
    ['canvasRun', input({ canvasRunId: 'run-other' })],
    ['canvasSession', input({ canvasSessionId: 'session-other' })],
    ['binding kind', input({
      binding: { ...binding, runtimeKind: 'fake' as unknown as 'family-federation' },
    })],
    ['binding id', input({
      binding: { ...binding, canvasAgentBindingId: 'not-a-uuid' },
    })],
    ['isolation', input({ binding: { ...binding, isolationKey: 'family-agent:agent:other' } })],
    ['idempotency', input({ idempotencyKey: 'invocation:other' })],
    ['external ref', input({ externalSessionRef: 'external-session:other' })],
    ['prompt', input({ prompt: { ...input().prompt, content: 'different prompt' } })],
    ['model', input({ model: { providerKey: 'other', modelKey: 'family-managed' } })],
    ['tool policy', input({
      toolPolicy: {
        allowedToolKeys: ['private-tool'],
        deniedToolKeys: [],
        approvalRequiredToolKeys: [],
      },
    })],
  ])('rejects mismatched %s before transport and before creating events', async (_name, badInput) => {
    const transport = transportWithInvoke({ kind: 'live', response: liveResponse });
    await expect(new FamilyAgentRuntime(transport).startRun(badInput))
      .rejects.toMatchObject({ code: 'context_rejected', operationEffect: 'not-applied' });
    expect(transport.invoke).not.toHaveBeenCalled();
    expect(() => mapFamilyLiveResponseToRuntimeEvents(badInput, liveResponse))
      .toThrow(RuntimeAdapterError);
  });

  it('validates all input before response parsing in the exported event mapper', () => {
    const badInput = input({ canvasRunId: 'run-other' });
    const hostileResponse = { ...liveResponse, private: 'secret' } as never;
    expect(() => mapFamilyLiveResponseToRuntimeEvents(badInput, hostileResponse))
      .toThrowError('Family invocation scope does not match durable dispatch facts');
  });

  it('declares and enforces unsupported personal runtime operations before transport', async () => {
    const transport = transportWithInvoke({ kind: 'live', response: liveResponse });
    const runtime = new FamilyAgentRuntime(transport);
    const descriptor = await runtime.describe(binding);
    expect(descriptor.kind).toBe('family-federation');
    expect(descriptor.capabilities).toMatchObject({
      forkSession: 'unsupported',
      sessionModelSwitch: 'unsupported',
      sessionToolPolicy: 'unsupported',
      snapshotExport: 'unsupported',
      snapshotRestore: 'unsupported',
      sessionEnumeration: 'unsupported',
      runtimeModelCatalog: 'unsupported',
    });

    const calls = [
      runtime.forkSession({} as never),
      runtime.setSessionModel({} as never),
      runtime.setSessionToolPolicy({} as never),
      runtime.exportSnapshot({} as never),
      runtime.restoreSnapshot({} as never),
      runtime.listSessions({ binding }),
      runtime.listModels(binding),
    ];
    for (const call of calls) await expect(call).rejects.toBeInstanceOf(RuntimeCapabilityError);
    expect(transport.invoke).not.toHaveBeenCalled();
  });
});
