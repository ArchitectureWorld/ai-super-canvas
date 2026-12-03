import type { ActorContext } from '@ai-super-canvas/core';
import type { StoredRunStatus } from '@ai-super-canvas/db';
import type { FamilyRequestAuthority } from '@ai-super-canvas/ai';

export type { FamilyRequestAuthority } from '@ai-super-canvas/ai';

export interface BootstrapLocalAlphaInput {
  commandId: string;
  authSubject: string;
  displayName?: string;
}

export interface LocalAlphaBootstrapDto {
  accountId: string;
  agentId: string;
  agentBindingId: string;
  workspaceId: string;
  workflowId: string;
  trunkRevisionId: string;
}

export interface CreateRootSessionInput {
  actor: ActorContext;
  commandId: string;
  workflowId: string;
  agentBindingId: string;
  title: string;
}

export interface CreatedSessionDto {
  sessionId: string;
  nodeId: string;
  status: 'active';
}

export interface StartSessionRunInput {
  previousRunId?:string;
  actor: ActorContext;
  commandId: string;
  idempotencyKey: string;
  sessionId: string;
  content: string;
  family?: FamilyRequestAuthority;
}

export interface StartedRunDto {
  runId: string;
  status: StoredRunStatus;
}

export interface RetryFamilyRunInput {
  actor: ActorContext;
  runId: string;
  confirmSameRequest: boolean;
  family: FamilyRequestAuthority;
}

export interface GetRunEventsInput {
  actor: ActorContext;
  runId: string;
  after: number;
  limit?: number;
}

export interface RunEventDto {
  sequence: number;
  eventType: string;
  payload: unknown;
  occurredAt: string;
}

export interface RunEventsPageDto {
  events: RunEventDto[];
  nextAfter: number;
  terminal: null | {
    status: 'succeeded' | 'failed' | 'cancelled';
  };
}

export interface GetSessionTranscriptInput {
  actor: ActorContext;
  sessionId: string;
}

export type RuntimeAvailability = 'available' | 'unavailable';

export type ReconciliationState =
  | {
      kind: 'run-reconciling';
      message: string;
    }
  | {
      kind: 'family-result-uncertain';
      message: string;
    }
  | {
      kind: 'family-retry-available' | 'family-recovery-available';
      message: string;
    }
  | {
      kind: 'runtime-unavailable';
      message: string;
    };

export interface SessionMessageDto {
  messageId: string;
  runId: string | null;
  ordinal: number;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: unknown;
  status: string;
}

export interface SessionTranscriptDto {
  sessionId: string;
  status: string;
  messages: SessionMessageDto[];
  gaps: Array<{
    kind: 'family_result_unavailable';
    runId: string;
    createdAt: string;
  }>;
  activeRun: null | {
    runId: string;
    status: StoredRunStatus;
  };
  reconciliationState: ReconciliationState | null;
  runtimeAvailability: RuntimeAvailability;
}
