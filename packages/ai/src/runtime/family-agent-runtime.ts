import { z } from 'zod';

import {
  RuntimeAdapterError,
  RuntimeCapabilityError,
  type CreateRuntimeSessionInput,
  type ForkRuntimeSessionInput,
  type LoadRuntimeSessionInput,
  type RuntimeAdapter,
  type RuntimeApprovalDecision,
  type RuntimeBindingContext,
  type RuntimeCancelAck,
  type RuntimeCapabilities,
  type RuntimeDescriptor,
  type RuntimeEvent,
  type RuntimeHealth,
  type RuntimeModelEntry,
  type RuntimeRunRef,
  type RuntimeSessionRef,
  type RuntimeSnapshot,
  type StartRuntimeRunInput,
} from './contract';
import { parseFamilyOutboundInvocation } from './family-invocation-outbound';
import type { FamilyInvocationRequestBody } from './family-invocation-outbound';
import type {
  FamilyFederationTransport,
  FamilyRunInvocationContext,
  FamilyTransportDispatchFacts,
  FamilyTransportInvocationResponse,
  FamilyTransportInvocationStatus,
  FamilyTransportScope,
} from './family-federation-transport';

const familyCapabilities: RuntimeCapabilities = {
  persistentSessions: 'adapter',
  completedTurnPersistence: 'adapter',
  inFlightResume: 'unsupported',
  concurrentSessions: 'adapter',
  forkSession: 'unsupported',
  forkAtMessage: 'unsupported',
  eventReplay: 'unsupported',
  streamingText: 'unsupported',
  streamingToolOutput: 'unsupported',
  typedFailures: 'native',
  cancellation: 'unsupported',
  toolApproval: 'unsupported',
  sessionModelSwitch: 'unsupported',
  sessionToolPolicy: 'unsupported',
  perSessionMcpPolicy: 'unsupported',
  clientIdempotency: 'native',
  exactlyOneTerminalEvent: 'native',
  snapshotExport: 'unsupported',
  snapshotRestore: 'unsupported',
  sessionEnumeration: 'unsupported',
  runtimeModelCatalog: 'unsupported',
};

function failBeforeDispatch(message: string): never {
  throw new RuntimeAdapterError('context_rejected', message, false, 'not-applied');
}

function failAfterDispatch(message: string): never {
  throw new RuntimeAdapterError('protocol_error', message, false, 'unknown');
}

function failTransport(): never {
  throw new RuntimeAdapterError(
    'runtime_unavailable',
    'Family Agent runtime is unavailable',
    true,
    'unknown',
  );
}

const canonicalTimestampSchema = z.string().refine((value) => {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
});

function refSchema(prefix: string) {
  return z.string().regex(new RegExp(`^${prefix}:[a-z0-9][a-z0-9._:-]{1,126}$`));
}

const serviceRefSchema = refSchema('service');
const actorContextRefSchema = refSchema('actor-context');
const familyRefSchema = refSchema('family');
const personRefSchema = refSchema('person');
const agentRefSchema = refSchema('agent');
const localSessionRefSchema = refSchema('local-session');
const invocationRefSchema = refSchema('invocation');
const correlationRefSchema = refSchema('correlation');
const externalSessionRefSchema = refSchema('external-session');
const safeErrorCodeSchema = z.string().regex(/^[A-Z][A-Z0-9_]{2,63}$/);
const canvasBindingIdSchema = z.string().regex(
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
);
const boundedNonblankTextSchema = z.string().max(12_000).refine(
  (value) => value.trim().length > 0,
);

const familyTransportScopeSchema = z.object({
  serviceRef: serviceRefSchema,
  product: z.literal('canvas'),
  actorContextRef: actorContextRefSchema,
  familyRef: familyRefSchema,
  personRef: personRefSchema,
  agentRef: agentRefSchema,
  localSessionRef: localSessionRefSchema,
}).strict();

const familyTransportInvocationResultSchema = z.object({
  protocolVersion: z.literal(1),
  invocationRef: invocationRefSchema,
  correlationRef: correlationRefSchema,
  status: z.enum(['succeeded', 'failed', 'cancelled', 'timed_out']),
  output: boundedNonblankTextSchema,
  completedAt: canonicalTimestampSchema,
  externalSessionRef: externalSessionRefSchema,
}).strict();

const familyTransportInvocationResponseSchema = z.object({
  protocolVersion: z.literal(1),
  scope: familyTransportScopeSchema,
  correlationRef: correlationRefSchema,
  result: familyTransportInvocationResultSchema,
}).strict().superRefine((value, issue) => {
  if (value.correlationRef !== value.result.correlationRef) {
    issue.addIssue({ code: 'custom', message: 'correlation mismatch' });
  }
});

