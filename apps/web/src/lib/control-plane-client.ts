import type {
  BrowserRunEvent,
  BrowserRunEventPage,
} from '@/components/server-session-state';

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface CreatedSessionResult {
  sessionId: string;
  status: 'active';
}

export interface FamilyAgentOption {
  agentRef: string;
  displayName: string;
  status: 'available' | 'unavailable' | 'disabled';
  capabilities: string[];
  system: boolean;
  observedAt: string;
}

export interface FamilyAgentDirectory {
  identity: {
    personDisplayName: string;
    familyDisplayName: string;
    familyRole: 'owner' | 'adult' | 'child' | 'elder';
  };
  agents: FamilyAgentOption[];
}

export interface StartedRunResult {
  runId: string;
  status: string;
}

export interface SessionMessage {
  messageId: string;
  runId: string | null;
  ordinal: number;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: unknown;
  status: string;
}

export interface SessionTranscript {
  sessionId: string;
  status: string;
  messages: SessionMessage[];
  gaps: Array<{
    kind: 'family_result_unavailable';
    runId: string;
    createdAt: string;
  }>;
  activeRun: null | { runId: string; status: string };
  reconciliationState: null | {
    kind:
      | 'run-reconciling'
      | 'runtime-unavailable'
      | 'family-result-uncertain'
      | 'family-retry-available' | 'family-recovery-available';
    message: string;
  };
  runtimeAvailability: 'available' | 'unavailable';
}

export interface FamilyWorkflowSource {
  schemaVersion: 'family-workflow-source/1.0';
  sourceWork: {
    schemaVersion: 'resource-ref/1.0';
    system: 'family-ai';
    kind: 'work';
    id: string;
    uri: string;
  };
  sourceSequence: number;
  goal: string;
  summary: string;
}

interface V1ErrorEnvelope {
  ok: false;
  error: {
    code: string;
    category: string;
    message: string;
    retryable: boolean;
    requestId: string;
  };
}

const recoveryByCode: Record<string, string> = {
  CANVAS_COMMAND_CONFLICT: '当前会话仍有操作在处理，请先刷新会话状态。',
  CANVAS_COMMAND_RECONCILING: '服务器正在确认上次操作，请稍后重试读取。',
  CANVAS_INVALID_REQUEST: '请求内容不完整，请检查后重试。',
  CANVAS_RESOURCE_NOT_FOUND: '尚未分配这个 Agent，或它已不可用。',
  CANVAS_RUNTIME_SESSION_UNAVAILABLE: '历史仍在，但原运行会话已不可用。请新建会话继续。',
  CANVAS_RUNTIME_UNAVAILABLE: 'Agent 暂时不可用，请稍后刷新。',
  FAMILY_AI_UNAVAILABLE: 'Family AI 暂时不可用，请稍后重试。',
  FAMILY_CONTEXT_INVALID: 'Family AI 登录已失效，请重新进入。',
  FAMILY_RETRY_NOT_AVAILABLE: '当前请求不能安全重试。',
};
const unknownSafeError = '操作未完成，请稍后重试。';

export class ControlPlaneClientError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryable: boolean,
    readonly requestId?: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ControlPlaneClientError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length
    && actual.every((key, index) => key === expected[index]);
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && uuidPattern.test(value);
}

function isV1ErrorEnvelope(value: unknown): value is V1ErrorEnvelope {
  return (
    isRecord(value)
    && hasExactKeys(value, ['ok', 'error'])
    && value.ok === false
    && isRecord(value.error)
    && hasExactKeys(value.error, [
      'code', 'category', 'message', 'retryable', 'requestId',
    ])
    && typeof value.error.code === 'string'
    && typeof value.error.category === 'string'
    && typeof value.error.message === 'string'
    && typeof value.error.retryable === 'boolean'
    && typeof value.error.requestId === 'string'
  );
}

function isCreatedSessionResult(value: unknown): value is CreatedSessionResult {
  return (
    isRecord(value)
    && hasExactKeys(value, ['sessionId', 'status'])
    && isUuid(value.sessionId)
    && value.status === 'active'
  );
}

function exactTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}

function isFamilyAgent(value: unknown): value is FamilyAgentOption {
  return (
    isRecord(value)
    && hasExactKeys(value, [
      'agentRef', 'displayName', 'status', 'capabilities', 'system', 'observedAt',
    ])
    && typeof value.agentRef === 'string'
    && /^agent:[a-z0-9][a-z0-9._:-]{1,126}$/.test(value.agentRef)
    && typeof value.displayName === 'string'
    && value.displayName === value.displayName.trim()
    && value.displayName.length >= 1
    && value.displayName.length <= 80
    && ['available', 'unavailable', 'disabled'].includes(String(value.status))
    && Array.isArray(value.capabilities)
    && value.capabilities.length <= 100
    && value.capabilities.every((item) => (
      typeof item === 'string' && item.length >= 1 && item.length <= 100
    ))
    && typeof value.system === 'boolean'
    && exactTimestamp(value.observedAt)
  );
}

