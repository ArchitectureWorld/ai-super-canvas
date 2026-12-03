import type * as RuntimeLifecycle from './runtime-lifecycle-types';
import type * as RunLifecycle from './run-lifecycle-types';
import type {
  ActorContext,
  CreateAnchoredSessionCommand,
  ForkMessageSessionCommand,
} from '@ai-super-canvas/core';

import type {
  PersistableRunEvent,
  FamilyDispatchFacts,
  FamilyInvocationCompletion,
  FamilyInvocationRecovery,
  PrepareRunInput,
  PreparedRun,
  RunRuntimeContext,
  RuntimeRunAttachment,
  StoredRunStatus,
  StoredSessionSnapshot,
  StoredRunEvent,
} from './control-plane-run-types';

export interface LocalAlphaModelSeed {
  providerKey: string;
  modelKey: string;
  displayName: string;
  capabilities?: Readonly<Record<string, unknown>>;
}

export interface BootstrapLocalAlphaInput {
  commandId: string;
  authSubject: string;
  displayName: string;
  availableModels?: readonly LocalAlphaModelSeed[];
  defaultModelKey?: string;
  defaultModelProviderKey?: string;
}

export interface FamilyAccountProjectionInput {
  familyPersonRef: string;
  familyRef: string;
  personDisplayName: string;
  familyDisplayName: string;
  familyRole: 'owner' | 'adult' | 'child' | 'elder';
  contextVersion: number;
  familyStatus: 'active';
}

export interface FamilyAgentProjectionInput {
  actor: ActorContext;
  selectedAgentRef: string;
  scope: {
    serviceRef: string;
    familyRef: string;
    personRef: string;
    assignmentVersion: number;
    contextVersion: number;
  };
  agents: Array<{
    agentRef: string;
    displayName: string;
    status: 'available' | 'unavailable' | 'disabled';
    capabilities: readonly string[];
    system: boolean;
    observedAt: string;
  }>;
}

export interface FamilyAgentSelectionProjectionInput
  extends FamilyAgentProjectionInput {
  commandId: string;
  title: string;
}

export interface ProjectedFamilyAgentSelection {
  workspaceId: string;
  workflowId: string;
  agentBindingId: string;
}

export interface PreparedFamilyRootSession {
  workspaceId: string;
  workflowId: string;
  sessionId: string;
  nodeId: string;
  agentBindingId: string;
  status: 'active';
}

export interface BootstrappedControlPlane {
  accountId: string;
  authSubject: string;
  agentId: string;
  agentBindingId: string;
  workspaceId: string;
  workflowId: string;
  trunkRevisionId: string;
  defaultModelEntryId: string;
}

export interface EcosystemResourceRef {
  schemaVersion: 'resource-ref/1.0';
  system: 'family-ai' | 'super-canvas' | 'me-system';
  kind: string;
  id: string;
  uri: string;
}

export interface EcosystemAssetRef {
  schemaVersion: 'asset-ref/1.0';
  asset: EcosystemResourceRef;
  fileName: string;
  mediaType: string;
  sizeBytes: number;
  sha256: string;
  sensitivity: string;
  retrievalMode: 'capability';
}

export interface PrepareFamilyWorkflowInput {
  actor: ActorContext;
  workspaceId: string;
  agentBindingId: string;
  principalUri: string;
  sourceWork: EcosystemResourceRef;
  title: string;
  goal: string;
  summary: string;
  messageRefs: EcosystemResourceRef[];
  assets: EcosystemAssetRef[];
  sourceSequence: number;
  idempotencyKey: string;
}

export interface PreparedFamilyWorkflow {
  integrationId: string;
  workflowId: string;
  rootSessionCommandId: string;
  rootSessionId: string | null;
  status: 'prepared' | 'ready' | 'revoked';
}

export interface FamilyWorkflowSourceProjection {
  sourceWork: EcosystemResourceRef;
  sourceSequence: number;
  goal: string;
  summary: string;
}