const familyTransportStatusBaseShape = {
  protocolVersion: z.literal(1),
  invocationRef: invocationRefSchema,
  correlationRef: correlationRefSchema,
  scope: familyTransportScopeSchema,
};

const familyTransportInvocationStatusSchema = z.discriminatedUnion('status', [
  z.object({
    ...familyTransportStatusBaseShape,
    status: z.literal('accepted'),
    leaseExpiresAt: canonicalTimestampSchema,
    retryAfter: z.number().int().positive().safe(),
  }).strict(),
  z.object({
    ...familyTransportStatusBaseShape,
    status: z.literal('succeeded'),
    externalSessionRef: externalSessionRefSchema,
    completedAt: canonicalTimestampSchema,
    outputAvailable: z.boolean(),
  }).strict(),
  z.object({
    ...familyTransportStatusBaseShape,
    status: z.literal('failed'),
    completedAt: canonicalTimestampSchema,
    errorCode: safeErrorCodeSchema,
  }).strict(),
]);

const familyTransportInvokeOutcomeSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('live'),
    response: familyTransportInvocationResponseSchema,
  }).strict(),
  z.object({
    kind: z.literal('existing'),
    status: familyTransportInvocationStatusSchema,
  }).strict(),
]);

const familyStartRunInputSchema = z.object({
  commandId: z.string().min(1).max(128),
  idempotencyKey: z.string().min(1).max(160),
  binding: z.object({
    canvasAgentBindingId: canvasBindingIdSchema,
    isolationKey: z.string().min(1).max(256),
    runtimeKind: z.literal('family-federation'),
    endpointRef: z.string().min(1).max(4096).optional(),
    secretRef: z.string().min(1).max(4096).optional(),
  }).strict(),
  canvasRunId: z.string().min(1).max(128),
  canvasSessionId: z.string().min(1).max(128),
  externalSessionRef: z.string().nullable(),
  expectedHistoryDigest: z.null(),
  prompt: z.object({
    canvasMessageId: z.string().min(1).max(128),
    role: z.literal('user'),
    content: z.string(),
  }).strict(),
  model: z.object({
    providerKey: z.literal('family'),
    modelKey: z.literal('family-managed'),
  }).strict(),
  toolPolicy: z.object({
    allowedToolKeys: z.array(z.string()).length(0),
    deniedToolKeys: z.array(z.string()).length(0),
    approvalRequiredToolKeys: z.array(z.string()).length(0),
  }).strict(),
  context: z.array(z.unknown()).length(0),
  family: z.object({
    context: z.unknown(),
    dispatch: z.unknown(),
  }).strict(),
}).strict();

export function parseFamilyTransportInvocationResponse(
  value: unknown,
): FamilyTransportInvocationResponse {
  const parsed = familyTransportInvocationResponseSchema.safeParse(value);
  if (!parsed.success) failAfterDispatch('Family invocation response is invalid');
  return parsed.data;
}

export function parseFamilyTransportInvocationStatus(
  value: unknown,
): FamilyTransportInvocationStatus {
  const parsed = familyTransportInvocationStatusSchema.safeParse(value);
  if (!parsed.success) failAfterDispatch('Family invocation status is invalid');
  return parsed.data;
}

export function parseFamilyTransportInvokeOutcome(
  value: unknown,
):
  | { kind: 'live'; response: FamilyTransportInvocationResponse }
  | { kind: 'existing'; status: FamilyTransportInvocationStatus } {
  const parsed = familyTransportInvokeOutcomeSchema.safeParse(value);
  if (!parsed.success) failAfterDispatch('Family invocation outcome is invalid');
  return parsed.data;
}

function expectedScope(
  context: FamilyRunInvocationContext,
  dispatch: FamilyTransportDispatchFacts,
): FamilyTransportScope {
  return {
    serviceRef: dispatch.serviceRef,
    product: 'canvas',
    actorContextRef: context.actorContextRef,
    familyRef: context.familyRef,
    personRef: context.familyPersonRef,
    agentRef: context.agentRef,
    localSessionRef: context.localSessionRef,
  };
}

function sameScope(left: FamilyTransportScope, right: FamilyTransportScope): boolean {
  return left.serviceRef === right.serviceRef
    && left.product === right.product
    && left.actorContextRef === right.actorContextRef
    && left.familyRef === right.familyRef
    && left.personRef === right.personRef
    && left.agentRef === right.agentRef
    && left.localSessionRef === right.localSessionRef;
}