function isSafeDisplayName(value: unknown): value is string {
  return typeof value === 'string'
    && value === value.trim()
    && value.length >= 1
    && value.length <= 80
    // eslint-disable-next-line no-control-regex -- The public display-name protocol rejects C0/C1 controls.
    && !/[\u0000-\u001f\u007f-\u009f]/u.test(value)
    && !/[\uD800-\uDFFF]/u.test(value);
}

function isFamilyAgentDirectory(value: unknown): value is FamilyAgentDirectory {
  return isRecord(value)
    && hasExactKeys(value, ['identity', 'agents'])
    && isRecord(value.identity)
    && hasExactKeys(value.identity, [
      'personDisplayName', 'familyDisplayName', 'familyRole',
    ])
    && isSafeDisplayName(value.identity.personDisplayName)
    && isSafeDisplayName(value.identity.familyDisplayName)
    && ['owner', 'adult', 'child', 'elder'].includes(String(value.identity.familyRole))
    && Array.isArray(value.agents)
    && value.agents.length <= 100
    && value.agents.every(isFamilyAgent);
}

function isStartedRunResult(value: unknown): value is StartedRunResult {
  return (
    isRecord(value)
    && hasExactKeys(value, ['runId', 'status'])
    && isUuid(value.runId)
    && typeof value.status === 'string'
  );
}

function isSessionMessage(value: unknown): value is SessionMessage {
  return (
    isRecord(value)
    && hasExactKeys(value, [
      'messageId', 'runId', 'ordinal', 'role', 'content', 'status',
    ])
    && isUuid(value.messageId)
    && (value.runId === null || isUuid(value.runId))
    && typeof value.ordinal === 'number'
    && Number.isInteger(value.ordinal)
    && ['user', 'assistant', 'system', 'tool'].includes(String(value.role))
    && Object.hasOwn(value, 'content')
    && typeof value.status === 'string'
  );
}

function isTranscriptGap(value: unknown): value is SessionTranscript['gaps'][number] {
  return isRecord(value)
    && hasExactKeys(value, ['kind', 'runId', 'createdAt'])
    && value.kind === 'family_result_unavailable'
    && isUuid(value.runId)
    && exactTimestamp(value.createdAt);
}

function isSessionTranscript(value: unknown): value is SessionTranscript {
  return (
    isRecord(value)
    && hasExactKeys(value, [
      'sessionId', 'status', 'messages', 'gaps', 'activeRun',
      'reconciliationState', 'runtimeAvailability',
    ])
    && isUuid(value.sessionId)
    && typeof value.status === 'string'
    && Array.isArray(value.messages)
    && value.messages.every(isSessionMessage)
    && Array.isArray(value.gaps)
    && value.gaps.every(isTranscriptGap)
    && (
      value.activeRun === null
      || (
        isRecord(value.activeRun)
        && hasExactKeys(value.activeRun, ['runId', 'status'])
        && isUuid(value.activeRun.runId)
        && typeof value.activeRun.status === 'string'
      )
    )
    && (
      value.reconciliationState === null
      || (
        isRecord(value.reconciliationState)
        && hasExactKeys(value.reconciliationState, ['kind', 'message'])
        && (
          value.reconciliationState.kind === 'run-reconciling'
          || value.reconciliationState.kind === 'runtime-unavailable'
          || value.reconciliationState.kind === 'family-result-uncertain'
          || value.reconciliationState.kind === 'family-retry-available'
          || value.reconciliationState.kind === 'family-recovery-available'
        )
        && typeof value.reconciliationState.message === 'string'
      )
    )
    && (
      value.runtimeAvailability === 'available'
      || value.runtimeAvailability === 'unavailable'
    )
  );
}

function isRunEvent(value: unknown): value is BrowserRunEvent {
  return (
    isRecord(value)
    && hasExactKeys(value, ['sequence', 'eventType', 'payload', 'occurredAt'])
    && typeof value.sequence === 'number'
    && Number.isInteger(value.sequence)
    && value.sequence > 0
    && typeof value.eventType === 'string'
    && Object.hasOwn(value, 'payload')
    && typeof value.occurredAt === 'string'
  );
}

