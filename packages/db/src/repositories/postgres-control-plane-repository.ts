import {RichDocumentSelectorSchema,validateRichDocumentSelector,type RichDocumentSelector} from '@ai-super-canvas/core';
import {acceptedDocumentSnapshot} from './canvas-proposal-repository';
import type * as RuntimeLifecycle from './runtime-lifecycle-types';
import type * as RunLifecycle from './run-lifecycle-types';
import {sourceMessageCanonical,matchesSourceSelection} from '@ai-super-canvas/core';
import { createHash, randomUUID } from 'node:crypto';

import { MAX_FILE_BYTES, attachmentRefSchema, familyWorkToCanvasSchema, canonicalIntegrationJson, canvasWorkflowIntegrationResponseSchema, type FamilyWorkToCanvas, type ActorContext } from '@ai-super-canvas/core';
import postgres from 'postgres';
import { z } from 'zod';

import {
  AuthorizationError,
  CommandPayloadConflictError,
  SessionConfigVersionConflictError,
  type AvailableModel,
  type AttachRuntimeSessionInput,
  type BeginRuntimeDispatchInput,
  type BootstrappedControlPlane,
  type BootstrapLocalAlphaInput,
  type ControlPlaneRepository,
  type FamilyAccountProjectionInput,
  type FamilyAgentProjectionInput,
  type FamilyAgentSelectionProjectionInput,
  type CreateSessionArtifactInput,
  type CreateRootSessionInput,
  type CreatedSession,
  type HydratedWorkflow,
  type LocalAlphaModelSeed,
  type PrepareFamilyWorkflowInput,
  type PreparedFamilyWorkflow,
  type PreparedFamilyRootSession,
  type ProjectedFamilyAgentSelection,
  type PrepareAnchoredSessionInput,
  type PreparedAnchoredSession,
  type PreparedFork,
  type PrepareForkInput,
  type ResolveRuntimeReconciliationInput,
  type RuntimeCommandFailureInput,
  type RuntimeCommandReconcileInput,
  type RuntimeDispatchState,
  type RuntimeReconciliationResult,
  type RuntimeResourceKnownInput,
  type RuntimeSessionAttachment,
  type SessionRuntimeContext,
  type StoredMessage,
  type StoredModel,
  type StoredSessionConfig,
  type StoredCanvasArtifact,
  type TranscriptMessage,
  type UpdateSessionConfigInput,
} from './control-plane-repository';
import {
  ActiveRunConflictError,
  type FamilyDispatchFacts,
  type FamilyInvocationCompletion,
  type FamilyInvocationRecovery,
  RunIdempotencyConflictError,
  RuntimeEventConflictError,
  RunStateConflictError,
  type PersistableRunEvent,
  type PreparedRun,
  type PrepareRunInput,
  type RuntimeBindingSnapshot,
  type RuntimeContextSnapshot,
  type RuntimeModelSnapshot,
  type RuntimeRunAttachment,
  type RunRuntimeContext,
  type RuntimeToolPolicySnapshot,
  type StoredRunEvent,
  type StoredRunStatus,
  type StoredSessionSnapshot,
} from './control-plane-run-types';

interface CanonicalPayload {
  bytes: Buffer;
  hash: string;
  text: string;
}

const runtimeRunAcceptedAtSchema = z.iso.datetime({ offset: true });

interface BootstrapReceiptRow {
  auth_subject: string;
  payload_hash: string;
  payload_canonical: string;
  status: 'pending' | 'completed';
  account_id: string | null;
  agent_id: string | null;
  agent_binding_id: string | null;
  workspace_id: string | null;
  workflow_id: string | null;
  result_payload: unknown;
}

interface FamilyWorkflowIntegrationRow {
  id: string;
  workflow_id: string;
  root_session_command_id: string;
  root_session_id: string | null;
  status: 'prepared' | 'ready' | 'revoked';
  payload_hash: string;
  payload_canonical: string;
}

interface CanvasArtifactRow {
  id: string;
  session_id: string;
  run_id: string;
  file_name: string;
  media_type: string;
  size_bytes: number;
  sha256: string;
  sensitivity: string;
  payload_hash: string;
  payload_canonical: string;
  created_at: Date;
}

function canvasArtifactResult(row: CanvasArtifactRow): StoredCanvasArtifact {
  const artifact = {
    schemaVersion: 'resource-ref/1.0' as const,
    system: 'super-canvas' as const,
    kind: 'artifact',
    id: row.id,
    uri: `ai://super-canvas/artifact/${row.id}`,
  };
  return {
    artifact,
    asset: {
      schemaVersion: 'asset-ref/1.0',
      asset: artifact,
      fileName: row.file_name,
      mediaType: row.media_type,
      sizeBytes: row.size_bytes,
      sha256: row.sha256,
      sensitivity: row.sensitivity,
      retrievalMode: 'capability',
    },
    sessionId: row.session_id,
    runId: row.run_id,
    createdAt: row.created_at.toISOString(),
  };
}

function familyWorkflowResult(
  row: FamilyWorkflowIntegrationRow,
): PreparedFamilyWorkflow {
  return {
    integrationId: row.id,
    workflowId: row.workflow_id,
    rootSessionCommandId: row.root_session_command_id,
    rootSessionId: row.root_session_id,
    status: row.status,
  };
}

interface CommandReceiptRow {
  id: string;
  payload_hash: string;
  payload_canonical: string;
  orchestration_phase: CreatedSession['phase'];
  result_type: 'session' | 'run' | null;
  result_id: string | null;
  result_payload: unknown;
}

interface RunCommandReceiptRow extends CommandReceiptRow {
  account_id: string;
  command_type: string;
  has_result_payload: boolean;
}

interface AuthorizationRow {
  workflow_id: string;
  workspace_id: string;
  agent_binding_id: string;
  agent_id: string;
  runtime_kind: string;
  isolation_key: string;
  endpoint_ref: string | null;
  secret_ref: string | null;
}

interface PrepareRunSessionRow {
  status: string;
  runtime_session_ref_id: string | null;
  external_session_ref: string | null;
  runtime_metadata: Record<string, unknown> | null;
}

interface FamilyPrepareScopeRow {
  family_ref: string;
  family_person_ref: string;
  family_agent_ref: string;
  local_session_ref: string;
  external_session_ref: string | null;
  family_service_ref: string;
}

interface FamilyDispatchRow {
  result_protocol_version: 0 | 1;
  result_sha256: string | null;
  run_id: string;
  invocation_ref: string;
  correlation_ref: string;
  request_sha256: string;
  service_ref: string;
  product: 'canvas';
  family_ref: string;
  family_person_ref: string;
  family_agent_ref: string;
  local_session_ref: string;
  requested_external_session_ref: string | null;
  prompt: unknown;
  timeout_ms: number;
  requested_at: Date | null;
  uncertain_until: Date | null;
  state: 'prepared' | 'dispatching' | 'succeeded' | 'failed' | 'result_unavailable';
}

function mapFamilyDispatchFacts(row: FamilyDispatchRow): FamilyDispatchFacts {
  if (
    typeof row.prompt !== 'string'
    || row.requested_at === null
    || row.uncertain_until === null
  ) {
    throw new RunStateConflictError('Family dispatch facts are incomplete');
  }
  return {
    resultProtocolVersion: row.result_protocol_version,
    runId: row.run_id,
    invocationRef: row.invocation_ref,
    correlationRef: row.correlation_ref,
    requestSha256: row.request_sha256,
    serviceRef: row.service_ref,
    product: row.product,
    familyRef: row.family_ref,
    personRef: row.family_person_ref,
    agentRef: row.family_agent_ref,
    localSessionRef: row.local_session_ref,
    requestedExternalSessionRef: row.requested_external_session_ref,
    prompt: row.prompt,
    timeoutMs: row.timeout_ms,
    requestedAt: row.requested_at.toISOString(),
    uncertainUntil: row.uncertain_until.toISOString(),
  };
}

interface RuntimeContextRow {
  id: string;
  scope: RuntimeContextSnapshot['scope'];
  visibility: RuntimeContextSnapshot['visibility'];
  source_kind: string;
  source_ref: string;
  snapshot: unknown;
  provenance: Record<string, unknown>;
}

interface AuthorizedContextSelector {
  accountId: string;
  agentId: string;
  workflowId: string;
  sessionId: string;
}

interface PreparedRunReplayRow {
  run_id: string;
  status: StoredRunStatus;
  session_id: string;
  agent_binding_id: string;
  trigger_message_id: string;
  model_snapshot: unknown;
  tool_policy_snapshot: unknown;
  context_policy_snapshot: unknown;
  workflow_id: string;
  message_id: string;
  message_session_id: string;
  message_workflow_id: string;
  message_role: string;
  message_status: string;
  message_actor_account_id: string | null;
  message_content: unknown;
  binding_snapshot: unknown;
  external_session_ref: string | null;
  expected_history_digest: string | null;
  family_command_receipt_id: string | null;
  family_prompt_message_id: string | null;
  family_prompt_sha256: string | null;
  family_service_ref: string | null;
  family_product: string | null;
  family_ref: string | null;
  family_person_ref: string | null;
  family_agent_ref: string | null;
  family_local_session_ref: string | null;
}

interface StoredModelRow {
  id: string;
  runtime_kind: string;
  provider_key: string;
  model_key: string;
  display_name: string;
  capabilities: Record<string, unknown>;
}

interface StoredConfigRow extends StoredModelRow {
  config_id: string;
  session_id: string;
  version: number;
  model_entry_id: string;
  instructions_overlay: string | null;
  tool_policy: Record<string, unknown>;
  context_policy: Record<string, unknown>;
}

interface ReceiptAuthorizationRow {
  id: string;
  workflow_id: string;
  command_key: string;
  result_type: 'session' | 'run';
  result_id: string;
  result_payload: unknown;
  orchestration_phase: CreatedSession['phase'];
  external_resource_kind: string | null;
  external_resource_ref: string | null;
  external_lookup_metadata: Record<string, unknown>;
  agent_binding_id: string;
  session_id: string;
  run_id: string | null;
}

interface AuthorizedRunRow extends AuthorizationRow {
  run_id: string;
  session_id: string;
  status: StoredRunStatus;
  runtime_run_ref: string | null;
  runtime_session_external_ref: string;
  runtime_binding_snapshot: unknown;
}

interface StoredRunEventRow {
  run_id: string;
  sequence: number;
  event_type: string;
  payload: unknown;
  external_event_ref: string | null;
  runtime_event_key: string;
  event_fingerprint: string;
  occurred_at: Date;
}

interface CompensationRow {
  id: string;
  status: 'pending' | 'running' | 'succeeded' | 'failed';
  attempts: number;
  external_resource_ref: string | null;
  resolution_evidence: Record<string, unknown>;
  last_error: string | null;
}

export interface PostgresControlPlaneRepositoryHooks {
  beforeLifecycleFinalAuthority?:(stage:string)=>Promise<void>|void;
  beforeRunStatusRead?:()=>Promise<void>|void;
  beforeFinalRunStatusPolicyQuery?:()=>Promise<void>|void;
  afterHydrateSnapshotEstablished?: () => Promise<void> | void;
  beforeFinalHydratePolicyQuery?: () => Promise<void> | void;
  afterReadinessTimeoutConfigured?: (tx: postgres.TransactionSql) => Promise<void> | void;
  afterFamilyFinalizeWrite?: (
    step:
      | 'runtime-ref'
      | 'family-session'
      | 'invocation'
      | 'run'
      | 'run-event'
      | 'assistant-message'
      | 'receipt',
  ) => Promise<void> | void;
  afterFamilyWorkflowRootWrite?: (
    step: 'session' | 'node' | 'family-session' | 'integration',
  ) => Promise<void> | void;
}

const familyRefPattern = /^family:[a-z0-9][a-z0-9._:-]{1,126}$/;
const personRefPattern = /^person:[a-z0-9][a-z0-9._:-]{1,126}$/;
const agentRefPattern = /^agent:[a-z0-9][a-z0-9._:-]{1,126}$/;
const serviceRefPattern = /^service:[a-z0-9][a-z0-9._:-]{1,126}$/;
const externalSessionRefPattern = /^external-session:[a-z0-9][a-z0-9._:-]{1,126}$/;
const safeErrorCodePattern = /^[A-Z][A-Z0-9_]{2,63}$/;
const familyRunTimeoutMs = 120_000;

function familyPromptSha256(prompt: string): string {
  return createHash('sha256')
    .update(JSON.stringify(prompt), 'utf8')
    .digest('hex');
}

function validFamilyPrompt(prompt: string): boolean {
  return prompt.length <= 12_000
    && /\S/u.test(prompt)
    && !prompt.includes('\0')
    && !/[\uD800-\uDFFF]/u.test(prompt);
}

function exactIsoTimestamp(value: string): boolean {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function familyRequestHash(input: {
  invocationRef: string;
  correlationRef: string;
  serviceRef: string;
  familyRef: string;
  personRef: string;
  agentRef: string;
  localSessionRef: string;
  requestedExternalSessionRef: string | null;
  prompt: string;
  timeoutMs: number;
}): string {
  const intent = {
    protocolVersion: 1,
    invocationRef: input.invocationRef,
    correlationRef: input.correlationRef,
    serviceRef: input.serviceRef,
    product: 'canvas' as const,
    familyRef: input.familyRef,
    personRef: input.personRef,
    agentRef: input.agentRef,
    localSessionRef: input.localSessionRef,
    ...(input.requestedExternalSessionRef === null
      ? {}
      : { externalSessionRef: input.requestedExternalSessionRef }),
    prompt: input.prompt,
    timeoutMs: input.timeoutMs,
    resultPersistence: "durable-v1",
  };
  return createHash('sha256').update(JSON.stringify(intent), 'utf8').digest('hex');
}

const defaultFakeModel: LocalAlphaModelSeed = {
  providerKey: 'fake',
  modelKey: 'deterministic-v1',
  displayName: 'Deterministic v1',
  capabilities: {},
};

function canonicalize(value: unknown, ancestors: Set<object>): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError('Canonical payload must contain finite JSON numbers');
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value !== 'object') {
    throw new TypeError('Canonical payload must contain only JSON data');
  }
  if (ancestors.has(value)) {
    throw new TypeError('Canonical payload must not contain circular references');
  }

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return Array.from({ length: value.length }, (_, index) => {
        if (!Object.prototype.hasOwnProperty.call(value, index)) {
          throw new TypeError('Canonical payload arrays must not be sparse');
        }
        return canonicalize(value[index], ancestors);
      });
    }

    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError('Canonical payload must contain only plain JSON objects');
    }
    const record = value as Record<string, unknown>;
    const sorted = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(record).sort()) {
      const item = record[key];
      if (item === undefined) {
        throw new TypeError('Canonical payload must not contain undefined values');
      }
      sorted[key] = canonicalize(item, ancestors);
    }
    return sorted;
  } finally {
    ancestors.delete(value);
  }
}

function toCanonicalPayload(value: unknown): CanonicalPayload {
  const text = JSON.stringify(canonicalize(value, new Set()));
  const bytes = Buffer.from(text, 'utf8');
  return {
    bytes,
    hash: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
    text,
  };
}

function exactPayloadMatches(row: BootstrapReceiptRow, payload: CanonicalPayload): boolean {
  return (
    row.payload_hash === payload.hash
    && Buffer.from(row.payload_canonical, 'utf8').equals(payload.bytes)
  );
}

function exactCommandPayloadMatches(
  row: Pick<CommandReceiptRow, 'payload_hash' | 'payload_canonical'>,
  payload: CanonicalPayload,
): boolean {
  return (
    row.payload_hash === payload.hash
    && Buffer.from(row.payload_canonical, 'utf8').equals(payload.bytes)
  );
}

function mapModel(row: StoredModelRow): StoredModel {
  return {
    id: row.id,
    runtimeKind: row.runtime_kind,
    providerKey: row.provider_key,
    modelKey: row.model_key,
    displayName: row.display_name,
    capabilities: row.capabilities,
  };
}

function mapConfig(row: StoredConfigRow): StoredSessionConfig {
  return {
    id: row.config_id,
    sessionId: row.session_id,
    version: row.version,
    modelEntryId: row.model_entry_id,
    model: mapModel(row),
    instructionsOverlay: row.instructions_overlay,
    toolPolicy: row.tool_policy,
    contextPolicy: row.context_policy,
  };
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error('Stored Runtime tool policy is invalid');
  }
  return [...value];
}

function runtimeToolPolicy(
  value: unknown,
): RuntimeToolPolicySnapshot {
  const record = plainRecord(value);
  if (!record) {
    throw new Error('Stored Runtime tool policy is invalid');
  }
  return {
    allowedToolKeys: stringArray(record.allowedToolKeys),
    deniedToolKeys: stringArray(record.deniedToolKeys),
    approvalRequiredToolKeys: stringArray(record.approvalRequiredToolKeys),
  };
}

async function loadAuthorizedContextRows(
  tx: postgres.TransactionSql,
  selector: AuthorizedContextSelector,
): Promise<RuntimeContextRow[]> {
  return tx<RuntimeContextRow[]>`
    SELECT id, scope::text AS scope, visibility::text AS visibility,
      source_kind, source_ref, snapshot, provenance
    FROM (
      SELECT id, scope, visibility, source_kind, source_ref,
        snapshot, provenance, created_at
      FROM context_refs
      WHERE scope = 'account'
        AND visibility = 'private'
        AND account_id = ${selector.accountId}
        AND (expires_at IS NULL OR expires_at > now())
      UNION ALL
      SELECT id, scope, visibility, source_kind, source_ref,
        snapshot, provenance, created_at
      FROM context_refs
      WHERE scope = 'agent'
        AND visibility = 'private'
        AND agent_id = ${selector.agentId}
        AND account_id = ${selector.accountId}
        AND (expires_at IS NULL OR expires_at > now())
      UNION ALL
      SELECT id, scope, visibility, source_kind, source_ref,
        snapshot, provenance, created_at
      FROM context_refs
      WHERE scope = 'workflow'
        AND workflow_id = ${selector.workflowId}
        AND (
          visibility = 'workspace'
          OR (visibility = 'private' AND account_id = ${selector.accountId})
        )
        AND (expires_at IS NULL OR expires_at > now())
      UNION ALL
      SELECT id, scope, visibility, source_kind, source_ref,
        snapshot, provenance, created_at
      FROM context_refs
      WHERE scope = 'session'
        AND session_id = ${selector.sessionId}
        AND (
          visibility = 'workspace'
          OR (visibility = 'private' AND account_id = ${selector.accountId})
        )
        AND (expires_at IS NULL OR expires_at > now())
    ) authorized_contexts
    ORDER BY created_at, id
  `;
}

const storedRunStatuses = new Set<StoredRunStatus>([
  'queued',
  'running',
  'waiting_approval',
  'reconciling',
  'succeeded',
  'failed',
  'cancelled',
  'result_unavailable',
]);

const orchestrationPhases = new Set<PreparedRun['phase']>([
  'canvas_prepared',
  'runtime_dispatched',
  'runtime_known',
  'attached',
  'reconciling',
  'retryable_failure',
  'terminal_failure',
]);

const contextScopes = new Set<RuntimeContextSnapshot['scope']>([
  'account',
  'agent',
  'workflow',
  'session',
  'run',
]);

const contextVisibilities = new Set<RuntimeContextSnapshot['visibility']>([
  'private',
  'workspace',
]);

function plainRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null
    ? value as Record<string, unknown>
    : null;
}

function hasExactKeys(
  record: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const allowed = new Set([...required, ...optional]);
  return required.every((key) => Object.prototype.hasOwnProperty.call(record, key))
    && Object.keys(record).every((key) => allowed.has(key));
}

function invalidPreparedRun(): never {
  throw new Error('Invalid persisted Run command result payload');
}

function parseRuntimeModelSnapshot(value: unknown): RuntimeModelSnapshot {
  const record = plainRecord(value);
  if (
    !record
    || !hasExactKeys(record, ['providerKey', 'modelKey'])
    || typeof record.providerKey !== 'string'
    || typeof record.modelKey !== 'string'
  ) {
    return invalidPreparedRun();
  }
  return {
    providerKey: record.providerKey,
    modelKey: record.modelKey,
  };
}

function parseRuntimeBindingSnapshot(value: unknown): RuntimeBindingSnapshot {
  const record = plainRecord(value);
  if (
    !record
    || !hasExactKeys(
      record,
      ['canvasAgentBindingId', 'agentId', 'runtimeKind', 'isolationKey'],
      ['endpointRef', 'secretRef'],
    )
    || typeof record.canvasAgentBindingId !== 'string'
    || !uuidPattern.test(record.canvasAgentBindingId)
    || typeof record.agentId !== 'string'
    || !uuidPattern.test(record.agentId)
    || typeof record.runtimeKind !== 'string'
    || typeof record.isolationKey !== 'string'
    || (record.endpointRef !== undefined && typeof record.endpointRef !== 'string')
    || (record.secretRef !== undefined && typeof record.secretRef !== 'string')
  ) {
    return invalidPreparedRun();
  }
  return {
    canvasAgentBindingId: record.canvasAgentBindingId,
    agentId: record.agentId,
    runtimeKind: record.runtimeKind,
    isolationKey: record.isolationKey,
    ...(record.endpointRef === undefined ? {} : { endpointRef: record.endpointRef }),
    ...(record.secretRef === undefined ? {} : { secretRef: record.secretRef }),
  };
}

function parsePreparedRunToolPolicy(value: unknown): RuntimeToolPolicySnapshot {
  const record = plainRecord(value);
  if (!record || !hasExactKeys(record, [
    'allowedToolKeys',
    'deniedToolKeys',
    'approvalRequiredToolKeys',
  ])) {
    return invalidPreparedRun();
  }
  try {
    return runtimeToolPolicy(record);
  } catch {
    return invalidPreparedRun();
  }
}

function parseRuntimeContextSnapshots(value: unknown): RuntimeContextSnapshot[] {
  if (!Array.isArray(value)) return invalidPreparedRun();
  return value.map((item) => {
    const record = plainRecord(item);
    const provenance = record ? plainRecord(record.provenance) : null;
    if (
      !record
      || !hasExactKeys(record, [
        'canvasContextRefId',
        'scope',
        'visibility',
        'content',
        'provenance',
      ])
      || typeof record.canvasContextRefId !== 'string'
      || !uuidPattern.test(record.canvasContextRefId)
      || typeof record.scope !== 'string'
      || !contextScopes.has(record.scope as RuntimeContextSnapshot['scope'])
      || typeof record.visibility !== 'string'
      || !contextVisibilities.has(
        record.visibility as RuntimeContextSnapshot['visibility'],
      )
      || !provenance
    ) {
      return invalidPreparedRun();
    }
    return {
      canvasContextRefId: record.canvasContextRefId,
      scope: record.scope as RuntimeContextSnapshot['scope'],
      visibility: record.visibility as RuntimeContextSnapshot['visibility'],
      content: record.content,
      provenance: { ...provenance },
    };
  });
}

function canonicalValuesEqual(left: unknown, right: unknown): boolean {
  try {
    return toCanonicalPayload(left).bytes.equals(toCanonicalPayload(right).bytes);
  } catch {
    return false;
  }
}

function dispatchAuthorityMatches(
  row: PreparedRunReplayRow,
  binding: RuntimeBindingSnapshot,
  storedBinding: RuntimeBindingSnapshot,
  externalSessionRef: string | null,
  expectedHistoryDigest: string | null,
): boolean {
  return binding.canvasAgentBindingId === row.agent_binding_id
    && canonicalValuesEqual(binding, storedBinding)
    && externalSessionRef === row.external_session_ref
    && expectedHistoryDigest === row.expected_history_digest;
}

function mapRunConstraintError(
  error: unknown,
  input: PrepareRunInput,
): unknown {
  if (!(error instanceof postgres.PostgresError) || error.code !== '23505') {
    return error;
  }
  if (error.constraint_name === 'runs_one_active_per_session') {
    return new ActiveRunConflictError(input.sessionId);
  }
  if (error.constraint_name === 'runs_session_idempotency_unique') {
    return new RunIdempotencyConflictError(input.idempotencyKey);
  }
  return error;
}

function parsePreparedRunReplay(
  receipt: RunCommandReceiptRow,
  row: PreparedRunReplayRow,
  input: PrepareRunInput,
  workflowId: string,
): PreparedRun {
  const record = plainRecord(receipt.result_payload);
  const familyRuntime = row.family_command_receipt_id !== null;
  const runtime = familyRuntime
    ? {
        binding: row.binding_snapshot,
        externalSessionRef: row.external_session_ref,
        expectedHistoryDigest: row.expected_history_digest,
        model: row.model_snapshot,
        toolPolicy: row.tool_policy_snapshot,
        context: row.context_policy_snapshot,
      }
    : record ? plainRecord(record.runtime) : null;
  const family = familyRuntime
    ? {
        serviceRef: row.family_service_ref,
        product: row.family_product,
        familyRef: row.family_ref,
        personRef: row.family_person_ref,
        agentRef: row.family_agent_ref,
        localSessionRef: row.family_local_session_ref,
      }
    : null;
  const prompt = family === null && record ? plainRecord(record.prompt) : null;
  const messageId = family === null ? prompt?.canvasMessageId : record?.messageId;
  const preparedKeys = familyRuntime ? [
    'familyRunResultVersion',
    'commandReceiptId',
    'workflowId',
    'sessionId',
    'runId',
    'messageId',
  ] : [
    'commandReceiptId',
    'phase',
    'workflowId',
    'sessionId',
    'runId',
    'status',
    'prompt',
    'runtime',
  ];
  if (
    receipt.command_type !== 'start-run'
    || receipt.account_id !== input.actor.accountId
    || receipt.result_type !== 'run'
    || receipt.result_id === null
    || !record
    || !hasExactKeys(record, preparedKeys)
    || record.commandReceiptId !== receipt.id
    || record.workflowId !== workflowId
    || record.sessionId !== input.sessionId
    || record.runId !== receipt.result_id
    || (familyRuntime && record.familyRunResultVersion !== 1)
    || (!familyRuntime && (
      typeof record.phase !== 'string'
      || !orchestrationPhases.has(record.phase as PreparedRun['phase'])
      || typeof record.status !== 'string'
      || !storedRunStatuses.has(record.status as StoredRunStatus)
    ))
    || typeof messageId !== 'string'
    || !uuidPattern.test(messageId)
    || (family === null && (
      !prompt
      || !hasExactKeys(prompt, ['canvasMessageId', 'role', 'content'])
      || prompt.role !== 'user'
      || typeof prompt.content !== 'string'
    ))
    || !runtime
    || !hasExactKeys(runtime, [
      'binding',
      'externalSessionRef',
      'expectedHistoryDigest',
      'model',
      'toolPolicy',
      'context',
    ])
    || (runtime.externalSessionRef !== null
      && typeof runtime.externalSessionRef !== 'string')
    || (runtime.expectedHistoryDigest !== null
      && typeof runtime.expectedHistoryDigest !== 'string')
    || (familyRuntime && (
      !family
      || typeof family.serviceRef !== 'string'
      || family.product !== 'canvas'
      || typeof family.familyRef !== 'string'
      || typeof family.personRef !== 'string'
      || typeof family.agentRef !== 'string'
      || typeof family.localSessionRef !== 'string'
    ))
  ) {
    return invalidPreparedRun();
  }

  const binding = parseRuntimeBindingSnapshot(runtime.binding);
  const storedBinding = parseRuntimeBindingSnapshot(row.binding_snapshot);
  const model = parseRuntimeModelSnapshot(runtime.model);
  const toolPolicy = parsePreparedRunToolPolicy(runtime.toolPolicy);
  const context = parseRuntimeContextSnapshots(runtime.context);
  const storedModel = parseRuntimeModelSnapshot(row.model_snapshot);
  const storedToolPolicy = parsePreparedRunToolPolicy(row.tool_policy_snapshot);
  const storedContext = parseRuntimeContextSnapshots(row.context_policy_snapshot);
  let familyIntent: Record<string, unknown> | null = null;
  if (family !== null) {
    try {
      familyIntent = plainRecord(JSON.parse(receipt.payload_canonical));
    } catch {
      familyIntent = null;
    }
  }
  if (
    row.run_id !== receipt.result_id
    || row.session_id !== input.sessionId
    || row.workflow_id !== workflowId
    || row.message_id !== row.trigger_message_id
    || row.message_id !== messageId
    || row.message_session_id !== row.session_id
    || row.message_workflow_id !== row.workflow_id
    || row.message_role !== 'user'
    || row.message_status !== 'completed'
    || row.message_actor_account_id !== input.actor.accountId
    || typeof row.message_content !== 'string'
    || row.message_content !== input.content
    || (family === null && prompt?.content !== row.message_content)
    || (family !== null && (
      !familyIntent
      || !hasExactKeys(familyIntent, [
        'idempotencyKey', 'promptSha256', 'sessionId',
      ])
      || familyIntent.sessionId !== input.sessionId
      || familyIntent.idempotencyKey !== input.idempotencyKey
      || row.family_command_receipt_id !== receipt.id
      || row.family_prompt_message_id !== row.message_id
      || row.family_prompt_sha256 !== familyIntent.promptSha256
      || familyIntent.promptSha256 !== familyPromptSha256(row.message_content)
      || familyIntent.promptSha256 !== familyPromptSha256(input.content)
      || row.family_service_ref !== family.serviceRef
      || row.family_product !== family.product
      || row.family_ref !== family.familyRef
      || row.family_person_ref !== family.personRef
      || row.family_agent_ref !== family.agentRef
      || row.family_local_session_ref !== family.localSessionRef
    ))
    || !dispatchAuthorityMatches(
      row,
      binding,
      storedBinding,
      runtime.externalSessionRef,
      runtime.expectedHistoryDigest,
    )
    || !canonicalValuesEqual(model, storedModel)
    || !canonicalValuesEqual(toolPolicy, storedToolPolicy)
    || !canonicalValuesEqual(context, storedContext)
  ) {
    return invalidPreparedRun();
  }
  return {
    commandReceiptId: receipt.id,
    phase: receipt.orchestration_phase,
    workflowId,
    sessionId: row.session_id,
    runId: row.run_id,
    status: row.status,
    prompt: {
      canvasMessageId: row.message_id,
      role: 'user',
      content: row.message_content,
    },
    runtime: {
      binding: storedBinding,
      externalSessionRef: row.external_session_ref,
      expectedHistoryDigest: row.expected_history_digest,
      model: storedModel,
      toolPolicy: storedToolPolicy,
      context: storedContext,
    },
    ...(family === null
      ? {}
      : {
          family: {
            serviceRef: family.serviceRef as string,
            product: 'canvas' as const,
            familyRef: family.familyRef as string,
            personRef: family.personRef as string,
            agentRef: family.agentRef as string,
            localSessionRef: family.localSessionRef as string,
          },
        }),
  };
}

function containsExactStructuredText(value: unknown, exact: string): boolean {
  if (typeof value === 'string') return value.includes(exact);
  if (Array.isArray(value)) {
    return value.some((item) => containsExactStructuredText(item, exact));
  }
  if (value !== null && typeof value === 'object') {
    return Object.values(value).some((item) => containsExactStructuredText(item, exact));
  }
  return false;
}

export function parseFrozenTranscriptPrefix(value: unknown): TranscriptMessage[] {
  if (!Array.isArray(value)) throw new Error('Fork receipt has no frozen transcript prefix');
  const roles = new Set(['user', 'assistant', 'system', 'tool']);
  const seen = new Set<string>();
  return value.map((item) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('Fork receipt has an invalid frozen transcript prefix');
    }
    const record = item as Record<string, unknown>;
    if (
      typeof record.canvasMessageId !== 'string'
      || !uuidPattern.test(record.canvasMessageId)
      || seen.has(record.canvasMessageId)
      || typeof record.role !== 'string'
      || !roles.has(record.role)
      || !Object.prototype.hasOwnProperty.call(record, 'content')
    ) {
      throw new Error('Fork receipt has an invalid frozen transcript prefix');
    }
    toCanonicalPayload(record.content);
    seen.add(record.canvasMessageId);
    return {
      canvasMessageId: record.canvasMessageId,
      role: record.role as TranscriptMessage['role'],
      content: record.content,
    };
  });
}

function modelsFromEnvironment(): LocalAlphaModelSeed[] {
  const modelKeys = (process.env.AI_AVAILABLE_MODELS ?? '')
    .split(',')
    .map((key) => key.trim())
    .filter(Boolean);
  if (modelKeys.length === 0) return [defaultFakeModel];
  return modelKeys.map((modelKey) => ({
    providerKey: 'fake',
    modelKey,
    displayName: modelKey,
    capabilities: {},
  }));
}

function resolveModelSeeds(input: BootstrapLocalAlphaInput): {
  defaultModelProviderKey: string;
  defaultModelKey: string;
  models: LocalAlphaModelSeed[];
} {
  const models = [...(input.availableModels ?? modelsFromEnvironment())]
    .map((model) => ({
      providerKey: model.providerKey.trim(),
      modelKey: model.modelKey.trim(),
      displayName: model.displayName.trim(),
      capabilities: model.capabilities ?? {},
    }))
    .sort((left, right) => {
      const providerOrder = left.providerKey < right.providerKey
        ? -1
        : left.providerKey > right.providerKey
          ? 1
          : 0;
      return providerOrder !== 0
        ? providerOrder
        : left.modelKey < right.modelKey
          ? -1
          : left.modelKey > right.modelKey
            ? 1
            : 0;
    });
  if (models.length === 0) {
    throw new Error('At least one available model is required');
  }
  const identities = new Set<string>();
  for (const model of models) {
    const identity = `${model.providerKey}\u0000${model.modelKey}`;
    if (!model.providerKey || !model.modelKey || !model.displayName) {
      throw new Error('Model providerKey, modelKey, and displayName are required');
    }
    if (identities.has(identity)) throw new Error(`Duplicate model seed: ${model.modelKey}`);
    identities.add(identity);
  }
  const defaultModelKey = (
    input.defaultModelKey ?? process.env.AI_DEFAULT_MODEL ?? models[0]!.modelKey
  ).trim();
  const requestedProvider = (
    input.defaultModelProviderKey ?? process.env.AI_DEFAULT_MODEL_PROVIDER ?? ''
  ).trim();
  const candidates = models.filter((model) => model.modelKey === defaultModelKey);
  if (candidates.length === 0) {
    throw new Error(`Default model is not available: ${defaultModelKey}`);
  }
  if (!requestedProvider && candidates.length > 1) {
    throw new Error(`Ambiguous default model key: ${defaultModelKey}`);
  }
  const selected = requestedProvider
    ? candidates.find((model) => model.providerKey === requestedProvider)
    : candidates[0];
  if (!selected) {
    throw new Error(`Default model provider is not available: ${requestedProvider}`);
  }
  return {
    defaultModelProviderKey: selected.providerKey,
    defaultModelKey,
    models,
  };
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function parseCompletedBootstrapReceipt(
  receipt: BootstrapReceiptRow,
): BootstrappedControlPlane {
  const value = receipt.result_payload;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid completed bootstrap receipt result payload');
  }
  const record = value as Record<string, unknown>;
  const fields = [
    'accountId',
    'agentId',
    'agentBindingId',
    'workspaceId',
    'workflowId',
    'trunkRevisionId',
    'defaultModelEntryId',
  ] as const;
  if (
    fields.some((field) => typeof record[field] !== 'string' || !uuidPattern.test(record[field]))
    || typeof record.authSubject !== 'string'
  ) {
    throw new Error('Invalid completed bootstrap receipt result payload');
  }
  const result = record as unknown as BootstrappedControlPlane;
  if (
    result.authSubject !== receipt.auth_subject
    || result.accountId !== receipt.account_id
    || result.agentId !== receipt.agent_id
    || result.agentBindingId !== receipt.agent_binding_id
    || result.workspaceId !== receipt.workspace_id
    || result.workflowId !== receipt.workflow_id
  ) {
    throw new Error('Invalid completed bootstrap receipt identity');
  }
  return result;
}