function validateInput(input: StartRuntimeRunInput): {
  context: FamilyRunInvocationContext;
  dispatch: FamilyTransportDispatchFacts;
  canvasRunId: string;
  canvasSessionId: string;
} {
  const parsed = familyStartRunInputSchema.safeParse(input);
  if (!parsed.success) {
    failBeforeDispatch('Family invocation scope does not match durable dispatch facts');
  }
  const safeInput = parsed.data;
  if (
    typeof safeInput.family.context !== 'object'
    || safeInput.family.context === null
    || typeof safeInput.family.dispatch !== 'object'
    || safeInput.family.dispatch === null
  ) {
    failBeforeDispatch('Family invocation scope does not match durable dispatch facts');
  }
  const contextRecord = safeInput.family.context as Record<string, unknown>;
  const dispatchRecord = safeInput.family.dispatch as Record<string, unknown>;
  const outbound = parseFamilyOutboundInvocation({
    stage: 'dispatch',
    context: safeInput.family.context as FamilyRunInvocationContext,
    dispatch: safeInput.family.dispatch as FamilyTransportDispatchFacts,
    request: {
      protocolVersion: 1,
      invocationRef: dispatchRecord.invocationRef,
      correlationRef: dispatchRecord.correlationRef,
      product: 'canvas',
      actorContextRef: contextRecord.actorContextRef,
      agentRef: dispatchRecord.agentRef,
      localSessionRef: dispatchRecord.localSessionRef,
      ...(dispatchRecord.requestedExternalSessionRef === null
        ? {}
        : { externalSessionRef: dispatchRecord.requestedExternalSessionRef }),
      prompt: safeInput.prompt.content,
      timeoutMs: dispatchRecord.timeoutMs,
      ...(dispatchRecord.resultProtocolVersion === 1 ? {resultPersistence: "durable-v1" as const} : {}),
    } as FamilyInvocationRequestBody,
  });
  const { context, dispatch } = outbound;
  if (
    safeInput.binding.isolationKey !== `family-agent:${dispatch.agentRef}`
    || safeInput.canvasRunId !== dispatch.runId
    || context.localSessionRef !== `local-session:${safeInput.canvasSessionId}`
    || safeInput.idempotencyKey !== dispatch.invocationRef
    || safeInput.externalSessionRef !== dispatch.requestedExternalSessionRef
  ) {
    failBeforeDispatch('Family invocation scope does not match durable dispatch facts');
  }
  return {
    context,
    dispatch,
    canvasRunId: safeInput.canvasRunId,
    canvasSessionId: safeInput.canvasSessionId,
  };
}

function validateResponse(
  context: FamilyRunInvocationContext,
  dispatch: FamilyTransportDispatchFacts,
  value: unknown,
): FamilyTransportInvocationResponse {
  const response = parseFamilyTransportInvocationResponse(value);
  if (
    !sameScope(response.scope, expectedScope(context, dispatch))
    || response.correlationRef !== dispatch.correlationRef
    || response.result.invocationRef !== dispatch.invocationRef
    || response.result.correlationRef !== dispatch.correlationRef
    || (
      dispatch.requestedExternalSessionRef !== null
      && response.result.externalSessionRef !== dispatch.requestedExternalSessionRef
    )
  ) {
    failAfterDispatch('Family invocation response scope mismatch');
  }
  return response;
}

function validateStatus(
  context: FamilyRunInvocationContext,
  dispatch: FamilyTransportDispatchFacts,
  value: unknown,
): FamilyTransportInvocationStatus {
  const status = parseFamilyTransportInvocationStatus(value);
  if (
    !sameScope(status.scope, expectedScope(context, dispatch))
    || status.invocationRef !== dispatch.invocationRef
    || status.correlationRef !== dispatch.correlationRef
    || (
      dispatch.requestedExternalSessionRef !== null
      && status.status === 'succeeded'
      && status.externalSessionRef !== dispatch.requestedExternalSessionRef
    )
  ) {
    failAfterDispatch('Family invocation status scope mismatch');
  }
  return status;
}

export function mapFamilyLiveResponseToRuntimeEvents(
  input: StartRuntimeRunInput,
  value: unknown,
): RuntimeEvent[] {
  const validated = validateInput(input);
  const response = validateResponse(validated.context, validated.dispatch, value);
  const base = {
    canvasSessionId: validated.canvasSessionId,
    canvasRunId: validated.canvasRunId,
  };
  const events: RuntimeEvent[] = [{
    ...base,
    type: 'run.accepted',
    eventId: `family:${response.result.invocationRef}:accepted`,
    occurredAt: validated.dispatch.requestedAt,
  }];
  if (response.result.status === 'succeeded') {
    events.push({
      ...base,
      type: 'message.completed',
      eventId: `family:${response.result.invocationRef}:message`,
      occurredAt: response.result.completedAt,
      role: 'assistant',
      content: response.result.output,
    });
    events.push({
      ...base,
      type: 'run.completed',
      eventId: `family:${response.result.invocationRef}:terminal`,
      occurredAt: response.result.completedAt,
    });
  } else if (response.result.status === 'cancelled' || response.result.status === 'timed_out') {
    events.push({
      ...base,
      type: 'run.cancelled',
      eventId: `family:${response.result.invocationRef}:terminal`,
      occurredAt: response.result.completedAt,
      reason: response.result.status === 'timed_out' ? 'timeout' : 'policy',
    });
  } else {
    events.push({
      ...base,
      type: 'run.failed',
      eventId: `family:${response.result.invocationRef}:terminal`,
      occurredAt: response.result.completedAt,
      code: 'internal_error',
      message: 'Family Agent invocation failed',
      retryable: false,
    });
  }
  return events;
}