function isRunEventPage(value: unknown): value is BrowserRunEventPage {
  return (
    isRecord(value)
    && hasExactKeys(value, ['events', 'nextAfter', 'terminal'])
    && Array.isArray(value.events)
    && value.events.every(isRunEvent)
    && typeof value.nextAfter === 'number'
    && Number.isInteger(value.nextAfter)
    && value.nextAfter >= 0
    && (
      value.terminal === null
      || (
        isRecord(value.terminal)
        && hasExactKeys(value.terminal, ['status'])
        && ['succeeded', 'failed', 'cancelled'].includes(
          String(value.terminal.status),
        )
      )
    )
  );
}

function isFamilyWorkflowSource(value: unknown): value is FamilyWorkflowSource {
  return (
    isRecord(value)
    && hasExactKeys(value, [
      'schemaVersion', 'sourceWork', 'sourceSequence', 'goal', 'summary',
    ])
    && value.schemaVersion === 'family-workflow-source/1.0'
    && isRecord(value.sourceWork)
    && hasExactKeys(value.sourceWork, [
      'schemaVersion', 'system', 'kind', 'id', 'uri',
    ])
    && value.sourceWork.schemaVersion === 'resource-ref/1.0'
    && value.sourceWork.system === 'family-ai'
    && value.sourceWork.kind === 'work'
    && typeof value.sourceWork.id === 'string'
    && typeof value.sourceWork.uri === 'string'
    && typeof value.sourceSequence === 'number'
    && Number.isInteger(value.sourceSequence)
    && typeof value.goal === 'string'
    && typeof value.summary === 'string'
  );
}

async function requestData<T>(input: {
  init?: RequestInit;
  status: number;
  url: string;
  validate: (value: unknown) => value is T;
}): Promise<T> {
  const headers = new Headers(input.init?.headers);
  if (input.init?.body !== undefined) {
    headers.set('Content-Type', 'application/json');
  }
  const response = await fetch(input.url, {
    ...input.init,
    headers,
    cache: 'no-store',
  });
  const text = await response.text();
  let payload: unknown;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    throw new ControlPlaneClientError(
      'CANVAS_INVALID_RESPONSE',
      '服务器返回了无法识别的数据。',
      false,
      undefined,
      response.status,
    );
  }
  if (isV1ErrorEnvelope(payload)) {
    throw new ControlPlaneClientError(
      payload.error.code,
      recoveryByCode[payload.error.code] ?? unknownSafeError,
      payload.error.retryable,
      payload.error.requestId,
      response.status,
    );
  }
  if (
    !response.ok
    || response.status !== input.status
    || !isRecord(payload)
    || !hasExactKeys(payload, ['ok', 'data'])
    || payload.ok !== true
    || !input.validate(payload.data)
  ) {
    throw new ControlPlaneClientError(
      'CANVAS_INVALID_RESPONSE',
      '服务器返回了无法识别的数据。',
      false,
      undefined,
      response.status,
    );
  }
  return payload.data;
}

export const getFamilyAgents = (): Promise<FamilyAgentDirectory> => requestData({
  url: '/api/v1/agents',
  status: 200,
  validate: isFamilyAgentDirectory,
});

export const createFamilySession = (input: {
  commandId: string;
  agentRef: string;
  title: string;
}) => requestData({
  url: '/api/v1/sessions',
  status: 201,
  init: {
    method: 'POST',
    body: JSON.stringify({
      commandId: input.commandId,
      agentRef: input.agentRef,
      title: input.title,
    }),
  },
  validate: isCreatedSessionResult,
});

export const startSessionRun = (input: {
  sessionId: string;
  commandId: string;
  idempotencyKey: string;
  content: string;
}) => requestData({
  url: `/api/v1/sessions/${input.sessionId}/runs`,
  status: 202,
  init: {
    method: 'POST',
    body: JSON.stringify({
      commandId: input.commandId,
      idempotencyKey: input.idempotencyKey,
      content: input.content,
    }),
  },
  validate: isStartedRunResult,
});

export const retryFamilyRun = (input: { runId: string }) => requestData({
  url: '/api/v1/runs/retry',
  status: 202,
  init: {
    method: 'POST',
    body: JSON.stringify({
      runId: input.runId,
      confirmSameRequest: true,
    }),
  },
  validate: isStartedRunResult,
});

export const getSessionTranscript = (sessionId: string) => requestData({
  url: `/api/v1/sessions/${sessionId}/transcript`,
  status: 200,
  validate: isSessionTranscript,
});

export const getRunEvents = (input: {
  runId: string;
  after: number;
}) => requestData({
  url: `/api/v1/runs/${input.runId}/events?after=${input.after}&limit=100`,
  status: 200,
  validate: isRunEventPage,
});

export const getFamilyWorkflowSource = (sessionId: string) => requestData({
  url: `/api/v1/integrations/family-workflows/sessions/${sessionId}`,
  status: 200,
  validate: isFamilyWorkflowSource,
});