export interface CreateSessionArtifactInput {
  actor: ActorContext;
  sessionId: string;
  runId: string;
  idempotencyKey: string;
  fileName: string;
  mediaType: string;
  sensitivity: string;
  content: string;
}

export interface StoredCanvasArtifact {
  artifact: EcosystemResourceRef;
  asset: EcosystemAssetRef;
  sessionId: string;
  runId: string;
  createdAt: string;
}

export type OrchestrationPhase =
  | 'canvas_prepared'
  | 'runtime_dispatched'
  | 'runtime_known'
  | 'attached'
  | 'reconciling'
  | 'retryable_failure'
  | 'terminal_failure';

export interface CreateRootSessionInput {
  actor: ActorContext;
  commandId: string;
  workflowId: string;
  agentBindingId: string;
  title: string;
}

export interface StoredModel {
  id: string;
  runtimeKind: string;
  providerKey: string;
  modelKey: string;
  displayName: string;
  capabilities: Record<string, unknown>;
}

export interface StoredSessionConfig {
  id: string;
  sessionId: string;
  version: number;
  modelEntryId: string;
  model: StoredModel;
  instructionsOverlay: string | null;
  toolPolicy: Record<string, unknown>;
  contextPolicy: Record<string, unknown>;
}

export interface CreatedSession {
  commandReceiptId: string;
  phase: OrchestrationPhase;
  sessionId: string;
  nodeId: string;
  status: 'provisioning' | 'active';
  config: StoredSessionConfig;
}

export interface AvailableModel extends StoredModel {
  availability: 'available';
}

export interface UpdateSessionConfigInput {
  actor: ActorContext;
  sessionId: string;
  commandId: string;
  expectedVersion: number;
  modelEntryId: string;
}

export interface HydratedWorkflow {
  workflow: {
    id: string;
    workspaceId: string;
    title: string;
    status: string;
    currentTrunkRevisionId: string | null;
  };
  trunk: null | {
    id: string;
    revisionNumber: number;
    content: unknown;
    contentHash: string;
  };
  anchors: Array<{
    id: string;
    sourceKind: string;
    contextTrunkRevisionId: string;
    sourceTrunkRevisionId: string | null;
    sourceMessageId: string | null;
    selector: unknown;
    quote: string | null;
  }>;
  edges: Array<{
    id: string;
    sourceSessionNodeId: string | null;
    targetSessionNodeId: string;
    kind: string;
    anchorId: string | null;
    metadata: Record<string, unknown>;
  }>;
  blocks: Array<{
    session: {
      id: string;
      workflowId: string;
      agentBindingId: string;
      parentSessionId: string | null;
      forkAnchorId: string | null;
      status: string;
      transcriptVersion: number;
    };
    node: {
      id: string;
      title: string;
      nodeKind: string;
      growthState: string;
    };
    currentConfig: StoredSessionConfig;
    messages: StoredMessage[];
    activeRun: null | {
      id: string;
      status: string;
      lastSequence: number;
    };
  }>;
}

export interface StoredMessage {
  id: string;
  sessionId: string;
  runId: string | null;
  ordinal: number;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: unknown;
  status: string;
  externalMessageRef: string | null;
  sourceRuntimeEventKey: string | null;
}

export interface PrepareAnchoredSessionInput {
  actor: ActorContext;
  command: CreateAnchoredSessionCommand;
}

export interface PreparedAnchoredSession extends CreatedSession {
  anchorId: string;
}

export interface TranscriptMessage {
  canvasMessageId: string;
  role: StoredMessage['role'];
  content: unknown;
}

export interface PrepareForkInput {
  actor: ActorContext;
  command: ForkMessageSessionCommand;
}

export interface PreparedFork extends CreatedSession {
  anchorId: string;
  parentSessionId: string;
  parentExternalSessionRef: string;
  expectedParentHistoryDigest: string;
  transcriptPrefixDigest: string;
  transcriptPrefix: TranscriptMessage[];
}

