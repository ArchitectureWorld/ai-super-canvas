import type { ActorContext } from '@ai-super-canvas/core';

import type { OrchestrationPhase, StoredMessage } from './control-plane-repository';

export class ActiveRunConflictError extends Error {
  readonly code = 'active_run_conflict' as const;

  constructor(sessionId: string) {
    super(`Session ${sessionId} already has an active Run`);
    this.name = 'ActiveRunConflictError';
  }
}

export class RunIdempotencyConflictError extends Error {
  readonly code = 'run_idempotency_conflict' as const;

  constructor(idempotencyKey: string) {
    super(`Run idempotency conflict for ${idempotencyKey}`);
    this.name = 'RunIdempotencyConflictError';
  }
}

export class RuntimeEventConflictError extends Error {
  readonly code = 'runtime_event_conflict' as const;

  constructor(runtimeEventKey: string) {
    super(`Runtime event conflict for ${runtimeEventKey}`);
    this.name = 'RuntimeEventConflictError';
  }
}

export class RunRuntimeContextUnavailableError extends Error {
  readonly code = 'run_runtime_context_unavailable' as const;

  constructor() {
    super('Run Runtime context is incomplete');
    this.name = 'RunRuntimeContextUnavailableError';
  }
}

export class RunStateConflictError extends Error {
  readonly code = 'run_state_conflict' as const;

  constructor(message: string) {
    super(message);
    this.name = 'RunStateConflictError';
  }
}

export type StoredRunStatus =
  | 'queued'
  | 'running'
  | 'waiting_approval'
  | 'reconciling'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'result_unavailable';

export interface RuntimeBindingSnapshot {
  canvasAgentBindingId: string;
  agentId: string;
  runtimeKind: string;
  isolationKey: string;
  endpointRef?: string;
  secretRef?: string;
}

export interface RuntimeModelSnapshot {
  providerKey: string;
  modelKey: string;
}

export interface RuntimeToolPolicySnapshot {
  allowedToolKeys: string[];
  deniedToolKeys: string[];
  approvalRequiredToolKeys: string[];
}

export interface RuntimeContextSnapshot {
  canvasContextRefId: string;
  scope: 'account' | 'agent' | 'workflow' | 'session' | 'run';
  visibility: 'private' | 'workspace';
  content: unknown;
  provenance: Record<string, unknown>;
}

export interface PreparedRun {
  commandReceiptId: string;
  phase: OrchestrationPhase;
  workflowId: string;
  sessionId: string;
  runId: string;
  status: StoredRunStatus;
  prompt: {
    canvasMessageId: string;
    role: 'user';
    content: string;
  };
  runtime: {
    binding: RuntimeBindingSnapshot;
    externalSessionRef: string | null;
    expectedHistoryDigest: string | null;
    model: RuntimeModelSnapshot;
    toolPolicy: RuntimeToolPolicySnapshot;
    context: RuntimeContextSnapshot[];
  };
  family?: {
    serviceRef: string;
    product: 'canvas';
    familyRef: string;
    personRef: string;
    agentRef: string;
    localSessionRef: string;
  };
}

export interface PrepareRunInput {
  previousRunId?:string;
  actor: ActorContext;
  commandId: string;
  idempotencyKey: string;
  sessionId: string;
  content: string;
}

export interface FamilyDispatchFacts {
  resultProtocolVersion?: 0 | 1;
  runId: string;
  invocationRef: string;
  correlationRef: string;
  requestSha256: string;
  serviceRef: string;
  product: 'canvas';
  familyRef: string;
  personRef: string;
  agentRef: string;
  localSessionRef: string;
  requestedExternalSessionRef: string | null;
  prompt: string;
  timeoutMs: number;
  requestedAt: string;
  uncertainUntil: string;
}

export interface FamilyInvocationCompletion {
  invocationRef: string;
  correlationRef: string;
  product: 'canvas';
  familyRef: string;
  personRef: string;
  agentRef: string;
  localSessionRef: string;
  status: 'succeeded' | 'failed' | 'cancelled' | 'timed_out';
  output: string;
  completedAt: string;
  externalSessionRef: string;
}

export type FamilyInvocationRecovery =
  | { status: 'accepted'; leaseExpiresAt: string; retryAfter: number }
  | {
      status: 'succeeded';
      externalSessionRef: string;
      completedAt: string;
      outputAvailable: boolean;
    }
  | { status: 'failed'; completedAt: string; errorCode: string }
  | { status: 'not_found'; observedAt: string };

export interface RuntimeRunAttachment {
  externalRunRef: string;
  acceptedAt: string;
}

export interface StoredRunEvent {
  runId: string;
  sequence: number;
  eventType: string;
  payload: unknown;
  externalEventRef: string | null;
  runtimeEventKey: string;
  occurredAt: string;
}

export interface PersistableRunEvent {
  runtimeEventKey: string;
  eventType: string;
  payload: unknown;
  externalEventRef?: string;
  occurredAt: string;
  message?: {
    canvasMessageId?: string;
    role: 'assistant' | 'tool';
    content: unknown;
    externalMessageRef?: string;
  };
  terminal?: {
    status: 'succeeded' | 'failed' | 'cancelled';
    errorCode?: string;
    errorMessage?: string;
  };
}

export interface RunRuntimeContext {
  actor: ActorContext;
  workflowId: string;
  sessionId: string;
  runId: string;
  status: StoredRunStatus;
  binding: RuntimeBindingSnapshot;
  externalSessionRef: string | null;
  externalRunRef: string | null;
}

export interface StoredSessionSnapshot {
  sessionId: string;
  status: string;
  messages: StoredMessage[];
  gaps: Array<{
    kind: 'family_result_unavailable';
    runId: string;
    createdAt: string;
  }>;
  familySession: boolean;
  familyRunState: null | {
    kind: 'result_uncertain' | 'retry_available' | 'recovery_available';
    runId: string;
  };
  activeRun: null | {
    runId: string;
    status: StoredRunStatus;
  };
  runtimeRef: null | {
    externalSessionRef: string;
    status: 'active' | 'historical' | 'error';
  };
}