function assertResetAllowed(databaseUrl: string): void {
  const parsed = new URL(databaseUrl);
  if (
    process.env.NODE_ENV !== 'test'
    || process.env.ALLOW_TEST_DATABASE_RESET !== '1'
    || parsed.hostname !== 'postgres-test'
    || parsed.pathname !== '/canvas_s1_test'
  ) {
    throw new Error('Refusing destructive reset outside isolated canvas_s1_test database');
  }
}

function validFamilyDisplayName(value: string): boolean {
  return value.length >= 1
    && value.length <= 80
    && value === value.trim()
    && Buffer.from(value, 'utf8').toString('utf8') === value
    && [...value].every((character) => {
      const code = character.codePointAt(0)!;
      return code > 31 && (code < 127 || code > 159);
    });
}

export class FamilyWorkflowConflictError extends Error {
  constructor(readonly code: 'IDEMPOTENCY_CONFLICT' | 'FAMILY_LINK_REVOKED') {
    super(code);
    this.name = 'FamilyWorkflowConflictError';
  }
}

export class PostgresControlPlaneRepository implements ControlPlaneRepository {
  private readonly sql: ReturnType<typeof postgres>;

  async createFamilyWorkflow(input: {
    actor: { familyRef: string; personRef: string; personDisplayName: string };
    work: FamilyWorkToCanvas;
    deepLinkOrigin: string;
  }) {
    const work = familyWorkToCanvasSchema.parse(input.work);
    if (new Set(work.assets.map(item=>item.asset.uri)).size!==work.assets.length || work.assets.some(item=>item.asset.system!=='family-ai' || item.asset.kind!=='attachment' || !attachmentRefSchema.safeParse(item.asset.id).success || item.asset.uri!==`ai://family-ai/attachment/${item.asset.id}` || item.sensitivity!=='project-private' || item.sizeBytes<=0 || item.sizeBytes>MAX_FILE_BYTES)) throw new Error('INVALID_ATTACHMENT_REFERENCE');
    const origin = new URL(input.deepLinkOrigin);
    if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password || origin.pathname !== '/') throw new Error('INVALID_DEEP_LINK_ORIGIN');
    const { idempotencyKey, ...command } = work;
    const canonical = canonicalIntegrationJson(command);
    const payloadHash = createHash('sha256').update(canonical).digest('hex');
    const actor = input.actor;
    const subject = canonicalIntegrationJson({ familyRef: actor.familyRef, personRef: actor.personRef });
    return this.sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${work.sourceWork.uri}, 0))`;
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${subject}, 1))`;
      let [link] = await tx<{ family_ref: string; person_ref: string; account_id: string; workflow_id: string; root_session_id: string; status: string; payload_canonical: string }[]>`
        SELECT * FROM family_workflow_links WHERE source_work_uri = ${work.sourceWork.uri} FOR UPDATE`;
      if (link && (link.family_ref !== actor.familyRef || link.person_ref !== actor.personRef)) throw new AuthorizationError();
      if (link?.status === 'revoked') throw new FamilyWorkflowConflictError('FAMILY_LINK_REVOKED');
      if (link && link.payload_canonical !== canonical) throw new FamilyWorkflowConflictError('IDEMPOTENCY_CONFLICT');
      if (!link) {
        let [account] = await tx<{ id: string }[]>`SELECT id FROM accounts WHERE auth_subject = ${subject} FOR UPDATE`;
        if (!account) {
          account = { id: randomUUID() };
          await tx`INSERT INTO accounts (id, auth_subject, display_name) VALUES (${account.id}, ${subject}, ${actor.personDisplayName})`;
        }
        const workspaceId = randomUUID();
        const agentId = randomUUID();
        const bindingId = randomUUID();
        const workflowId = randomUUID();
        const sessionId = randomUUID();
        const trunkId = randomUUID();
        await tx`INSERT INTO agents (id, owner_account_id, name) VALUES (${agentId}, ${account.id}, 'Family Work Agent')`;
        // Persist intent only: no fake runtime, model seed, or runtime dispatch.
        await tx`INSERT INTO agent_bindings (id, agent_id, runtime_kind, isolation_key, status, is_primary)
          VALUES (${bindingId}, ${agentId}, 'hermes-acp', ${`family-work:${workflowId}`}, 'provisioning', false)`;
        await tx`INSERT INTO workspaces (id, owner_account_id, name) VALUES (${workspaceId}, ${account.id}, ${work.title})`;
        await tx`INSERT INTO workspace_members (workspace_id, account_id, role) VALUES (${workspaceId}, ${account.id}, 'owner')`;
        await tx`INSERT INTO workflows (id, workspace_id, title, created_by_account_id) VALUES (${workflowId}, ${workspaceId}, ${work.title}, ${account.id})`;
        const content = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: work.summary || work.goal }] }] };
        await tx`INSERT INTO trunk_revisions (id, workflow_id, revision_number, content, content_hash, created_by_account_id)
          VALUES (${trunkId}, ${workflowId}, 1, ${tx.json(content)}, ${createHash('sha256').update(canonicalIntegrationJson(content)).digest('hex')}, ${account.id})`;
        await tx`UPDATE workflows SET current_trunk_revision_id = ${trunkId} WHERE id = ${workflowId}`;
        await tx`INSERT INTO sessions (id, workflow_id, agent_binding_id, status, created_by_account_id)
          VALUES (${sessionId}, ${workflowId}, ${bindingId}, 'provisioning', ${account.id})`;
        await tx`INSERT INTO session_nodes (id, workflow_id, session_id, title, node_kind, growth_state)
          VALUES (${randomUUID()}, ${workflowId}, ${sessionId}, ${work.title}, 'mainline', 'active')`;
        await tx`INSERT INTO family_workflow_links (family_ref, person_ref, source_work_uri, account_id, workflow_id, root_session_id, source_sequence, payload_canonical)
          VALUES (${actor.familyRef}, ${actor.personRef}, ${work.sourceWork.uri}, ${account.id}, ${workflowId}, ${sessionId}, ${work.sourceSequence}, ${canonical})`;
        link = { family_ref: actor.familyRef, person_ref: actor.personRef, account_id: account.id, workflow_id: workflowId, root_session_id: sessionId, status: 'active', payload_canonical: canonical };
      }
      const ref = (kind: string, id: string) => ({ schemaVersion: 'resource-ref/1.0', system: 'super-canvas', kind, id, uri: `ai://super-canvas/${kind}/${id}` });
      const [firstReceipt] = await tx<{ result_payload: unknown }[]>`SELECT result_payload FROM command_receipts WHERE workflow_id = ${link.workflow_id} AND account_id = ${link.account_id} AND command_type = 'family-workflow-create' ORDER BY created_at, id LIMIT 1`;
      const result = canvasWorkflowIntegrationResponseSchema.parse(firstReceipt?.result_payload ?? { schemaVersion: 'family-workflow-result/1.0', workflow: ref('workflow', link.workflow_id), rootSession: ref('session', link.root_session_id), deepLink: `${origin.origin}/control-plane-test?sessionId=${link.root_session_id}` });
      const [receipt] = await tx<{ payload_canonical: string; account_id: string }[]>`SELECT payload_canonical, account_id FROM command_receipts WHERE workflow_id = ${link.workflow_id} AND command_key = ${idempotencyKey}`;
      if (receipt && (receipt.account_id !== link.account_id || receipt.payload_canonical !== canonical)) throw new FamilyWorkflowConflictError('IDEMPOTENCY_CONFLICT');
      if (!receipt) await tx`INSERT INTO command_receipts (id, workflow_id, account_id, command_key, command_type, payload_hash, payload_canonical, result_type, result_id, result_payload, completed_at)
        VALUES (${randomUUID()}, ${link.workflow_id}, ${link.account_id}, ${idempotencyKey}, 'family-workflow-create', ${payloadHash}, ${canonical}, 'session', ${link.root_session_id}, ${tx.json(result)}, now())`;
      return result;
    });
  }

  async revokeFamilyWorkflowLink(input: { actor: { familyRef: string; personRef: string }; workflowId: string; sourceWorkUri: string }): Promise<void> {
    await this.sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${input.sourceWorkUri}, 0))`;
      const [link] = await tx<{ family_ref: string; person_ref: string; workflow_id: string }[]>`SELECT family_ref, person_ref, workflow_id FROM family_workflow_links WHERE source_work_uri = ${input.sourceWorkUri} FOR UPDATE`;
      if (!link || link.family_ref !== input.actor.familyRef || link.person_ref !== input.actor.personRef || link.workflow_id !== input.workflowId) throw new AuthorizationError();
      await tx`UPDATE family_workflow_links SET status = 'revoked' WHERE source_work_uri = ${input.sourceWorkUri}`;
    });
  }

  constructor(
    private readonly databaseUrl: string,
    private readonly hooks: PostgresControlPlaneRepositoryHooks = {},
  ) {
    this.sql = postgres(databaseUrl, { max: 10, connect_timeout: 1 });
  }

  async checkReadiness(timeoutMs = 1000): Promise<void> {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10_000) {
      throw new RangeError('Database readiness timeout must be 1..10000ms');
    }
    await this.sql.begin(async (tx) => {
      await tx`SELECT set_config('statement_timeout', ${`${timeoutMs}ms`}, true)`;
      await this.hooks.afterReadinessTimeoutConfigured?.(tx);
      await tx`SELECT 1 AS ready`;
    });
  }

  private async loadFamilyDispatchRow(
    tx: postgres.TransactionSql,
    actor: ActorContext,
    runId: string,
    lock: boolean,
  ): Promise<FamilyDispatchRow> {
    const authorized = await this.authorizeRun(tx, actor, runId, {
      lock,
      write: true,
    });
    if (authorized.runtime_kind !== 'family-federation') {
      throw new RunStateConflictError('Run is not a Family invocation');
    }
    const query = lock
      ? tx<FamilyDispatchRow[]>`
          SELECT run.id AS run_id, invocation.invocation_ref,
            invocation.correlation_ref, invocation.request_sha256,
            invocation.result_protocol_version, invocation.result_sha256,
            invocation.service_ref, invocation.product,
            invocation.family_ref, invocation.family_person_ref,
            invocation.family_agent_ref, invocation.local_session_ref,
            invocation.requested_external_session_ref,
            message.content AS prompt, invocation.timeout_ms,
            invocation.requested_at, invocation.uncertain_until,
            invocation.state::text AS state
          FROM family_runtime_invocations invocation
          JOIN runs run ON run.id = invocation.run_id
          JOIN messages message ON message.id = run.trigger_message_id
          JOIN family_runtime_sessions family_session
            ON family_session.session_id = run.session_id
           AND family_session.account_id = ${actor.accountId}
           AND family_session.family_ref = invocation.family_ref
           AND family_session.family_person_ref = invocation.family_person_ref
           AND family_session.family_agent_ref = invocation.family_agent_ref
           AND family_session.local_session_ref = invocation.local_session_ref
          WHERE invocation.run_id = ${runId}
          FOR UPDATE OF run, invocation
        `
      : tx<FamilyDispatchRow[]>`
          SELECT run.id AS run_id, invocation.invocation_ref,
            invocation.correlation_ref, invocation.request_sha256,
            invocation.result_protocol_version, invocation.result_sha256,
            invocation.service_ref, invocation.product,
            invocation.family_ref, invocation.family_person_ref,
            invocation.family_agent_ref, invocation.local_session_ref,
            invocation.requested_external_session_ref,
            message.content AS prompt, invocation.timeout_ms,
            invocation.requested_at, invocation.uncertain_until,
            invocation.state::text AS state
          FROM family_runtime_invocations invocation
          JOIN runs run ON run.id = invocation.run_id
          JOIN messages message ON message.id = run.trigger_message_id
          JOIN family_runtime_sessions family_session
            ON family_session.session_id = run.session_id
           AND family_session.account_id = ${actor.accountId}
           AND family_session.family_ref = invocation.family_ref
           AND family_session.family_person_ref = invocation.family_person_ref
           AND family_session.family_agent_ref = invocation.family_agent_ref
           AND family_session.local_session_ref = invocation.local_session_ref
          WHERE invocation.run_id = ${runId}
        `;
    const [row] = await query;
    if (!row) throw new AuthorizationError();
    return row;
  }

  private async assertFamilyProjectOwner(tx: postgres.TransactionSql, accountId: string, workflowId: string): Promise<void> {
    const [link] = await tx`SELECT account_id,status FROM family_workflow_links WHERE workflow_id = ${workflowId} FOR SHARE`;
    if (link && (link.account_id !== accountId || link.status !== 'active')) throw new AuthorizationError();
  }

  private async assertSourcePermission(tx: postgres.TransactionSql, workflowId: string, sessionId: string, write: boolean, requireLineageRead = false): Promise<void> {
    // Root-to-child Session locks serialize default grants with permission inserts
    // (their composite FK acquires KEY SHARE), without inventing permission rows.
    const lineage=await tx<{id:string}[]>`WITH RECURSIVE ancestry AS (
      SELECT id,parent_session_id,0 AS depth FROM sessions WHERE id=${sessionId} AND workflow_id=${workflowId}
      UNION ALL SELECT s.id,s.parent_session_id,a.depth+1 FROM sessions s JOIN ancestry a ON s.id=a.parent_session_id WHERE s.workflow_id=${workflowId}
    ) SELECT s.id FROM sessions s JOIN ancestry a ON s.id=a.id ORDER BY a.depth DESC FOR UPDATE OF s`;
    const permissions=lineage.length?await tx`SELECT session_id,read_allowed,write_allowed FROM process_source_permissions WHERE workflow_id=${workflowId} AND session_id=ANY(${lineage.map(row=>row.id)}::uuid[]) FOR SHARE`:[];
    const permission=permissions.find(row=>row.session_id===sessionId);
    if (permission && (!permission.read_allowed || (write && !permission.write_allowed))) throw new AuthorizationError();
    if ((write || requireLineageRead) && permissions.some(row=>row.read_allowed===false)) throw new AuthorizationError();
  }

  private async authorizeWorkflow(
    tx: postgres.TransactionSql,
    actor: ActorContext,
    workflowId: string,
    agentBindingId?: string,
    write = false,
  ): Promise<AuthorizationRow> {
    await this.assertFamilyProjectOwner(tx, actor.accountId, workflowId);
    const allowedRoles = write
      ? ['owner', 'editor', 'runner']
      : ['owner', 'editor', 'runner', 'viewer'];
    const [authorized] = agentBindingId
      ? await tx<AuthorizationRow[]>`
          SELECT workflow.id AS workflow_id, workflow.workspace_id,
            binding.id AS agent_binding_id, binding.agent_id,
            binding.runtime_kind::text AS runtime_kind, binding.isolation_key,
            binding.endpoint_ref, binding.secret_ref
          FROM accounts account
          JOIN workflows workflow ON workflow.id = ${workflowId}
          JOIN workspace_members member
            ON member.workspace_id = workflow.workspace_id
           AND member.account_id = account.id
          JOIN agent_bindings binding ON binding.id = ${agentBindingId}
          JOIN agents agent ON agent.id = binding.agent_id AND agent.status = 'active'
          WHERE account.id = ${actor.accountId}
            AND account.auth_subject = ${actor.authSubject}
            AND member.role = ANY(${allowedRoles})
            AND binding.status IN ('ready', 'degraded')
            AND (
              agent.owner_account_id = account.id
              OR EXISTS (
                SELECT 1 FROM agent_access_grants access_grant
                WHERE access_grant.agent_id = agent.id
                  AND access_grant.account_id = account.id
                  AND access_grant.revoked_at IS NULL
              )
            )
        `
      : await tx<AuthorizationRow[]>`
          SELECT workflow.id AS workflow_id, workflow.workspace_id,
            binding.id AS agent_binding_id, binding.agent_id,
            binding.runtime_kind::text AS runtime_kind, binding.isolation_key,
            binding.endpoint_ref, binding.secret_ref
          FROM accounts account
          JOIN workflows workflow ON workflow.id = ${workflowId}
          JOIN workspace_members member
            ON member.workspace_id = workflow.workspace_id
           AND member.account_id = account.id
          JOIN agents agent
            ON agent.id = account.default_agent_id AND agent.status = 'active'
          JOIN agent_bindings binding
            ON binding.agent_id = agent.id
           AND binding.is_primary = true
           AND binding.status IN ('ready', 'degraded')
          WHERE account.id = ${actor.accountId}
            AND account.auth_subject = ${actor.authSubject}
            AND member.role = ANY(${allowedRoles})
            AND (
              agent.owner_account_id = account.id
              OR EXISTS (
                SELECT 1 FROM agent_access_grants access_grant
                WHERE access_grant.agent_id = agent.id
                  AND access_grant.account_id = account.id
                  AND access_grant.revoked_at IS NULL
              )
            )
          ORDER BY binding.id
          LIMIT 1
        `;
    if (!authorized) throw new AuthorizationError();
    return authorized;
  }

  private async authorizeWorkflowMembership(
    tx: postgres.TransactionSql,
    actor: ActorContext,
    workflowId: string,
  ): Promise<{ workflow_id: string; workspace_id: string }> {
    await this.assertFamilyProjectOwner(tx, actor.accountId, workflowId);
    const [authorized] = await tx<{ workflow_id: string; workspace_id: string }[]>`
      SELECT workflow.id AS workflow_id, workflow.workspace_id
      FROM accounts account
      JOIN workflows workflow ON workflow.id = ${workflowId}
      JOIN workspace_members member
        ON member.workspace_id = workflow.workspace_id
       AND member.account_id = account.id
      WHERE account.id = ${actor.accountId}
        AND account.auth_subject = ${actor.authSubject}
        AND member.role IN ('owner', 'editor', 'runner', 'viewer')
    `;
    if (!authorized) throw new AuthorizationError();
    return authorized;
  }

  private async authorizeSession(
    tx: postgres.TransactionSql,
    actor: ActorContext,
    sessionId: string,
    options: { lock?: boolean; write?: boolean } = {},
  ): Promise<AuthorizationRow> {
    const [sessionScope] = await tx<{ workflow_id: string }[]>`SELECT workflow_id FROM sessions WHERE id = ${sessionId}`;
    if (sessionScope) {
      await this.assertFamilyProjectOwner(tx, actor.accountId, sessionScope.workflow_id);
      await this.assertSourcePermission(tx, sessionScope.workflow_id, sessionId, options.write === true);
    }
    const allowedRoles = options.write
      ? ['owner', 'editor', 'runner']
      : ['owner', 'editor', 'runner', 'viewer'];
    const query = options.lock
      ? tx<AuthorizationRow[]>`
          SELECT session.workflow_id, workflow.workspace_id,
            binding.id AS agent_binding_id, binding.agent_id,
            binding.runtime_kind::text AS runtime_kind, binding.isolation_key,
            binding.endpoint_ref, binding.secret_ref
          FROM sessions session
          JOIN workflows workflow ON workflow.id = session.workflow_id
          JOIN accounts account
            ON account.id = ${actor.accountId}
           AND account.auth_subject = ${actor.authSubject}
          JOIN workspace_members member
            ON member.workspace_id = workflow.workspace_id
           AND member.account_id = account.id
          JOIN agent_bindings binding ON binding.id = session.agent_binding_id
          JOIN agents agent ON agent.id = binding.agent_id AND agent.status = 'active'
          WHERE session.id = ${sessionId}
            AND member.role = ANY(${allowedRoles})
            AND binding.status IN ('ready', 'degraded')
            AND NOT EXISTS (
              SELECT 1 FROM family_workflow_integrations integration
              WHERE integration.root_session_id = session.id
                AND integration.status = 'revoked'
            )
            AND (
              agent.owner_account_id = account.id
              OR EXISTS (
                SELECT 1 FROM agent_access_grants access_grant
                WHERE access_grant.agent_id = agent.id
                  AND access_grant.account_id = account.id
                  AND access_grant.revoked_at IS NULL
              )
            )
          FOR UPDATE OF session
        `
      : tx<AuthorizationRow[]>`
          SELECT session.workflow_id, workflow.workspace_id,
            binding.id AS agent_binding_id, binding.agent_id,
            binding.runtime_kind::text AS runtime_kind, binding.isolation_key,
            binding.endpoint_ref, binding.secret_ref
          FROM sessions session
          JOIN workflows workflow ON workflow.id = session.workflow_id
          JOIN accounts account
            ON account.id = ${actor.accountId}
           AND account.auth_subject = ${actor.authSubject}
          JOIN workspace_members member
            ON member.workspace_id = workflow.workspace_id
           AND member.account_id = account.id
          JOIN agent_bindings binding ON binding.id = session.agent_binding_id
          JOIN agents agent ON agent.id = binding.agent_id AND agent.status = 'active'
          WHERE session.id = ${sessionId}
            AND member.role = ANY(${allowedRoles})
            AND binding.status IN ('ready', 'degraded')
            AND NOT EXISTS (
              SELECT 1 FROM family_workflow_integrations integration
              WHERE integration.root_session_id = session.id
                AND integration.status = 'revoked'
            )
            AND (
              agent.owner_account_id = account.id
              OR EXISTS (
                SELECT 1 FROM agent_access_grants access_grant
                WHERE access_grant.agent_id = agent.id
                  AND access_grant.account_id = account.id
                  AND access_grant.revoked_at IS NULL
              )
            )
        `;
    const [authorized] = await query;
    if (!authorized) throw new AuthorizationError();
    return authorized;
  }

  private async authorizeRun(
    tx: postgres.TransactionSql,
    actor: ActorContext,
    runId: string,
    options: { lock?: boolean; write?: boolean } = {},
  ): Promise<AuthorizedRunRow> {
    const [runScope] = await tx<{ workflow_id: string; session_id: string }[]>`SELECT session.workflow_id, session.id AS session_id FROM runs run JOIN sessions session ON session.id = run.session_id WHERE run.id = ${runId}`;
    if (runScope) {
      await this.assertFamilyProjectOwner(tx, actor.accountId, runScope.workflow_id);
      await this.assertSourcePermission(tx, runScope.workflow_id, runScope.session_id, options.write === true);
    }
    const allowedRoles = options.write
      ? ['owner', 'editor', 'runner']
      : ['owner', 'editor', 'runner', 'viewer'];
    const query = options.lock
      ? tx<AuthorizedRunRow[]>`
          SELECT workflow.id AS workflow_id, workflow.workspace_id,
            binding.id AS agent_binding_id, binding.agent_id,
            binding.runtime_kind::text AS runtime_kind, binding.isolation_key,
            binding.endpoint_ref, binding.secret_ref,
            run.id AS run_id, run.session_id, run.status::text AS status,
            run.runtime_run_ref, run.runtime_session_external_ref,
            run.runtime_binding_snapshot
          FROM runs run
          JOIN sessions session ON session.id = run.session_id
          JOIN workflows workflow ON workflow.id = session.workflow_id
          JOIN accounts account
            ON account.id = ${actor.accountId}
           AND account.auth_subject = ${actor.authSubject}
          JOIN workspace_members member
            ON member.workspace_id = workflow.workspace_id
           AND member.account_id = account.id
          JOIN agent_bindings binding ON binding.id = run.agent_binding_id
          JOIN agents agent ON agent.id = binding.agent_id AND agent.status = 'active'
          WHERE run.id = ${runId}
            AND member.role = ANY(${allowedRoles})
            AND binding.status IN ('ready', 'degraded')
            AND (
              agent.owner_account_id = account.id
              OR EXISTS (
                SELECT 1 FROM agent_access_grants access_grant
                WHERE access_grant.agent_id = agent.id
                  AND access_grant.account_id = account.id
                  AND access_grant.revoked_at IS NULL
              )
            )
          FOR UPDATE OF run
        `
      : tx<AuthorizedRunRow[]>`
          SELECT workflow.id AS workflow_id, workflow.workspace_id,
            binding.id AS agent_binding_id, binding.agent_id,
            binding.runtime_kind::text AS runtime_kind, binding.isolation_key,
            binding.endpoint_ref, binding.secret_ref,
            run.id AS run_id, run.session_id, run.status::text AS status,
            run.runtime_run_ref, run.runtime_session_external_ref,
            run.runtime_binding_snapshot
          FROM runs run
          JOIN sessions session ON session.id = run.session_id
          JOIN workflows workflow ON workflow.id = session.workflow_id
          JOIN accounts account
            ON account.id = ${actor.accountId}
           AND account.auth_subject = ${actor.authSubject}
          JOIN workspace_members member
            ON member.workspace_id = workflow.workspace_id
           AND member.account_id = account.id
          JOIN agent_bindings binding ON binding.id = run.agent_binding_id
          JOIN agents agent ON agent.id = binding.agent_id AND agent.status = 'active'
          WHERE run.id = ${runId}
            AND member.role = ANY(${allowedRoles})
            AND binding.status IN ('ready', 'degraded')
            AND (
              agent.owner_account_id = account.id
              OR EXISTS (
                SELECT 1 FROM agent_access_grants access_grant
                WHERE access_grant.agent_id = agent.id
                  AND access_grant.account_id = account.id
                  AND access_grant.revoked_at IS NULL
              )
            )
        `;
    const [authorized] = await query;
    if (!authorized) throw new AuthorizationError();
    return authorized;
  }

  private async loadConfig(
    tx: postgres.TransactionSql,
    sessionId: string,
    configId?: string,
  ): Promise<StoredSessionConfig> {
    const [row] = await tx<StoredConfigRow[]>`
      SELECT config.id AS config_id, config.session_id, config.version,
        config.model_entry_id, config.instructions_overlay, config.tool_policy,
        config.context_policy, model.id, model.runtime_kind::text AS runtime_kind,
        model.provider_key, model.model_key, model.display_name, model.capabilities
      FROM session_config_revisions config
      JOIN model_catalog_entries model ON model.id = config.model_entry_id
      WHERE config.session_id = ${sessionId}
        AND (${configId ?? null}::uuid IS NULL OR config.id = ${configId ?? null})
      ORDER BY config.version DESC
      LIMIT 1
    `;
    if (!row) throw new Error(`Session config is missing for ${sessionId}`);
    return mapConfig(row);
  }

  private async replayPreparedSession(
    tx: postgres.TransactionSql,
    receipt: CommandReceiptRow,
    workflowId: string,
    kind: 'root',
  ): Promise<CreatedSession>;

  private async replayPreparedSession(
    tx: postgres.TransactionSql,
    receipt: CommandReceiptRow,
    workflowId: string,
    kind: 'anchor',
  ): Promise<PreparedAnchoredSession>;

  private async replayPreparedSession(
    tx: postgres.TransactionSql,
    receipt: CommandReceiptRow,
    workflowId: string,
    kind: 'fork',
  ): Promise<PreparedFork>;

  private async replayPreparedSession(
    tx: postgres.TransactionSql,
    receipt: CommandReceiptRow,
    workflowId: string,
    kind: 'root' | 'anchor' | 'fork',
  ): Promise<CreatedSession | PreparedAnchoredSession | PreparedFork> {
    const value = receipt.result_payload;
    if (
      receipt.result_type !== 'session'
      || receipt.result_id === null
      || value === null
      || typeof value !== 'object'
      || Array.isArray(value)
    ) {
      throw new Error('Invalid persisted Session command result payload');
    }
    const record = value as Record<string, unknown>;
    const configRecord = record.config;
    const status = record.status;
    if (
      record.commandReceiptId !== receipt.id
      || record.sessionId !== receipt.result_id
      || typeof record.nodeId !== 'string'
      || !uuidPattern.test(record.nodeId)
      || (status !== 'provisioning' && status !== 'active')
      || configRecord === null
      || typeof configRecord !== 'object'
      || Array.isArray(configRecord)
      || typeof (configRecord as Record<string, unknown>).id !== 'string'
      || !uuidPattern.test((configRecord as Record<string, unknown>).id as string)
    ) {
      throw new Error('Invalid persisted Session command result payload');
    }
    const configId = (configRecord as Record<string, unknown>).id as string;
    const [identity] = await tx<{
      session_id: string;
      node_id: string;
      parent_session_id: string | null;
      fork_anchor_id: string | null;
    }[]>`
      SELECT session.id AS session_id, node.id AS node_id,
        session.parent_session_id, session.fork_anchor_id
      FROM sessions session
      JOIN session_nodes node
        ON node.session_id = session.id AND node.workflow_id = session.workflow_id
      JOIN session_config_revisions config
        ON config.id = ${configId} AND config.session_id = session.id
      WHERE session.id = ${receipt.result_id}
        AND session.workflow_id = ${workflowId}
        AND node.id = ${record.nodeId as string}
    `;
    if (!identity) throw new Error('Invalid persisted Session result DB identity');
    const base: CreatedSession = {
      commandReceiptId: receipt.id,
      phase: receipt.orchestration_phase,
      sessionId: identity.session_id,
      nodeId: identity.node_id,
      status,
      config: await this.loadConfig(tx, identity.session_id, configId),
    };
    if (kind === 'root') {
      if (identity.parent_session_id !== null || identity.fork_anchor_id !== null) {
        throw new Error('Invalid persisted root Session DB identity');
      }
      return base;
    }
    if (
      typeof record.anchorId !== 'string'
      || !uuidPattern.test(record.anchorId)
      || identity.fork_anchor_id !== record.anchorId
    ) {
      throw new Error('Invalid persisted branch Session result payload');
    }
    const [anchor] = await tx<{ id: string }[]>`
      SELECT id FROM branch_anchors
      WHERE id = ${record.anchorId} AND workflow_id = ${workflowId}
    `;
    if (!anchor) throw new Error('Invalid persisted branch Anchor DB identity');
    if (kind === 'anchor') {
      if (identity.parent_session_id !== null) {
        throw new Error('Invalid persisted anchored Session DB identity');
      }
      return { ...base, anchorId: anchor.id };
    }
    if (
      typeof record.parentSessionId !== 'string'
      || !uuidPattern.test(record.parentSessionId)
      || identity.parent_session_id !== record.parentSessionId
      || typeof record.parentExternalSessionRef !== 'string'
      || record.parentExternalSessionRef.length === 0
      || typeof record.expectedParentHistoryDigest !== 'string'
      || record.expectedParentHistoryDigest.length === 0
      || typeof record.transcriptPrefixDigest !== 'string'
    ) {
      throw new Error('Invalid persisted fork Session result payload');
    }
    const transcriptPrefix = parseFrozenTranscriptPrefix(record.transcriptPrefix);
    const transcriptPrefixDigest = toCanonicalPayload(transcriptPrefix).hash;
    if (transcriptPrefixDigest !== record.transcriptPrefixDigest) {
      throw new Error('Invalid persisted fork transcript prefix digest');
    }
    return {
      ...base,
      anchorId: anchor.id,
      parentSessionId: record.parentSessionId,
      parentExternalSessionRef: record.parentExternalSessionRef,
      expectedParentHistoryDigest: record.expectedParentHistoryDigest,
      transcriptPrefixDigest,
      transcriptPrefix,
    };
  }

  private async loadDefaultModel(
    tx: postgres.TransactionSql,
    authorization: AuthorizationRow,
  ): Promise<StoredModelRow> {
    const [bootstrapped] = await tx<StoredModelRow[]>`
      SELECT model.id, model.runtime_kind::text AS runtime_kind, model.provider_key,
        model.model_key, model.display_name, model.capabilities
      FROM bootstrap_receipts receipt
      JOIN agents agent ON agent.id = receipt.agent_id
      JOIN model_catalog_entries model
        ON model.id::text = receipt.result_payload ->> 'defaultModelEntryId'
       AND model.model_key = agent.default_model_key
      WHERE receipt.agent_id = ${authorization.agent_id}
        AND receipt.status = 'completed'
        AND model.runtime_kind = ${authorization.runtime_kind}::runtime_kind
        AND model.availability = 'available'
      ORDER BY receipt.completed_at DESC, receipt.id DESC
      LIMIT 1
    `;
    if (bootstrapped) return bootstrapped;

    const candidates = await tx<StoredModelRow[]>`
      SELECT model.id, model.runtime_kind::text AS runtime_kind, model.provider_key,
        model.model_key, model.display_name, model.capabilities
      FROM agents agent
      JOIN model_catalog_entries model
        ON model.runtime_kind = ${authorization.runtime_kind}::runtime_kind
       AND model.model_key = agent.default_model_key
       AND model.availability = 'available'
      WHERE agent.id = ${authorization.agent_id}
      ORDER BY model.provider_key, model.model_key, model.id
    `;
    if (candidates.length !== 1) {
      throw new Error('Default model identity is missing or ambiguous for Agent binding');
    }
    return candidates[0]!;
  }

  private async loadTranscriptProjection(
    tx: postgres.TransactionSql,
    sessionId: string,
  ): Promise<StoredMessage[]> {
    const [session] = await tx<{
      parent_session_id: string | null;
      source_message_id: string | null;
    }[]>`
      SELECT session.parent_session_id, anchor.source_message_id
      FROM sessions session
      LEFT JOIN branch_anchors anchor ON anchor.id = session.fork_anchor_id
      WHERE session.id = ${sessionId}
    `;
    if (!session) throw new Error(`Session is missing: ${sessionId}`);

    let inherited: StoredMessage[] = [];
    if (session.parent_session_id && session.source_message_id) {
      const receiptRows = await tx<{ result_payload: unknown }[]>`
        SELECT result_payload
        FROM command_receipts
        WHERE command_type = 'prepare-fork'
          AND result_type = 'session'
          AND result_id = ${sessionId}
        ORDER BY created_at, id
        LIMIT 2
      `;
      if (receiptRows.length !== 1) {
        throw new Error(`Fork Session has no unique immutable receipt: ${sessionId}`);
      }
      const payload = receiptRows[0]!.result_payload;
      if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new Error('Fork receipt has an invalid result payload');
      }
      const prefix = parseFrozenTranscriptPrefix(
        (payload as Record<string, unknown>).transcriptPrefix,
      );
      const readable=prefix.length?await tx<{id:string}[]>`SELECT m.id FROM messages m LEFT JOIN process_source_permissions p ON p.session_id=m.session_id AND p.workflow_id=m.workflow_id WHERE m.id=ANY(${prefix.map(message=>message.canvasMessageId)}::uuid[]) AND coalesce(p.read_allowed,true)`:[];
      const readableIds=new Set(readable.map(message=>message.id));
      inherited = prefix.map((message, ordinal) => ({
        id: message.canvasMessageId,
        sessionId,
        runId: null,
        ordinal,
        role: message.role,
        content: message.content,
        status: 'completed',
        externalMessageRef: null,
        sourceRuntimeEventKey: null,
      })).filter(message=>readableIds.has(message.id));
    }
    const own = await tx<{
      id: string;
      session_id: string;
      run_id: string | null;
      ordinal: number;
      role: StoredMessage['role'];
      content: unknown;
      status: string;
      external_message_ref: string | null;
      source_runtime_event_key: string | null;
    }[]>`
      SELECT id, session_id, run_id, ordinal::integer AS ordinal,
        role::text AS role, content, status,
        external_message_ref, source_runtime_event_key
      FROM messages
      WHERE session_id = ${sessionId}
      ORDER BY ordinal, id
    `;
    return [
      ...inherited,
      ...own.map((message) => ({
        id: message.id,
        sessionId: message.session_id,
        runId: message.run_id,
        ordinal: message.ordinal,
        role: message.role,
        content: message.content,
        status: message.status,
        externalMessageRef: message.external_message_ref,
        sourceRuntimeEventKey: message.source_runtime_event_key,
      })),
    ];
  }

  private async authorizeReceipt(
    tx: postgres.TransactionSql,
    actor: ActorContext,
    commandReceiptId: string,
  ): Promise<ReceiptAuthorizationRow> {
    const [scope]=await tx`SELECT r.workflow_id, s.id AS session_id FROM command_receipts r LEFT JOIN runs run ON r.result_type='run' AND run.id=r.result_id JOIN sessions s ON s.id=CASE WHEN r.result_type='session' THEN r.result_id ELSE run.session_id END WHERE r.id=${commandReceiptId} AND r.account_id=${actor.accountId}`;
    if(!scope)throw new AuthorizationError();
    await this.assertFamilyProjectOwner(tx,actor.accountId,scope.workflow_id as string);
    await this.assertSourcePermission(tx,scope.workflow_id as string,scope.session_id as string,true);
    const [receipt] = await tx<ReceiptAuthorizationRow[]>`
      SELECT receipt.id, receipt.workflow_id, receipt.command_key,
        receipt.result_type, receipt.result_id, receipt.result_payload,
        receipt.orchestration_phase, receipt.external_resource_kind,
        receipt.external_resource_ref, receipt.external_lookup_metadata,
        target_session.agent_binding_id, target_session.id AS session_id,
        target_run.id AS run_id
      FROM command_receipts receipt
      JOIN accounts account
        ON account.id = receipt.account_id
       AND account.id = ${actor.accountId}
       AND account.auth_subject = ${actor.authSubject}
      JOIN workflows workflow ON workflow.id = receipt.workflow_id
      JOIN workspace_members member
        ON member.workspace_id = workflow.workspace_id
       AND member.account_id = account.id
       AND member.role IN ('owner', 'editor', 'runner')
      LEFT JOIN runs target_run
        ON receipt.result_type = 'run' AND target_run.id = receipt.result_id
      JOIN sessions target_session
        ON target_session.id = CASE
          WHEN receipt.result_type = 'session' THEN receipt.result_id
          ELSE target_run.session_id
        END
      JOIN agent_bindings binding ON binding.id = target_session.agent_binding_id
      JOIN agents agent ON agent.id = binding.agent_id AND agent.status = 'active'
      WHERE receipt.id = ${commandReceiptId}
        AND binding.status IN ('ready', 'degraded')
        AND (
          agent.owner_account_id = account.id
          OR EXISTS (
            SELECT 1 FROM agent_access_grants access_grant
            WHERE access_grant.agent_id = agent.id
              AND access_grant.account_id = account.id
              AND access_grant.revoked_at IS NULL
          )
        )
      FOR UPDATE OF receipt
    `;
    if (!receipt) throw new AuthorizationError();
    return receipt;
  }

  private compensationMetadata(
    receipt: ReceiptAuthorizationRow,
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      ...extra,
      commandId: receipt.command_key,
      canvasSessionId: receipt.session_id,
      ...(receipt.run_id ? { canvasRunId: receipt.run_id } : {}),
    };
  }

  private async upsertPendingCompensation(
    tx: postgres.TransactionSql,
    receipt: ReceiptAuthorizationRow,
    externalResourceKind: 'session' | 'run',
    externalResourceRef: string | null,
    lookupMetadata: Record<string, unknown>,
    lastError: string | null,
    resetResolution: boolean,
  ): Promise<void> {
    const [activeCompensation] = await tx<{ id: string }[]>`
      SELECT id
      FROM runtime_compensations
      WHERE command_receipt_id = ${receipt.id}
        AND external_resource_kind = ${externalResourceKind}
        AND action = 'adopt'
        AND status <> 'succeeded'
      ORDER BY created_at DESC, id DESC
      LIMIT 1
      FOR UPDATE
    `;
    if (activeCompensation) {
      await tx`
        UPDATE runtime_compensations
        SET external_resource_ref = COALESCE(
              external_resource_ref, ${externalResourceRef}
            ),
          lookup_metadata = ${tx.json(lookupMetadata as postgres.JSONValue)},
          status = CASE WHEN ${resetResolution} THEN 'pending' ELSE status END,
          last_error = ${lastError},
          resolution_evidence = CASE
            WHEN ${resetResolution} THEN '{}'::jsonb
            ELSE resolution_evidence
          END,
          resolved_at = CASE WHEN ${resetResolution} THEN NULL ELSE resolved_at END,
          updated_at = now()
        WHERE id = ${activeCompensation.id}
      `;
      return;
    }

    const [attempt] = await tx<{ count: number }[]>`
      SELECT count(*)::integer AS count
      FROM runtime_compensations
      WHERE command_receipt_id = ${receipt.id}
        AND external_resource_kind = ${externalResourceKind}
        AND action = 'adopt'
    `;
    await tx`
      INSERT INTO runtime_compensations (
        id, command_receipt_id, agent_binding_id, canvas_session_id, canvas_run_id,
        external_resource_kind, external_resource_ref, lookup_metadata,
        dedupe_key, action, status, last_error
      ) VALUES (
        ${randomUUID()}, ${receipt.id}, ${receipt.agent_binding_id},
        ${receipt.session_id}, ${receipt.run_id}, ${externalResourceKind},
        ${externalResourceRef}, ${tx.json(lookupMetadata as postgres.JSONValue)},
        ${`${externalResourceKind}:${receipt.command_key}:attempt:${(attempt?.count ?? 0) + 1}`},
        'adopt', 'pending',
        ${lastError}
      )
    `;
  }

  private async attachRuntimeSessionInTransaction(
    tx: postgres.TransactionSql,
    receipt: ReceiptAuthorizationRow,
    runtimeSession: RuntimeSessionAttachment,
    evidence: Record<string, unknown>,
  ): Promise<void> {
    if (receipt.result_type !== 'session') {
      throw new Error('Command receipt does not describe a Session');
    }
    if (receipt.orchestration_phase === 'attached') {
      if (
        receipt.external_resource_kind !== 'session'
        || receipt.external_resource_ref !== runtimeSession.externalSessionRef
      ) {
        throw new Error('Runtime Session reference conflicts with attached receipt');
      }
      const [attachedRef] = await tx<{
        external_session_ref: string;
        agent_binding_id: string;
      }[]>`
        SELECT external_session_ref, agent_binding_id
        FROM session_runtime_refs
        WHERE session_id = ${receipt.session_id}
          AND is_primary = true
          AND status = 'active'
        FOR UPDATE
      `;
      if (
        !attachedRef
        || attachedRef.external_session_ref !== runtimeSession.externalSessionRef
        || attachedRef.agent_binding_id !== receipt.agent_binding_id
      ) {
        throw new Error(
          'Runtime Session reference conflicts with active primary Runtime reference',
        );
      }
      return;
    }
    if (!['runtime_known', 'reconciling'].includes(receipt.orchestration_phase)) {
      throw new Error(`Runtime Session cannot attach from ${receipt.orchestration_phase}`);
    }
    if (
      receipt.external_resource_kind !== null
      && receipt.external_resource_kind !== 'session'
    ) {
      throw new Error('Runtime resource kind conflicts with Session attach');
    }
    if (
      receipt.external_resource_ref !== null
      && receipt.external_resource_ref !== runtimeSession.externalSessionRef
    ) {
      throw new Error('Runtime Session reference conflicts with recorded resource');
    }

    const [existingRef] = await tx<{
      id: string;
      external_session_ref: string;
      agent_binding_id: string;
    }[]>`
      SELECT id, external_session_ref, agent_binding_id
      FROM session_runtime_refs
      WHERE session_id = ${receipt.session_id} AND is_primary = true AND status = 'active'
      FOR UPDATE
    `;
    if (
      existingRef
      && (
        existingRef.external_session_ref !== runtimeSession.externalSessionRef
        || existingRef.agent_binding_id !== receipt.agent_binding_id
      )
    ) {
      throw new Error('Session already has a different active Runtime reference');
    }
    const runtimeMetadata = {
      ...runtimeSession.metadata,
      replayStatus: runtimeSession.replayStatus,
      ...(runtimeSession.historyDigest
        ? { historyDigest: runtimeSession.historyDigest }
        : {}),
    };
    if (!existingRef) {
      await tx`
        INSERT INTO session_runtime_refs (
          id, session_id, agent_binding_id, external_session_ref, runtime_version,
          is_primary, status, sync_cursor, metadata
        ) VALUES (
          ${randomUUID()}, ${receipt.session_id}, ${receipt.agent_binding_id},
          ${runtimeSession.externalSessionRef}, ${runtimeSession.runtimeVersion}, true,
          'active', '{}'::jsonb, ${tx.json(runtimeMetadata as postgres.JSONValue)}
        )
      `;
    }

    const [compensation] = await tx<CompensationRow[]>`
      SELECT id, status, attempts, external_resource_ref, resolution_evidence, last_error
      FROM runtime_compensations
      WHERE command_receipt_id = ${receipt.id}
        AND external_resource_kind = 'session' AND action = 'adopt'
      ORDER BY (status = 'succeeded') ASC, created_at DESC, id DESC
      LIMIT 1
      FOR UPDATE
    `;
    const lookupMetadata = Object.keys(receipt.external_lookup_metadata).length > 0
      ? receipt.external_lookup_metadata
      : this.compensationMetadata(receipt);
    const compensationId = compensation?.id ?? randomUUID();
    if (!compensation) {
      await tx`
        INSERT INTO runtime_compensations (
          id, command_receipt_id, agent_binding_id, canvas_session_id,
          external_resource_kind, external_resource_ref, lookup_metadata,
          dedupe_key, action, status
        ) VALUES (
          ${compensationId}, ${receipt.id}, ${receipt.agent_binding_id},
          ${receipt.session_id}, 'session', ${runtimeSession.externalSessionRef},
          ${tx.json(lookupMetadata as postgres.JSONValue)},
          ${`session:${receipt.command_key}`}, 'adopt', 'pending'
        )
      `;
    }
    if (compensation?.status !== 'succeeded') {
      await tx`
        UPDATE runtime_compensations
        SET external_resource_ref = COALESCE(
              external_resource_ref, ${runtimeSession.externalSessionRef}
            ),
          status = 'succeeded', attempts = attempts + 1, last_error = NULL,
          resolution_evidence = ${tx.json(evidence as postgres.JSONValue)},
          resolved_at = now(), updated_at = now()
        WHERE id = ${compensationId}
      `;
    }
    await tx`
      UPDATE sessions SET status = 'active', updated_at = now()
      WHERE id = ${receipt.session_id}
    `;
    await tx`
      UPDATE command_receipts
      SET orchestration_phase = 'attached',
        external_resource_kind = COALESCE(external_resource_kind, 'session'),
        external_resource_ref = COALESCE(
          external_resource_ref, ${runtimeSession.externalSessionRef}
        ),
        external_lookup_metadata = CASE
          WHEN external_lookup_metadata = '{}'::jsonb
            THEN ${tx.json(lookupMetadata as postgres.JSONValue)}
          ELSE external_lookup_metadata
        END,
        last_error = NULL, completed_at = COALESCE(completed_at, now())
      WHERE id = ${receipt.id}
    `;
  }

  private async attachRuntimeRunInTransaction(
    tx: postgres.TransactionSql,
    receipt: ReceiptAuthorizationRow,
    runtimeRun: RuntimeRunAttachment,
    evidence: Record<string, unknown>,
  ): Promise<{ runId: string; status: StoredRunStatus }> {
    if (receipt.result_type !== 'run' || receipt.run_id === null) {
      throw new Error('Command receipt does not describe a Run');
    }
    if (!runtimeRun.externalRunRef.trim()) {
      throw new Error('Runtime Run reference must not be empty');
    }
    const acceptedAtResult = runtimeRunAcceptedAtSchema.safeParse(
      runtimeRun.acceptedAt,
    );
    if (!acceptedAtResult.success) {
      throw new Error('Runtime Run acceptedAt must be an ISO timestamp');
    }
    const acceptedAt = new Date(acceptedAtResult.data);

    const [run] = await tx<{
      runtime_run_ref: string | null;
      status: StoredRunStatus;
    }[]>`
      SELECT runtime_run_ref, status::text AS status
      FROM runs
      WHERE id = ${receipt.run_id}
      FOR UPDATE
    `;
    if (!run) throw new AuthorizationError();
    if (
      run.runtime_run_ref !== null
      && run.runtime_run_ref !== runtimeRun.externalRunRef
    ) {
      throw new Error('Runtime Run reference conflicts with attached Run');
    }
    if (receipt.orchestration_phase === 'attached') {
      if (
        receipt.external_resource_kind !== 'run'
        || receipt.external_resource_ref !== runtimeRun.externalRunRef
        || run.runtime_run_ref !== runtimeRun.externalRunRef
      ) {
        throw new Error('Runtime Run reference conflicts with attached receipt');
      }
      return { runId: receipt.run_id, status: run.status };
    }
    if (!['runtime_known', 'reconciling'].includes(receipt.orchestration_phase)) {
      throw new Error(`Runtime Run cannot attach from ${receipt.orchestration_phase}`);
    }
    if (
      receipt.external_resource_kind !== null
      && receipt.external_resource_kind !== 'run'
    ) {
      throw new Error('Runtime resource kind conflicts with Run attach');
    }
    if (
      receipt.external_resource_ref !== null
      && receipt.external_resource_ref !== runtimeRun.externalRunRef
    ) {
      throw new Error('Runtime Run reference conflicts with recorded resource');
    }

    const [updatedRun] = await tx<{
      id: string;
      status: StoredRunStatus;
    }[]>`
      UPDATE runs
      SET runtime_run_ref = COALESCE(runtime_run_ref, ${runtimeRun.externalRunRef}),
        status = CASE
          WHEN status IN ('queued', 'reconciling') THEN 'running'::run_status
          ELSE status
        END,
        started_at = COALESCE(started_at, ${acceptedAt}),
        error_code = CASE
          WHEN status IN ('queued', 'reconciling') THEN NULL
          ELSE error_code
        END,
        error_message = CASE
          WHEN status IN ('queued', 'reconciling') THEN NULL
          ELSE error_message
        END,
        completed_at = CASE
          WHEN status IN ('queued', 'reconciling') THEN NULL
          ELSE completed_at
        END
      WHERE id = ${receipt.run_id}
        AND (runtime_run_ref IS NULL OR runtime_run_ref = ${runtimeRun.externalRunRef})
      RETURNING id, status::text AS status
    `;
    if (!updatedRun) {
      throw new Error('Runtime Run could not be attached');
    }

    const [updatedReceipt] = await tx<{ id: string }[]>`
      UPDATE command_receipts
      SET orchestration_phase = 'attached', external_resource_kind = 'run',
        external_resource_ref = ${runtimeRun.externalRunRef},
        last_error = NULL, completed_at = COALESCE(completed_at, now())
      WHERE id = ${receipt.id}
      RETURNING id
    `;
    if (!updatedReceipt) {
      throw new Error('Runtime Run receipt could not be attached');
    }

    const [compensation] = await tx<CompensationRow[]>`
      SELECT id, status, attempts, external_resource_ref,
        resolution_evidence, last_error
      FROM runtime_compensations
      WHERE command_receipt_id = ${receipt.id}
        AND external_resource_kind = 'run'
        AND action = 'adopt'
        AND status <> 'succeeded'
      ORDER BY created_at DESC, id DESC
      LIMIT 1
      FOR UPDATE
    `;
    if (!compensation) {
      throw new Error('Runtime Run attach has no durable compensation record');
    }
    if (
      compensation.external_resource_ref !== null
      && compensation.external_resource_ref !== runtimeRun.externalRunRef
    ) {
      throw new Error('Runtime Run reference conflicts with compensation record');
    }
    const [updatedCompensation] = await tx<{ id: string }[]>`
      UPDATE runtime_compensations
      SET external_resource_ref = COALESCE(
            external_resource_ref, ${runtimeRun.externalRunRef}
          ),
        status = 'succeeded', attempts = attempts + 1, last_error = NULL,
        resolution_evidence = ${tx.json(evidence as postgres.JSONValue)},
        resolved_at = now(), updated_at = now()
      WHERE id = ${compensation.id}
        AND status <> 'succeeded'
      RETURNING id
    `;
    if (!updatedCompensation) {
      throw new Error('Runtime Run compensation could not be resolved');
    }

    return { runId: updatedRun.id, status: updatedRun.status };
  }

  async bootstrapLocalAlpha(
    input: BootstrapLocalAlphaInput,
  ): Promise<BootstrappedControlPlane> {
    const { defaultModelProviderKey, defaultModelKey, models } = resolveModelSeeds(input);
    const payload = toCanonicalPayload({
      availableModels: models.map((model) => ({
        capabilities: model.capabilities ?? {},
        displayName: model.displayName,
        modelKey: model.modelKey,
        providerKey: model.providerKey,
      })),
      defaultModelKey,
      defaultModelProviderKey,
      displayName: input.displayName,
    });

    return this.sql.begin(async (tx) => {
      await tx`
        SELECT pg_catalog.pg_advisory_xact_lock(
          pg_catalog.hashtextextended(${input.authSubject}, 0)
        )
      `;
      const receiptId = randomUUID();
      const inserted = await tx<{ id: string }[]>`
        INSERT INTO bootstrap_receipts (
          id, auth_subject, command_key, payload_hash, payload_canonical
        ) VALUES (
          ${receiptId}, ${input.authSubject}, ${input.commandId}, ${payload.hash}, ${payload.text}
        )
        ON CONFLICT (auth_subject, command_key) DO NOTHING
        RETURNING id
      `;
      const [receipt] = await tx<BootstrapReceiptRow[]>`
        SELECT auth_subject, payload_hash, payload_canonical, status,
          account_id, agent_id, agent_binding_id, workspace_id, workflow_id,
          result_payload
        FROM bootstrap_receipts
        WHERE auth_subject = ${input.authSubject}
          AND command_key = ${input.commandId}
        FOR UPDATE
      `;
      if (!receipt) throw new Error('Bootstrap receipt disappeared');
      if (!exactPayloadMatches(receipt, payload)) {
        throw new CommandPayloadConflictError(input.commandId);
      }
      if (receipt.status === 'completed') {
        return parseCompletedBootstrapReceipt(receipt);
      }
      if (inserted.length === 0) {
        throw new Error('Bootstrap receipt is unexpectedly pending');
      }

      const [existingAccount] = await tx<{ id: string; default_agent_id: string | null }[]>`
        SELECT id, default_agent_id
        FROM accounts
        WHERE auth_subject = ${input.authSubject}
        FOR UPDATE
      `;
      const accountId = existingAccount?.id ?? randomUUID();
      if (!existingAccount) {
        await tx`
          INSERT INTO accounts (id, auth_subject, display_name)
          VALUES (${accountId}, ${input.authSubject}, ${input.displayName})
        `;
      }

      let agentId = existingAccount?.default_agent_id ?? null;
      if (agentId) {
        const [ownedAgent] = await tx<{ id: string }[]>`
          SELECT id FROM agents
          WHERE id = ${agentId} AND owner_account_id = ${accountId} AND status = 'active'
          FOR UPDATE
        `;
        if (!ownedAgent) throw new Error('Account default Agent is not active and owned');
      } else {
        agentId = randomUUID();
        await tx`
          INSERT INTO agents (
            id, owner_account_id, name, status, default_model_key
          ) VALUES (
            ${agentId}, ${accountId}, 'Local Alpha Agent', 'active', ${defaultModelKey}
          )
        `;
        await tx`UPDATE accounts SET default_agent_id = ${agentId} WHERE id = ${accountId}`;
      }

      const activeGrant = await tx<{ id: string }[]>`
        SELECT id FROM agent_access_grants
        WHERE agent_id = ${agentId} AND account_id = ${accountId} AND revoked_at IS NULL
        FOR UPDATE
      `;
      if (activeGrant.length === 0) {
        await tx`
          INSERT INTO agent_access_grants (
            id, agent_id, account_id, role, granted_by_account_id
          ) VALUES (
            ${randomUUID()}, ${agentId}, ${accountId}, 'admin', ${accountId}
          )
        `;
      }

      let [binding] = await tx<{ id: string }[]>`
        SELECT id FROM agent_bindings
        WHERE agent_id = ${agentId}
          AND runtime_kind = 'fake'
          AND is_primary = true
          AND status IN ('ready', 'degraded')
        ORDER BY created_at, id
        LIMIT 1
        FOR UPDATE
      `;
      if (!binding) {
        binding = { id: randomUUID() };
        await tx`
          INSERT INTO agent_bindings (
            id, agent_id, runtime_kind, isolation_key, status, is_primary,
            runtime_version, capabilities
          ) VALUES (
            ${binding.id}, ${agentId}, 'fake', ${`local-alpha:${accountId}`}, 'ready', true,
            'deterministic-v1', '{}'::jsonb
          )
        `;
      }

      const modelIds = new Map<string, string>();
      for (const model of models) {
        const [entry] = await tx<{ id: string }[]>`
          INSERT INTO model_catalog_entries (
            id, runtime_kind, provider_key, model_key, display_name, capabilities,
            availability, discovery_source, observed_at
          ) VALUES (
            ${randomUUID()}, 'fake', ${model.providerKey}, ${model.modelKey},
            ${model.displayName}, ${tx.json(
              (model.capabilities ?? {}) as postgres.JSONValue,
            )},
            'available', 'local-alpha-bootstrap', now()
          )
          ON CONFLICT (runtime_kind, provider_key, model_key) DO UPDATE SET
            display_name = EXCLUDED.display_name,
            capabilities = EXCLUDED.capabilities,
            availability = 'available',
            discovery_source = EXCLUDED.discovery_source,
            observed_at = EXCLUDED.observed_at
          RETURNING id
        `;
        if (!entry) throw new Error(`Model catalog upsert failed: ${model.modelKey}`);
        modelIds.set(`${model.providerKey}\u0000${model.modelKey}`, entry.id);
      }
      const defaultModelEntryId = modelIds.get(
        `${defaultModelProviderKey}\u0000${defaultModelKey}`,
      );
      if (!defaultModelEntryId) throw new Error('Default model entry was not seeded');
      await tx`
        UPDATE agents SET default_model_key = ${defaultModelKey}, updated_at = now()
        WHERE id = ${agentId}
      `;

      let [workspace] = await tx<{ id: string }[]>`
        SELECT id FROM workspaces
        WHERE owner_account_id = ${accountId}
        ORDER BY created_at, id
        LIMIT 1
        FOR UPDATE
      `;
      if (!workspace) {
        workspace = { id: randomUUID() };
        await tx`
          INSERT INTO workspaces (id, owner_account_id, name)
          VALUES (${workspace.id}, ${accountId}, 'Local Alpha Workspace')
        `;
      }
      await tx`
        INSERT INTO workspace_members (workspace_id, account_id, role)
        VALUES (${workspace.id}, ${accountId}, 'owner')
        ON CONFLICT (workspace_id, account_id) DO UPDATE SET role = 'owner'
      `;

      let [workflow] = await tx<{ id: string; current_trunk_revision_id: string | null }[]>`
        SELECT id, current_trunk_revision_id
        FROM workflows
        WHERE workspace_id = ${workspace.id} AND status = 'active'
        ORDER BY created_at, id
        LIMIT 1
        FOR UPDATE
      `;
      if (!workflow) {
        workflow = { id: randomUUID(), current_trunk_revision_id: null };
        await tx`
          INSERT INTO workflows (
            id, workspace_id, title, status, created_by_account_id
          ) VALUES (
            ${workflow.id}, ${workspace.id}, 'Local Alpha Workflow', 'active', ${accountId}
          )
        `;
      }

      let trunkRevisionId = workflow.current_trunk_revision_id;
      if (!trunkRevisionId) {
        trunkRevisionId = randomUUID();
        const trunkContent = { blocks: [], type: 'document' };
        const trunkPayload = toCanonicalPayload(trunkContent);
        await tx`
          INSERT INTO trunk_revisions (
            id, workflow_id, revision_number, content, content_hash, created_by_account_id
          ) VALUES (
            ${trunkRevisionId}, ${workflow.id}, 1, ${tx.json(trunkContent)},
            ${trunkPayload.hash}, ${accountId}
          )
        `;
        await tx`
          UPDATE workflows
          SET current_trunk_revision_id = ${trunkRevisionId}, updated_at = now()
          WHERE id = ${workflow.id}
        `;
      }

      const result: BootstrappedControlPlane = {
        accountId,
        authSubject: input.authSubject,
        agentId,
        agentBindingId: binding.id,
        workspaceId: workspace.id,
        workflowId: workflow.id,
        trunkRevisionId,
        defaultModelEntryId,
      };
      await tx`
        UPDATE bootstrap_receipts
        SET status = 'completed', account_id = ${accountId}, agent_id = ${agentId},
          agent_binding_id = ${binding.id}, workspace_id = ${workspace.id},
          workflow_id = ${workflow.id}, result_payload = ${tx.json(
            result as unknown as postgres.JSONValue,
          )},
          completed_at = now()
        WHERE id = ${receiptId}
      `;
      return result;
    });
  }

  async prepareFamilyWorkflow(
    input: PrepareFamilyWorkflowInput,
  ): Promise<PreparedFamilyWorkflow> {
    const sourceProjection = {
      assets: input.assets,
      goal: input.goal,
      messageRefs: input.messageRefs,
      schemaVersion: 'family-work-source/1.0',
      sourceSequence: input.sourceSequence,
      sourceWork: input.sourceWork,
      summary: input.summary,
    };
    const payload = toCanonicalPayload({
      accountId: input.actor.accountId,
      agentBindingId: input.agentBindingId,
      principalUri: input.principalUri,
      sourceProjection,
      title: input.title,
      workspaceId: input.workspaceId,
    });
    return this.sql.begin(async (tx) => {
      await tx`
        SELECT pg_catalog.pg_advisory_xact_lock(
          pg_catalog.hashtextextended(
            ${JSON.stringify([input.principalUri, input.idempotencyKey])}, 0
          )
        )
      `;
      const [authorized] = await tx<{ allowed: boolean }[]>`
        SELECT true AS allowed
        FROM workspace_members wm
        JOIN agent_bindings ab ON ab.id = ${input.agentBindingId}
        JOIN agent_access_grants ag
          ON ag.agent_id = ab.agent_id
         AND ag.account_id = ${input.actor.accountId}
         AND ag.revoked_at IS NULL
        WHERE wm.workspace_id = ${input.workspaceId}
          AND wm.account_id = ${input.actor.accountId}
          AND ab.status IN ('ready', 'degraded')
        LIMIT 1
      `;
      if (!authorized) throw new AuthorizationError();
      const [existing] = await tx<FamilyWorkflowIntegrationRow[]>`
        SELECT id, workflow_id, root_session_command_id, root_session_id,
          status, payload_hash, payload_canonical
        FROM family_workflow_integrations
        WHERE principal_uri = ${input.principalUri}
          AND (
            idempotency_key = ${input.idempotencyKey}
            OR (
              source_work_uri = ${input.sourceWork.uri}
              AND source_sequence = ${input.sourceSequence}
            )
          )
        ORDER BY created_at, id
        LIMIT 1
        FOR UPDATE
      `;
      if (existing) {
        if (!exactCommandPayloadMatches(existing, payload)) {
          throw new CommandPayloadConflictError(input.idempotencyKey);
        }
        if (existing.status === 'revoked') {
          throw new CommandPayloadConflictError(input.idempotencyKey);
        }
        return familyWorkflowResult(existing);
      }
      const workflowId = randomUUID();
      const revisionId = randomUUID();
      const integrationId = randomUUID();
      const rootSessionCommandId = randomUUID();
      await tx`
        INSERT INTO workflows (
          id, workspace_id, title, status, created_by_account_id
        ) VALUES (
          ${workflowId}, ${input.workspaceId}, ${input.title}, 'active',
          ${input.actor.accountId}
        )
      `;
      const trunkContent = {
        blocks: [{ type: 'family-work-source', ...sourceProjection }],
        type: 'document',
      };
      const trunkPayload = toCanonicalPayload(trunkContent);
      await tx`
        INSERT INTO trunk_revisions (
          id, workflow_id, revision_number, content, content_hash,
          created_by_account_id
        ) VALUES (
          ${revisionId}, ${workflowId}, 1,
          ${tx.json(trunkContent as unknown as postgres.JSONValue)},
          ${trunkPayload.hash}, ${input.actor.accountId}
        )
      `;
      await tx`
        UPDATE workflows
        SET current_trunk_revision_id = ${revisionId}, updated_at = now()
        WHERE id = ${workflowId}
      `;
      await tx`
        INSERT INTO family_workflow_integrations (
          id, account_id, workspace_id, agent_binding_id, principal_uri,
          source_work_uri, source_sequence, idempotency_key, payload_hash,
          payload_canonical, source_projection, workflow_id,
          root_session_command_id, status
        ) VALUES (
          ${integrationId}, ${input.actor.accountId}, ${input.workspaceId},
          ${input.agentBindingId}, ${input.principalUri}, ${input.sourceWork.uri},
          ${input.sourceSequence}, ${input.idempotencyKey}, ${payload.hash},
          ${payload.text},
          ${tx.json(sourceProjection as unknown as postgres.JSONValue)},
          ${workflowId}, ${rootSessionCommandId}, 'prepared'
        )
      `;
      return {
        integrationId,
        workflowId,
        rootSessionCommandId,
        rootSessionId: null,
        status: 'prepared',
      };
    });
  }

  async completeFamilyWorkflow(input: {
    actor: ActorContext;
    integrationId: string;
    sessionId: string;
  }): Promise<PreparedFamilyWorkflow> {
    return this.sql.begin(async (tx) => {
      const [integration] = await tx<
        (FamilyWorkflowIntegrationRow & {
          account_id: string;
          agent_binding_id: string;
        })[]
      >`
        SELECT id, account_id, agent_binding_id, workflow_id,
          root_session_command_id, root_session_id, status,
          payload_hash, payload_canonical
        FROM family_workflow_integrations
        WHERE id = ${input.integrationId}
        FOR UPDATE
      `;
      if (!integration || integration.account_id !== input.actor.accountId) {
        throw new AuthorizationError();
      }
      if (integration.status === 'ready') {
        if (integration.root_session_id !== input.sessionId) {
          throw new CommandPayloadConflictError(input.integrationId);
        }
        return familyWorkflowResult(integration);
      }
      const [session] = await tx<{ id: string }[]>`
        SELECT id FROM sessions
        WHERE id = ${input.sessionId}
          AND workflow_id = ${integration.workflow_id}
          AND agent_binding_id = ${integration.agent_binding_id}
          AND created_by_account_id = ${input.actor.accountId}
      `;
      if (!session) throw new AuthorizationError();
      const [ready] = await tx<FamilyWorkflowIntegrationRow[]>`
        UPDATE family_workflow_integrations
        SET root_session_id = ${input.sessionId}, status = 'ready', updated_at = now()
        WHERE id = ${input.integrationId} AND status = 'prepared'
        RETURNING id, workflow_id, root_session_command_id, root_session_id,
          status, payload_hash, payload_canonical
      `;
      if (!ready) throw new Error('Family Workflow integration was not finalized');
      return familyWorkflowResult(ready);
    });
  }

  async createFamilyWorkflowRootSession(input: {
    actor: ActorContext;
    integrationId: string;
  }): Promise<PreparedFamilyWorkflow> {
    return this.sql.begin(async (tx) => {
      const [integration] = await tx<(
        FamilyWorkflowIntegrationRow & {
          account_id: string;
          agent_binding_id: string;
        }
      )[]>`
        SELECT id, workflow_id, root_session_command_id, root_session_id,
          status, payload_hash, payload_canonical, account_id, agent_binding_id
        FROM family_workflow_integrations
        WHERE id = ${input.integrationId}
        FOR UPDATE
      `;
      if (!integration || integration.account_id !== input.actor.accountId) {
        throw new AuthorizationError();
      }
      if (integration.status === 'ready') {
        if (!integration.root_session_id) throw new AuthorizationError();
        const [existing] = await tx<{ id: string }[]>`
          SELECT session.id
          FROM sessions session
          JOIN family_runtime_sessions family_session
            ON family_session.session_id = session.id
          JOIN accounts account ON account.id = family_session.account_id
          JOIN agent_bindings binding ON binding.id = session.agent_binding_id
          WHERE session.id = ${integration.root_session_id}
            AND session.workflow_id = ${integration.workflow_id}
            AND session.agent_binding_id = ${integration.agent_binding_id}
            AND family_session.account_id = ${input.actor.accountId}
            AND account.auth_subject = ${input.actor.authSubject}
            AND account.family_status = 'active'
            AND account.family_ref = family_session.family_ref
            AND account.family_person_ref = family_session.family_person_ref
            AND binding.runtime_kind = 'family-federation'
            AND binding.status = 'ready'
            AND binding.external_agent_ref = family_session.family_agent_ref
        `;
        if (!existing) throw new AuthorizationError();
        return familyWorkflowResult(integration);
      }
      if (integration.status !== 'prepared' || integration.root_session_id !== null) {
        throw new AuthorizationError();
      }
      const [authority] = await tx<{
        family_ref: string;
        family_person_ref: string;
        external_agent_ref: string;
      }[]>`
        SELECT account.family_ref, account.family_person_ref,
          binding.external_agent_ref
        FROM accounts account
        JOIN agent_bindings binding ON binding.id = ${integration.agent_binding_id}
        JOIN agent_access_grants access_grant
          ON access_grant.agent_id = binding.agent_id
         AND access_grant.account_id = account.id
         AND access_grant.source = 'family'
         AND access_grant.revoked_at IS NULL
        WHERE account.id = ${input.actor.accountId}
          AND account.auth_subject = ${input.actor.authSubject}
          AND account.family_status = 'active'
          AND account.family_ref IS NOT NULL
          AND account.family_person_ref IS NOT NULL
          AND binding.runtime_kind = 'family-federation'
          AND binding.external_agent_ref IS NOT NULL
          AND binding.status = 'ready'
        LIMIT 1
        FOR UPDATE OF account, binding, access_grant
      `;
      if (!authority) throw new AuthorizationError();
      const session = await this.createFamilySessionInTransaction(tx, {
        actor: input.actor,
        workflowId: integration.workflow_id,
        agentBindingId: integration.agent_binding_id,
        familyRef: authority.family_ref,
        personRef: authority.family_person_ref,
        agentRef: authority.external_agent_ref,
        title: '主会话',
      });
      const [ready] = await tx<FamilyWorkflowIntegrationRow[]>`
        UPDATE family_workflow_integrations
        SET root_session_id = ${session.sessionId}, status = 'ready', updated_at = now()
        WHERE id = ${integration.id} AND status = 'prepared'
        RETURNING id, workflow_id, root_session_command_id, root_session_id,
          status, payload_hash, payload_canonical
      `;
      if (!ready) throw new Error('Family Workflow root was not finalized');
      await this.hooks.afterFamilyWorkflowRootWrite?.('integration');
      return familyWorkflowResult(ready);
    });
  }

  async getFamilyWorkflowSource(input: {
    actor: ActorContext;
    sessionId: string;
  }) {
    const [row] = await this.sql<{ source_projection: unknown }[]>`
      SELECT source_projection
      FROM family_workflow_integrations
      WHERE root_session_id = ${input.sessionId}
        AND account_id = ${input.actor.accountId}
        AND status = 'ready'
    `;
    if (!row) return null;
    const projection = plainRecord(row.source_projection);
    if (!projection) {
      throw new Error('Stored Family Workflow projection is invalid');
    }
    const sourceWork = plainRecord(projection.sourceWork);
    if (
      !sourceWork
      || sourceWork.schemaVersion !== 'resource-ref/1.0'
      || sourceWork.system !== 'family-ai'
      || sourceWork.kind !== 'work'
      || typeof sourceWork.id !== 'string'
      || typeof sourceWork.uri !== 'string'
      || typeof projection.sourceSequence !== 'number'
      || typeof projection.goal !== 'string'
      || typeof projection.summary !== 'string'
    ) {
      throw new Error('Stored Family Workflow projection is invalid');
    }
    return {
      sourceWork: {
        schemaVersion: 'resource-ref/1.0' as const,
        system: 'family-ai' as const,
        kind: 'work',
        id: sourceWork.id,
        uri: sourceWork.uri,
      },
      sourceSequence: projection.sourceSequence,
      goal: projection.goal,
      summary: projection.summary,
    };
  }

  async revokeFamilyWorkflow(input: {
    actor: ActorContext;
    principalUri: string;
    workflowId: string;
  }): Promise<{ workflowId: string; status: 'revoked' }> {
    return this.sql.begin(async (tx) => {
      const [integration] = await tx<{ status: string }[]>`
        SELECT status
        FROM family_workflow_integrations
        WHERE workflow_id = ${input.workflowId}
          AND account_id = ${input.actor.accountId}
          AND principal_uri = ${input.principalUri}
        FOR UPDATE
      `;
      if (!integration) throw new AuthorizationError();
      if (integration.status !== 'revoked') {
        await tx`
          UPDATE family_workflow_integrations
          SET status = 'revoked', revoked_at = now(), updated_at = now()
          WHERE workflow_id = ${input.workflowId}
            AND account_id = ${input.actor.accountId}
            AND principal_uri = ${input.principalUri}
        `;
      }
      return { workflowId: input.workflowId, status: 'revoked' as const };
    });
  }

  async revokeFormalFamilyWorkflowSource(input:{actor:ActorContext;workflowId:string;sourceWorkUri:string;principalUri:string}):Promise<void>{
    const rows=await this.sql`SELECT id FROM family_workflow_integrations WHERE workflow_id=${input.workflowId} AND account_id=${input.actor.accountId} AND source_work_uri=${input.sourceWorkUri} AND principal_uri=${input.principalUri}`;
    if(rows.length!==1)throw new AuthorizationError();
    await this.revokeFamilyWorkflow(input);
  }

  async createSessionArtifact(
    input: CreateSessionArtifactInput,
  ): Promise<StoredCanvasArtifact> {
    const contentBytes = Buffer.from(input.content, 'utf8');
    const sha256 = createHash('sha256').update(contentBytes).digest('hex');
    const payload = toCanonicalPayload({
      fileName: input.fileName,
      mediaType: input.mediaType,
      runId: input.runId,
      sensitivity: input.sensitivity,
      sessionId: input.sessionId,
      sha256,
    });
    return this.sql.begin(async (tx) => {
      const authorization = await this.authorizeSession(
        tx,
        input.actor,
        input.sessionId,
        { lock: true, write: true },
      );
      const [run] = await tx<{ status: StoredRunStatus }[]>`
        SELECT status::text AS status
        FROM runs
        WHERE id = ${input.runId}
          AND session_id = ${input.sessionId}
        FOR UPDATE
      `;
      if (!run || run.status !== 'succeeded') {
        throw new RunStateConflictError('Artifact requires a succeeded Run');
      }
      const [existing] = await tx<CanvasArtifactRow[]>`
        SELECT id, session_id, run_id, file_name, media_type, size_bytes,
          sha256, sensitivity, payload_hash, payload_canonical, created_at
        FROM canvas_artifacts
        WHERE account_id = ${input.actor.accountId}
          AND session_id = ${input.sessionId}
          AND idempotency_key = ${input.idempotencyKey}
        FOR UPDATE
      `;
      if (existing) {
        if (!exactCommandPayloadMatches(existing, payload)) {
          throw new CommandPayloadConflictError(input.idempotencyKey);
        }
        return canvasArtifactResult(existing);
      }
      const artifactId = randomUUID();
      const [stored] = await tx<CanvasArtifactRow[]>`
        INSERT INTO canvas_artifacts (
          id, account_id, workspace_id, workflow_id, session_id, run_id,
          idempotency_key, payload_hash, payload_canonical, file_name,
          media_type, size_bytes, sha256, sensitivity, content
        ) VALUES (
          ${artifactId}, ${input.actor.accountId}, ${authorization.workspace_id},
          ${authorization.workflow_id}, ${input.sessionId}, ${input.runId},
          ${input.idempotencyKey}, ${payload.hash}, ${payload.text},
          ${input.fileName}, ${input.mediaType}, ${contentBytes.byteLength},
          ${sha256}, ${input.sensitivity}, ${input.content}
        )
        RETURNING id, session_id, run_id, file_name, media_type, size_bytes,
          sha256, sensitivity, payload_hash, payload_canonical, created_at
      `;
      if (!stored) throw new Error('Canvas Artifact was not persisted');
      const [sequence] = await tx<{ value: number }[]>`
        SELECT COALESCE(MAX(aggregate_sequence), 0)::integer + 1 AS value
        FROM domain_events
        WHERE aggregate_type = 'session' AND aggregate_id = ${input.sessionId}
      `;
      await tx`
        INSERT INTO domain_events (
          id, account_id, workspace_id, workflow_id, session_id,
          aggregate_type, aggregate_id, aggregate_sequence, event_type,
          event_version, payload, occurred_at
        ) VALUES (
          ${randomUUID()}, ${input.actor.accountId}, ${authorization.workspace_id},
          ${authorization.workflow_id}, ${input.sessionId}, 'session',
          ${input.sessionId}, ${sequence?.value ?? 1}, 'canvas.artifact.ready', 1,
          ${tx.json({
            artifactId,
            runId: input.runId,
            sha256,
            sizeBytes: contentBytes.byteLength,
          })}, now()
        )
      `;
      return canvasArtifactResult(stored);
    });
  }

  async createRootSession(input: CreateRootSessionInput): Promise<CreatedSession> {
    const payload = toCanonicalPayload({
      agentBindingId: input.agentBindingId,
      title: input.title,
      workflowId: input.workflowId,
    });

    return this.sql.begin(async (tx) => {
      await this.lifecycleWorkflowLock(tx,input.workflowId);await this.lifecycleMutationGuard(tx,input.workflowId);

      const authorization = await this.authorizeWorkflow(
        tx,
        input.actor,
        input.workflowId,
        input.agentBindingId,
        true,
      );
      const proposedReceiptId = randomUUID();
      await tx`
        INSERT INTO command_receipts (
          id, workflow_id, account_id, command_key, command_type,
          payload_hash, payload_canonical
        ) VALUES (
          ${proposedReceiptId}, ${input.workflowId}, ${input.actor.accountId},
          ${input.commandId}, 'create-root-session', ${payload.hash}, ${payload.text}
        )
        ON CONFLICT (workflow_id, command_key) DO NOTHING
      `;
      const [receipt] = await tx<CommandReceiptRow[]>`
        SELECT id, payload_hash, payload_canonical, orchestration_phase,
          result_type, result_id, result_payload
        FROM command_receipts
        WHERE workflow_id = ${input.workflowId} AND command_key = ${input.commandId}
        FOR UPDATE
      `;
      if (!receipt) throw new Error('Root Session command receipt disappeared');
      if (!exactCommandPayloadMatches(receipt, payload)) {
        throw new CommandPayloadConflictError(input.commandId);
      }
      if (receipt.result_payload) {
        return this.replayPreparedSession(tx, receipt, input.workflowId, 'root');
      }

      if(authorization.runtime_kind==='family-federation'){
        const [scope]=await tx<{family_ref:string;family_person_ref:string;external_agent_ref:string}[]>`SELECT a.family_ref,a.family_person_ref,b.external_agent_ref FROM accounts a JOIN agent_bindings b ON b.id=${input.agentBindingId} WHERE a.id=${input.actor.accountId} AND a.family_status='active' AND b.runtime_kind='family-federation' AND b.status IN ('ready','degraded')`;
        if(!scope||!scope.family_ref||!scope.family_person_ref||!scope.external_agent_ref||authorization.isolation_key!==`family-agent:${scope.external_agent_ref}`)throw new AuthorizationError();
        const made=await this.createFamilySessionInTransaction(tx,{actor:input.actor,workflowId:input.workflowId,agentBindingId:input.agentBindingId,familyRef:scope.family_ref,personRef:scope.family_person_ref,agentRef:scope.external_agent_ref,title:input.title});
        const result:CreatedSession={commandReceiptId:receipt.id,phase:receipt.orchestration_phase,sessionId:made.sessionId,nodeId:made.nodeId,status:'active',config:await this.loadConfig(tx,made.sessionId)};
        await tx`UPDATE command_receipts SET completed_at=now(),result_type='session',result_id=${made.sessionId},result_payload=${tx.json(result as unknown as postgres.JSONValue)} WHERE id=${receipt.id}`;
        return result;
      }

      const model = await this.loadDefaultModel(tx, authorization);

      const sessionId = randomUUID();
      const nodeId = randomUUID();
      const configId = randomUUID();
      const toolPolicy = {
        allowedToolKeys: [],
        approvalRequiredToolKeys: [],
        deniedToolKeys: [],
      };
      const contextPolicy = {};
      await tx`
        INSERT INTO sessions (
          id, workflow_id, agent_binding_id, status, created_by_account_id
        ) VALUES (
          ${sessionId}, ${input.workflowId}, ${input.agentBindingId},
          'provisioning', ${input.actor.accountId}
        )
      `;
      await tx`
        INSERT INTO session_nodes (
          id, workflow_id, session_id, title, node_kind, growth_state
        ) VALUES (
          ${nodeId}, ${input.workflowId}, ${sessionId}, ${input.title},
          'mainline', 'active'
        )
      `;
      await tx`
        INSERT INTO session_config_revisions (
          id, session_id, version, model_entry_id, tool_policy, context_policy,
          created_by_account_id
        ) VALUES (
          ${configId}, ${sessionId}, 1, ${model.id}, ${tx.json(toolPolicy)},
          ${tx.json(contextPolicy)}, ${input.actor.accountId}
        )
      `;
      const config = await this.loadConfig(tx, sessionId, configId);
      const result: CreatedSession = {
        commandReceiptId: receipt.id,
        phase: receipt.orchestration_phase,
        sessionId,
        nodeId,
        status: 'provisioning',
        config,
      };
      await tx`
        UPDATE command_receipts
        SET result_type = 'session', result_id = ${sessionId},
          result_payload = ${tx.json(result as unknown as postgres.JSONValue)}
        WHERE id = ${receipt.id}
      `;
      return result;
    });
  }

  async getRunStatus(input:{actor:ActorContext;runId:string}):Promise<RunLifecycle.RunStatusRecord> {
    await this.hooks.beforeRunStatusRead?.();
    return this.sql.begin(async tx=>{
      const authorized=await this.authorizeRun(tx,input.actor,input.runId);
      const [row]=await tx`SELECT previous_run_id FROM runs WHERE id=${input.runId}`;
      const [cancel]=await tx`SELECT phase,outcome FROM run_cancel_commands WHERE account_id=${input.actor.accountId} AND workflow_id=${authorized.workflow_id} AND run_id=${input.runId} ORDER BY created_at DESC,command_key DESC LIMIT 1`;
      await this.assertSourcePermission(tx,authorized.workflow_id,authorized.session_id,false,true);
      await this.hooks.beforeFinalRunStatusPolicyQuery?.();
      const final=await this.authorizeRun(tx,input.actor,input.runId);
      const [family]=final.runtime_kind==='family-federation'?await tx`SELECT result_protocol_version,state FROM family_runtime_invocations WHERE run_id=${input.runId}`:[];
      return {...(final.runtime_kind==='family-federation'?{runtimeKind:final.runtime_kind,familyRecoveryAvailable:family?.result_protocol_version===1&&family.state==='dispatching'}:{}),workflowId:final.workflow_id,runId:input.runId,sessionId:final.session_id,status:final.status,previousRunId:row?.previous_run_id as string|null,cancellation:cancel?{phase:cancel.phase as RunLifecycle.CancellationPhase,...(cancel.outcome?{outcome:cancel.outcome as 'accepted'|'already-terminal'}:{})}:null};
    });
  }

  private async immutableRetryPrompt(tx:postgres.TransactionSql,runId:string):Promise<string> {
    const rows=await tx`SELECT r.id,r.session_id,r.trigger_message_id,s.workflow_id,c.payload_canonical,c.payload_hash,c.result_payload
      FROM runs r JOIN sessions s ON s.id=r.session_id
      JOIN command_receipts c ON c.result_id=r.id AND c.result_type='run' AND c.command_type='start-run' AND c.workflow_id=s.workflow_id
      WHERE r.id=${runId}`;
    if(rows.length!==1)throw new RunStateConflictError('Immutable retry snapshot unavailable');
    const row=rows[0]!;const snapshot=plainRecord(row.result_payload);const prompt=snapshot?plainRecord(snapshot.prompt):null;
    const canonical=plainRecord(JSON.parse(row.payload_canonical as string));
    const payload=toCanonicalPayload(canonical);
    if(!snapshot||!prompt||!canonical||snapshot.runId!==row.id||snapshot.sessionId!==row.session_id||snapshot.workflowId!==row.workflow_id||prompt.canvasMessageId!==row.trigger_message_id||prompt.role!=='user'||typeof prompt.content!=='string'||canonical.content!==prompt.content||canonical.sessionId!==row.session_id||payload.text!==row.payload_canonical||payload.hash!==row.payload_hash)throw new RunStateConflictError('Immutable retry snapshot invalid');
    return prompt.content;
  }

  async getRetryRunInput(input:{actor:ActorContext;runId:string}):Promise<{sessionId:string;content:string}> {
    return this.sql.begin(async tx=>{
      const run=await this.authorizeRun(tx,input.actor,input.runId,{lock:true,write:true});
      if(run.runtime_kind==='family-federation')throw new Error('runtime_capability_unsupported');
      if(!['failed','cancelled'].includes(run.status))throw new RunStateConflictError('Retry predecessor must be failed or cancelled');
      const content=await this.immutableRetryPrompt(tx,input.runId);
      return {sessionId:run.session_id,content};
    });
  }

  async claimRunCancellation(input:RunLifecycle.CancelRunCommand):Promise<RunLifecycle.CancelDispatch> {
    return this.sql.begin(async tx=>{
      const run=await this.authorizeRun(tx,input.actor,input.runId,{lock:true,write:true});
      const payload=toCanonicalPayload({operation:'cancel-run',requestor:{accountId:input.actor.accountId,authSubject:input.actor.authSubject},runId:input.runId});
      await tx`INSERT INTO run_cancel_commands(account_id,workflow_id,session_id,command_key,run_id,payload_canonical,payload_hash) VALUES(${input.actor.accountId},${run.workflow_id},${run.session_id},${input.commandId},${input.runId},${payload.text},${payload.hash}) ON CONFLICT DO NOTHING`;
      const [receipt]=await tx`SELECT * FROM run_cancel_commands WHERE account_id=${input.actor.accountId} AND workflow_id=${run.workflow_id} AND operation='cancel-run' AND command_key=${input.commandId} FOR UPDATE`;
      if(!receipt||receipt.payload_hash!==payload.hash||receipt.payload_canonical!==payload.text)throw new CommandPayloadConflictError(input.commandId);
      let claimed=false;let phase=receipt.phase as RunLifecycle.CancellationPhase;
      const [inflight]=await tx`SELECT phase,outcome FROM run_cancel_commands WHERE workflow_id=${run.workflow_id} AND run_id=${input.runId} AND (account_id<>${input.actor.accountId} OR command_key<>${input.commandId}) AND phase IN ('dispatched','unknown','acknowledged') ORDER BY created_at LIMIT 1`;
      if(phase==='requested' && inflight){
        phase=inflight.phase==='acknowledged'?'acknowledged':'unknown';
        await tx`UPDATE run_cancel_commands SET phase=${phase},outcome=${phase==='acknowledged'?inflight.outcome:null},updated_at=now() WHERE account_id=${input.actor.accountId} AND workflow_id=${run.workflow_id} AND command_key=${input.commandId} AND phase='requested'`;
      }
      if((phase==='requested'||run.runtime_kind==='family-federation'&&phase==='unknown') && (run.runtime_run_ref!==null||run.runtime_kind==='family-federation')){
        const changed=await tx`UPDATE run_cancel_commands SET phase='dispatched',updated_at=now() WHERE account_id=${input.actor.accountId} AND workflow_id=${run.workflow_id} AND operation='cancel-run' AND command_key=${input.commandId} AND phase IN ('requested','unknown') RETURNING command_key`;
        claimed=changed.length===1;if(claimed)phase='dispatched';
      }
      return {commandId:input.commandId,runId:input.runId,claimed,phase,context:{actor:input.actor,workflowId:run.workflow_id,sessionId:run.session_id,runId:run.run_id,status:run.status,binding:parseRuntimeBindingSnapshot(run.runtime_binding_snapshot),externalSessionRef:run.runtime_session_external_ref,externalRunRef:run.runtime_run_ref}};
    });
  }

  async finishRunCancellation(input:RunLifecycle.CancelRunCommand & {phase:'acknowledged'|'not_applied'|'unknown';outcome?:'accepted'|'already-terminal'}):Promise<void> {
    await this.sql.begin(async tx=>{
      const run=await this.authorizeRun(tx,input.actor,input.runId,{lock:true,write:true});
      await tx`UPDATE run_cancel_commands SET phase=${input.phase},outcome=${input.outcome??null},updated_at=now() WHERE account_id=${input.actor.accountId} AND workflow_id=${run.workflow_id} AND operation='cancel-run' AND command_key=${input.commandId} AND run_id=${input.runId} AND phase='dispatched'`;
    });
  }

  async listRequestedCancellations(input:{actor:ActorContext;runId:string}):Promise<Array<{actor:ActorContext;commandId:string}>> {
    return this.sql.begin(async tx=>{
      const run=await this.authorizeRun(tx,input.actor,input.runId,{write:true});
      const rows=await tx`SELECT account_id,command_key,payload_canonical,payload_hash FROM run_cancel_commands WHERE workflow_id=${run.workflow_id} AND run_id=${input.runId} AND phase='requested' ORDER BY created_at,account_id,command_key`;
      const descriptors:Array<{actor:ActorContext;commandId:string}>=[];
      for(const row of rows){
        const record=plainRecord(JSON.parse(row.payload_canonical as string));const canonical=toCanonicalPayload(record);
        if(!record||canonical.text!==row.payload_canonical||canonical.hash!==row.payload_hash||record.operation!=='cancel-run'||record.runId!==input.runId)throw new RunStateConflictError('Cancellation requestor snapshot invalid');
        // Historical intents without frozen requestor identity remain pending.
        if(hasExactKeys(record,['operation','runId']))continue;
        const requestor=plainRecord(record.requestor);
        if(!hasExactKeys(record,['operation','requestor','runId'])||!requestor||!hasExactKeys(requestor,['accountId','authSubject'])||requestor.accountId!==row.account_id||typeof requestor.authSubject!=='string')throw new RunStateConflictError('Cancellation requestor snapshot invalid');
        descriptors.push({actor:{accountId:row.account_id as string,authSubject:requestor.authSubject},commandId:row.command_key as string});
      }
      return descriptors;
    });
  }

  async prepareRun(input: PrepareRunInput): Promise<PreparedRun> {
    return this.sql.begin(async (tx) => {
      const [lifecycleScope]=await tx`SELECT workflow_id FROM sessions WHERE id=${input.sessionId}`;if(!lifecycleScope)throw new AuthorizationError();await this.lifecycleWorkflowLock(tx,lifecycleScope.workflow_id as string);await this.lifecycleMutationGuard(tx,lifecycleScope.workflow_id as string,input.sessionId);

      const authorization = await this.authorizeSession(
        tx,
        input.actor,
        input.sessionId,
        { lock: true, write: true },
      );
      const familyRuntime = authorization.runtime_kind === 'family-federation';
      if (familyRuntime && !validFamilyPrompt(input.content)) {
        throw new RunStateConflictError('Family prompt is not persistable');
      }
      let familyScope: FamilyPrepareScopeRow | null = null;
      if (familyRuntime) {
        const [scope] = await tx<FamilyPrepareScopeRow[]>`
          SELECT family_session.family_ref, family_session.family_person_ref,
            family_session.family_agent_ref, family_session.local_session_ref,
            family_session.external_session_ref, access_grant.family_service_ref
          FROM family_runtime_sessions family_session
          JOIN agent_bindings binding
            ON binding.id = family_session.agent_binding_id
           AND binding.external_agent_ref = family_session.family_agent_ref
          JOIN agent_access_grants access_grant
            ON access_grant.agent_id = binding.agent_id
           AND access_grant.account_id = family_session.account_id
           AND access_grant.source = 'family'
           AND access_grant.revoked_at IS NULL
          WHERE family_session.session_id = ${input.sessionId}
            AND family_session.account_id = ${input.actor.accountId}
            AND family_session.agent_binding_id = ${authorization.agent_binding_id}
          FOR SHARE OF family_session, access_grant
        `;
        if (!scope) throw new AuthorizationError();
        familyScope = scope;
      }
      const payload = familyScope === null
        ? toCanonicalPayload({
            sessionId: input.sessionId,
            idempotencyKey: input.idempotencyKey,
            content: input.content,
            ...(input.previousRunId?{previousRunId:input.previousRunId}:{}),
          })
        : toCanonicalPayload({
            idempotencyKey: input.idempotencyKey,
            promptSha256: familyPromptSha256(input.content),
            sessionId: input.sessionId,
          });

      const proposedReceiptId = randomUUID();
      await tx`
        INSERT INTO command_receipts (
          id, workflow_id, account_id, command_key, command_type,
          payload_hash, payload_canonical
        ) VALUES (
          ${proposedReceiptId}, ${authorization.workflow_id}, ${input.actor.accountId},
          ${input.commandId}, 'start-run', ${payload.hash}, ${payload.text}
        )
        ON CONFLICT (workflow_id, command_key) DO NOTHING
      `;
      const [receipt] = await tx<RunCommandReceiptRow[]>`
        SELECT id, account_id, command_type, payload_hash, payload_canonical,
          orchestration_phase, result_type, result_id, result_payload,
          result_payload IS NOT NULL AS has_result_payload
        FROM command_receipts
        WHERE workflow_id = ${authorization.workflow_id}
          AND command_key = ${input.commandId}
        FOR UPDATE
      `;
      if (!receipt) throw new Error('Run command receipt disappeared');
      if (!exactCommandPayloadMatches(receipt, payload)) {
        throw new CommandPayloadConflictError(input.commandId);
      }
      if (
        receipt.command_type !== 'start-run'
        || receipt.account_id !== input.actor.accountId
      ) {
        return invalidPreparedRun();
      }
      if (receipt.has_result_payload) {
        if (
          receipt.result_type !== 'run'
          || receipt.result_id === null
        ) {
          return invalidPreparedRun();
        }
        const [run] = await tx<PreparedRunReplayRow[]>`
          SELECT run.id AS run_id, run.status::text AS status,
            run.session_id, run.agent_binding_id, run.trigger_message_id,
            run.model_snapshot, run.tool_policy_snapshot, run.context_policy_snapshot,
            session.workflow_id, message.id AS message_id,
            message.session_id AS message_session_id,
            message.workflow_id AS message_workflow_id,
            message.role::text AS message_role, message.status AS message_status,
            message.actor_account_id AS message_actor_account_id,
            message.content AS message_content,
            run.runtime_binding_snapshot AS binding_snapshot,
            run.runtime_session_external_ref AS external_session_ref,
            run.expected_history_digest,
            family_invocation.command_receipt_id AS family_command_receipt_id,
            family_invocation.prompt_message_id AS family_prompt_message_id,
            family_invocation.prompt_sha256 AS family_prompt_sha256,
            family_invocation.service_ref AS family_service_ref,
            family_invocation.product AS family_product,
            family_invocation.family_ref AS family_ref,
            family_invocation.family_person_ref AS family_person_ref,
            family_invocation.family_agent_ref AS family_agent_ref,
            family_invocation.local_session_ref AS family_local_session_ref
          FROM runs run
          JOIN sessions session ON session.id = run.session_id
          JOIN messages message
            ON message.id = run.trigger_message_id
           AND message.session_id = run.session_id
           AND message.workflow_id = session.workflow_id
          LEFT JOIN family_runtime_invocations family_invocation
            ON family_invocation.run_id = run.id
          WHERE run.id = ${receipt.result_id}
            AND run.session_id = ${input.sessionId}
        `;
        if (!run) throw new Error('Invalid persisted Run result DB identity');
        return parsePreparedRunReplay(
          receipt,
          run,
          input,
          authorization.workflow_id,
        );
      }
      if (receipt.result_type !== null || receipt.result_id !== null) {
        return invalidPreparedRun();
      }

      const [session] = await tx<PrepareRunSessionRow[]>`
        SELECT session.status::text AS status,
          runtime_ref.id AS runtime_session_ref_id,
          runtime_ref.external_session_ref,
          runtime_ref.metadata AS runtime_metadata
        FROM sessions session
        LEFT JOIN session_runtime_refs runtime_ref
          ON runtime_ref.session_id = session.id
         AND runtime_ref.is_primary = true
         AND runtime_ref.status = 'active'
        WHERE session.id = ${input.sessionId}
      `;
      if (!session || session.status !== 'active') {
        throw new Error('Session must be active to prepare a Run');
      }
      let historyDigest: string | null;
      if (familyRuntime) {
        const [blocked] = await tx<{ run_id: string }[]>`
          SELECT invocation.run_id
          FROM family_runtime_invocations invocation
          JOIN runs existing_run ON existing_run.id = invocation.run_id
          WHERE existing_run.session_id = ${input.sessionId}
            AND invocation.state = 'dispatching'
          LIMIT 1
        `;
        if (blocked) throw new ActiveRunConflictError(input.sessionId);
        historyDigest = null;
      } else {
        if (
          session.runtime_session_ref_id === null
          || session.external_session_ref === null
        ) {
          throw new Error('Session has no active primary Runtime reference');
        }
        const digest = session.runtime_metadata?.historyDigest;
        if (typeof digest !== 'string') {
          throw new Error('Session Runtime reference has no history digest');
        }
        historyDigest = digest;
      }

      const [idempotentRun] = await tx<{ id: string }[]>`
        SELECT id FROM runs
        WHERE session_id = ${input.sessionId}
          AND idempotency_key = ${input.idempotencyKey}
      `;
      if (idempotentRun) {
        throw new RunIdempotencyConflictError(input.idempotencyKey);
      }
      const [activeRun] = await tx<{ id: string }[]>`
        SELECT id FROM runs
        WHERE session_id = ${input.sessionId}
          AND status IN ('queued', 'running', 'waiting_approval', 'reconciling')
        LIMIT 1
      `;
      if (activeRun) {
        throw new ActiveRunConflictError(input.sessionId);
      }

      const config = await this.loadConfig(tx, input.sessionId);
      const model = {
        providerKey: config.model.providerKey,
        modelKey: config.model.modelKey,
      };
      const toolPolicy = runtimeToolPolicy(config.toolPolicy);
      const contextRows = await loadAuthorizedContextRows(tx, {
        accountId: input.actor.accountId,
        agentId: authorization.agent_id,
        workflowId: authorization.workflow_id,
        sessionId: input.sessionId,
      });
      const context: RuntimeContextSnapshot[] = contextRows.map((row) => ({
        canvasContextRefId: row.id,
        scope: row.scope,
        visibility: row.visibility,
        content: row.snapshot,
        provenance: {
          ...row.provenance,
          sourceKind: row.source_kind,
          sourceRef: row.source_ref,
        },
      }));

      const [nextMessage] = await tx<{ ordinal: number }[]>`
        UPDATE sessions
        SET transcript_version = transcript_version + 1, updated_at = now()
        WHERE id = ${input.sessionId}
        RETURNING (transcript_version - 1)::integer AS ordinal
      `;
      if (!nextMessage) throw new Error('Next Session Message ordinal is unavailable');

      if(input.previousRunId){
        const previous=await this.authorizeRun(tx,input.actor,input.previousRunId,{lock:true,write:true});
        const content=await this.immutableRetryPrompt(tx,input.previousRunId);
        if(previous.session_id!==input.sessionId || !['failed','cancelled'].includes(previous.status) || content!==input.content)throw new RunStateConflictError('Retry predecessor or immutable prompt conflict');
      }
      const canvasMessageId = randomUUID();
      await tx`
        INSERT INTO messages (
          id, workflow_id, session_id, ordinal, role,
          actor_account_id, content, status
        ) VALUES (
          ${canvasMessageId}, ${authorization.workflow_id}, ${input.sessionId},
          ${nextMessage.ordinal}, 'user', ${input.actor.accountId},
          ${tx.json(input.content)}, 'completed'
        )
      `;

      const binding: RuntimeBindingSnapshot = {
        canvasAgentBindingId: authorization.agent_binding_id,
        agentId: authorization.agent_id,
        runtimeKind: authorization.runtime_kind,
        isolationKey: authorization.isolation_key,
        ...(authorization.endpoint_ref === null
          ? {}
          : { endpointRef: authorization.endpoint_ref }),
        ...(authorization.secret_ref === null
          ? {}
          : { secretRef: authorization.secret_ref }),
      };
      const runId = randomUUID();
      await tx`
        INSERT INTO runs (
          id, session_id, agent_binding_id, config_revision_id,
          trigger_message_id, idempotency_key, previous_run_id, status,
          runtime_session_ref_id, runtime_session_external_ref,
          expected_history_digest, runtime_binding_snapshot,
          model_snapshot, tool_policy_snapshot, context_policy_snapshot
        ) VALUES (
          ${runId}, ${input.sessionId}, ${authorization.agent_binding_id}, ${config.id},
          ${canvasMessageId}, ${input.idempotencyKey}, ${input.previousRunId??null}, 'queued',
          ${familyRuntime ? null : session.runtime_session_ref_id},
          ${familyRuntime ? null : session.external_session_ref},
          ${historyDigest}, ${tx.json(binding as unknown as postgres.JSONValue)},
          ${tx.json(model)},
          ${tx.json(toolPolicy as unknown as postgres.JSONValue)},
          ${tx.json(context as unknown as postgres.JSONValue)}
        )
      `;

      if (familyScope) {
        const invocationRef = `invocation:${randomUUID()}`;
        const correlationRef = `correlation:${randomUUID()}`;
        const requestSha256 = familyRequestHash({
          invocationRef,
          correlationRef,
          serviceRef: familyScope.family_service_ref,
          familyRef: familyScope.family_ref,
          personRef: familyScope.family_person_ref,
          agentRef: familyScope.family_agent_ref,
          localSessionRef: familyScope.local_session_ref,
          requestedExternalSessionRef: familyScope.external_session_ref,
          prompt: input.content,
          timeoutMs: familyRunTimeoutMs,
        });
        await tx`
          INSERT INTO family_runtime_invocations(
            run_id, session_id, invocation_ref, correlation_ref, request_sha256,
            service_ref, product, family_ref, family_person_ref,
            family_agent_ref, local_session_ref, timeout_ms, state,
            requested_external_session_ref, command_receipt_id,
            prompt_message_id, prompt_sha256, result_protocol_version
          ) VALUES(
            ${runId}, ${input.sessionId}, ${invocationRef}, ${correlationRef},
            ${requestSha256}, ${familyScope.family_service_ref}, 'canvas',
            ${familyScope.family_ref}, ${familyScope.family_person_ref},
            ${familyScope.family_agent_ref}, ${familyScope.local_session_ref},
            ${familyRunTimeoutMs}, 'prepared', ${familyScope.external_session_ref},
            ${receipt.id}, ${canvasMessageId}, ${familyPromptSha256(input.content)}, 1
          )
        `;
      }

      const result: PreparedRun = {
        commandReceiptId: receipt.id,
        phase: receipt.orchestration_phase,
        workflowId: authorization.workflow_id,
        sessionId: input.sessionId,
        runId,
        status: 'queued',
        prompt: {
          canvasMessageId,
          role: 'user',
          content: input.content,
        },
        runtime: {
          binding,
          externalSessionRef: familyRuntime ? null : session.external_session_ref,
          expectedHistoryDigest: historyDigest,
          model,
          toolPolicy,
          context,
        },
        ...(familyScope === null
          ? {}
          : {
              family: {
                serviceRef: familyScope.family_service_ref,
                product: 'canvas' as const,
                familyRef: familyScope.family_ref,
                personRef: familyScope.family_person_ref,
                agentRef: familyScope.family_agent_ref,
                localSessionRef: familyScope.local_session_ref,
              },
            }),
      };
      const persistedResult = familyScope === null
        ? result
        : {
            familyRunResultVersion: 1,
            commandReceiptId: result.commandReceiptId,
            workflowId: result.workflowId,
            sessionId: result.sessionId,
            runId: result.runId,
            messageId: canvasMessageId,
          };
      await tx`
        UPDATE command_receipts
        SET result_type = 'run', result_id = ${runId},
          result_payload = ${tx.json(persistedResult as unknown as postgres.JSONValue)}
        WHERE id = ${receipt.id}
      `;
      return result;
    }).catch((error: unknown) => {
      throw mapRunConstraintError(error, input);
    });
  }

  async beginFamilyDispatch(input: {
    actor: ActorContext;
    runId: string;
    requestedAt: string;
  }): Promise<FamilyDispatchFacts & {dispatchPermit: 'acquired' | 'observe'}> {
    if (!exactIsoTimestamp(input.requestedAt)) {
      throw new RunStateConflictError('Family dispatch timestamp is invalid');
    }
    return this.sql.begin(async (tx) => {
      const row = await this.loadFamilyDispatchRow(tx, input.actor, input.runId, true);
      if (row.result_protocol_version !== 1) throw new RunStateConflictError('Legacy Family invocation is not recoverable by durable-v1');
      if (row.state === 'dispatching') return {...mapFamilyDispatchFacts(row), dispatchPermit: 'observe'};
      if (row.state !== 'prepared') {
        throw new RunStateConflictError('Family invocation is terminal');
      }
      const uncertainUntil = new Date(
        Date.parse(input.requestedAt) + row.timeout_ms + 35_000,
      ).toISOString();
      await tx`
        UPDATE family_runtime_invocations
        SET state = 'dispatching', requested_at = ${input.requestedAt},
          uncertain_until = ${uncertainUntil}, updated_at = now()
        WHERE run_id = ${input.runId} AND state = 'prepared'
      `;
      await tx`
        UPDATE runs SET status = 'running', started_at = ${input.requestedAt}
        WHERE id = ${input.runId} AND status = 'queued'
      `;
      await tx`
        UPDATE command_receipts SET orchestration_phase = 'runtime_dispatched'
        WHERE result_type = 'run' AND result_id = ${input.runId}
          AND orchestration_phase = 'canvas_prepared'
      `;
      return {...mapFamilyDispatchFacts({
        ...row,
        state: 'dispatching',
        requested_at: new Date(input.requestedAt),
        uncertain_until: new Date(uncertainUntil),
      }), dispatchPermit: 'acquired'};
    });
  }

  async getFamilyRunControlFacts(input:{actor:ActorContext;runId:string}):Promise<FamilyDispatchFacts>{
    return this.sql.begin(async tx=>mapFamilyDispatchFacts(await this.loadFamilyDispatchRow(tx,input.actor,input.runId,false)));
  }

  async getFamilyDispatchFacts(input: {
    actor: ActorContext;
    runId: string;
  }): Promise<FamilyDispatchFacts> {
    return this.sql.begin(async (tx) => {
      const row = await this.loadFamilyDispatchRow(tx, input.actor, input.runId, false);
      if (row.state !== 'dispatching') {
        throw new RunStateConflictError('Family invocation is not dispatching');
      }
      return mapFamilyDispatchFacts(row);
    });
  }

  async finalizeFamilyRun(input: {
    actor: ActorContext;
    runId: string;
    completion: FamilyInvocationCompletion;
  }): Promise<{ runId: string; status: 'succeeded' | 'failed' }> {
    if (
      !exactIsoTimestamp(input.completion.completedAt)
      || !externalSessionRefPattern.test(input.completion.externalSessionRef)
      || input.completion.output.length > 120_000
    ) {
      throw new RunStateConflictError('Family completion is invalid');
    }
    return this.sql.begin(async (tx) => {
      const row = await this.loadFamilyDispatchRow(tx, input.actor, input.runId, true);
      const completion = input.completion;
      if (
        completion.invocationRef !== row.invocation_ref
        || completion.correlationRef !== row.correlation_ref
        || completion.product !== row.product
        || completion.familyRef !== row.family_ref
        || completion.personRef !== row.family_person_ref
        || completion.agentRef !== row.family_agent_ref
        || completion.localSessionRef !== row.local_session_ref
      ) {
        throw new AuthorizationError();
      }
      const resultSha256 = createHash("sha256").update(toCanonicalPayload(completion).bytes).digest("hex");
      if (row.state === 'succeeded') {
        if (row.result_protocol_version === 1 && row.result_sha256 !== resultSha256) throw new RunStateConflictError('Family result content conflict');
        return { runId: input.runId, status: 'succeeded' };
      }
      if (row.state === 'failed') {
        return { runId: input.runId, status: 'failed' };
      }
      if (row.state !== 'dispatching') {
        throw new RunStateConflictError('Family invocation is not dispatching');
      }
      if (completion.status !== 'succeeded') {
        const errorCode = `FAMILY_${completion.status.toUpperCase()}`;
        await tx`
          UPDATE family_runtime_invocations SET state = 'failed',
            safe_error_code = ${errorCode}, completed_at = ${completion.completedAt},
            updated_at = now()
          WHERE run_id = ${input.runId}
        `;
        await this.hooks.afterFamilyFinalizeWrite?.('invocation');
        await tx`
          UPDATE runs SET status = 'failed', error_code = ${errorCode},
            completed_at = ${completion.completedAt}
          WHERE id = ${input.runId}
        `;
        await this.hooks.afterFamilyFinalizeWrite?.('run');
        const eventPayload = { status: 'failed', errorCode };
        await tx`
          INSERT INTO run_events(
            id, run_id, sequence, event_type, payload, runtime_event_key,
            event_fingerprint, occurred_at
          ) VALUES(
            ${randomUUID()}, ${input.runId}, 1, 'run.failed',
            ${tx.json(eventPayload)}, ${`family:${row.invocation_ref}:terminal`},
            ${toCanonicalPayload(eventPayload).hash}, ${completion.completedAt}
          )
        `;
        await this.hooks.afterFamilyFinalizeWrite?.('run-event');
        await tx`
          UPDATE command_receipts SET orchestration_phase = 'terminal_failure',
            last_error = ${errorCode}, completed_at = ${completion.completedAt}
          WHERE result_type = 'run' AND result_id = ${input.runId}
        `;
        await this.hooks.afterFamilyFinalizeWrite?.('receipt');
        return { runId: input.runId, status: 'failed' };
      }

      const [run] = await tx<{ session_id: string; agent_binding_id: string; agent_id: string }[]>`
        SELECT run.session_id, run.agent_binding_id, binding.agent_id
        FROM runs run JOIN agent_bindings binding ON binding.id = run.agent_binding_id
        WHERE run.id = ${input.runId}
      `;
      if (!run) throw new AuthorizationError();
      await tx`
        INSERT INTO session_runtime_refs(
          id, session_id, agent_binding_id, external_session_ref,
          runtime_version, is_primary, status, metadata
        ) VALUES(
          ${randomUUID()}, ${run.session_id}, ${run.agent_binding_id},
          ${completion.externalSessionRef}, 'family-federation-v1', true, 'active',
          '{"historyAuthority":"external","localHistoryDigest":null}'::jsonb
        ) ON CONFLICT(external_session_ref) DO NOTHING
      `;
      const [runtimeRef] = await tx<{ id: string; session_id: string; agent_binding_id: string }[]>`
        SELECT id, session_id, agent_binding_id FROM session_runtime_refs
        WHERE external_session_ref = ${completion.externalSessionRef}
          AND metadata = '{"historyAuthority":"external","localHistoryDigest":null}'::jsonb
      `;
      if (
        !runtimeRef
        || runtimeRef.session_id !== run.session_id
        || runtimeRef.agent_binding_id !== run.agent_binding_id
      ) throw new RunStateConflictError('Family external Session lineage conflict');
      await this.hooks.afterFamilyFinalizeWrite?.('runtime-ref');
      const [familySession] = await tx<{ session_id: string }[]>`
        UPDATE family_runtime_sessions SET state = 'bound',
          external_session_ref = ${completion.externalSessionRef}, updated_at = now()
        WHERE session_id = ${run.session_id}
          AND (state = 'unbound' OR external_session_ref = ${completion.externalSessionRef})
        RETURNING session_id
      `;
      if (!familySession) throw new RunStateConflictError('Family Session lineage conflict');
      await this.hooks.afterFamilyFinalizeWrite?.('family-session');
      await tx`
        UPDATE family_runtime_invocations SET state = 'succeeded',
          result_sha256 = ${resultSha256},
          result_external_session_ref = ${completion.externalSessionRef},
          completed_at = ${completion.completedAt}, updated_at = now()
        WHERE run_id = ${input.runId} AND state = 'dispatching'
      `;
      await this.hooks.afterFamilyFinalizeWrite?.('invocation');
      await tx`
        UPDATE runs SET status = 'succeeded', runtime_session_ref_id = ${runtimeRef.id},
          runtime_session_external_ref = ${completion.externalSessionRef},
          expected_history_digest = NULL, completed_at = ${completion.completedAt}
        WHERE id = ${input.runId}
      `;
      await this.hooks.afterFamilyFinalizeWrite?.('run');
      const eventPayload = { status: 'succeeded' };
      const eventCanonical = toCanonicalPayload(eventPayload);
      await tx`
        INSERT INTO run_events(
          id, run_id, sequence, event_type, payload, runtime_event_key,
          event_fingerprint, occurred_at
        ) VALUES(
          ${randomUUID()}, ${input.runId}, 1, 'run.completed',
          ${tx.json(eventPayload)}, ${`family:${row.invocation_ref}:terminal`},
          ${eventCanonical.hash}, ${completion.completedAt}
        )
      `;
      await this.hooks.afterFamilyFinalizeWrite?.('run-event');
      const [nextMessage] = await tx<{ ordinal: number }[]>`
        UPDATE sessions SET transcript_version = transcript_version + 1, updated_at = now()
        WHERE id = ${run.session_id}
        RETURNING (transcript_version - 1)::integer AS ordinal
      `;
      await tx`
        INSERT INTO messages(
          id, workflow_id, session_id, run_id, ordinal, role,
          actor_agent_id, content, status, source_runtime_event_key
        ) SELECT ${randomUUID()}, session.workflow_id, session.id, ${input.runId},
          ${nextMessage?.ordinal}, 'assistant', ${run.agent_id},
          ${tx.json(completion.output)}, 'completed',
          ${`family:${row.invocation_ref}:message`}
        FROM sessions session WHERE session.id = ${run.session_id}
      `;
      await this.hooks.afterFamilyFinalizeWrite?.('assistant-message');
      await tx`
        UPDATE command_receipts SET orchestration_phase = 'runtime_known',
          external_resource_kind = 'run',
          external_resource_ref = ${row.invocation_ref}
        WHERE result_type = 'run' AND result_id = ${input.runId}
          AND orchestration_phase = 'runtime_dispatched'
      `;
      await tx`
        UPDATE command_receipts SET orchestration_phase = 'attached',
          completed_at = ${completion.completedAt}
        WHERE result_type = 'run' AND result_id = ${input.runId}
          AND orchestration_phase = 'runtime_known'
      `;
      await this.hooks.afterFamilyFinalizeWrite?.('receipt');
      return { runId: input.runId, status: 'succeeded' };
    });
  }

  async reconcileFamilyRun(input: {
    actor: ActorContext;
    runId: string;
    recovery: FamilyInvocationRecovery;
  }): Promise<{
    runId: string;
    state: 'reconciling' | 'failed' | 'result_unavailable';
  }> {
    return this.sql.begin(async (tx) => {
      const row = await this.loadFamilyDispatchRow(tx, input.actor, input.runId, true);
      if (row.state !== 'dispatching') {
        if (row.state === 'result_unavailable') {
          return { runId: input.runId, state: 'result_unavailable' };
        }
        if (row.state === 'failed') return { runId: input.runId, state: 'failed' };
        throw new RunStateConflictError('Family invocation is not dispatching');
      }
      if (input.recovery.status === 'accepted' || input.recovery.status === 'not_found') {
        const recoveryMarker = input.recovery.status === 'accepted'
          ? 'family_recovery_accepted'
          : 'family_recovery_not_found';
        await tx`
          UPDATE runs SET status = 'reconciling', error_message = ${recoveryMarker}
          WHERE id = ${input.runId} AND status IN ('queued', 'running', 'reconciling')
        `;
        return { runId: input.runId, state: 'reconciling' };
      }
      if (input.recovery.status === 'failed') {
        if (
          !exactIsoTimestamp(input.recovery.completedAt)
          || !safeErrorCodePattern.test(input.recovery.errorCode)
        ) throw new RunStateConflictError('Family recovery failure is invalid');
        await tx`
          UPDATE family_runtime_invocations SET state = 'failed',
            safe_error_code = ${input.recovery.errorCode},
            completed_at = ${input.recovery.completedAt}, updated_at = now()
          WHERE run_id = ${input.runId}
        `;
        await tx`
          UPDATE runs SET status = 'failed', error_code = ${input.recovery.errorCode},
            completed_at = ${input.recovery.completedAt}
          WHERE id = ${input.runId}
        `;
        const eventPayload = { status: 'failed', errorCode: input.recovery.errorCode };
        await tx`
          INSERT INTO run_events(
            id, run_id, sequence, event_type, payload, runtime_event_key,
            event_fingerprint, occurred_at
          ) VALUES(
            ${randomUUID()}, ${input.runId}, 1, 'run.failed',
            ${tx.json(eventPayload)}, ${`family:${row.invocation_ref}:terminal`},
            ${toCanonicalPayload(eventPayload).hash}, ${input.recovery.completedAt}
          )
        `;
        await tx`
          UPDATE command_receipts SET orchestration_phase = 'terminal_failure',
            last_error = ${input.recovery.errorCode},
            completed_at = ${input.recovery.completedAt}
          WHERE result_type = 'run' AND result_id = ${input.runId}
        `;
        return { runId: input.runId, state: 'failed' };
      }
      if (
        !exactIsoTimestamp(input.recovery.completedAt)
        || !externalSessionRefPattern.test(input.recovery.externalSessionRef)
        || input.recovery.outputAvailable !== false
      ) throw new RunStateConflictError('Family recovery success is invalid');
      const [run] = await tx<{ session_id: string; agent_binding_id: string }[]>`
        SELECT session_id, agent_binding_id FROM runs WHERE id = ${input.runId}
      `;
      if (!run) throw new AuthorizationError();
      await tx`
        INSERT INTO session_runtime_refs(
          id, session_id, agent_binding_id, external_session_ref,
          runtime_version, is_primary, status, metadata
        ) VALUES(
          ${randomUUID()}, ${run.session_id}, ${run.agent_binding_id},
          ${input.recovery.externalSessionRef}, 'family-federation-v1', true, 'active',
          '{"historyAuthority":"external","localHistoryDigest":null}'::jsonb
        ) ON CONFLICT(external_session_ref) DO NOTHING
      `;
      const [runtimeRef] = await tx<{ id: string; session_id: string; agent_binding_id: string }[]>`
        SELECT id, session_id, agent_binding_id FROM session_runtime_refs
        WHERE external_session_ref = ${input.recovery.externalSessionRef}
          AND metadata = '{"historyAuthority":"external","localHistoryDigest":null}'::jsonb
      `;
      if (!runtimeRef || runtimeRef.session_id !== run.session_id
        || runtimeRef.agent_binding_id !== run.agent_binding_id) {
        throw new RunStateConflictError('Family recovery lineage conflict');
      }
      await tx`
        UPDATE family_runtime_sessions SET state = 'bound',
          external_session_ref = ${input.recovery.externalSessionRef}, updated_at = now()
        WHERE session_id = ${run.session_id}
          AND (state = 'unbound' OR external_session_ref = ${input.recovery.externalSessionRef})
      `;
      await tx`
        UPDATE family_runtime_invocations SET state = 'result_unavailable',
          result_external_session_ref = ${input.recovery.externalSessionRef},
          completed_at = ${input.recovery.completedAt}, updated_at = now()
        WHERE run_id = ${input.runId}
      `;
      await tx`
        UPDATE runs SET status = 'result_unavailable',
          runtime_session_ref_id = ${runtimeRef.id},
          runtime_session_external_ref = ${input.recovery.externalSessionRef},
          expected_history_digest = NULL, completed_at = ${input.recovery.completedAt}
        WHERE id = ${input.runId}
      `;
      const eventPayload = { status: 'result_unavailable', outputAvailable: false };
      await tx`
        INSERT INTO run_events(
          id, run_id, sequence, event_type, payload, runtime_event_key,
          event_fingerprint, occurred_at
        ) VALUES(
          ${randomUUID()}, ${input.runId}, 1, 'run.result_unavailable',
          ${tx.json(eventPayload)}, ${`family:${row.invocation_ref}:terminal`},
          ${toCanonicalPayload(eventPayload).hash}, ${input.recovery.completedAt}
        )
      `;
      await tx`
        INSERT INTO session_transcript_gaps(id, session_id, run_id, kind)
        VALUES(${randomUUID()}, ${run.session_id}, ${input.runId}, 'family_result_unavailable')
      `;
      await tx`
        UPDATE command_receipts SET orchestration_phase = 'runtime_known',
          external_resource_kind = 'run', external_resource_ref = ${row.invocation_ref}
        WHERE result_type = 'run' AND result_id = ${input.runId}
          AND orchestration_phase IN ('runtime_dispatched', 'reconciling')
      `;
      await tx`
        UPDATE command_receipts SET orchestration_phase = 'attached',
          completed_at = ${input.recovery.completedAt}
        WHERE result_type = 'run' AND result_id = ${input.runId}
          AND orchestration_phase = 'runtime_known'
      `;
      return { runId: input.runId, state: 'result_unavailable' };
    });
  }

  private async richAnchorSnapshot(tx:postgres.TransactionSql,actor:ActorContext,workflowId:string,selector:RichDocumentSelector,sourceRevisionId:string,write=false){
    const [link]=await tx`SELECT l.family_ref,l.person_ref,l.account_id,a.auth_subject FROM family_workflow_links l JOIN workflows w ON w.id=l.workflow_id JOIN accounts a ON a.id=l.account_id WHERE l.workflow_id=${workflowId} AND l.status='active' AND l.account_id=${actor.accountId} AND w.created_by_account_id=l.account_id`;
    if(!link||link.auth_subject!==actor.authSubject||![canonicalIntegrationJson({familyRef:link.family_ref,personRef:link.person_ref}),`family-person:${link.person_ref}`].includes(actor.authSubject))throw new AuthorizationError();
    const snapshot=await acceptedDocumentSnapshot(tx,{familyRef:String(link.family_ref),personRef:String(link.person_ref)},{protocolVersion:1,workflowId,proposalId:selector.proposalId,artifactId:selector.artifactId,artifactHash:selector.artifactHash},write);
    if(snapshot.acceptedTrunkRevisionId!==sourceRevisionId)throw new CommandPayloadConflictError(selector.proposalId,'Rich locator Trunk revision mismatch');
    await validateRichDocumentSelector(snapshot,selector);return snapshot;
  }

  async prepareAnchoredSession(
    input: PrepareAnchoredSessionInput,
  ): Promise<PreparedAnchoredSession> {
    const command = input.command;
    if (
      command.kind !== 'anchor-trunk'
      || command.anchor.sourceId !== command.sourceRevisionId
    ) {
      throw new Error('Anchor lineage is invalid');
    }
    const payload = toCanonicalPayload(command);

    return this.sql.begin(async (tx) => {
      await this.lifecycleWorkflowLock(tx,input.command.workflowId);await this.lifecycleMutationGuard(tx,input.command.workflowId);

      const authorization = await this.authorizeWorkflow(
        tx,
        input.actor,
        command.workflowId,
        command.agentBindingId,
        true,
      );
      const [sourceRevision] = await tx<{ id: string; content: unknown }[]>`
        SELECT id, content FROM trunk_revisions
        WHERE id = ${command.sourceRevisionId} AND workflow_id = ${command.workflowId}
        FOR SHARE
      `;
      if (!sourceRevision) throw new Error('Anchor lineage is invalid across Workflow');
      if(command.anchor.selector.kind!=='text-quote'){
        const selector=RichDocumentSelectorSchema.parse(command.anchor.selector);
        const snapshot=await this.richAnchorSnapshot(tx,input.actor,command.workflowId,selector,command.sourceRevisionId,true);
        const [workflow]=await tx`SELECT current_trunk_revision_id FROM workflows WHERE id=${command.workflowId}`;
        if(workflow?.current_trunk_revision_id!==command.sourceRevisionId)throw new CommandPayloadConflictError(command.commandId,'Rich anchor requires the exact current accepted Trunk revision');
        await this.lifecycleMutationGuard(tx,command.workflowId,snapshot.source.sessionId);
      }
      if (!containsExactStructuredText(sourceRevision.content, command.anchor.selector.exact)) {
        throw new Error('Anchor selector exact text does not match the source Trunk revision');
      }

      const proposedReceiptId = randomUUID();
      await tx`
        INSERT INTO command_receipts (
          id, workflow_id, account_id, command_key, command_type,
          payload_hash, payload_canonical
        ) VALUES (
          ${proposedReceiptId}, ${command.workflowId}, ${input.actor.accountId},
          ${command.commandId}, 'prepare-anchored-session', ${payload.hash}, ${payload.text}
        )
        ON CONFLICT (workflow_id, command_key) DO NOTHING
      `;
      const [receipt] = await tx<CommandReceiptRow[]>`
        SELECT id, payload_hash, payload_canonical, orchestration_phase,
          result_type, result_id, result_payload
        FROM command_receipts
        WHERE workflow_id = ${command.workflowId} AND command_key = ${command.commandId}
        FOR UPDATE
      `;
      if (!receipt) throw new Error('Anchored Session command receipt disappeared');
      if (!exactCommandPayloadMatches(receipt, payload)) {
        throw new CommandPayloadConflictError(command.commandId);
      }
      if (receipt.result_payload) {
        return this.replayPreparedSession(tx, receipt, command.workflowId, 'anchor');
      }

      if(authorization.runtime_kind==='family-federation'){
        const [scope]=await tx<{family_ref:string;family_person_ref:string;external_agent_ref:string}[]>`
          SELECT a.family_ref,a.family_person_ref,b.external_agent_ref FROM accounts a
          JOIN agent_bindings b ON b.id=${command.agentBindingId} AND b.runtime_kind='family-federation' AND b.status='ready'
          JOIN agent_access_grants g ON g.account_id=a.id AND g.agent_id=b.agent_id AND g.source='family' AND g.revoked_at IS NULL
          WHERE a.id=${input.actor.accountId} AND a.auth_subject=${input.actor.authSubject} AND a.family_status='active'
          AND a.family_ref IS NOT NULL AND a.family_person_ref IS NOT NULL AND b.external_agent_ref IS NOT NULL
          FOR SHARE OF a,b,g`;
        if(!scope)throw new AuthorizationError();
        const anchorId=randomUUID();
        await tx`INSERT INTO branch_anchors(id,workflow_id,source_kind,context_trunk_revision_id,source_trunk_revision_id,selector,quote,created_by_account_id)
          VALUES(${anchorId},${command.workflowId},'trunk_revision',${command.sourceRevisionId},${command.sourceRevisionId},${tx.json(command.anchor.selector as unknown as postgres.JSONValue)},${command.anchor.selector.exact},${input.actor.accountId})`;
        const {sessionId,nodeId}=await this.createFamilySessionInTransaction(tx,{actor:input.actor,workflowId:command.workflowId,agentBindingId:command.agentBindingId,familyRef:scope.family_ref,personRef:scope.family_person_ref,agentRef:scope.external_agent_ref,title:command.title});
        await tx`UPDATE sessions SET fork_anchor_id=${anchorId} WHERE id=${sessionId}`;
        await tx`UPDATE session_nodes SET node_kind='branch' WHERE id=${nodeId}`;
        await tx`INSERT INTO session_edges(id,workflow_id,source_session_node_id,target_session_node_id,kind,anchor_id,metadata) VALUES(${randomUUID()},${command.workflowId},NULL,${nodeId},'derives',${anchorId},${tx.json({semantics:'independent-family-content-session'})})`;
        const result:PreparedAnchoredSession={commandReceiptId:receipt.id,phase:receipt.orchestration_phase,sessionId,nodeId,anchorId,status:'active',config:await this.loadConfig(tx,sessionId)};
        await tx`UPDATE command_receipts SET result_type='session',result_id=${sessionId},result_payload=${tx.json(result as unknown as postgres.JSONValue)},completed_at=now() WHERE id=${receipt.id}`;
        return result;
      }

      const model = await this.loadDefaultModel(tx, authorization);
      const anchorId = randomUUID();
      const sessionId = randomUUID();
      const nodeId = randomUUID();
      const configId = randomUUID();
      const edgeId = randomUUID();
      const toolPolicy = {
        allowedToolKeys: [],
        approvalRequiredToolKeys: [],
        deniedToolKeys: [],
      };
      await tx`
        INSERT INTO branch_anchors (
          id, workflow_id, source_kind, context_trunk_revision_id,
          source_trunk_revision_id, selector, quote, created_by_account_id
        ) VALUES (
          ${anchorId}, ${command.workflowId}, 'trunk_revision', ${command.sourceRevisionId},
          ${command.sourceRevisionId}, ${tx.json(
            command.anchor.selector as unknown as postgres.JSONValue,
          )}, ${command.anchor.selector.exact}, ${input.actor.accountId}
        )
      `;
      await tx`
        INSERT INTO sessions (
          id, workflow_id, agent_binding_id, fork_anchor_id, status,
          created_by_account_id
        ) VALUES (
          ${sessionId}, ${command.workflowId}, ${command.agentBindingId}, ${anchorId},
          'provisioning', ${input.actor.accountId}
        )
      `;
      await tx`
        INSERT INTO session_nodes (
          id, workflow_id, session_id, title, node_kind, growth_state
        ) VALUES (
          ${nodeId}, ${command.workflowId}, ${sessionId}, ${command.title},
          'branch', 'active'
        )
      `;
      await tx`
        INSERT INTO session_edges (
          id, workflow_id, source_session_node_id, target_session_node_id,
          kind, anchor_id, metadata
        ) VALUES (
          ${edgeId}, ${command.workflowId}, NULL, ${nodeId}, 'derives', ${anchorId},
          '{}'::jsonb
        )
      `;
      await tx`
        INSERT INTO session_config_revisions (
          id, session_id, version, model_entry_id, tool_policy, context_policy,
          created_by_account_id
        ) VALUES (
          ${configId}, ${sessionId}, 1, ${model.id}, ${tx.json(toolPolicy)},
          '{}'::jsonb, ${input.actor.accountId}
        )
      `;
      const result: PreparedAnchoredSession = {
        commandReceiptId: receipt.id,
        phase: receipt.orchestration_phase,
        sessionId,
        nodeId,
        anchorId,
        status: 'provisioning',
        config: await this.loadConfig(tx, sessionId, configId),
      };
      await tx`
        UPDATE command_receipts
        SET result_type = 'session', result_id = ${sessionId},
          result_payload = ${tx.json(result as unknown as postgres.JSONValue)}
        WHERE id = ${receipt.id}
      `;
      return result;
    });
  }

  async prepareFork(input: PrepareForkInput): Promise<PreparedFork> {
    const command = input.command;
    if (command.kind !== 'fork-message' || command.anchor.sourceId !== command.atMessageId) {
      throw new Error('Message anchor must reference atMessageId');
    }

    return this.sql.begin(async (tx) => {
      await this.lifecycleWorkflowLock(tx,input.command.workflowId);await this.lifecycleMutationGuard(tx,input.command.workflowId);

      const parentAuthorization = await this.authorizeSession(
        tx,
        input.actor,
        command.parentSessionId,
        { lock: true, write: true },
      );
      if(parentAuthorization.runtime_kind==='family-federation')throw new Error('runtime_capability_unsupported');
      if (parentAuthorization.workflow_id !== command.workflowId) {
        throw new Error('Fork parent lineage crosses Workflow');
      }
      const childBindingId = command.agentBindingId ?? parentAuthorization.agent_binding_id;
      const childAuthorization = await this.authorizeWorkflow(
        tx,
        input.actor,
        command.workflowId,
        childBindingId,
        true,
      );
      const [sourceRevision] = await tx<{ id: string }[]>`
        SELECT id FROM trunk_revisions
        WHERE id = ${command.sourceRevisionId} AND workflow_id = ${command.workflowId}
        FOR SHARE
      `;
      if (!sourceRevision) throw new Error('Fork context lineage crosses Workflow');
      const [existingReceipt] = await tx<CommandReceiptRow[]>`
        SELECT id,payload_hash,payload_canonical,orchestration_phase,result_type,result_id,result_payload
        FROM command_receipts WHERE workflow_id=${command.workflowId} AND command_key=${command.commandId} FOR UPDATE
      `;
      if (existingReceipt?.result_payload) {
        const frozen = await this.replayPreparedSession(tx, existingReceipt, command.workflowId, 'fork');
        const savedPayload = toCanonicalPayload({command, transcriptPrefix:frozen.transcriptPrefix});
        if (!exactCommandPayloadMatches(existingReceipt,savedPayload)) throw new CommandPayloadConflictError(command.commandId);
        await this.authorizeSession(tx,input.actor,frozen.sessionId,{write:true});
        return frozen;
      }
      const [parentVersion] = await tx<{transcript_version:number}[]>`SELECT transcript_version FROM sessions WHERE id=${command.parentSessionId}`;
      if(command.expectedTranscriptVersion!==undefined && parentVersion?.transcript_version!==command.expectedTranscriptVersion) throw new CommandPayloadConflictError(command.commandId);
      const [boundary] = await tx<{
        ordinal: number;
        status: string;
        content: unknown;
      }[]>`
        SELECT ordinal, status, content FROM messages
        WHERE id = ${command.atMessageId}
          AND session_id = ${command.parentSessionId}
          AND workflow_id = ${command.workflowId}
        FOR SHARE
      `;
      if (!boundary) throw new Error('Fork message lineage crosses Session or Workflow');
      if(command.expectedSourceHash!==undefined && command.expectedSourceHash!==`sha256:${createHash('sha256').update(sourceMessageCanonical(boundary.content)).digest('hex')}`) throw new CommandPayloadConflictError(command.commandId);
      if(!matchesSourceSelection(boundary.content,command.anchor.selector)) throw new CommandPayloadConflictError(command.commandId,'Message selector exact text does not match the boundary message');
      const projectedTranscript = await this.loadTranscriptProjection(
        tx,
        command.parentSessionId,
      );
      const boundaryIndex = projectedTranscript.findIndex(
        (message) => message.id === command.atMessageId,
      );
      if (boundaryIndex < 0) throw new Error('Fork boundary is absent from parent transcript');
      const prefixRows = projectedTranscript.slice(0, boundaryIndex + 1);
      if (
        prefixRows.some(
          (message, index) => message.status !== 'completed' || message.ordinal !== index,
        )
      ) {
        throw new Error('Fork transcript prefix must be contiguous and fully completed');
      }
      const transcriptPrefix = prefixRows.map((message) => ({
        canvasMessageId: message.id,
        role: message.role,
        content: message.content,
      }));
      const transcriptPrefixDigest = toCanonicalPayload(transcriptPrefix).hash;
      const [runtimeRef] = await tx<{
        external_session_ref: string;
        metadata: Record<string, unknown>;
      }[]>`
        SELECT external_session_ref, metadata
        FROM session_runtime_refs
        WHERE session_id = ${command.parentSessionId}
          AND is_primary = true AND status = 'active'
        FOR SHARE
      `;
      if (!runtimeRef) throw new Error('Parent Session has no active Runtime reference');
      const expectedParentHistoryDigest = runtimeRef.metadata.historyDigest;
      if (typeof expectedParentHistoryDigest !== 'string') {
        throw new Error('Parent Runtime reference has no history digest');
      }
      const payload = toCanonicalPayload({ command, transcriptPrefix });

      const proposedReceiptId = randomUUID();
      await tx`
        INSERT INTO command_receipts (
          id, workflow_id, account_id, command_key, command_type,
          payload_hash, payload_canonical
        ) VALUES (
          ${proposedReceiptId}, ${command.workflowId}, ${input.actor.accountId},
          ${command.commandId}, 'prepare-fork', ${payload.hash}, ${payload.text}
        )
        ON CONFLICT (workflow_id, command_key) DO NOTHING
      `;
      const [receipt] = await tx<CommandReceiptRow[]>`
        SELECT id, payload_hash, payload_canonical, orchestration_phase,
          result_type, result_id, result_payload
        FROM command_receipts
        WHERE workflow_id = ${command.workflowId} AND command_key = ${command.commandId}
        FOR UPDATE
      `;
      if (!receipt) throw new Error('Fork command receipt disappeared');
      if (!exactCommandPayloadMatches(receipt, payload)) {
        throw new CommandPayloadConflictError(command.commandId);
      }
      if (receipt.result_payload) {
        return this.replayPreparedSession(tx, receipt, command.workflowId, 'fork');
      }
      if (!matchesSourceSelection(boundary.content, command.anchor.selector)) {
        throw new Error('Message anchor selector exact text does not match the boundary message');
      }

      const [parentNode] = await tx<{ id: string }[]>`
        SELECT id FROM session_nodes
        WHERE session_id = ${command.parentSessionId} AND workflow_id = ${command.workflowId}
        FOR SHARE
      `;
      if (!parentNode) throw new Error('Fork parent SessionNode is missing');
      const parentConfig = await this.loadConfig(tx, command.parentSessionId);
      const [availableInheritedModel] = parentAuthorization.runtime_kind
        === childAuthorization.runtime_kind
        ? await tx<{ id: string }[]>`
            SELECT id FROM model_catalog_entries
            WHERE id = ${parentConfig.modelEntryId}
              AND runtime_kind = ${childAuthorization.runtime_kind}::runtime_kind
              AND availability = 'available'
          `
        : [];
      const childModelEntryId = availableInheritedModel?.id
        ?? (await this.loadDefaultModel(tx, childAuthorization)).id;
      const anchorId = randomUUID();
      const sessionId = randomUUID();
      const nodeId = randomUUID();
      const configId = randomUUID();
      await tx`
        INSERT INTO branch_anchors (
          id, workflow_id, source_kind, context_trunk_revision_id,
          source_message_id, selector, quote, created_by_account_id
        ) VALUES (
          ${anchorId}, ${command.workflowId}, 'message', ${command.sourceRevisionId},
          ${command.atMessageId}, ${tx.json(
            command.anchor.selector as unknown as postgres.JSONValue,
          )}, ${command.anchor.selector.exact}, ${input.actor.accountId}
        )
      `;
      await tx`
        INSERT INTO sessions (
          id, workflow_id, agent_binding_id, parent_session_id, fork_anchor_id,
          status, transcript_version, created_by_account_id
        ) VALUES (
          ${sessionId}, ${command.workflowId}, ${childBindingId},
          ${command.parentSessionId}, ${anchorId}, 'provisioning',
          ${transcriptPrefix.length}, ${input.actor.accountId}
        )
      `;
      await tx`
        INSERT INTO session_nodes (
          id, workflow_id, session_id, title, node_kind, growth_state
        ) VALUES (
          ${nodeId}, ${command.workflowId}, ${sessionId}, ${command.title},
          'branch', 'active'
        )
      `;
      await tx`
        INSERT INTO session_edges (
          id, workflow_id, source_session_node_id, target_session_node_id,
          kind, anchor_id, metadata
        ) VALUES (
          ${randomUUID()}, ${command.workflowId}, ${parentNode.id}, ${nodeId},
          'derives', ${anchorId}, '{}'::jsonb
        )
      `;
      await tx`
        INSERT INTO session_config_revisions (
          id, session_id, version, model_entry_id, instructions_overlay,
          tool_policy, context_policy, created_by_account_id
        ) VALUES (
          ${configId}, ${sessionId}, 1, ${childModelEntryId},
          ${parentConfig.instructionsOverlay}, ${tx.json(
            parentConfig.toolPolicy as postgres.JSONValue,
          )}, ${tx.json(parentConfig.contextPolicy as postgres.JSONValue)},
          ${input.actor.accountId}
        )
      `;
      const result: PreparedFork = {
        commandReceiptId: receipt.id,
        phase: receipt.orchestration_phase,
        sessionId,
        nodeId,
        anchorId,
        status: 'provisioning',
        config: await this.loadConfig(tx, sessionId, configId),
        parentSessionId: command.parentSessionId,
        parentExternalSessionRef: runtimeRef.external_session_ref,
        expectedParentHistoryDigest,
        transcriptPrefixDigest,
        transcriptPrefix,
      };
      await tx`
        UPDATE command_receipts
        SET result_type = 'session', result_id = ${sessionId},
          result_payload = ${tx.json(result as unknown as postgres.JSONValue)}
        WHERE id = ${receipt.id}
      `;
      return result;
    });
  }

  async listAvailableModels(input: {
    actor: ActorContext;
    sessionId: string;
  }): Promise<AvailableModel[]> {
    return this.sql.begin(async (tx) => {
      const authorization = await this.authorizeSession(tx, input.actor, input.sessionId);
      const rows = await tx<(StoredModelRow & { availability: 'available' })[]>`
        SELECT id, runtime_kind::text AS runtime_kind, provider_key, model_key,
          display_name, capabilities, availability
        FROM model_catalog_entries
        WHERE runtime_kind = ${authorization.runtime_kind}::runtime_kind
          AND availability = 'available'
        ORDER BY provider_key, model_key, id
      `;
      return rows.map((row) => ({ ...mapModel(row), availability: row.availability }));
    });
  }

  async loadSessionTranscript(input: {
    actor: ActorContext;
    sessionId: string;
  }): Promise<StoredMessage[]> {
    return this.sql.begin(async (tx) => {
      await this.authorizeSession(tx, input.actor, input.sessionId);
      return this.loadTranscriptProjection(tx, input.sessionId);
    });
  }

  async updateSessionConfig(
    input: UpdateSessionConfigInput,
  ): Promise<StoredSessionConfig> {
    return this.sql.begin(async (tx) => {
      const [lifecycleScope]=await tx`SELECT workflow_id FROM sessions WHERE id=${input.sessionId}`;if(!lifecycleScope)throw new AuthorizationError();await this.lifecycleWorkflowLock(tx,lifecycleScope.workflow_id as string);await this.lifecycleMutationGuard(tx,lifecycleScope.workflow_id as string,input.sessionId);

      const authorization = await this.authorizeSession(tx, input.actor, input.sessionId, {
        lock: true,
        write: true,
      });
      const [existing] = await tx<{
        id: string;
        session_id: string;
        version: number;
        model_entry_id: string | null;
      }[]>`
        SELECT id, session_id, version, model_entry_id
        FROM session_config_revisions
        WHERE id = ${input.commandId}
      `;
      if (existing) {
        if (
          existing.session_id !== input.sessionId
          || existing.version !== input.expectedVersion + 1
          || existing.model_entry_id !== input.modelEntryId
        ) {
          throw new CommandPayloadConflictError(input.commandId);
        }
        return this.loadConfig(tx, input.sessionId, input.commandId);
      }

      const [current] = await tx<{
        id: string;
        version: number;
      }[]>`
        SELECT id, version FROM session_config_revisions
        WHERE session_id = ${input.sessionId}
        ORDER BY version DESC
        LIMIT 1
      `;
      if (!current) throw new Error(`Session config is missing for ${input.sessionId}`);
      if (current.version !== input.expectedVersion) {
        throw new SessionConfigVersionConflictError(input.expectedVersion, current.version);
      }
      const [model] = await tx<{ id: string }[]>`
        SELECT id FROM model_catalog_entries
        WHERE id = ${input.modelEntryId}
          AND runtime_kind = ${authorization.runtime_kind}::runtime_kind
          AND availability = 'available'
      `;
      if (!model) throw new Error('Selected model is not available for this Session runtime');

      await tx`
        INSERT INTO session_config_revisions (
          id, session_id, version, model_entry_id, instructions_overlay,
          tool_policy, context_policy, created_by_account_id
        )
        SELECT ${input.commandId}, ${input.sessionId}, ${input.expectedVersion + 1},
          ${input.modelEntryId}, instructions_overlay, tool_policy, context_policy,
          ${input.actor.accountId}
        FROM session_config_revisions
        WHERE id = ${current.id}
      `;
      await tx`UPDATE sessions SET updated_at = now() WHERE id = ${input.sessionId}`;
      return this.loadConfig(tx, input.sessionId, input.commandId);
    });
  }

  async beginRuntimeDispatch(
    input: BeginRuntimeDispatchInput,
  ): Promise<RuntimeDispatchState> {
    return this.sql.begin(async (tx) => {
      const receipt = await this.authorizeReceipt(
        tx,
        input.actor,
        input.commandReceiptId,
      );
      if (!['canvas_prepared', 'retryable_failure'].includes(receipt.orchestration_phase)) {
        return { phase: receipt.orchestration_phase, dispatchAllowed: false };
      }
      await tx`
        UPDATE command_receipts
        SET orchestration_phase = 'runtime_dispatched', last_error = NULL,
          completed_at = NULL
        WHERE id = ${receipt.id}
      `;
      if (receipt.run_id !== null) {
        const [run] = await tx<{ id: string }[]>`
          UPDATE runs
          SET status = 'queued', error_code = NULL, error_message = NULL,
            completed_at = NULL
          WHERE id = ${receipt.run_id} AND status IN ('queued', 'failed')
          RETURNING id
        `;
        if (!run) throw new Error('Runtime dispatch lease cannot reset its Run');
      }
      return { phase: 'runtime_dispatched', dispatchAllowed: true };
    });
  }

  async recordRuntimeResourceKnown(input: RuntimeResourceKnownInput): Promise<void> {
    await this.sql.begin(async (tx) => {
      const receipt = await this.authorizeReceipt(
        tx,
        input.actor,
        input.commandReceiptId,
      );
      if (receipt.orchestration_phase === 'attached') return;
      if (receipt.result_type !== input.externalResourceKind) {
        throw new Error('Runtime resource kind conflicts with the Canvas result');
      }
      if (!input.externalResourceRef.trim()) {
        throw new Error('Runtime resource reference must not be empty');
      }
      if (
        receipt.external_resource_kind !== null
        && receipt.external_resource_kind !== input.externalResourceKind
      ) {
        throw new Error('Runtime resource kind conflicts with the recorded resource');
      }
      if (
        receipt.external_resource_ref !== null
        && receipt.external_resource_ref !== input.externalResourceRef
      ) {
        throw new Error('Runtime resource reference conflicts with the recorded resource');
      }
      if (!['runtime_dispatched', 'runtime_known', 'reconciling'].includes(
        receipt.orchestration_phase,
      )) {
        throw new Error(
          `Runtime resource cannot be recorded from ${receipt.orchestration_phase}`,
        );
      }
      const lookupMetadata = {
        ...receipt.external_lookup_metadata,
        ...this.compensationMetadata(receipt, input.lookupMetadata),
      };
      await tx`
        UPDATE command_receipts
        SET orchestration_phase = 'runtime_known',
          external_resource_kind = ${input.externalResourceKind},
          external_resource_ref = ${input.externalResourceRef},
          external_lookup_metadata = ${tx.json(
            lookupMetadata as postgres.JSONValue,
          )},
          last_error = NULL, completed_at = NULL
        WHERE id = ${receipt.id}
      `;
      await this.upsertPendingCompensation(
        tx,
        receipt,
        input.externalResourceKind,
        input.externalResourceRef,
        lookupMetadata,
        null,
        receipt.orchestration_phase !== 'runtime_known',
      );
    });
  }

  async attachRuntimeSession(input: AttachRuntimeSessionInput): Promise<void> {
    await this.sql.begin(async (tx) => {
      const receipt = await this.authorizeReceipt(
        tx,
        input.actor,
        input.commandReceiptId,
      );
      await this.attachRuntimeSessionInTransaction(tx, receipt, input.runtimeSession, {
        outcome: 'adopted',
        path: 'normal-command',
        externalSessionRef: input.runtimeSession.externalSessionRef,
      });
    });
  }

  async attachRuntimeRun(input: {
    actor: ActorContext;
    commandReceiptId: string;
    runtimeRun: RuntimeRunAttachment;
  }): Promise<void> {
    await this.sql.begin(async (tx) => {
      const receipt = await this.authorizeReceipt(
        tx,
        input.actor,
        input.commandReceiptId,
      );
      await this.attachRuntimeRunInTransaction(tx, receipt, input.runtimeRun, {
        outcome: 'adopted',
        path: 'normal-command',
        externalRunRef: input.runtimeRun.externalRunRef,
      });
    });
  }

  async ingestRuntimeEvent(input: {
    actor: ActorContext;
    runId: string;
    event: PersistableRunEvent;
  }): Promise<StoredRunEvent> {
    const canonicalEvent = toCanonicalPayload(input.event);
    const event = JSON.parse(canonicalEvent.text) as PersistableRunEvent;
    const eventFingerprint = canonicalEvent.hash;
    return this.sql.begin(async (tx) => {
      const run = await this.authorizeRun(tx, input.actor, input.runId, {
        lock: true,
        write: true,
      });
      const [existing] = await tx<StoredRunEventRow[]>`
        SELECT run_id, sequence::integer AS sequence, event_type, payload,
          external_event_ref, runtime_event_key, event_fingerprint, occurred_at
        FROM run_events
        WHERE run_id = ${input.runId}
          AND runtime_event_key = ${event.runtimeEventKey}
      `;
      if (existing) {
        if (existing.event_fingerprint !== eventFingerprint) {
          throw new RuntimeEventConflictError(event.runtimeEventKey);
        }
        return {
          runId: existing.run_id,
          sequence: existing.sequence,
          eventType: existing.event_type,
          payload: existing.payload,
          externalEventRef: existing.external_event_ref,
          runtimeEventKey: existing.runtime_event_key,
          occurredAt: new Date(existing.occurred_at).toISOString(),
        };
      }
      if (['succeeded', 'failed', 'cancelled'].includes(run.status)) {
        throw new Error('Run is terminal and cannot accept a new Runtime event');
      }
      const [next] = await tx<{ sequence: number }[]>`
        SELECT (COALESCE(MAX(sequence), 0) + 1)::integer AS sequence
        FROM run_events
        WHERE run_id = ${input.runId}
      `;
      if (!next) throw new Error('Next Run event sequence is unavailable');
      const [stored] = await tx<StoredRunEventRow[]>`
        INSERT INTO run_events (
          id, run_id, sequence, event_type, payload, external_event_ref,
          runtime_event_key, event_fingerprint, occurred_at
        ) VALUES (
          ${randomUUID()}, ${input.runId}, ${next.sequence}, ${event.eventType},
          ${tx.json(event.payload as postgres.JSONValue)},
          ${event.externalEventRef ?? null}, ${event.runtimeEventKey},
          ${eventFingerprint}, ${event.occurredAt}
        )
        RETURNING run_id, sequence::integer AS sequence, event_type, payload,
          external_event_ref, runtime_event_key, event_fingerprint, occurred_at
      `;
      if (!stored) throw new Error('Runtime event was not stored');

      if (event.message) {
        if(event.message.canvasMessageId!==undefined && (typeof event.message.canvasMessageId!=='string' || !uuidPattern.test(event.message.canvasMessageId))) throw new RuntimeEventConflictError(event.runtimeEventKey);
        if(event.message.canvasMessageId!==undefined){
          const [collision]=await tx`SELECT id FROM messages WHERE id=${event.message.canvasMessageId}`;
          if(collision)throw new RuntimeEventConflictError(event.runtimeEventKey);
        }
        const [lockedSession] = await tx<{ id: string }[]>`
          SELECT id FROM sessions WHERE id = ${run.session_id} FOR UPDATE
        `;
        if (!lockedSession) throw new AuthorizationError();
        const [nextMessage] = await tx<{ ordinal: number }[]>`
          UPDATE sessions
          SET transcript_version = transcript_version + 1, updated_at = now()
          WHERE id = ${run.session_id}
          RETURNING (transcript_version - 1)::integer AS ordinal
        `;
        if (!nextMessage) throw new Error('Next Session Message ordinal is unavailable');
        const insertedMessages=await tx`
          INSERT INTO messages (
            id, workflow_id, session_id, run_id, ordinal, role,
            actor_account_id, actor_agent_id, content, status,
            external_message_ref, source_runtime_event_key
          ) VALUES (
            ${event.message.canvasMessageId ?? randomUUID()}, ${run.workflow_id}, ${run.session_id}, ${input.runId},
            ${nextMessage.ordinal}, ${event.message.role}, NULL,
            ${run.agent_id},
            ${tx.json(event.message.content as postgres.JSONValue)}, 'completed',
            ${event.message.externalMessageRef ?? null},
            ${event.runtimeEventKey}
          )
          ON CONFLICT (run_id, source_runtime_event_key)
            WHERE source_runtime_event_key IS NOT NULL
          DO NOTHING RETURNING id
        `;
        if(insertedMessages.length!==1)throw new RuntimeEventConflictError(event.runtimeEventKey);
      }

      if (event.terminal) {
        const [updated] = await tx<{ id: string }[]>`
          UPDATE runs
          SET status = ${event.terminal.status},
            error_code = ${event.terminal.errorCode ?? null},
            error_message = ${event.terminal.errorMessage ?? null},
            completed_at = now()
          WHERE id = ${input.runId}
            AND status IN ('queued', 'running', 'waiting_approval', 'reconciling')
          RETURNING id
        `;
        if (!updated) {
          throw new Error('Run terminal state could not be committed');
        }
      }

      return {
        runId: stored.run_id,
        sequence: stored.sequence,
        eventType: stored.event_type,
        payload: stored.payload,
        externalEventRef: stored.external_event_ref,
        runtimeEventKey: stored.runtime_event_key,
        occurredAt: new Date(stored.occurred_at).toISOString(),
      };
    });
  }

  async listRunEvents(input: {
    actor: ActorContext;
    runId: string;
    after: number;
    limit?: number;
  }): Promise<StoredRunEvent[]> {
    if (!Number.isSafeInteger(input.after) || input.after < 0) {
      throw new Error('Run event cursor must be a non-negative safe integer');
    }
    const limit = input.limit ?? 100;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new Error('Run event limit must be an integer between 1 and 100');
    }
    return this.sql.begin(async (tx) => {
      await this.authorizeRun(tx, input.actor, input.runId);
      const rows = await tx<StoredRunEventRow[]>`
        SELECT run_id, sequence::integer AS sequence, event_type, payload,
          external_event_ref, runtime_event_key, occurred_at
        FROM run_events
        WHERE run_id = ${input.runId} AND sequence > ${input.after}
        ORDER BY sequence
        LIMIT ${limit}
      `;
      return rows.map((row) => ({
        runId: row.run_id,
        sequence: row.sequence,
        eventType: row.event_type,
        payload: row.payload,
        externalEventRef: row.external_event_ref,
        runtimeEventKey: row.runtime_event_key,
        occurredAt: new Date(row.occurred_at).toISOString(),
      }));
    });
  }

  async getRunRuntimeContext(input: {
    actor: ActorContext;
    runId: string;
    write?: boolean;
  }): Promise<RunRuntimeContext> {
    return this.sql.begin(async (tx) => {
      const run = await this.authorizeRun(tx, input.actor, input.runId, {write:input.write===true});
      return {
        actor: input.actor,
        workflowId: run.workflow_id,
        sessionId: run.session_id,
        runId: run.run_id,
        status: run.status,
        binding: parseRuntimeBindingSnapshot(run.runtime_binding_snapshot),
        externalSessionRef: run.runtime_session_external_ref,
        externalRunRef: run.runtime_run_ref,
      };
    });
  }

  async syncRuntimeSessionHistory(input: {
    actor: ActorContext;
    sessionId: string;
    externalSessionRef: string;
    historyDigest: string;
  }): Promise<void> {
    await this.sql.begin(async (tx) => {
      await this.authorizeSession(tx, input.actor, input.sessionId, { write: true });
      const [runtimeRef] = await tx<{ id: string }[]>`
        UPDATE session_runtime_refs
        SET metadata = metadata || ${tx.json({ historyDigest: input.historyDigest })},
          updated_at = now()
        WHERE session_id = ${input.sessionId}
          AND external_session_ref = ${input.externalSessionRef}
          AND is_primary = true AND status = 'active'
        RETURNING id
      `;
      if (!runtimeRef) {
        throw new Error(
          'Session active primary Runtime reference changed before history sync',
        );
      }
    });
  }

  async markRuntimeSessionUnavailable(input: {
    actor: ActorContext;
    sessionId: string;
    externalSessionRef: string;
    error: string;
  }): Promise<void> {
    await this.sql.begin(async (tx) => {
      await this.authorizeSession(tx, input.actor, input.sessionId, { write: true });
      const [runtimeRef] = await tx<{ id: string }[]>`
        UPDATE session_runtime_refs
        SET status = 'error',
          metadata = metadata || ${tx.json({ lastError: input.error })},
          updated_at = now()
        WHERE session_id = ${input.sessionId}
          AND is_primary = true AND status = 'active'
          AND external_session_ref = ${input.externalSessionRef}
        RETURNING id
      `;
      if (!runtimeRef) {
        throw new Error('Session has no active primary Runtime reference');
      }
    });
  }

  async markRunReconciling(input: {
    actor: ActorContext;
    runId: string;
    error: string;
  }): Promise<void> {
    await this.sql.begin(async (tx) => {
      const run = await this.authorizeRun(tx, input.actor, input.runId, {
        lock: true,
        write: true,
      });
      if (['succeeded', 'failed', 'cancelled'].includes(run.status)) {
        throw new RunStateConflictError('A terminal Run cannot enter reconciliation');
      }
      const [updated] = await tx<{ id: string }[]>`
        UPDATE runs
        SET status = 'reconciling', error_message = ${input.error},
          completed_at = NULL
        WHERE id = ${input.runId}
          AND status IN ('queued', 'running', 'waiting_approval', 'reconciling')
        RETURNING id
      `;
      if (!updated) throw new RunStateConflictError('Run cannot enter reconciliation');
    });
  }

  async loadSessionSnapshot(input: {
    actor: ActorContext;
    sessionId: string;
  }): Promise<StoredSessionSnapshot> {
    return this.sql.begin(async (tx) => {
      await tx`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`;
      await this.authorizeSession(tx, input.actor, input.sessionId);
      const [session] = await tx<{ status: string }[]>`
        SELECT status::text AS status FROM sessions WHERE id = ${input.sessionId}
      `;
      if (!session) throw new AuthorizationError();
      const messages = await this.loadTranscriptProjection(tx, input.sessionId);
      const gaps = await tx<{
        kind: 'family_result_unavailable';
        run_id: string;
        created_at: Date;
      }[]>`
        SELECT gap.kind::text AS kind, gap.run_id, gap.created_at
        FROM session_transcript_gaps gap
        JOIN runs run
          ON run.id = gap.run_id
         AND run.session_id = gap.session_id
        WHERE gap.session_id = ${input.sessionId}
          AND gap.kind = 'family_result_unavailable'
        ORDER BY gap.created_at, gap.run_id
      `;
      const [familySession] = await tx<{ present: boolean }[]>`
        SELECT true AS present
        FROM family_runtime_sessions
        WHERE session_id = ${input.sessionId}
        LIMIT 1
      `;
      const [familyRunState] = await tx<{
        run_id: string;
        error_message: string | null;
        uncertain_until: Date;
        result_protocol_version: number;
      }[]>`
        SELECT invocation.run_id, run.error_message, invocation.uncertain_until, invocation.result_protocol_version
        FROM family_runtime_invocations invocation
        JOIN runs run
          ON run.id = invocation.run_id
         AND run.session_id = invocation.session_id
        WHERE invocation.session_id = ${input.sessionId}
          AND invocation.state = 'dispatching'
          AND run.status IN ('queued', 'running', 'reconciling')
        ORDER BY invocation.requested_at DESC, invocation.run_id DESC
        LIMIT 1
      `;
      const [activeRun] = await tx<{
        run_id: string;
        status: StoredRunStatus;
      }[]>`
        SELECT id AS run_id, status::text AS status
        FROM runs
        WHERE session_id = ${input.sessionId}
          AND status IN ('queued', 'running', 'waiting_approval', 'reconciling')
        ORDER BY created_at DESC, id DESC
        LIMIT 1
      `;
      const [runtimeRef] = await tx<{
        external_session_ref: string;
        status: 'active' | 'historical' | 'error';
      }[]>`
        SELECT external_session_ref, status
        FROM session_runtime_refs
        WHERE session_id = ${input.sessionId} AND is_primary = true
          AND status IN ('active', 'historical', 'error')
        ORDER BY updated_at DESC, created_at DESC, id DESC
        LIMIT 1
      `;
      return {
        sessionId: input.sessionId,
        status: session.status,
        messages,
        gaps: gaps.map((gap) => ({
          kind: gap.kind,
          runId: gap.run_id,
          createdAt: gap.created_at.toISOString(),
        })),
        familySession: Boolean(familySession?.present),
        familyRunState: familyRunState
          ? {
              kind: familyRunState.result_protocol_version === 1 ? 'recovery_available'
                : familyRunState.error_message === 'family_recovery_not_found'
                && Date.now() > familyRunState.uncertain_until.getTime()
                ? 'retry_available'
                : 'result_uncertain',
              runId: familyRunState.run_id,
            }
          : null,
        activeRun: activeRun
          ? { runId: activeRun.run_id, status: activeRun.status }
          : null,
        runtimeRef: runtimeRef
          ? {
              externalSessionRef: runtimeRef.external_session_ref,
              status: runtimeRef.status,
            }
          : null,
      };
    });
  }

  async reconcileOrphanedRuns(): Promise<number> {
    const updated = await this.sql<{ id: string }[]>`
      UPDATE runs run
      SET status = 'reconciling',
        error_message = 'event_pump_missing_after_restart',
        completed_at = NULL
      FROM agent_bindings binding
      WHERE binding.id = run.agent_binding_id
        AND binding.runtime_kind <> 'family-federation'
        AND run.status IN ('queued', 'running', 'waiting_approval')
      RETURNING run.id
    `;
    return updated.length;
  }

  async markRuntimeCommandFailure(input: RuntimeCommandFailureInput): Promise<void> {
    await this.sql.begin(async (tx) => {
      const receipt = await this.authorizeReceipt(
        tx,
        input.actor,
        input.commandReceiptId,
      );
      if (
        receipt.orchestration_phase === 'attached'
        || receipt.orchestration_phase === 'terminal_failure'
      ) {
        return;
      }
      if (
        receipt.orchestration_phase === 'runtime_known'
        || receipt.orchestration_phase === 'reconciling'
      ) {
        if (receipt.run_id !== null) {
          const [run] = await tx<{ id: string }[]>`
            UPDATE runs
            SET status = 'reconciling', error_code = NULL,
              error_message = ${input.error}, completed_at = NULL
            WHERE id = ${receipt.run_id}
              AND status IN ('queued', 'running', 'waiting_approval', 'reconciling')
            RETURNING id
          `;
          if (!run) {
            throw new Error('Runtime failure reconciliation cannot update its active Run');
          }
        }
        const externalResourceKind = receipt.result_type;
        const lookupMetadata = Object.keys(receipt.external_lookup_metadata).length > 0
          ? receipt.external_lookup_metadata
          : this.compensationMetadata(receipt);
        await tx`
          UPDATE command_receipts
          SET orchestration_phase = 'reconciling', last_error = ${input.error},
            external_resource_kind = COALESCE(
              external_resource_kind, ${externalResourceKind}
            ),
            external_lookup_metadata = ${tx.json(
              lookupMetadata as postgres.JSONValue,
            )}
          WHERE id = ${receipt.id}
        `;
        await this.upsertPendingCompensation(
          tx,
          receipt,
          externalResourceKind,
          receipt.external_resource_ref,
          lookupMetadata,
          input.error,
          receipt.orchestration_phase !== 'reconciling',
        );
        return;
      }
      if (receipt.run_id !== null) {
        await tx`
          UPDATE runs
          SET status = 'failed', error_code = NULL,
            error_message = ${input.error}, completed_at = now()
          WHERE id = ${receipt.run_id}
            AND status IN ('queued', 'running', 'waiting_approval', 'reconciling')
        `;
      }
      const phase = input.retryable ? 'retryable_failure' : 'terminal_failure';
      await tx`
        UPDATE command_receipts
        SET orchestration_phase = ${phase}, last_error = ${input.error},
          completed_at = CASE WHEN ${input.retryable} THEN NULL ELSE now() END
        WHERE id = ${receipt.id}
      `;
    });
  }

  async markRuntimeCommandReconciling(
    input: RuntimeCommandReconcileInput,
  ): Promise<void> {
    await this.sql.begin(async (tx) => {
      const receipt = await this.authorizeReceipt(
        tx,
        input.actor,
        input.commandReceiptId,
      );
      if (
        receipt.orchestration_phase === 'attached'
        || receipt.orchestration_phase === 'terminal_failure'
      ) {
        return;
      }
      if (receipt.result_type !== input.externalResourceKind) {
        throw new Error('Runtime resource kind conflicts with the Canvas result');
      }
      if (
        receipt.external_resource_kind !== null
        && receipt.external_resource_kind !== input.externalResourceKind
      ) {
        throw new Error('Runtime resource kind conflicts with the recorded resource');
      }
      if (
        receipt.external_resource_ref !== null
        && input.externalResourceRef !== undefined
        && receipt.external_resource_ref !== input.externalResourceRef
      ) {
        throw new Error('Runtime resource reference conflicts with the recorded resource');
      }
      const externalResourceRef = receipt.external_resource_ref
        ?? input.externalResourceRef
        ?? null;
      const lookupMetadata = {
        ...receipt.external_lookup_metadata,
        ...this.compensationMetadata(receipt, input.lookupMetadata),
      };
      if (receipt.run_id !== null) {
        const [run] = await tx<{ id: string }[]>`
          UPDATE runs
          SET status = 'reconciling', error_message = ${input.error},
            completed_at = NULL
          WHERE id = ${receipt.run_id}
            AND status IN ('queued', 'running', 'waiting_approval', 'reconciling')
          RETURNING id
        `;
        if (!run) throw new Error('Runtime reconciliation cannot update its active Run');
      }
      await tx`
        UPDATE command_receipts
        SET orchestration_phase = 'reconciling',
          external_resource_kind = ${input.externalResourceKind},
          external_resource_ref = ${externalResourceRef},
          external_lookup_metadata = ${tx.json(
            lookupMetadata as postgres.JSONValue,
          )},
          last_error = ${input.error}, completed_at = NULL
        WHERE id = ${receipt.id}
      `;
      await this.upsertPendingCompensation(
        tx,
        receipt,
        input.externalResourceKind,
        externalResourceRef,
        lookupMetadata,
        input.error,
        receipt.orchestration_phase !== 'reconciling',
      );
    });
  }

  async resolveRuntimeReconciliation(
    input: ResolveRuntimeReconciliationInput,
  ): Promise<RuntimeReconciliationResult> {
    return this.sql.begin(async (tx) => {
      const receipt = await this.authorizeReceipt(
        tx,
        input.actor,
        input.commandReceiptId,
      );
      if (receipt.orchestration_phase === 'attached') {
        if (input.resolution.kind === 'adopt-session') {
          await this.attachRuntimeSessionInTransaction(
            tx,
            receipt,
            input.resolution.runtimeSession,
            Object.keys(input.resolution.evidence).length > 0
              ? input.resolution.evidence
              : { outcome: 'adopted' },
          );
          return {
            phase: 'attached',
            outcome: 'adopted',
            resource: {
              kind: 'session',
              sessionId: receipt.session_id,
            },
          };
        }
        if (input.resolution.kind === 'adopt-run') {
          const attachedRun = await this.attachRuntimeRunInTransaction(
            tx,
            receipt,
            input.resolution.runtimeRun,
            Object.keys(input.resolution.evidence).length > 0
              ? input.resolution.evidence
              : { outcome: 'adopted' },
          );
          return {
            phase: 'attached',
            outcome: 'adopted',
            resource: {
              kind: 'run',
              runId: attachedRun.runId,
              status: attachedRun.status,
            },
          };
        }
        throw new Error('An attached Runtime resource requires an adoption resolution');
      }
      const [compensation] = await tx<CompensationRow[]>`
        SELECT id, status, attempts, external_resource_ref,
          resolution_evidence, last_error
        FROM runtime_compensations
        WHERE command_receipt_id = ${receipt.id}
          AND external_resource_kind = ${receipt.result_type}
          AND action = 'adopt'
        ORDER BY (status = 'succeeded') ASC, created_at DESC, id DESC
        LIMIT 1
        FOR UPDATE
      `;
      if (
        input.resolution.kind === 'absent'
        && receipt.orchestration_phase === 'retryable_failure'
        && compensation?.status === 'succeeded'
      ) {
        return { phase: 'retryable_failure', outcome: 'absent' };
      }
      if (receipt.orchestration_phase !== 'reconciling') {
        throw new Error(
          `Runtime reconciliation cannot resolve from ${receipt.orchestration_phase}`,
        );
      }
      if (!compensation) {
        throw new Error('Runtime reconciliation has no durable compensation record');
      }
      if (input.resolution.kind === 'adopt-session') {
        await this.attachRuntimeSessionInTransaction(
          tx,
          receipt,
          input.resolution.runtimeSession,
          Object.keys(input.resolution.evidence).length > 0
            ? input.resolution.evidence
            : { outcome: 'adopted' },
        );
        return {
          phase: 'attached',
          outcome: 'adopted',
          resource: {
            kind: 'session',
            sessionId: receipt.session_id,
          },
        };
      }
      if (input.resolution.kind === 'adopt-run') {
        const attachedRun = await this.attachRuntimeRunInTransaction(
          tx,
          receipt,
          input.resolution.runtimeRun,
          Object.keys(input.resolution.evidence).length > 0
            ? input.resolution.evidence
            : { outcome: 'adopted' },
        );
        return {
          phase: 'attached',
          outcome: 'adopted',
          resource: {
            kind: 'run',
            runId: attachedRun.runId,
            status: attachedRun.status,
          },
        };
      }
      if (input.resolution.kind === 'absent') {
        if (receipt.external_resource_ref !== null) {
          throw new Error('A known external resource cannot be resolved as absent');
        }
        const evidence = Object.keys(input.resolution.evidence).length > 0
          ? input.resolution.evidence
          : { outcome: 'absent' };
        await tx`
          UPDATE runtime_compensations
          SET status = 'succeeded', attempts = attempts + 1, last_error = NULL,
            resolution_evidence = ${tx.json(evidence as postgres.JSONValue)},
            resolved_at = now(), updated_at = now()
          WHERE id = ${compensation.id}
        `;
        if (receipt.run_id !== null) {
          const [run] = await tx<{ id: string }[]>`
            UPDATE runs
            SET status = 'failed', error_code = NULL, error_message = NULL,
              completed_at = now()
            WHERE id = ${receipt.run_id} AND status = 'reconciling'
            RETURNING id
          `;
          if (!run) {
            throw new Error('Absent Runtime reconciliation cannot reset its Run');
          }
        }
        await tx`
          UPDATE command_receipts
          SET orchestration_phase = 'retryable_failure', last_error = NULL,
            completed_at = NULL
          WHERE id = ${receipt.id}
        `;
        return { phase: 'retryable_failure', outcome: 'absent' };
      }
      await tx`
        UPDATE runtime_compensations
        SET status = 'pending', attempts = attempts + 1,
          last_error = ${input.resolution.error},
          resolution_evidence = ${tx.json(
            input.resolution.evidence as postgres.JSONValue,
          )},
          resolved_at = NULL, updated_at = now()
        WHERE id = ${compensation.id}
          AND (
            resolution_evidence IS DISTINCT FROM ${tx.json(
              input.resolution.evidence as postgres.JSONValue,
            )}
            OR last_error IS DISTINCT FROM ${input.resolution.error}
          )
      `;
      await tx`
        UPDATE command_receipts
        SET last_error = ${input.resolution.error}
        WHERE id = ${receipt.id}
      `;
      return { phase: 'reconciling', outcome: 'unresolved' };
    });
  }

  async getSessionRuntimeContext(input: {
    actor: ActorContext;
    sessionId: string;
    write?: boolean;
  }): Promise<SessionRuntimeContext> {
    return this.sql.begin(async (tx) => {
      await this.authorizeSession(tx, input.actor, input.sessionId, {write:input.write===true});
      const [row] = await tx<{
        workflow_id: string;
        status: string;
        agent_binding_id: string;
        agent_id: string;
        runtime_kind: string;
        isolation_key: string;
        endpoint_ref: string | null;
        secret_ref: string | null;
        external_session_ref: string | null;
        runtime_metadata: Record<string, unknown> | null;
      }[]>`
        SELECT session.workflow_id, session.status::text AS status,
          binding.id AS agent_binding_id, binding.agent_id,
          binding.runtime_kind::text AS runtime_kind, binding.isolation_key,
          binding.endpoint_ref, binding.secret_ref,
          runtime_ref.external_session_ref,
          runtime_ref.metadata AS runtime_metadata
        FROM sessions session
        JOIN agent_bindings binding ON binding.id = session.agent_binding_id
        LEFT JOIN session_runtime_refs runtime_ref
          ON runtime_ref.session_id = session.id
         AND runtime_ref.is_primary = true
         AND runtime_ref.status = 'active'
        WHERE session.id = ${input.sessionId}
      `;
      if (!row) throw new AuthorizationError();
      const contextRows = await loadAuthorizedContextRows(tx, {
        accountId: input.actor.accountId,
        agentId: row.agent_id,
        workflowId: row.workflow_id,
        sessionId: input.sessionId,
      });
      const historyDigest = row.runtime_metadata?.historyDigest;
      return {
        sessionId: input.sessionId,
        workflowId: row.workflow_id,
        status: row.status,
        binding: {
          agentBindingId: row.agent_binding_id,
          agentId: row.agent_id,
          runtimeKind: row.runtime_kind,
          isolationKey: row.isolation_key,
          endpointRef: row.endpoint_ref,
          secretRef: row.secret_ref,
        },
        externalSessionRef: row.external_session_ref,
        expectedHistoryDigest: typeof historyDigest === 'string' ? historyDigest : null,
        config: await this.loadConfig(tx, input.sessionId),
        context: contextRows.map((context) => ({
          id: context.id,
          scope: context.scope,
          visibility: context.visibility,
          sourceKind: context.source_kind,
          sourceRef: context.source_ref,
          snapshot: context.snapshot,
          provenance: context.provenance,
        })),
      };
    });
  }

  async hydrateWorkflow(input: {
    actor: ActorContext;
    workflowId: string;
  }): Promise<HydratedWorkflow> {
    const snapshot: HydratedWorkflow = await this.sql.begin(async (tx) => {
      await tx`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`;
      await this.authorizeWorkflowMembership(tx, input.actor, input.workflowId);
      await this.hooks.afterHydrateSnapshotEstablished?.();
      const [workflow] = await tx<{
        id: string;
        workspace_id: string;
        title: string;
        status: string;
        current_trunk_revision_id: string | null;
      }[]>`
        SELECT id, workspace_id, title, status::text AS status, current_trunk_revision_id
        FROM workflows WHERE id = ${input.workflowId}
      `;
      if (!workflow) throw new AuthorizationError();
      const [trunk] = workflow.current_trunk_revision_id
        ? await tx<{
            id: string;
            revision_number: number;
            content: unknown;
            content_hash: string;
          }[]>`
            SELECT id, revision_number, content, content_hash
            FROM trunk_revisions WHERE id = ${workflow.current_trunk_revision_id}
          `
        : [];
      const anchors = await tx<{
        id: string;
        source_kind: string;
        context_trunk_revision_id: string;
        source_trunk_revision_id: string | null;
        source_message_id: string | null;
        selector: unknown;
        quote: string | null;
      }[]>`
        SELECT id, source_kind, context_trunk_revision_id, source_trunk_revision_id,
          source_message_id, selector, quote
        FROM branch_anchors
        WHERE workflow_id = ${input.workflowId}
        ORDER BY created_at, id
      `;
      const edges = await tx<{
        id: string;
        source_session_node_id: string | null;
        target_session_node_id: string;
        kind: string;
        anchor_id: string | null;
        metadata: Record<string, unknown>;
      }[]>`
        SELECT id, source_session_node_id, target_session_node_id,
          kind::text AS kind, anchor_id, metadata
        FROM session_edges
        WHERE workflow_id = ${input.workflowId}
        ORDER BY created_at, id
      `;
      const sessionRows = await tx<{
        session_id: string;
        workflow_id: string;
        agent_binding_id: string;
        parent_session_id: string | null;
        fork_anchor_id: string | null;
        status: string;
        transcript_version: number;
        node_id: string;
        node_title: string;
        node_kind: string;
        growth_state: string;
      }[]>`
        SELECT session.id AS session_id, session.workflow_id, session.agent_binding_id,
          session.parent_session_id, session.fork_anchor_id,
          session.status::text AS status, session.transcript_version,
          node.id AS node_id, node.title AS node_title, node.node_kind,
          node.growth_state::text AS growth_state
        FROM sessions session
        LEFT JOIN process_source_permissions permission ON permission.session_id=session.id AND permission.workflow_id=session.workflow_id
        JOIN session_nodes node ON node.session_id = session.id
        JOIN agent_bindings binding
          ON binding.id = session.agent_binding_id
         AND binding.status IN ('ready', 'degraded')
        JOIN agents agent ON agent.id = binding.agent_id AND agent.status = 'active'
        WHERE session.workflow_id = ${input.workflowId}
          AND coalesce(permission.read_allowed,true)
          AND (
            agent.owner_account_id = ${input.actor.accountId}
            OR EXISTS (
              SELECT 1 FROM agent_access_grants access_grant
              WHERE access_grant.agent_id = agent.id
                AND access_grant.account_id = ${input.actor.accountId}
                AND access_grant.revoked_at IS NULL
            )
          )
        ORDER BY session.created_at, session.id
      `;
      const blocks: HydratedWorkflow['blocks'] = [];
      for (const session of sessionRows) {
        const config = await this.loadConfig(tx, session.session_id);
        const messageRows = await this.loadTranscriptProjection(tx, session.session_id);
        const [activeRun] = await tx<{
          id: string;
          status: string;
          last_sequence: number;
        }[]>`
          SELECT run.id, run.status::text AS status,
            COALESCE(MAX(event.sequence), 0)::integer AS last_sequence
          FROM runs run
          LEFT JOIN run_events event ON event.run_id = run.id
          WHERE run.session_id = ${session.session_id}
            AND run.status IN ('queued', 'running', 'waiting_approval', 'reconciling')
          GROUP BY run.id, run.status
          ORDER BY run.created_at DESC, run.id
          LIMIT 1
        `;
        blocks.push({
          session: {
            id: session.session_id,
            workflowId: session.workflow_id,
            agentBindingId: session.agent_binding_id,
            parentSessionId: session.parent_session_id,
            forkAnchorId: session.fork_anchor_id,
            status: session.status,
            transcriptVersion: session.transcript_version,
          },
          node: {
            id: session.node_id,
            title: session.node_title,
            nodeKind: session.node_kind,
            growthState: session.growth_state,
          },
          currentConfig: config,
          messages: messageRows,
          activeRun: activeRun
            ? {
                id: activeRun.id,
                status: activeRun.status,
                lastSequence: activeRun.last_sequence,
              }
            : null,
        });
      }
      const visibleNodeIds = new Set(sessionRows.map((session) => session.node_id));
      const visibleEdges = edges.filter(
        (edge) => visibleNodeIds.has(edge.target_session_node_id)
          && (
            edge.source_session_node_id === null
            || visibleNodeIds.has(edge.source_session_node_id)
          ),
      );
      const visibleAnchorIds = new Set(
        [
          ...sessionRows.map((session) => session.fork_anchor_id),
          ...visibleEdges.map((edge) => edge.anchor_id),
        ].filter((id): id is string => id !== null),
      );
      const visibleSessions=new Set(sessionRows.map(session=>session.session_id));
      const messageAnchorIds=anchors.flatMap(anchor=>anchor.source_message_id?[anchor.source_message_id]:[]);
      const anchorSources=messageAnchorIds.length?await tx<{id:string;session_id:string}[]>`SELECT id,session_id FROM messages WHERE workflow_id=${input.workflowId} AND id=ANY(${messageAnchorIds}::uuid[])`:[];
      const readableAnchorIds=new Set(anchors.filter(anchor=>visibleAnchorIds.has(anchor.id)&&(!anchor.source_message_id||anchorSources.some(source=>source.id===anchor.source_message_id&&visibleSessions.has(source.session_id)))).map(anchor=>anchor.id));
      for(const block of blocks){if(block.session.parentSessionId&&!visibleSessions.has(block.session.parentSessionId))block.session.parentSessionId=null;if(block.session.forkAnchorId&&!readableAnchorIds.has(block.session.forkAnchorId))block.session.forkAnchorId=null;}
      return {
        workflow: {
          id: workflow.id,
          workspaceId: workflow.workspace_id,
          title: workflow.title,
          status: workflow.status,
          currentTrunkRevisionId: workflow.current_trunk_revision_id,
        },
        trunk: trunk
          ? {
              id: trunk.id,
              revisionNumber: trunk.revision_number,
              content: trunk.content,
              contentHash: trunk.content_hash,
            }
          : null,
        anchors: anchors.filter((anchor) => readableAnchorIds.has(anchor.id)).map((anchor) => ({
          id: anchor.id,
          sourceKind: anchor.source_kind,
          contextTrunkRevisionId: anchor.context_trunk_revision_id,
          sourceTrunkRevisionId: anchor.source_trunk_revision_id,
          sourceMessageId: anchor.source_message_id,
          selector: anchor.selector,
          quote: anchor.quote,
        })),
        edges: visibleEdges.map((edge) => ({
          id: edge.id,
          sourceSessionNodeId: edge.source_session_node_id,
          targetSessionNodeId: edge.target_session_node_id,
          kind: edge.kind,
          anchorId: edge.anchor_id,
          metadata: edge.metadata,
        })),
        blocks,
      };
    });
    // Keep the graph's repeatable data snapshot, but authorize its disclosure
    // against committed policy after that snapshot has finished.
    return this.sql.begin(async (tx) => {
      await this.authorizeWorkflowMembership(tx, input.actor, input.workflowId);
      const messageSources = await tx<{id:string;session_id:string}[]>`
        SELECT id,session_id FROM messages WHERE workflow_id=${input.workflowId}
      `;
      await this.hooks.beforeFinalHydratePolicyQuery?.();
      const current = await tx<{session_id:string|null;authority_allowed:boolean}[]>`
        WITH authority AS (
          SELECT EXISTS(SELECT 1 FROM accounts account
            JOIN workspace_members member ON member.account_id=account.id
            JOIN workflows workflow ON workflow.workspace_id=member.workspace_id
            WHERE workflow.id=${input.workflowId} AND account.id=${input.actor.accountId}
              AND account.auth_subject=${input.actor.authSubject}
              AND member.role IN ('owner','editor','runner','viewer')) AS allowed
        )
        SELECT authority.allowed AS authority_allowed, visible_sessions.session_id
        FROM authority LEFT JOIN LATERAL (
        SELECT session.id AS session_id FROM sessions session
        JOIN agent_bindings binding ON binding.id=session.agent_binding_id AND binding.status IN ('ready','degraded')
        JOIN agents agent ON agent.id=binding.agent_id AND agent.status='active'
        LEFT JOIN process_source_permissions permission ON permission.session_id=session.id AND permission.workflow_id=session.workflow_id
        WHERE session.workflow_id=${input.workflowId} AND coalesce(permission.read_allowed,true)
          AND (agent.owner_account_id=${input.actor.accountId} OR EXISTS(
            SELECT 1 FROM agent_access_grants access_grant WHERE access_grant.agent_id=agent.id
              AND access_grant.account_id=${input.actor.accountId} AND access_grant.revoked_at IS NULL))
        ) visible_sessions ON authority.allowed
      `;
      if(!current[0]?.authority_allowed)throw new AuthorizationError();
      const visible = new Set(current.flatMap(row=>row.session_id?[row.session_id]:[]));
      const readableMessages = new Set(messageSources.filter(row=>visible.has(row.session_id)).map(row=>row.id));
      const blocks=snapshot.blocks.filter(block=>visible.has(block.session.id));
      const nodes=new Set(blocks.map(block=>block.node.id));
      const anchors=snapshot.anchors.filter(anchor=>!anchor.sourceMessageId||readableMessages.has(anchor.sourceMessageId));
      // Rich trunk anchors carry captured source content: repeat the native proof check
      // against committed policy, under the same Workflow epoch lock used by revocation.
      if(anchors.some(anchor=>['table-cell','image-region'].includes((anchor.selector as {kind?:string})?.kind??''))){
        await tx`SELECT id FROM workflows WHERE id=${input.workflowId} FOR SHARE`;
        for(const anchor of anchors){const kind=(anchor.selector as {kind?:string})?.kind;
          if(kind==='table-cell'||kind==='image-region')await this.richAnchorSnapshot(tx,input.actor,input.workflowId,RichDocumentSelectorSchema.parse(anchor.selector),anchor.contextTrunkRevisionId);
        }
      }
      const anchorIds=new Set(anchors.map(anchor=>anchor.id));
      for(const block of blocks){
        block.messages=block.messages.filter(message=>readableMessages.has(message.id));
        if(block.session.parentSessionId&&!visible.has(block.session.parentSessionId))block.session.parentSessionId=null;
        if(block.session.forkAnchorId&&!anchorIds.has(block.session.forkAnchorId))block.session.forkAnchorId=null;
      }
      const edges=snapshot.edges.filter(edge=>nodes.has(edge.targetSessionNodeId)&&(!edge.sourceSessionNodeId||nodes.has(edge.sourceSessionNodeId))&&(!edge.anchorId||anchorIds.has(edge.anchorId)));
      const referenced=new Set([...blocks.map(block=>block.session.forkAnchorId),...edges.map(edge=>edge.anchorId)]);
      return {...snapshot,blocks,edges,anchors:anchors.filter(anchor=>referenced.has(anchor.id))};
    });
  }

  async resolveActorContext(input: { authSubject: string }): Promise<ActorContext | null> {
    const [account] = await this.sql<{ id: string; auth_subject: string }[]>`
      SELECT id, auth_subject FROM accounts WHERE auth_subject = ${input.authSubject}
    `;
    return account ? { accountId: account.id, authSubject: account.auth_subject } : null;
  }

  async resolveFamilyAccount(
    input: FamilyAccountProjectionInput,
  ): Promise<ActorContext> {
    if (
      !/^person:[a-z0-9][a-z0-9._:-]{1,126}$/.test(input.familyPersonRef)
      || !/^family:[a-z0-9][a-z0-9._:-]{1,126}$/.test(input.familyRef)
      || !validFamilyDisplayName(input.personDisplayName)
      || !validFamilyDisplayName(input.familyDisplayName)
      || !['owner', 'adult', 'child', 'elder'].includes(input.familyRole)
      || !Number.isSafeInteger(input.contextVersion)
      || input.contextVersion < 1
      || input.familyStatus !== 'active'
    ) {
      throw new AuthorizationError();
    }
    const authSubject = `family-person:${input.familyPersonRef}`;
    return this.sql.begin(async (tx) => {
      await tx`
        SELECT pg_catalog.pg_advisory_xact_lock(
          pg_catalog.hashtextextended(${input.familyPersonRef}, 0)
        )
      `;
      const [existing] = await tx<{
        id: string;
        auth_subject: string;
        display_name: string;
        family_person_ref: string | null;
        family_ref: string | null;
        family_display_name: string | null;
        family_role: string | null;
        family_context_version: string | null;
        family_status: string | null;
      }[]>`
        SELECT id, auth_subject, display_name, family_person_ref, family_ref,
          family_display_name, family_role, family_context_version::text,
          family_status
        FROM accounts
        WHERE family_person_ref = ${input.familyPersonRef}
           OR auth_subject = ${authSubject}
        ORDER BY CASE WHEN family_person_ref = ${input.familyPersonRef} THEN 0 ELSE 1 END
        LIMIT 1
        FOR UPDATE
      `;
      if (!existing) {
        const accountId = randomUUID();
        await tx`
          INSERT INTO accounts (
            id, auth_subject, display_name, family_person_ref, family_ref,
            family_display_name, family_role, family_context_version, family_status
          ) VALUES (
            ${accountId}, ${authSubject}, ${input.personDisplayName},
            ${input.familyPersonRef}, ${input.familyRef}, ${input.familyDisplayName},
            ${input.familyRole}, ${input.contextVersion}, 'active'
          )
        `;
        return { accountId, authSubject };
      }
      const existingVersion = Number(existing.family_context_version);
      if (
        existing.family_person_ref !== input.familyPersonRef
        || existing.auth_subject !== authSubject
        || existing.family_ref !== input.familyRef
        || existing.family_context_version === null
        || !Number.isSafeInteger(existingVersion)
        || existingVersion < 1
        || existing.family_status !== 'active'
      ) {
        throw new AuthorizationError();
      }
      if (input.contextVersion < existingVersion) {
        throw new AuthorizationError();
      }
      const exact =
        existing.display_name === input.personDisplayName
        && existing.family_display_name === input.familyDisplayName
        && existing.family_role === input.familyRole;
      if (input.contextVersion === existingVersion) {
        if (!exact) throw new AuthorizationError();
        return { accountId: existing.id, authSubject: existing.auth_subject };
      }
      await tx`
        UPDATE accounts
        SET display_name = ${input.personDisplayName},
          family_display_name = ${input.familyDisplayName},
          family_role = ${input.familyRole},
          family_context_version = ${input.contextVersion},
          family_status = 'active', updated_at = now()
        WHERE id = ${existing.id}
      `;
      return { accountId: existing.id, authSubject: existing.auth_subject };
    });
  }

  private validateFamilyAgentProjection(
    input: FamilyAgentProjectionInput,
  ): string[] {
    const selected = input.agents.find(
      (agent) => agent.agentRef === input.selectedAgentRef,
    );
    const refs = input.agents.map((agent) => agent.agentRef);
    if (
      !selected
      || selected.status !== 'available'
      || !agentRefPattern.test(input.selectedAgentRef)
      || !serviceRefPattern.test(input.scope.serviceRef)
      || !familyRefPattern.test(input.scope.familyRef)
      || !personRefPattern.test(input.scope.personRef)
      || !Number.isSafeInteger(input.scope.assignmentVersion)
      || input.scope.assignmentVersion < 1
      || !Number.isSafeInteger(input.scope.contextVersion)
      || input.scope.contextVersion < 1
      || refs.length === 0
      || new Set(refs).size !== refs.length
      || input.agents.some((agent) =>
        !agentRefPattern.test(agent.agentRef)
        || !validFamilyDisplayName(agent.displayName)
        || !exactIsoTimestamp(agent.observedAt)
        || !Array.isArray(agent.capabilities)
        || agent.capabilities.some((capability) =>
          typeof capability !== 'string' || capability.length < 1 || capability.length > 128))
    ) {
      throw new AuthorizationError();
    }

    return refs;
  }

  private async projectFamilyAgentSelectionInTransaction(
    tx: postgres.TransactionSql,
    input: FamilyAgentProjectionInput,
  ): Promise<ProjectedFamilyAgentSelection & {
    selectedProjection: { agentId: string; bindingId: string };
  }> {
    const refs = this.validateFamilyAgentProjection(input);
    await tx`
        SELECT pg_catalog.pg_advisory_xact_lock(
          pg_catalog.hashtextextended(${`family-space:${input.actor.accountId}`}, 0)
        )
      `;
      for (const agentRef of [...refs].sort()) {
        await tx`
          SELECT pg_catalog.pg_advisory_xact_lock(
            pg_catalog.hashtextextended(${`family-agent:${agentRef}`}, 0)
          )
        `;
      }
      const [account] = await tx<{
        family_person_ref: string | null;
        family_ref: string | null;
        family_context_version: string | null;
        family_status: string | null;
      }[]>`
        SELECT family_person_ref, family_ref, family_context_version::text,
          family_status
        FROM accounts
        WHERE id = ${input.actor.accountId}
          AND auth_subject = ${input.actor.authSubject}
        FOR UPDATE
      `;
      if (
        !account
        || account.family_person_ref !== input.scope.personRef
        || account.family_ref !== input.scope.familyRef
        || account.family_status !== 'active'
        || account.family_context_version === null
        || input.scope.contextVersion < Number(account.family_context_version)
      ) {
        throw new AuthorizationError();
      }
      const serviceScopes = await tx<{ family_service_ref: string }[]>`
        SELECT DISTINCT family_service_ref
        FROM agent_access_grants
        WHERE account_id = ${input.actor.accountId}
          AND source = 'family'
          AND revoked_at IS NULL
      `;
      if (serviceScopes.some(
        (scope) => scope.family_service_ref !== input.scope.serviceRef,
      )) {
        throw new AuthorizationError();
      }
      const [versions] = await tx<{
        assignment_version: string | null;
        context_version: string | null;
      }[]>`
        SELECT max(family_assignment_version)::text AS assignment_version,
          max(family_context_version)::text AS context_version
        FROM agent_access_grants
        WHERE account_id = ${input.actor.accountId}
          AND source = 'family'
          AND family_service_ref = ${input.scope.serviceRef}
      `;
      if (
        (versions?.assignment_version !== null
          && input.scope.assignmentVersion < Number(versions?.assignment_version))
        || (versions?.context_version !== null
          && input.scope.contextVersion < Number(versions?.context_version))
      ) {
        throw new AuthorizationError();
      }

      const projected = new Map<string, { agentId: string; bindingId: string }>();
      for (const descriptor of input.agents) {
        let [binding] = await tx<{
          id: string;
          agent_id: string;
        }[]>`
          SELECT id, agent_id FROM agent_bindings
          WHERE runtime_kind = 'family-federation'
            AND external_agent_ref = ${descriptor.agentRef}
          ORDER BY CASE WHEN status <> 'disabled' THEN 0 ELSE 1 END, created_at, id
          LIMIT 1
          FOR UPDATE
        `;
        let agentId: string;
        if (!binding) {
          agentId = randomUUID();
          binding = { id: randomUUID(), agent_id: agentId };
          await tx`
            INSERT INTO agents(id, owner_account_id, authority, name, status)
            VALUES(
              ${agentId}, NULL, 'family', ${descriptor.displayName},
              ${descriptor.status === 'disabled' ? 'disabled' : 'active'}
            )
          `;
          await tx`
            INSERT INTO agent_bindings(
              id, agent_id, runtime_kind, external_agent_ref, isolation_key,
              runtime_version, capabilities, status, is_primary
            ) VALUES(
              ${binding.id}, ${agentId}, 'family-federation', ${descriptor.agentRef},
              ${`family-agent:${descriptor.agentRef}`}, 'family-federation-v1',
              ${tx.json(descriptor.capabilities as unknown as postgres.JSONValue)},
              ${descriptor.status === 'available'
                ? 'ready'
                : descriptor.status === 'unavailable' ? 'degraded' : 'disabled'},
              true
            )
          `;
        } else {
          agentId = binding.agent_id;
          await tx`
            UPDATE agents SET name = ${descriptor.displayName},
              status = ${descriptor.status === 'disabled' ? 'disabled' : 'active'},
              updated_at = now()
            WHERE id = ${agentId} AND authority = 'family'
          `;
          await tx`
            UPDATE agent_bindings SET
              capabilities = ${tx.json(
                descriptor.capabilities as unknown as postgres.JSONValue,
              )},
              runtime_version = 'family-federation-v1',
              status = ${descriptor.status === 'available'
                ? 'ready'
                : descriptor.status === 'unavailable' ? 'degraded' : 'disabled'},
              is_primary = true, updated_at = now()
            WHERE id = ${binding.id}
          `;
        }
        projected.set(descriptor.agentRef, { agentId, bindingId: binding.id });
        const [activeGrant] = await tx<{ id: string }[]>`
          SELECT id FROM agent_access_grants
          WHERE agent_id = ${agentId} AND account_id = ${input.actor.accountId}
            AND revoked_at IS NULL
          FOR UPDATE
        `;
        if (activeGrant) {
          await tx`
            UPDATE agent_access_grants SET role = 'use', source = 'family',
              granted_by_account_id = NULL,
              family_service_ref = ${input.scope.serviceRef},
              family_assignment_version = ${input.scope.assignmentVersion},
              family_context_version = ${input.scope.contextVersion},
              validated_at = now()
            WHERE id = ${activeGrant.id}
          `;
        } else {
          await tx`
            INSERT INTO agent_access_grants(
              id, agent_id, account_id, role, granted_by_account_id, source,
              family_service_ref, family_assignment_version,
              family_context_version, validated_at
            ) VALUES(
              ${randomUUID()}, ${agentId}, ${input.actor.accountId}, 'use', NULL,
              'family', ${input.scope.serviceRef}, ${input.scope.assignmentVersion},
              ${input.scope.contextVersion}, now()
            )
          `;
        }
      }
      const existingGrants = await tx<{ id: string; external_agent_ref: string }[]>`
        SELECT access_grant.id, binding.external_agent_ref
        FROM agent_access_grants access_grant
        JOIN agent_bindings binding ON binding.agent_id = access_grant.agent_id
        WHERE access_grant.account_id = ${input.actor.accountId}
          AND access_grant.source = 'family'
          AND access_grant.family_service_ref = ${input.scope.serviceRef}
          AND access_grant.revoked_at IS NULL
      `;
      for (const grant of existingGrants) {
        if (!projected.has(grant.external_agent_ref)) {
          await tx`
            UPDATE agent_access_grants SET revoked_at = now()
            WHERE id = ${grant.id} AND revoked_at IS NULL
          `;
        }
      }
      const selectedProjection = projected.get(input.selectedAgentRef);
      if (!selectedProjection) throw new AuthorizationError();

      let [space] = await tx<{
        workspace_id: string;
        workflow_id: string;
      }[]>`
        SELECT workspace_id, workflow_id FROM family_canvas_spaces
        WHERE account_id = ${input.actor.accountId}
        FOR UPDATE
      `;
      if (!space) {
        const workspaceId = randomUUID();
        const workflowId = randomUUID();
        const revisionId = randomUUID();
        await tx`
          INSERT INTO workspaces(id, owner_account_id, name)
          VALUES(${workspaceId}, ${input.actor.accountId}, 'Family Canvas')
        `;
        await tx`
          INSERT INTO workspace_members(workspace_id, account_id, role)
          VALUES(${workspaceId}, ${input.actor.accountId}, 'owner')
        `;
        await tx`
          INSERT INTO workflows(id, workspace_id, title, status, created_by_account_id)
          VALUES(
            ${workflowId}, ${workspaceId}, 'Family Canvas', 'active',
            ${input.actor.accountId}
          )
        `;
        const trunk = { type: 'document', blocks: [] };
        await tx`
          INSERT INTO trunk_revisions(
            id, workflow_id, revision_number, content, content_hash,
            created_by_account_id
          ) VALUES(
            ${revisionId}, ${workflowId}, 1, ${tx.json(trunk)},
            ${toCanonicalPayload(trunk).hash}, ${input.actor.accountId}
          )
        `;
        await tx`
          UPDATE workflows SET current_trunk_revision_id = ${revisionId}
          WHERE id = ${workflowId}
        `;
        await tx`
          INSERT INTO family_canvas_spaces(account_id, workspace_id, workflow_id)
          VALUES(${input.actor.accountId}, ${workspaceId}, ${workflowId})
        `;
        space = { workspace_id: workspaceId, workflow_id: workflowId };
      }

    return {
      workspaceId: space.workspace_id,
      workflowId: space.workflow_id,
      agentBindingId: selectedProjection.bindingId,
      selectedProjection,
    };
  }

  private async createFamilySessionInTransaction(
    tx: postgres.TransactionSql,
    input: {
      actor: ActorContext;
      workflowId: string;
      agentBindingId: string;
      familyRef: string;
      personRef: string;
      agentRef: string;
      title: string;
    },
  ): Promise<{ sessionId: string; nodeId: string }> {
    const [model] = await tx<{ id: string }[]>`
      INSERT INTO model_catalog_entries(
        id, runtime_kind, provider_key, model_key, display_name,
        capabilities, availability, discovery_source, observed_at
      ) VALUES(
        ${randomUUID()}, 'family-federation', 'family', 'family-managed',
        'Family managed', '{}'::jsonb, 'available', 'family-projection', now()
      ) ON CONFLICT(runtime_kind, provider_key, model_key) DO UPDATE SET
        availability = 'available', observed_at = EXCLUDED.observed_at
      RETURNING id
    `;
    if (!model) throw new Error('Family model projection failed');
    const sessionId = randomUUID();
    const nodeId = randomUUID();
    const configId = randomUUID();
    await tx`
      INSERT INTO sessions(
        id, workflow_id, agent_binding_id, status, created_by_account_id
      ) VALUES(
        ${sessionId}, ${input.workflowId}, ${input.agentBindingId},
        'active', ${input.actor.accountId}
      )
    `;
    await this.hooks.afterFamilyWorkflowRootWrite?.('session');
    await tx`
      INSERT INTO session_nodes(
        id, workflow_id, session_id, title, node_kind, growth_state
      ) VALUES(
        ${nodeId}, ${input.workflowId}, ${sessionId}, ${input.title},
        'mainline', 'active'
      )
    `;
    await this.hooks.afterFamilyWorkflowRootWrite?.('node');
    await tx`
      INSERT INTO session_config_revisions(
        id, session_id, version, model_entry_id, tool_policy, context_policy,
        created_by_account_id
      ) VALUES(
        ${configId}, ${sessionId}, 1, ${model.id},
        '{"allowedToolKeys":[],"deniedToolKeys":[],"approvalRequiredToolKeys":[]}'::jsonb,
        '{}'::jsonb, ${input.actor.accountId}
      )
    `;
    await tx`
      INSERT INTO family_runtime_sessions(
        session_id, account_id, agent_binding_id, family_ref,
        family_person_ref, family_agent_ref, local_session_ref, state
      ) VALUES(
        ${sessionId}, ${input.actor.accountId}, ${input.agentBindingId},
        ${input.familyRef}, ${input.personRef}, ${input.agentRef},
        ${`local-session:${sessionId}`}, 'unbound'
      )
    `;
    await this.hooks.afterFamilyWorkflowRootWrite?.('family-session');
    return { sessionId, nodeId };
  }

  async projectFamilyAgentSelection(
    input: FamilyAgentProjectionInput,
  ): Promise<ProjectedFamilyAgentSelection> {
    return this.sql.begin(async (tx) => {
      const projected = await this.projectFamilyAgentSelectionInTransaction(tx, input);
      return {
        workspaceId: projected.workspaceId,
        workflowId: projected.workflowId,
        agentBindingId: projected.agentBindingId,
      };
    });
  }

  async prepareFamilyRootSession(
    input: FamilyAgentSelectionProjectionInput,
  ): Promise<PreparedFamilyRootSession> {
    const payload = toCanonicalPayload({
      commandId: input.commandId,
      selectedAgentRef: input.selectedAgentRef,
      title: input.title,
      scope: input.scope,
    });

    return this.sql.begin(async (tx) => {
      const [existingSpace] = await tx<{ workflow_id: string }[]>`
        SELECT space.workflow_id
        FROM family_canvas_spaces space
        JOIN accounts account ON account.id = space.account_id
        WHERE space.account_id = ${input.actor.accountId}
          AND account.auth_subject = ${input.actor.authSubject}
        FOR UPDATE OF space
      `;
      if (existingSpace) {
        const [existingReceipt] = await tx<CommandReceiptRow[]>`
          SELECT id, payload_hash, payload_canonical, orchestration_phase,
            result_type, result_id, result_payload
          FROM command_receipts
          WHERE workflow_id = ${existingSpace.workflow_id}
            AND command_key = ${input.commandId}
          FOR UPDATE
        `;
        if (existingReceipt) {
          if (!exactCommandPayloadMatches(existingReceipt, payload)) {
            throw new CommandPayloadConflictError(input.commandId);
          }
          if (existingReceipt.result_payload) {
            return existingReceipt.result_payload as unknown as PreparedFamilyRootSession;
          }
        }
      }
      const projected = await this.projectFamilyAgentSelectionInTransaction(tx, input);
      const space = {
        workspace_id: projected.workspaceId,
        workflow_id: projected.workflowId,
      };
      const selectedProjection = projected.selectedProjection;
      const proposedReceiptId = randomUUID();
      await tx`
        INSERT INTO command_receipts(
          id, workflow_id, account_id, command_key, command_type,
          payload_hash, payload_canonical
        ) VALUES(
          ${proposedReceiptId}, ${space.workflow_id}, ${input.actor.accountId},
          ${input.commandId}, 'prepare-family-root-session', ${payload.hash}, ${payload.text}
        ) ON CONFLICT (workflow_id, command_key) DO NOTHING
      `;
      const [receipt] = await tx<CommandReceiptRow[]>`
        SELECT id, payload_hash, payload_canonical, orchestration_phase,
          result_type, result_id, result_payload
        FROM command_receipts
        WHERE workflow_id = ${space.workflow_id} AND command_key = ${input.commandId}
        FOR UPDATE
      `;
      if (!receipt) throw new Error('Family root Session receipt disappeared');
      if (!exactCommandPayloadMatches(receipt, payload)) {
        throw new CommandPayloadConflictError(input.commandId);
      }
      if (receipt.result_payload) {
        return receipt.result_payload as unknown as PreparedFamilyRootSession;
      }
      const { sessionId, nodeId } = await this.createFamilySessionInTransaction(
        tx,
        {
          actor: input.actor,
          workflowId: space.workflow_id,
          agentBindingId: selectedProjection.bindingId,
          familyRef: input.scope.familyRef,
          personRef: input.scope.personRef,
          agentRef: input.selectedAgentRef,
          title: input.title,
        },
      );
      const result: PreparedFamilyRootSession = {
        workspaceId: space.workspace_id,
        workflowId: space.workflow_id,
        sessionId,
        nodeId,
        agentBindingId: selectedProjection.bindingId,
        status: 'active',
      };
      await tx`
        UPDATE command_receipts SET result_type = 'session', result_id = ${sessionId},
          result_payload = ${tx.json(result as unknown as postgres.JSONValue)},
          completed_at = now()
        WHERE id = ${receipt.id}
      `;
      return result;
    });
  }

  async findLifecycleCommand(input:RuntimeLifecycle.LifecycleCommand):Promise<RuntimeLifecycle.PreparedLifecycle|null>{
    const operationId=await this.sql.begin(async tx=>{
      await this.lifecycleWorkflowLock(tx,input.workflowId);await this.authorizeWorkflowMembership(tx,input.actor,input.workflowId);
      const [row]=await tx`SELECT id,payload_hash,payload_canonical FROM runtime_lifecycle_operations WHERE workflow_id=${input.workflowId} AND account_id=${input.actor.accountId} AND command_key=${input.commandId}`;
      if(!row)return null;const payload=toCanonicalPayload({workflowId:input.workflowId,operation:input.operation,sessionId:input.sessionId??null});
      if(row.payload_hash!==payload.hash||row.payload_canonical!==payload.text)throw new CommandPayloadConflictError(input.commandId);return row.id as string;
    });return operationId?this.getLifecycle({actor:input.actor,workflowId:input.workflowId,operationId}):null;
  }
  private async familySessionCompletedTurn(tx:postgres.TransactionSql,input:{actor:ActorContext;sessionId:string}):Promise<RuntimeLifecycle.FamilyNativeTurnEvidence>{
    const [row]=await tx`SELECT invocation.invocation_ref,invocation.prompt_sha256,prompt.content AS prompt,reply.content AS reply FROM family_runtime_invocations invocation JOIN runs run ON run.id=invocation.run_id AND run.status='succeeded' JOIN messages prompt ON prompt.id=invocation.prompt_message_id AND prompt.role='user' AND prompt.status='completed' JOIN messages reply ON reply.run_id=run.id AND reply.role='assistant' AND reply.status='completed' AND reply.source_runtime_event_key='family:'||invocation.invocation_ref||':message' JOIN family_runtime_sessions family_session ON family_session.session_id=invocation.session_id AND family_session.account_id=${input.actor.accountId} AND family_session.agent_binding_id=run.agent_binding_id AND family_session.state='bound' WHERE invocation.session_id=${input.sessionId} AND invocation.state='succeeded' AND (invocation.result_external_session_ref=family_session.external_session_ref OR public.family_runtime_checkpoint_lineage(invocation.session_id,run.agent_binding_id,invocation.result_external_session_ref,family_session.external_session_ref)) ORDER BY invocation.completed_at DESC,run.created_at DESC,run.id DESC LIMIT 1`;
    if(!row||typeof row.prompt!=='string'||typeof row.reply!=='string'||familyPromptSha256(row.prompt)!==row.prompt_sha256)throw new RunStateConflictError('history_diverged');
    return {lastInvocationRef:row.invocation_ref as string,lastTurnPromptSha256:createHash('sha256').update(row.prompt,'utf8').digest('hex'),lastTurnResponseSha256:createHash('sha256').update(row.reply,'utf8').digest('hex')};
  }
  async getFamilySessionCompletedTurn(input:{actor:ActorContext;sessionId:string}):Promise<RuntimeLifecycle.FamilyNativeTurnEvidence>{
    return this.sql.begin(async tx=>{const authorization=await this.authorizeSession(tx,input.actor,input.sessionId,{lock:true,write:true});if(authorization.runtime_kind!=='family-federation')throw new AuthorizationError();return this.familySessionCompletedTurn(tx,input);});
  }
  async recordFamilyLifecycleEvidence(input:{actor:ActorContext;workflowId:string;operationId:string;sessionId:string;evidence:RuntimeLifecycle.FamilySessionControlEvidence}):Promise<void>{
    await this.getLifecycle(input);
    await this.sql.begin(async tx=>{
      await this.lifecycleWorkflowLock(tx,input.workflowId);const authorization=await this.authorizeSession(tx,input.actor,input.sessionId,{lock:true,write:true});if(authorization.runtime_kind!=='family-federation')throw new AuthorizationError();
      const [step]=await tx`SELECT step.frozen,step.control_evidence,step.phase FROM runtime_lifecycle_steps step JOIN runtime_lifecycle_operations operation ON operation.id=step.operation_id WHERE step.operation_id=${input.operationId} AND step.session_id=${input.sessionId} AND operation.account_id=${input.actor.accountId} AND operation.phase IN ('pending','reconciling') FOR UPDATE OF step`;
      if(!step||step.phase!=='exporting')throw new RunStateConflictError('lifecycle_conflict');const current=await this.lifecycleFrontier(tx,input.actor,input.sessionId);const frozen=step.frozen as {externalSessionRef:string;historyDigest:string;configHash:string;transcriptVersion:number;runtimeRefId:string};const evidence=input.evidence;
      if(current.externalSessionRef!==frozen.externalSessionRef||current.runtimeRefId!==frozen.runtimeRefId||current.historyDigest!==frozen.historyDigest||current.configHash!==frozen.configHash||current.transcriptVersion!==frozen.transcriptVersion||evidence.externalSessionRef!==frozen.externalSessionRef||evidence.protocolVersion!==1||evidence.supported!==true)throw new RunStateConflictError('history_diverged');
      if(evidence.format==='hermes-state-v1'){
        const audit=await this.familySessionCompletedTurn(tx,input);if(evidence.lastInvocationRef!==audit.lastInvocationRef||evidence.lastTurnPromptSha256!==audit.lastTurnPromptSha256||evidence.lastTurnResponseSha256!==audit.lastTurnResponseSha256)throw new RunStateConflictError('history_diverged');
      }else if(evidence.format==='direct-text-v1'){
        const history=current.transcript.map(row=>({role:row.role,content:row.content}));if(evidence.messageCount!==history.length||evidence.historySha256!==createHash('sha256').update(JSON.stringify(history)).digest('hex'))throw new RunStateConflictError('history_diverged');
      }else throw new RunStateConflictError('checkpoint_format_unsupported');
      if(step.control_evidence){if(toCanonicalPayload(step.control_evidence).hash!==toCanonicalPayload(evidence).hash)throw new RunStateConflictError('history_diverged');return;}
      await tx`UPDATE runtime_lifecycle_steps SET control_evidence=${tx.json(evidence as unknown as postgres.JSONValue)},updated_at=now() WHERE operation_id=${input.operationId} AND session_id=${input.sessionId} AND control_evidence IS NULL`;
      await this.lifecycleFinalAuthority(tx,input.actor,input.workflowId,[input.sessionId]);
    });
  }
  async getFamilySessionCheckpoint(input:{actor:ActorContext;sessionId:string}):Promise<RuntimeLifecycle.CheckpointEnvelope|null>{
    return this.sql.begin(async tx=>{
      const authorization=await this.authorizeSession(tx,input.actor,input.sessionId,{lock:true,write:true});if(authorization.runtime_kind!=='family-federation')throw new AuthorizationError();
      const current=await this.lifecycleFrontier(tx,input.actor,input.sessionId);
      const [row]=await tx`SELECT c.envelope,c.envelope_hash,c.source_runtime_ref_id,c.source_external_ref,c.config_revision_id FROM runtime_checkpoints c WHERE c.session_id=${input.sessionId} AND c.source_runtime_ref_id=${current.runtimeRefId} AND c.source_external_ref=${current.externalSessionRef} ORDER BY c.created_at DESC,c.id DESC LIMIT 1`;
      if(!row)return null;const e=row.envelope as RuntimeLifecycle.CheckpointEnvelope;
      if(toCanonicalPayload(e).hash!==row.envelope_hash||e.runtimeKind!=='family-federation'||e.historyDigest!==current.historyDigest||e.configHash!==current.configHash||e.transcriptVersion!==current.transcriptVersion||e.sourceRuntimeRefId!==current.runtimeRefId||e.sessionId!==input.sessionId||e.agentBindingId!==current.context.binding.agentBindingId||e.forkReceiptHash!==current.forkReceiptHash)throw new RunStateConflictError('history_diverged');
      return e;
    });
  }
  async getFamilySessionControlScope(input:{actor:ActorContext;sessionId:string}):Promise<RuntimeLifecycle.FamilySessionControlScope>{
    return this.sql.begin(async tx=>{
      const authorization=await this.authorizeSession(tx,input.actor,input.sessionId,{lock:true,write:true});
      if(authorization.runtime_kind!=='family-federation')throw new RunStateConflictError('runtime_capability_unsupported');
      const [scope]=await tx<FamilyPrepareScopeRow[]>`SELECT family_session.family_ref,family_session.family_person_ref,family_session.family_agent_ref,family_session.local_session_ref,family_session.external_session_ref,access_grant.family_service_ref FROM family_runtime_sessions family_session JOIN agent_bindings binding ON binding.id=family_session.agent_binding_id AND binding.external_agent_ref=family_session.family_agent_ref JOIN agent_access_grants access_grant ON access_grant.agent_id=binding.agent_id AND access_grant.account_id=family_session.account_id AND access_grant.source='family' AND access_grant.revoked_at IS NULL WHERE family_session.session_id=${input.sessionId} AND family_session.account_id=${input.actor.accountId} AND family_session.agent_binding_id=${authorization.agent_binding_id} AND family_session.state='bound' FOR SHARE OF family_session,access_grant`;
      if(!scope||!scope.external_session_ref)throw new AuthorizationError();
      return {serviceRef:scope.family_service_ref,product:'canvas',familyRef:scope.family_ref,personRef:scope.family_person_ref,agentRef:scope.family_agent_ref,localSessionRef:scope.local_session_ref,externalSessionRef:scope.external_session_ref};
    });
  }
  private async lifecycleWorkflowLock(tx:postgres.TransactionSql,workflowId:string):Promise<void>{
    const [row]=await tx`SELECT id FROM workflows WHERE id=${workflowId} FOR UPDATE`;if(!row)throw new AuthorizationError();
  }
  private async lifecycleMutationGuard(tx:postgres.TransactionSql,workflowId:string,sessionId?:string):Promise<void>{
    const [workflow]=await tx`SELECT status FROM workflows WHERE id=${workflowId}`;
    const [pending]=await tx`SELECT 1 FROM runtime_lifecycle_operations o WHERE workflow_id=${workflowId} AND phase IN ('pending','restoring','reconciling') AND (scope='project' OR ${sessionId??null}::uuid IS NULL OR target_session_id=${sessionId??null}::uuid) LIMIT 1`;
    if(!workflow||workflow.status!=='active'||pending)throw new RunStateConflictError('lifecycle_conflict');
    if(sessionId){const [session]=await tx`SELECT status FROM sessions WHERE id=${sessionId}`;if(session?.status==='dormant')throw new RunStateConflictError('lifecycle_conflict');}
  }
  private async lifecycleContext(tx:postgres.TransactionSql,actor:ActorContext,sessionId:string):Promise<SessionRuntimeContext>{
    const authorization=await this.authorizeSession(tx,actor,sessionId,{lock:true,write:true});
    const [session]=await tx`SELECT status FROM sessions WHERE id=${sessionId}`;
    const [ref]=await tx`SELECT external_session_ref,metadata FROM session_runtime_refs WHERE session_id=${sessionId} ORDER BY (status='active') DESC,created_at DESC,id DESC LIMIT 1`;
    const contexts=await loadAuthorizedContextRows(tx,{accountId:actor.accountId,agentId:authorization.agent_id,workflowId:authorization.workflow_id,sessionId});
    return {sessionId,workflowId:authorization.workflow_id,status:session!.status as string,binding:{agentBindingId:authorization.agent_binding_id,agentId:authorization.agent_id,runtimeKind:authorization.runtime_kind,isolationKey:authorization.isolation_key,endpointRef:authorization.endpoint_ref,secretRef:authorization.secret_ref},externalSessionRef:ref?.external_session_ref as string|null,expectedHistoryDigest:typeof ref?.metadata?.historyDigest==='string'?ref.metadata.historyDigest:null,config:await this.loadConfig(tx,sessionId),context:contexts.map(row=>({id:row.id,scope:row.scope,visibility:row.visibility,sourceKind:row.source_kind,sourceRef:row.source_ref,snapshot:row.snapshot,provenance:row.provenance}))};
  }
  private async lifecycleFrontier(tx:postgres.TransactionSql,actor:ActorContext,sessionId:string){
    const context=await this.lifecycleContext(tx,actor,sessionId);
    const [session]=await tx`SELECT transcript_version,parent_session_id FROM sessions WHERE id=${sessionId}`;
    const [runtime]=await tx`SELECT id,external_session_ref,metadata FROM session_runtime_refs WHERE session_id=${sessionId} ORDER BY (status='active') DESC,created_at DESC,id DESC LIMIT 1 FOR SHARE`;
    if(!runtime||!['fake','family-federation'].includes(context.binding.runtimeKind))throw new RunStateConflictError('runtime_capability_unsupported');
    const configHash=toCanonicalPayload({config:context.config,context:context.context}).hash;
    let forkReceiptHash:string|null=null;
    if(session!.parent_session_id){
      const rows=await tx<CommandReceiptRow[]>`SELECT id,payload_hash,payload_canonical,orchestration_phase,result_type,result_id,result_payload FROM command_receipts WHERE result_id=${sessionId} AND command_type='prepare-fork' AND result_type='session'`;
      if(rows.length!==1)throw new RunStateConflictError('history_diverged');
      const parsed=await this.replayPreparedSession(tx,rows[0]!,context.workflowId,'fork');
      if(!('transcriptPrefix' in parsed))throw new RunStateConflictError('history_diverged');
      if(toCanonicalPayload(JSON.parse(rows[0]!.payload_canonical)).hash!==rows[0]!.payload_hash)throw new RunStateConflictError('history_diverged');
      forkReceiptHash=toCanonicalPayload({payloadHash:rows[0]!.payload_hash,result:rows[0]!.result_payload}).hash;
    }
    const projected=await this.loadTranscriptProjection(tx,sessionId);
    const transcript=projected.filter(row=>row.status==='completed').map(row=>({canvasMessageId:row.id,role:row.role,content:row.content}));
    const historyDigest=toCanonicalPayload(transcript).hash;
    if(context.binding.runtimeKind==='fake'&&context.expectedHistoryDigest!==historyDigest)throw new RunStateConflictError('history_diverged');
    return {context,transcript,historyDigest,transcriptVersion:session!.transcript_version as number,configHash,forkReceiptHash,runtimeRefId:runtime.id as string,externalSessionRef:runtime.external_session_ref as string};
  }
  async previewLifecycle(input:RuntimeLifecycle.LifecycleCommand){return this.sql.begin(async tx=>{await this.lifecycleWorkflowLock(tx,input.workflowId);await this.authorizeWorkflowMembership(tx,input.actor,input.workflowId);const rows=await tx`SELECT s.id FROM sessions s WHERE workflow_id=${input.workflowId} AND (${input.sessionId??null}::uuid IS NULL OR id=${input.sessionId??null}::uuid) AND status IN ('active','dormant') AND EXISTS(SELECT 1 FROM session_config_revisions c WHERE c.session_id=s.id) ORDER BY id`;if(!rows.length)throw new RunStateConflictError('lifecycle_conflict');const result=[];for(const row of rows){const frontier=await this.lifecycleFrontier(tx,input.actor,row.id as string);result.push({sessionId:row.id as string,...frontier});}await this.lifecycleFinalAuthority(tx,input.actor,input.workflowId,rows.map(row=>row.id as string));return result;});}
  private async lifecycleFinalAuthority(tx:postgres.TransactionSql,actor:ActorContext,workflowId:string,sessionIds:string[],stage='read'):Promise<void>{
    await this.hooks.beforeLifecycleFinalAuthority?.(stage);
    const rows=await tx`SELECT s.id FROM sessions s JOIN workflows w ON w.id=s.workflow_id JOIN accounts a ON a.id=${actor.accountId} AND a.auth_subject=${actor.authSubject} JOIN workspace_members m ON m.workspace_id=w.workspace_id AND m.account_id=a.id JOIN agent_bindings b ON b.id=s.agent_binding_id JOIN agents agent ON agent.id=b.agent_id WHERE w.id=${workflowId} AND s.id=ANY(${sessionIds}::uuid[]) AND m.role IN ('owner','editor','runner') AND b.status IN ('ready','degraded') AND agent.status='active' AND (agent.owner_account_id=a.id OR EXISTS(SELECT 1 FROM agent_access_grants g WHERE g.agent_id=agent.id AND g.account_id=a.id AND g.revoked_at IS NULL)) FOR SHARE OF a,m,b,agent`;
    if(rows.length!==sessionIds.length)throw new AuthorizationError();
  }
  async prepareLifecycle(input:RuntimeLifecycle.LifecycleCommand):Promise<RuntimeLifecycle.PreparedLifecycle>{
    const operationId=await this.sql.begin(async tx=>{
      await this.lifecycleWorkflowLock(tx,input.workflowId);await this.authorizeWorkflowMembership(tx,input.actor,input.workflowId);
      const [member]=await tx`SELECT role FROM workspace_members m JOIN workflows w ON w.workspace_id=m.workspace_id WHERE w.id=${input.workflowId} AND m.account_id=${input.actor.accountId}`;if(!member||!['owner','editor','runner'].includes(member.role as string))throw new AuthorizationError();
      const payload=toCanonicalPayload({workflowId:input.workflowId,operation:input.operation,sessionId:input.sessionId??null});
      const [old]=await tx`SELECT * FROM runtime_lifecycle_operations WHERE workflow_id=${input.workflowId} AND account_id=${input.actor.accountId} AND command_key=${input.commandId} FOR UPDATE`;
      if(old){if(old.payload_hash!==payload.hash||old.payload_canonical!==payload.text)throw new CommandPayloadConflictError(input.commandId);return old.id as string;}
      const [workflow]=await tx`SELECT status FROM workflows WHERE id=${input.workflowId}`;if(!workflow||!['active','dormant'].includes(workflow.status as string)|| (input.operation==='sleep'&&workflow.status!=='active'))throw new RunStateConflictError('lifecycle_conflict');
      const candidates=await tx`SELECT s.id,s.status,EXISTS(SELECT 1 FROM session_config_revisions c WHERE c.session_id=s.id) AS configured FROM sessions s WHERE s.workflow_id=${input.workflowId} AND (${input.sessionId??null}::uuid IS NULL OR s.id=${input.sessionId??null}::uuid) ORDER BY s.id`;
      if(!candidates.length)throw new AuthorizationError();
      const selected=candidates.filter(row=>row.configured&&['active','dormant'].includes(row.status as string));
      if(!selected.length||candidates.some(row=>row.configured&&!['active','dormant','closed','archived'].includes(row.status as string)))throw new RunStateConflictError('lifecycle_conflict');
      const [pending]=await tx`SELECT 1 FROM runtime_lifecycle_operations WHERE workflow_id=${input.workflowId} AND phase IN ('pending','restoring','reconciling') AND (scope='project' OR ${input.sessionId??null}::uuid IS NULL OR target_session_id=${input.sessionId??null}::uuid) LIMIT 1`;if(pending)throw new RunStateConflictError('lifecycle_conflict');
      const prepared=[];
      for(const row of selected){
        await this.authorizeSession(tx,input.actor,row.id as string,{lock:true,write:true});
        const [active]=await tx`SELECT 1 FROM runs WHERE session_id=${row.id} AND status IN ('queued','running','waiting_approval','reconciling') LIMIT 1`;
        const [cancel]=await tx`SELECT 1 FROM run_cancel_commands WHERE session_id=${row.id} AND phase IN ('requested','dispatched','unknown') LIMIT 1`;
        const [command]=await tx`SELECT 1 FROM command_receipts c WHERE c.result_id=${row.id} AND c.orchestration_phase IN ('canvas_prepared','runtime_dispatched','runtime_known','reconciling','retryable_failure') AND NOT (c.orchestration_phase='canvas_prepared' AND c.completed_at IS NOT NULL AND c.result_type='session' AND c.result_payload->>'status'='active' AND c.command_type IN ('prepare-family-root-session','create-root-session','prepare-anchored-session') AND EXISTS(SELECT 1 FROM family_runtime_sessions fs JOIN agent_bindings b ON b.id=fs.agent_binding_id AND b.runtime_kind='family-federation' WHERE fs.session_id=${row.id} AND fs.state='bound' AND fs.external_session_ref IS NOT NULL)) LIMIT 1`;
        if(active||cancel||command)throw new RunStateConflictError('lifecycle_conflict');
        if(input.operation==='sleep'&&row.status==='dormant')continue;
        if(input.operation==='wake'&&row.status!=='dormant')throw new RunStateConflictError('lifecycle_conflict');
        const frontier=await this.lifecycleFrontier(tx,input.actor,row.id as string);
        let checkpointId:string|null=null;
        if(input.operation==='wake'){const [checkpoint]=await tx`SELECT id FROM runtime_checkpoints WHERE session_id=${row.id} ORDER BY created_at DESC,id DESC LIMIT 1`;if(!checkpoint)throw new RunStateConflictError('history_diverged');checkpointId=checkpoint.id as string;}
        const expected=input.preflight?.find(item=>item.sessionId===row.id);if(input.preflight&&(!expected||expected.configHash!==frontier.configHash||expected.runtimeRefId!==frontier.runtimeRefId||expected.historyDigest!==frontier.historyDigest||expected.transcriptVersion!==frontier.transcriptVersion))throw new RunStateConflictError('lifecycle_conflict');
        prepared.push({sessionId:row.id as string,frontier,checkpointId});
      }
      if(!prepared.length)throw new RunStateConflictError('lifecycle_conflict');
      const id=randomUUID();await tx`INSERT INTO runtime_lifecycle_operations(id,workflow_id,account_id,command_key,operation,scope,target_session_id,payload_canonical,payload_hash,phase) VALUES(${id},${input.workflowId},${input.actor.accountId},${input.commandId},${input.operation},${input.sessionId?'session':'project'},${input.sessionId??null},${payload.text},${payload.hash},${input.operation==='sleep'?'pending':'restoring'})`;
      for(const step of prepared){const f=step.frontier;const frozen={runtimeRefId:f.runtimeRefId,externalSessionRef:f.externalSessionRef,historyDigest:f.historyDigest,transcriptVersion:f.transcriptVersion,configHash:f.configHash,forkReceiptHash:f.forkReceiptHash};await tx`INSERT INTO runtime_lifecycle_steps(operation_id,workflow_id,session_id,phase,frozen,checkpoint_id,release_command_id,restore_command_id) VALUES(${id},${input.workflowId},${step.sessionId},${input.operation==='sleep'?'prepared':'sealed'},${tx.json(frozen)},${step.checkpointId},${randomUUID()},${randomUUID()})`;}
      return id;
    });return this.getLifecycle({actor:input.actor,workflowId:input.workflowId,operationId});
  }
  async getLifecycle(input:{actor:ActorContext;workflowId:string;operationId:string}):Promise<RuntimeLifecycle.PreparedLifecycle>{
    return this.sql.begin(async tx=>{
      await this.lifecycleWorkflowLock(tx,input.workflowId);await this.authorizeWorkflowMembership(tx,input.actor,input.workflowId);
      const [operation]=await tx`SELECT * FROM runtime_lifecycle_operations WHERE id=${input.operationId} AND workflow_id=${input.workflowId} AND account_id=${input.actor.accountId}`;if(!operation)throw new AuthorizationError();
      const rows=await tx`SELECT s.*,c.envelope,c.envelope_hash,c.config_revision_id AS checkpoint_config_revision_id,cfg.version AS checkpoint_config_version FROM runtime_lifecycle_steps s LEFT JOIN runtime_checkpoints c ON c.id=s.checkpoint_id LEFT JOIN session_config_revisions cfg ON cfg.id=c.config_revision_id WHERE operation_id=${input.operationId} ORDER BY session_id`;
      const steps:RuntimeLifecycle.LifecycleStep[]=[];
      for(const row of rows){const f=row.frozen as {runtimeRefId:string;externalSessionRef:string;historyDigest:string;transcriptVersion:number;configHash:string;forkReceiptHash:string|null};const current=await this.lifecycleFrontier(tx,input.actor,row.session_id as string);
        const complete=['active','dormant'].includes(operation.phase as string);
        if(!complete&&(current.transcriptVersion!==f.transcriptVersion||current.configHash!==f.configHash||current.forkReceiptHash!==f.forkReceiptHash||current.historyDigest!==f.historyDigest))throw new RunStateConflictError('history_diverged');
        if(row.envelope){const e=row.envelope as RuntimeLifecycle.CheckpointEnvelope;
          if(toCanonicalPayload(e).hash!==row.envelope_hash||e.version!==1||!['fake','family-federation'].includes(e.runtimeKind)||e.runtimeKind!==current.context.binding.runtimeKind||typeof e.runtimeVersion!=='string'||!e.runtimeVersion||typeof e.adapterVersion!=='string'||!e.adapterVersion||!Number.isInteger(e.configVersion)||e.configVersion<1||e.configVersion!==row.checkpoint_config_version||e.workflowId!==input.workflowId||e.sessionId!==row.session_id||e.sourceRuntimeRefId!==f.runtimeRefId||e.agentBindingId!==current.context.binding.agentBindingId||e.configRevisionId!==row.checkpoint_config_revision_id||e.configHash!==f.configHash||e.transcriptVersion!==f.transcriptVersion||e.historyDigest!==f.historyDigest||e.forkReceiptHash!==f.forkReceiptHash||e.payloadHash!==f.historyDigest)throw new RunStateConflictError('history_diverged');
        }
        steps.push({...f,sessionId:row.session_id as string,phase:row.phase as string,releaseCommandId:row.release_command_id as string,restoreCommandId:row.restore_command_id as string,checkpointId:row.checkpoint_id as string|null,envelope:row.envelope as RuntimeLifecycle.CheckpointEnvelope|null,context:current.context,transcript:current.transcript,controlEvidence:row.control_evidence as RuntimeLifecycle.FamilySessionControlEvidence|null,knownResult:row.known_result as RuntimeLifecycle.LifecycleStep['knownResult']});
      }
      await this.lifecycleFinalAuthority(tx,input.actor,input.workflowId,steps.map(step=>step.sessionId));
      const phase=operation.phase as RuntimeLifecycle.LifecycleState;
      return {status:{operationId:input.operationId,commandKey:operation.command_key as string,workflowId:input.workflowId,scope:operation.scope as 'project'|'session',operation:operation.operation as 'sleep'|'wake',phase,sessions:steps.map(step=>({sessionId:step.sessionId,state:phase}))},steps};
    });
  }
  async claimLifecycleStep(input:{actor:ActorContext;workflowId:string;operationId:string;sessionId:string;from:string;to:string}):Promise<boolean>{
    await this.getLifecycle(input);return this.sql.begin(async tx=>{await this.lifecycleWorkflowLock(tx,input.workflowId);await this.authorizeSession(tx,input.actor,input.sessionId,{lock:true,write:true});const changed=await tx`UPDATE runtime_lifecycle_steps s SET phase=${input.to},updated_at=now() FROM runtime_lifecycle_operations o WHERE s.operation_id=o.id AND o.id=${input.operationId} AND o.account_id=${input.actor.accountId} AND o.phase IN ('pending','restoring','reconciling') AND s.session_id=${input.sessionId} AND s.phase=${input.from} RETURNING s.session_id`;await this.lifecycleFinalAuthority(tx,input.actor,input.workflowId,[input.sessionId]);return changed.length===1;});
  }
  async sealCheckpoint(input:{actor:ActorContext;workflowId:string;operationId:string;sessionId:string;envelope:RuntimeLifecycle.CheckpointEnvelope}):Promise<void>{
    const prepared=await this.getLifecycle(input);const step=prepared.steps.find(s=>s.sessionId===input.sessionId);if(!step)throw new AuthorizationError();const e=input.envelope;
    if(e.version!==1||e.workflowId!==input.workflowId||e.sessionId!==step.sessionId||e.sourceRuntimeRefId!==step.runtimeRefId||e.agentBindingId!==step.context.binding.agentBindingId||e.configRevisionId!==step.context.config.id||e.configVersion!==step.context.config.version||e.configHash!==step.configHash||e.transcriptVersion!==step.transcriptVersion||e.historyDigest!==step.historyDigest||e.forkReceiptHash!==step.forkReceiptHash||toCanonicalPayload(e.snapshot.format==='hermes-state-v1'?e.snapshot.canvasTranscript:e.snapshot.payload).hash!==e.payloadHash||e.payloadHash!==e.historyDigest)throw new RunStateConflictError('history_diverged');
    if(e.snapshot.format==='hermes-state-v1'){
      const snapshot=e.snapshot;const approved=step.controlEvidence;
      if(!approved||approved.format!=='hermes-state-v1'||approved.historySha256!==snapshot.historySha256||approved.messageCount!==snapshot.messageCount||approved.externalSessionRef!==snapshot.externalSessionRef||approved.lastInvocationRef!==snapshot.lastInvocationRef||approved.lastTurnPromptSha256!==snapshot.lastTurnPromptSha256||approved.lastTurnResponseSha256!==snapshot.lastTurnResponseSha256)throw new RunStateConflictError('history_diverged');
    }
    if(step.envelope){if(toCanonicalPayload(step.envelope).hash!==toCanonicalPayload(e).hash)throw new RunStateConflictError('history_diverged');return;}
    await this.sql.begin(async tx=>{await this.lifecycleWorkflowLock(tx,input.workflowId);await this.authorizeSession(tx,input.actor,input.sessionId,{lock:true,write:true});const current=await this.lifecycleFrontier(tx,input.actor,input.sessionId);if(current.transcriptVersion!==step.transcriptVersion||current.configHash!==step.configHash||current.historyDigest!==step.historyDigest||current.forkReceiptHash!==step.forkReceiptHash||current.runtimeRefId!==step.runtimeRefId||current.externalSessionRef!==step.externalSessionRef)throw new RunStateConflictError('history_diverged');const id=randomUUID();await tx`INSERT INTO runtime_checkpoints(id,workflow_id,session_id,agent_binding_id,source_runtime_ref_id,source_external_ref,config_revision_id,created_by_account_id,envelope,envelope_hash) VALUES(${id},${input.workflowId},${input.sessionId},${e.agentBindingId},${step.runtimeRefId},${step.externalSessionRef},${e.configRevisionId},${input.actor.accountId},${tx.json(e as unknown as postgres.JSONValue)},${toCanonicalPayload(e).hash})`;const changed=await tx`UPDATE runtime_lifecycle_steps SET checkpoint_id=${id},phase='sealed',updated_at=now() WHERE operation_id=${input.operationId} AND session_id=${input.sessionId} AND phase='exporting' RETURNING session_id`;if(!changed.length)throw new RunStateConflictError('lifecycle_conflict');await this.lifecycleFinalAuthority(tx,input.actor,input.workflowId,[input.sessionId]);});
  }
  async recordLifecycleResult(input:{actor:ActorContext;workflowId:string;operationId:string;sessionId:string;phase:string;result?:{externalSessionRef:string;runtimeVersion:string;historyDigest:string}}):Promise<void>{
    await this.getLifecycle(input);await this.sql.begin(async tx=>{await this.lifecycleWorkflowLock(tx,input.workflowId);await this.authorizeSession(tx,input.actor,input.sessionId,{lock:true,write:true});const [row]=await tx`SELECT s.phase,s.frozen,o.account_id FROM runtime_lifecycle_steps s JOIN runtime_lifecycle_operations o ON o.id=s.operation_id WHERE s.operation_id=${input.operationId} AND s.session_id=${input.sessionId} FOR UPDATE OF s`;if(!row||row.account_id!==input.actor.accountId)throw new AuthorizationError();
      if(input.phase==='released'&&row.phase!=='releasing'||input.phase==='known'&&row.phase!=='restoring')throw new RunStateConflictError('lifecycle_conflict');
      if(input.result&&input.result.historyDigest!==(row.frozen as {historyDigest:string}).historyDigest)throw new RunStateConflictError('history_diverged');
      await tx`UPDATE runtime_lifecycle_steps SET phase=${input.phase},known_result=${input.result?tx.json(input.result):null},updated_at=now() WHERE operation_id=${input.operationId} AND session_id=${input.sessionId}`;
      if(input.phase==='reconciling')await tx`UPDATE runtime_lifecycle_operations SET phase='reconciling',updated_at=now() WHERE id=${input.operationId}`;
      else if(input.phase==='sealed')await tx`UPDATE runtime_lifecycle_operations SET phase=CASE WHEN operation='sleep' THEN 'pending' ELSE 'restoring' END,updated_at=now() WHERE id=${input.operationId}`;
      await this.lifecycleFinalAuthority(tx,input.actor,input.workflowId,[input.sessionId]);
    });
  }
  async finalizeLifecycle(input:{actor:ActorContext;workflowId:string;operationId:string}):Promise<RuntimeLifecycle.LifecycleStatus>{
    const prepared=await this.getLifecycle(input);if(['active','dormant'].includes(prepared.status.phase))return prepared.status;
    await this.sql.begin(async tx=>{await this.lifecycleWorkflowLock(tx,input.workflowId);const [op]=await tx`SELECT * FROM runtime_lifecycle_operations WHERE id=${input.operationId} AND account_id=${input.actor.accountId} FOR UPDATE`;if(!op)throw new AuthorizationError();
      const rows=await tx`SELECT * FROM runtime_lifecycle_steps WHERE operation_id=${input.operationId} ORDER BY session_id FOR UPDATE`;
      if(rows.some(row=>row.phase!==(op.operation==='sleep'?'released':'known')))throw new RunStateConflictError('lifecycle_conflict');
      for(const row of rows){const sid=row.session_id as string;await this.authorizeSession(tx,input.actor,sid,{lock:true,write:true});const frozen=row.frozen as {runtimeRefId:string;externalSessionRef:string;historyDigest:string;configHash:string;transcriptVersion:number;forkReceiptHash:string|null};const current=await this.lifecycleFrontier(tx,input.actor,sid);if(current.configHash!==frozen.configHash||current.transcriptVersion!==frozen.transcriptVersion||current.historyDigest!==frozen.historyDigest||current.forkReceiptHash!==frozen.forkReceiptHash||current.runtimeRefId!==frozen.runtimeRefId||current.externalSessionRef!==frozen.externalSessionRef)throw new RunStateConflictError('history_diverged');
        if(op.operation==='sleep'){await tx`UPDATE session_runtime_refs SET status='historical',is_primary=false,updated_at=now() WHERE id=${frozen.runtimeRefId}`;await tx`UPDATE sessions SET status='dormant',updated_at=now() WHERE id=${sid}`;await tx`UPDATE session_nodes SET growth_state='dormant',updated_at=now() WHERE session_id=${sid}`;}
        else{const result=row.known_result as {externalSessionRef:string;runtimeVersion:string;historyDigest:string};if(!result||result.historyDigest!==frozen.historyDigest||result.externalSessionRef===current.externalSessionRef)throw new RunStateConflictError('history_diverged');await tx`INSERT INTO session_runtime_refs(id,session_id,agent_binding_id,external_session_ref,runtime_version,status,is_primary,metadata) VALUES(${randomUUID()},${sid},${current.context.binding.agentBindingId},${result.externalSessionRef},${result.runtimeVersion},'active',true,${tx.json(current.context.binding.runtimeKind==='family-federation'?{historyAuthority:'external',localHistoryDigest:null}:{historyDigest:result.historyDigest,replayStatus:'complete',checkpointId:row.checkpoint_id,restoreCommandId:row.restore_command_id,previousRuntimeRefId:frozen.runtimeRefId})})`;if(current.context.binding.runtimeKind==='family-federation'){const changed=await tx`UPDATE family_runtime_sessions SET external_session_ref=${result.externalSessionRef},updated_at=now() WHERE session_id=${sid} AND account_id=${input.actor.accountId} AND agent_binding_id=${current.context.binding.agentBindingId} AND state='bound' AND external_session_ref=${frozen.externalSessionRef} RETURNING session_id`;if(changed.length!==1)throw new RunStateConflictError('history_diverged');}await tx`UPDATE sessions SET status='active',updated_at=now() WHERE id=${sid}`;await tx`UPDATE session_nodes SET growth_state='active',updated_at=now() WHERE session_id=${sid}`;await tx`UPDATE runtime_lifecycle_steps SET phase='attached',updated_at=now() WHERE operation_id=${input.operationId} AND session_id=${sid}`;}
      }
      if(op.operation==='sleep')await tx`UPDATE runtime_lifecycle_operations SET phase='pending',updated_at=now() WHERE id=${input.operationId}`;
      if(op.scope==='project')await tx`UPDATE workflows SET status=${op.operation==='sleep'?'dormant':'active'},updated_at=now() WHERE id=${input.workflowId}`;
      await tx`UPDATE runtime_lifecycle_operations SET phase=${op.operation==='sleep'?'dormant':'active'},updated_at=now() WHERE id=${input.operationId}`;
      await this.lifecycleFinalAuthority(tx,input.actor,input.workflowId,rows.map(row=>row.session_id as string),'finalize');
    });return (await this.getLifecycle(input)).status;
  }

  async resetTestData(): Promise<void> {
    assertResetAllowed(this.databaseUrl);
    await this.sql.unsafe(`
      TRUNCATE TABLE
        canvas_artifacts, domain_events, runtime_compensations, run_events, command_receipts,
        bootstrap_receipts, context_refs, tool_approval_decisions, tool_grants,
        runs, messages, session_config_revisions, session_edges, session_nodes,
        session_runtime_refs, sessions, branch_anchors, trunk_revisions, workflows,
        workspace_members, workspaces, model_catalog_entries, agent_bindings,
        agent_access_grants, agents, accounts
      RESTART IDENTITY CASCADE
    `);
  }

  async close(): Promise<void> {
    await this.sql.end();
  }
}

export function createPostgresControlPlaneRepository(
  databaseUrl: string,
  hooks: PostgresControlPlaneRepositoryHooks = {},
): PostgresControlPlaneRepository {
  return new PostgresControlPlaneRepository(databaseUrl, hooks);
}