export interface RuntimeSessionAttachment {
  externalSessionRef: string;
  runtimeVersion: string;
  replayStatus: 'complete' | 'partial' | 'unknown';
  historyDigest?: string;
  metadata: Record<string, unknown>;
}

export interface BeginRuntimeDispatchInput {
  actor: ActorContext;
  commandReceiptId: string;
}

export interface RuntimeDispatchState {
  phase: OrchestrationPhase;
  dispatchAllowed: boolean;
}

export interface RuntimeResourceKnownInput {
  actor: ActorContext;
  commandReceiptId: string;
  externalResourceKind: 'session' | 'run';
  externalResourceRef: string;
  lookupMetadata?: Record<string, unknown>;
}

export interface AttachRuntimeSessionInput {
  actor: ActorContext;
  commandReceiptId: string;
  runtimeSession: RuntimeSessionAttachment;
}

export interface RuntimeCommandFailureInput {
  actor: ActorContext;
  commandReceiptId: string;
  retryable: boolean;
  error: string;
}

export interface RuntimeCommandReconcileInput {
  actor: ActorContext;
  commandReceiptId: string;
  externalResourceKind: 'session' | 'run';
  externalResourceRef?: string;
  lookupMetadata?: Record<string, unknown>;
  error: string;
}

export type RuntimeReconciliationResolution =
  | {
      kind: 'adopt-session';
      runtimeSession: RuntimeSessionAttachment;
      evidence: Record<string, unknown>;
    }
  | {
      kind: 'adopt-run';
      runtimeRun: RuntimeRunAttachment;
      evidence: Record<string, unknown>;
    }
  | {
      kind: 'absent';
      evidence: Record<string, unknown>;
    }
  | {
      kind: 'unresolved';
      evidence: Record<string, unknown>;
      error: string;
    };

export interface ResolveRuntimeReconciliationInput {
  actor: ActorContext;
  commandReceiptId: string;
  resolution: RuntimeReconciliationResolution;
}

export type RuntimeReconciliationResult =
  | {
      phase: 'attached';
      outcome: 'adopted';
      resource:
        | {
            kind: 'session';
            sessionId: string;
          }
        | {
            kind: 'run';
            runId: string;
            status: StoredRunStatus;
          };
    }
  | {
      phase: 'retryable_failure';
      outcome: 'absent';
    }
  | {
      phase: 'reconciling';
      outcome: 'unresolved';
    };

export interface SessionRuntimeContext {
  sessionId: string;
  workflowId: string;
  status: string;
  binding: {
    agentBindingId: string;
    agentId: string;
    runtimeKind: string;
    isolationKey: string;
    endpointRef: string | null;
    secretRef: string | null;
  };
  externalSessionRef: string | null;
  expectedHistoryDigest: string | null;
  config: StoredSessionConfig;
  context: Array<Record<string, unknown>>;
}

export interface ControlPlaneRepository {
  findLifecycleCommand(input:RuntimeLifecycle.LifecycleCommand):Promise<RuntimeLifecycle.PreparedLifecycle|null>;
  getFamilySessionCompletedTurn(input:{actor:ActorContext;sessionId:string}):Promise<RuntimeLifecycle.FamilyNativeTurnEvidence>;
  recordFamilyLifecycleEvidence(input:{actor:ActorContext;workflowId:string;operationId:string;sessionId:string;evidence:RuntimeLifecycle.FamilySessionControlEvidence}):Promise<void>;
  getFamilySessionCheckpoint(input:{actor:ActorContext;sessionId:string}):Promise<RuntimeLifecycle.CheckpointEnvelope|null>;
  getFamilySessionControlScope(input:{actor:ActorContext;sessionId:string}):Promise<RuntimeLifecycle.FamilySessionControlScope>;
  previewLifecycle(input:RuntimeLifecycle.LifecycleCommand):Promise<Array<{sessionId:string;context:SessionRuntimeContext;configHash:string;runtimeRefId:string;historyDigest:string;transcriptVersion:number;transcript:RuntimeLifecycle.LifecycleStep['transcript']}>>;
  prepareLifecycle(input:RuntimeLifecycle.LifecycleCommand):Promise<RuntimeLifecycle.PreparedLifecycle>;
  getLifecycle(input:{actor:ActorContext;workflowId:string;operationId:string}):Promise<RuntimeLifecycle.PreparedLifecycle>;
  claimLifecycleStep(input:{actor:ActorContext;workflowId:string;operationId:string;sessionId:string;from:string;to:string}):Promise<boolean>;
  sealCheckpoint(input:{actor:ActorContext;workflowId:string;operationId:string;sessionId:string;envelope:RuntimeLifecycle.CheckpointEnvelope}):Promise<void>;
  recordLifecycleResult(input:{actor:ActorContext;workflowId:string;operationId:string;sessionId:string;phase:string;result?:{externalSessionRef:string;runtimeVersion:string;historyDigest:string}}):Promise<void>;
  finalizeLifecycle(input:{actor:ActorContext;workflowId:string;operationId:string}):Promise<RuntimeLifecycle.LifecycleStatus>;