export class FamilyAgentRuntime implements RuntimeAdapter {
  constructor(private readonly transport: FamilyFederationTransport) {}

  async describe(_binding: RuntimeBindingContext): Promise<RuntimeDescriptor> {
    void _binding;
    return {
      kind: 'family-federation',
      runtimeVersion: '1',
      adapterVersion: '1',
      capabilities: { ...familyCapabilities },
    };
  }

  async health(_binding: RuntimeBindingContext): Promise<RuntimeHealth> {
    void _binding;
    return {
      status: 'ready',
      checkedAt: new Date(0).toISOString(),
      details: {},
    };
  }

  async listModels(_binding: RuntimeBindingContext): Promise<RuntimeModelEntry[]> {
    void _binding;
    throw new RuntimeCapabilityError('runtimeModelCatalog');
  }

  async createSession(_input: CreateRuntimeSessionInput): Promise<RuntimeSessionRef> {
    void _input;
    throw new RuntimeCapabilityError('persistentSessions');
  }

  async loadSession(_input: LoadRuntimeSessionInput): Promise<RuntimeSessionRef> {
    void _input;
    throw new RuntimeCapabilityError('persistentSessions');
  }

  async listSessions(_input: {
    binding: RuntimeBindingContext;
    cursor?: string;
  }): Promise<{ sessions: RuntimeSessionRef[]; nextCursor?: string }> {
    void _input;
    throw new RuntimeCapabilityError('sessionEnumeration');
  }

  async forkSession(_input: ForkRuntimeSessionInput): Promise<RuntimeSessionRef> {
    void _input;
    throw new RuntimeCapabilityError('forkSession');
  }

  async startRun(input: StartRuntimeRunInput): Promise<RuntimeRunRef> {
    const { context, dispatch } = validateInput(input);
    let injectedOutcome: unknown;
    try {
      injectedOutcome = await this.transport.invoke({ context, dispatch });
    } catch {
      failTransport();
    }
    const outcome = parseFamilyTransportInvokeOutcome(injectedOutcome);
    if (outcome.kind === 'live') {
      const response = validateResponse(context, dispatch, outcome.response);
      return {
        acceptedAt: response.result.completedAt,
        completion: { kind: 'family-live', response },
      };
    }
    const status = validateStatus(context, dispatch, outcome.status);
    return {
      acceptedAt: dispatch.requestedAt,
      completion: { kind: 'family-existing', status },
    };
  }

  streamRunEvents(_input: {
    binding: RuntimeBindingContext;
    canvasRunId: string;
    externalRunRef?: string;
    afterExternalEventRef?: string;
  }): AsyncIterable<RuntimeEvent> {
    void _input;
    throw new RuntimeCapabilityError('eventReplay');
  }

  async cancelRun(_input: {
    commandId: string;
    binding: RuntimeBindingContext;
    canvasRunId: string;
    externalRunRef?: string;
  }): Promise<RuntimeCancelAck> {
    void _input;
    throw new RuntimeCapabilityError('cancellation');
  }

  async respondToApproval(_input: RuntimeApprovalDecision): Promise<void> {
    void _input;
    throw new RuntimeCapabilityError('toolApproval');
  }

  async setSessionModel(_input: Parameters<RuntimeAdapter['setSessionModel']>[0]): Promise<void> {
    void _input;
    throw new RuntimeCapabilityError('sessionModelSwitch');
  }

  async setSessionToolPolicy(
    _input: Parameters<RuntimeAdapter['setSessionToolPolicy']>[0],
  ): Promise<void> {
    void _input;
    throw new RuntimeCapabilityError('sessionToolPolicy');
  }

  async exportSnapshot(_input: LoadRuntimeSessionInput): Promise<RuntimeSnapshot> {
    void _input;
    throw new RuntimeCapabilityError('snapshotExport');
  }

  async restoreSnapshot(
    _input: CreateRuntimeSessionInput & { snapshot: RuntimeSnapshot },
  ): Promise<RuntimeSessionRef> {
    void _input;
    throw new RuntimeCapabilityError('snapshotRestore');
  }

  async shutdown(_input: Parameters<RuntimeAdapter['shutdown']>[0]): Promise<void> {
    void _input;
  }
}