  getRunStatus(input:{actor:ActorContext;runId:string}):Promise<RunLifecycle.RunStatusRecord>;
  claimRunCancellation(input:RunLifecycle.CancelRunCommand):Promise<RunLifecycle.CancelDispatch>;
  finishRunCancellation(input:RunLifecycle.CancelRunCommand & {phase:'acknowledged'|'not_applied'|'unknown';outcome?:'accepted'|'already-terminal'}):Promise<void>;
  listRequestedCancellations(input:{actor:ActorContext;runId:string}):Promise<Array<{actor:ActorContext;commandId:string}>>;
  getRetryRunInput(input:{actor:ActorContext;runId:string}):Promise<{sessionId:string;content:string}>;
  bootstrapLocalAlpha(input: BootstrapLocalAlphaInput): Promise<BootstrappedControlPlane>;
  resolveActorContext(input: { authSubject: string }): Promise<ActorContext | null>;
  resolveFamilyAccount(input: FamilyAccountProjectionInput): Promise<ActorContext>;
  projectFamilyAgentSelection(
    input: FamilyAgentProjectionInput,
  ): Promise<ProjectedFamilyAgentSelection>;
  prepareFamilyRootSession(
    input: FamilyAgentSelectionProjectionInput,
  ): Promise<PreparedFamilyRootSession>;
  prepareFamilyWorkflow(
    input: PrepareFamilyWorkflowInput,
  ): Promise<PreparedFamilyWorkflow>;
  completeFamilyWorkflow(input: {
    actor: ActorContext;
    integrationId: string;
    sessionId: string;
  }): Promise<PreparedFamilyWorkflow>;
  createFamilyWorkflowRootSession(input: {
    actor: ActorContext;
    integrationId: string;
  }): Promise<PreparedFamilyWorkflow>;
  getFamilyWorkflowSource(input: {
    actor: ActorContext;
    sessionId: string;
  }): Promise<FamilyWorkflowSourceProjection | null>;
  revokeFamilyWorkflow(input: {
    actor: ActorContext;
    principalUri: string;
    workflowId: string;
  }): Promise<{ workflowId: string; status: 'revoked' }>;
  createSessionArtifact(
    input: CreateSessionArtifactInput,
  ): Promise<StoredCanvasArtifact>;
  createRootSession(input: CreateRootSessionInput): Promise<CreatedSession>;
  prepareAnchoredSession(
    input: PrepareAnchoredSessionInput,
  ): Promise<PreparedAnchoredSession>;
  prepareFork(input: PrepareForkInput): Promise<PreparedFork>;
  prepareRun(input: PrepareRunInput): Promise<PreparedRun>;
  beginFamilyDispatch(input: {
    actor: ActorContext;
    runId: string;
    requestedAt: string;
  }): Promise<FamilyDispatchFacts & {dispatchPermit: 'acquired' | 'observe'}>;
  getFamilyRunControlFacts(input:{actor:ActorContext;runId:string}):Promise<FamilyDispatchFacts>;
  getFamilyDispatchFacts(input: {
    actor: ActorContext;
    runId: string;
  }): Promise<FamilyDispatchFacts>;
  finalizeFamilyRun(input: {
    actor: ActorContext;
    runId: string;
    completion: FamilyInvocationCompletion;
  }): Promise<{ runId: string; status: 'succeeded' | 'failed' }>;
  reconcileFamilyRun(input: {
    actor: ActorContext;
    runId: string;
    recovery: FamilyInvocationRecovery;
  }): Promise<{
    runId: string;
    state: 'reconciling' | 'failed' | 'result_unavailable';
  }>;
  hydrateWorkflow(input: {
    actor: ActorContext;
    workflowId: string;
  }): Promise<HydratedWorkflow>;
  listAvailableModels(input: {
    actor: ActorContext;
    sessionId: string;
  }): Promise<AvailableModel[]>;
  updateSessionConfig(input: UpdateSessionConfigInput): Promise<StoredSessionConfig>;
  loadSessionTranscript(input: {
    actor: ActorContext;
    sessionId: string;
  }): Promise<StoredMessage[]>;
  beginRuntimeDispatch(input: BeginRuntimeDispatchInput): Promise<RuntimeDispatchState>;
  recordRuntimeResourceKnown(input: RuntimeResourceKnownInput): Promise<void>;
  attachRuntimeSession(input: AttachRuntimeSessionInput): Promise<void>;
  attachRuntimeRun(input: {
    actor: ActorContext;
    commandReceiptId: string;
    runtimeRun: RuntimeRunAttachment;
  }): Promise<void>;
  ingestRuntimeEvent(input: {
    actor: ActorContext;
    runId: string;
    event: PersistableRunEvent;
  }): Promise<StoredRunEvent>;
  listRunEvents(input: {
    actor: ActorContext;
    runId: string;
    after: number;
    limit?: number;
  }): Promise<StoredRunEvent[]>;
  getRunRuntimeContext(input: {
    actor: ActorContext;
    runId: string;
    write?: boolean;
  }): Promise<RunRuntimeContext>;
  loadSessionSnapshot(input: {
    actor: ActorContext;
    sessionId: string;
  }): Promise<StoredSessionSnapshot>;
  syncRuntimeSessionHistory(input: {
    actor: ActorContext;
    sessionId: string;
    externalSessionRef: string;
    historyDigest: string;
  }): Promise<void>;
  markRuntimeSessionUnavailable(input: {
    actor: ActorContext;
    sessionId: string;
    externalSessionRef: string;
    error: string;
  }): Promise<void>;
  markRunReconciling(input: {
    actor: ActorContext;
    runId: string;
    error: string;
  }): Promise<void>;
  reconcileOrphanedRuns(): Promise<number>;
  markRuntimeCommandFailure(input: RuntimeCommandFailureInput): Promise<void>;
  markRuntimeCommandReconciling(input: RuntimeCommandReconcileInput): Promise<void>;
  resolveRuntimeReconciliation(
    input: ResolveRuntimeReconciliationInput,
  ): Promise<RuntimeReconciliationResult>;
  getSessionRuntimeContext(input: {
    actor: ActorContext;
    sessionId: string;
    write?: boolean;
  }): Promise<SessionRuntimeContext>;
  close(): Promise<void>;
}

export class CommandPayloadConflictError extends Error {
  constructor(commandKey: string, reason?: string) {
    super(`Command payload conflict for ${commandKey}${reason ? ': '+reason : ''}`);
    this.name = 'CommandPayloadConflictError';
  }
}

export class AuthorizationError extends Error {
  constructor() {
    super('Unauthorized control-plane operation');
    this.name = 'AuthorizationError';
  }
}

export class SessionConfigVersionConflictError extends Error {
  constructor(expectedVersion: number, actualVersion: number) {
    super(`Session config version conflict: expected ${expectedVersion}, actual ${actualVersion}`);
    this.name = 'SessionConfigVersionConflictError';
  }
}
