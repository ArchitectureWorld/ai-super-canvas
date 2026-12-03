import {familyTextHistory,validateFamilyTextSnapshot,validateFamilyNativeSnapshot,validateFamilySnapshot,familyCanvasTranscript,verifyFamilyNativeAudit} from './family-session-controls';
import type * as LifecycleTypes from '@ai-super-canvas/db';
import type * as CoreTypes from '@ai-super-canvas/core';
import type * as RuntimeTypes from '@ai-super-canvas/ai';
import {AuthorizationError} from '@ai-super-canvas/db';
import type {ActorContext} from '@ai-super-canvas/core';
import {runtimeRestoreInputHash,validateCheckpointSnapshot,digestRuntimeTranscript,type RuntimeTranscriptMessage} from '@ai-super-canvas/ai';
import type {CancelRunCommand} from '@ai-super-canvas/db';
import {
  RuntimeAdapterError,
  parseFamilyOutboundInvocation,
  type FamilyFederationTransport,
  type FamilyRequestAuthority,
  type FamilySessionDescription,
  type FamilyTransportInvocationStatus,
  type RuntimeAdapter,
  type RuntimeBindingContext,
  type RuntimeContextItem,
  type RuntimeToolPolicy,
} from '@ai-super-canvas/ai';
import type {
  ControlPlaneRepository,
  CreatedSession,
  OrchestrationPhase,
  PreparedRun,
  PrepareAnchoredSessionInput,
  PrepareForkInput,
  PreparedFork,
  ResolveRuntimeReconciliationInput,
  RuntimeReconciliationResult,
  SessionRuntimeContext,
  StoredSessionSnapshot,
} from '@ai-super-canvas/db';

import type {
  BootstrapLocalAlphaInput,
  CreatedSessionDto,
  CreateRootSessionInput,
  GetRunEventsInput,
  GetSessionTranscriptInput,
  LocalAlphaBootstrapDto,
  RunEventsPageDto,
  RetryFamilyRunInput,
  SessionTranscriptDto,
  StartedRunDto,
  StartSessionRunInput,
} from './dto';
import {
  commandPersistenceUnconfirmed,
  commandRequiresReconciliation,
  familyRetryNotAvailable,
  familyResultUncertain,
  runtimeOperationFailed,
  runtimeSessionUnavailable,
} from './errors';
import type { RunEventPumpPort } from './run-event-pump';

function runtimeFailureCategory(
  reason: unknown,
  fallback: string,
): string {
  if (reason instanceof RuntimeAdapterError) {
    return `runtime_adapter:${reason.code}:${reason.operationEffect}`;
  }
  return fallback;
}

function toSessionBinding(
  binding: SessionRuntimeContext['binding'],
): RuntimeBindingContext {
  return {
    canvasAgentBindingId: binding.agentBindingId,
    isolationKey: binding.isolationKey,
    ...(binding.endpointRef === null
      ? {}
      : { endpointRef: binding.endpointRef }),
    ...(binding.secretRef === null
      ? {}
      : { secretRef: binding.secretRef }),
  };
}

function stringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new Error(`stored_runtime_policy_invalid:${field}`);
  }
  return [...value];
}

function toRuntimeToolPolicy(
  value: Record<string, unknown>,
): RuntimeToolPolicy {
  return {
    allowedToolKeys: stringArray(value.allowedToolKeys, 'allowedToolKeys'),
    deniedToolKeys: stringArray(value.deniedToolKeys, 'deniedToolKeys'),
    approvalRequiredToolKeys: stringArray(
      value.approvalRequiredToolKeys,
      'approvalRequiredToolKeys',
    ),
  };
}

function toRuntimeContext(
  rows: Array<Record<string, unknown>>,
): RuntimeContextItem[] {
  return rows.map((row) => {
    if (
      typeof row.id !== 'string'
      || !['account', 'agent', 'workflow', 'session', 'run'].includes(String(row.scope))
      || !['private', 'workspace'].includes(String(row.visibility))
    ) {
      throw new Error('stored_runtime_context_invalid');
    }
    return {
      canvasContextRefId: row.id,
      scope: row.scope as RuntimeContextItem['scope'],
      visibility: row.visibility as RuntimeContextItem['visibility'],
      content: row.snapshot,
      provenance: {
        ...((row.provenance ?? {}) as Record<string, unknown>),
        sourceKind: row.sourceKind,
        sourceRef: row.sourceRef,
      },
    };
  });
}

const privateRuntimePayloadKeys = new Set([
  'eventId',
  'externalEventRef',
  'externalMessageRef',
  'externalRunRef',
  'externalSessionRef',
  'runtimeEventKey',
  'secretRef',
]);

function sanitizePrivateRuntimeFields(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizePrivateRuntimeFields(item));
  }
  if (value === null || typeof value !== 'object') return value;

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !privateRuntimePayloadKeys.has(key))
      .map(([key, nested]) => [
        key,
        sanitizePrivateRuntimeFields(nested),
      ]),
  );
}

function pickRuntimePayloadFields(
  value: Record<string, unknown>,
  fields: readonly string[],
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const field of fields) {
    if (Object.hasOwn(value, field)) result[field] = value[field];
  }
  return result;
}

function sanitizeRuntimeEventPayload(
  value: unknown,
  eventType: string,
): unknown {
  const sanitized = sanitizePrivateRuntimeFields(value);
  if (
    sanitized === null
    || typeof sanitized !== 'object'
    || Array.isArray(sanitized)
  ) {
    return sanitized;
  }
  const record = sanitized as Record<string, unknown>;
  if ('code' in record && !['runtime_unavailable','binding_not_found','session_not_found','session_ownership_mismatch','session_busy','run_not_found','model_not_available','tool_not_allowed','approval_expired','context_rejected','transcript_conflict','history_diverged','replay_incomplete','rate_limited','cancelled','protocol_error','internal_error'].includes(String(record.code))) record.code='runtime_failed';
  const baseFields = [
    'type',
    'canvasSessionId',
    'canvasRunId',
    'externalSequence',
    'occurredAt',
    'code',
  ] as const;
  if (eventType === 'run.failed') {
    return pickRuntimePayloadFields(record, [...baseFields, 'retryable']);
  }
  if (eventType === 'runtime.warning') {
    return pickRuntimePayloadFields(record, baseFields);
  }
  const fields:Record<string,readonly string[]>={
    'model.output.delta':['text'], 'message.completed':['canvasMessageId','role'],
    'run.accepted':[], 'run.started':[], 'run.completed':[], 'run.cancelled':['reason'],
    'approval.required':['risk','choices'],
  };
  return pickRuntimePayloadFields(record,[...baseFields,...(fields[eventType]??[])]);
}

function terminalStatus(
  status: string,
): RunEventsPageDto['terminal'] {
  if (
    status === 'succeeded'
    || status === 'failed'
    || status === 'cancelled'
  ) {
    return { status };
  }
  return null;
}

function pageIncludesTerminalEvent(
  events: Array<{ eventType: string }>,
  terminal: NonNullable<RunEventsPageDto['terminal']>,
): boolean {
  const eventType = terminal.status === 'succeeded'
    ? 'run.completed'
    : terminal.status === 'failed'
      ? 'run.failed'
      : 'run.cancelled';
  return events.some((event) => event.eventType === eventType);
}

function toTranscriptDto(
  snapshot: StoredSessionSnapshot,
  runtimeAvailability: SessionTranscriptDto['runtimeAvailability'],
): SessionTranscriptDto {
  const reconciliationState = snapshot.familyRunState?.kind === 'recovery_available'
    ? {kind: 'family-recovery-available' as const,message: 'Recover persisted Family output without invoking the model'}
    : snapshot.familyRunState?.kind === 'retry_available'
    ? {
        kind: 'family-retry-available' as const,
        message: 'The same Family request may be retried after confirmation',
      }
    : snapshot.familyRunState?.kind === 'result_uncertain'
    ? {
        kind: 'family-result-uncertain' as const,
        message: 'Family result remains uncertain',
      }
    : snapshot.activeRun?.status === 'reconciling'
    ? {
        kind: 'run-reconciling' as const,
        message: 'Run requires reconciliation',
      }
    : runtimeAvailability === 'unavailable'
      ? {
          kind: 'runtime-unavailable' as const,
          message: 'Runtime Session is unavailable; create a new test Session',
        }
      : null;
  return {
    sessionId: snapshot.sessionId,
    status: snapshot.status,
    messages: snapshot.messages.map((message) => ({
      messageId: message.id,
      runId: message.runId,
      ordinal: message.ordinal,
      role: message.role,
      content: message.content,
      status: message.status,
    })),
    gaps: snapshot.gaps,
    activeRun: snapshot.activeRun,
    reconciliationState,
    runtimeAvailability,
  };
}

function attachedSession(
  sessionId: string,
  nodeId: string,
): CreatedSessionDto {
  return { sessionId, nodeId, status: 'active' };
}

class RuntimeNotAppliedFailure extends Error {
  constructor(readonly adapterError: RuntimeAdapterError) {
    super('runtime_not_applied');
    this.name = 'RuntimeNotAppliedFailure';
  }
}

async function confirmPersistence(
  operation: () => Promise<void>,
): Promise<boolean> {
  try {
    await operation();
    return true;
  } catch {
    return false;
  }
}

function assertNever(
  _phase: never,
  commandReceiptId: string,
): never {
  throw commandRequiresReconciliation(commandReceiptId);
}

function nonDispatchable(
  commandReceiptId: string,
  phase: OrchestrationPhase,
  sessionId: string,
  nodeId: string,
): CreatedSessionDto {
  switch (phase) {
    case 'attached':
      return attachedSession(sessionId, nodeId);
    case 'terminal_failure':
      throw runtimeOperationFailed(commandReceiptId, false);
    case 'canvas_prepared':
    case 'runtime_dispatched':
    case 'runtime_known':
    case 'reconciling':
    case 'retryable_failure':
      throw commandRequiresReconciliation(commandReceiptId);
    default:
      return assertNever(phase, commandReceiptId);
  }
}

export class SessionService {
  private readonly activeSessionDispatches = new Map<
    string,
    Promise<CreatedSessionDto>
  >();

  private readonly activeRunDispatches = new Map<
    string,
    Promise<StartedRunDto>
  >();

  private readonly activeFamilyRetries = new Map<
    string,
    Promise<StartedRunDto>
  >();

  constructor(
    private readonly repository: ControlPlaneRepository,
    private readonly runtime: RuntimeAdapter,
    private readonly eventPump: RunEventPumpPort,
    private readonly familyTransport?: FamilyFederationTransport,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async familySessionAuthority(actor:ActorContext,sessionId:string,family:FamilyRequestAuthority){
    const scope=await this.repository.getFamilySessionControlScope({actor,sessionId});
    if(family.product!==scope.product||family.familyRef!==scope.familyRef||family.personRef!==scope.personRef)throw new AuthorizationError();
    return {scope,context:{product:'canvas' as const,actorContextRef:family.actorContextRef,familyRef:scope.familyRef,familyPersonRef:scope.personRef,agentRef:scope.agentRef,localSessionRef:scope.localSessionRef}};
  }
  private async assertFamilyDescription(actor:ActorContext,step:{sessionId:string;externalSessionRef?:string;context:SessionRuntimeContext;transcript:LifecycleTypes.LifecycleStep['transcript']},description:FamilySessionDescription){
    if(description.protocolVersion!==1||description.supported!==true||description.externalSessionRef!==(step.externalSessionRef??step.context.externalSessionRef))throw new Error('history_diverged');
    if(description.format==='direct-text-v1'){
      if(step.context.context.length)throw new Error('checkpoint_context_unsupported');
      const history=familyTextHistory(step.transcript);if(description.historySha256!==history.historySha256||description.messageCount!==history.messageCount)throw new Error('history_diverged');
    }else if(description.format==='hermes-state-v1'){
      const canvasTranscript=familyCanvasTranscript(step.transcript);
      const {supported:_supported,protocolVersion:_protocolVersion,...evidence}=description;
      validateFamilyNativeSnapshot({...evidence,version:'1',canvasTranscript,checkpointRef:'checkpoint:preflight'},step.transcript,description.externalSessionRef);
      verifyFamilyNativeAudit(description,await this.repository.getFamilySessionCompletedTurn({actor,sessionId:step.sessionId}));
    }else throw new Error('checkpoint_format_unsupported');
  }
  async familyLifecycleCapability(input:{actor:ActorContext;workflowId:string;sessionId?:string;family:FamilyRequestAuthority}){
    try{
      if(!this.familyTransport?.describeSession||!this.familyTransport.checkpointSession||!this.familyTransport.restoreSession)return {supported:false,format:null,reason:'checkpoint-unverified'};
      const preview=await this.repository.previewLifecycle({...input,commandId:'capability',operation:'sleep'});const formats=new Set<'direct-text-v1'|'hermes-state-v1'>();
      for(const step of preview){
        const {context,scope}=await this.familySessionAuthority(input.actor,step.sessionId,input.family);
        if(step.context.status==='dormant'){
          const envelope=await this.repository.getFamilySessionCheckpoint({actor:input.actor,sessionId:step.sessionId});
          if(!envelope||envelope.runtimeKind!=='family-federation')return {supported:false,format:null,reason:'checkpoint-unverified'};
          const snapshot=validateFamilySnapshot(envelope.snapshot,step.transcript,scope.externalSessionRef);if(snapshot.format==='hermes-state-v1')verifyFamilyNativeAudit(snapshot,await this.repository.getFamilySessionCompletedTurn({actor:input.actor,sessionId:step.sessionId}));formats.add(snapshot.format);continue;
        }
        const result=await this.familyTransport.describeSession({context,externalSessionRef:scope.externalSessionRef});await this.assertFamilyDescription(input.actor,{...step,externalSessionRef:scope.externalSessionRef},result);formats.add(result.format);
      }
      return {supported:true,format:formats.size===1?[...formats][0]!:'mixed' as const,reason:null};
    }catch(reason){if(reason instanceof AuthorizationError)throw reason;const code=typeof reason==='object'&&reason!==null&&'code' in reason?reason.code:null;return {supported:false,format:null,reason:code==='CHECKPOINT_EXTERNAL_STATE_UNSUPPORTED'?'external-state-unsupported':code==='CHECKPOINT_PROVIDER_CHANGED'?'provider-changed':code==='CHECKPOINT_UNSUPPORTED'?'session-state-unsupported':code==='CHECKPOINT_BUSY'?'active-tool-or-run':code==='CHECKPOINT_HISTORY_MISMATCH'?'history-mismatch':'checkpoint-unverified'};}
  }
  async lifecycleFamily(input:LifecycleTypes.LifecycleCommand & {family:FamilyRequestAuthority}):Promise<LifecycleTypes.LifecycleStatus>{
    if(!this.familyTransport?.describeSession||!this.familyTransport.checkpointSession||!this.familyTransport.restoreSession)throw new Error('runtime_capability_unsupported');
    let prepared=await this.repository.findLifecycleCommand?.(input);
    if(!prepared){
      const preview=await this.repository.previewLifecycle(input);
      for(const step of preview){
        if(step.context.binding.runtimeKind!=='family-federation')throw new Error('checkpoint_context_unsupported');
        const {context,scope}=await this.familySessionAuthority(input.actor,step.sessionId,input.family);
        if(input.operation==='sleep'){
          const description=await this.familyTransport.describeSession({context,externalSessionRef:scope.externalSessionRef});
          await this.assertFamilyDescription(input.actor,{...step,externalSessionRef:scope.externalSessionRef},description);
        }
      }
      prepared=await this.repository.prepareLifecycle({...input,preflight:preview.map(step=>({sessionId:step.sessionId,configHash:step.configHash,runtimeRefId:step.runtimeRefId,historyDigest:step.historyDigest,transcriptVersion:step.transcriptVersion}))});
    }
    if(['active','dormant'].includes(prepared.status.phase))return this.lifecycleFamilyStatus({...input,operationId:prepared.status.operationId});
    // Requests deliberately retain their own freshly issued authority; never borrow adapter-global context.
    const operationId=prepared.status.operationId;
    const existing=this.activeLifecycleDispatches.get(operationId);if(existing){await existing;return this.lifecycleFamilyStatus({...input,operationId});}
    const pending=this.dispatchFamilyLifecycle(input,operationId).finally(()=>this.activeLifecycleDispatches.delete(operationId));this.activeLifecycleDispatches.set(operationId,pending);return pending;
  }
  async lifecycleFamilyStatus(input:{actor:ActorContext;workflowId:string;operationId:string;family:FamilyRequestAuthority}){
    const prepared=await this.repository.getLifecycle(input);
    for(const step of prepared.steps)await this.familySessionAuthority(input.actor,step.sessionId,input.family);
    return prepared.status;
  }
  private async dispatchFamilyLifecycle(input:LifecycleTypes.LifecycleCommand & {family:FamilyRequestAuthority},operationId:string){
    const request={actor:input.actor,workflowId:input.workflowId,operationId};
    const prepared=await this.repository.getLifecycle(request);
    for(const original of prepared.steps){
      const target={...request,sessionId:original.sessionId};let step=(await this.repository.getLifecycle(request)).steps.find(row=>row.sessionId===original.sessionId)!;
      try{
        const {context,scope}=await this.familySessionAuthority(input.actor,step.sessionId,input.family);
        if(step.context.binding.runtimeKind!=='family-federation'||scope.externalSessionRef!==step.externalSessionRef)throw new Error('history_diverged');
        if(input.operation==='sleep'){
          if(['prepared','exporting','reconciling'].includes(step.phase)&&!step.checkpointId){
            if(step.phase!=='exporting'&&!await this.repository.claimLifecycleStep({...target,from:step.phase,to:'exporting'}))continue;
            step.phase='exporting';
            let approved=step.controlEvidence;
            if(!approved){
              approved=await this.familyTransport!.describeSession!({context,externalSessionRef:step.externalSessionRef});await this.assertFamilyDescription(input.actor,step,approved);
              // Persist the independent complete native digest before hibernation removes its source runtime.
              if(this.repository.recordFamilyLifecycleEvidence)await this.repository.recordFamilyLifecycleEvidence({...target,evidence:approved});
            }else await this.assertFamilyDescription(input.actor,step,approved);
            const result=await this.familyTransport!.checkpointSession!({context,externalSessionRef:step.externalSessionRef,historySha256:approved.historySha256});
            if(result.format!==approved.format||result.state!=='hibernated'||result.externalSessionRef!==step.externalSessionRef||result.historySha256!==approved.historySha256||result.messageCount!==approved.messageCount)throw new Error('history_diverged');
            let snapshot:LifecycleTypes.FamilyTextSnapshot|LifecycleTypes.FamilyNativeSnapshot;
            if(approved.format==='hermes-state-v1'&&result.format==='hermes-state-v1'){
              verifyFamilyNativeAudit(result,approved);
              snapshot={format:'hermes-state-v1',version:'1',canvasTranscript:familyCanvasTranscript(step.transcript),checkpointRef:result.checkpointRef,historySha256:result.historySha256,messageCount:result.messageCount,externalSessionRef:step.externalSessionRef,lastInvocationRef:result.lastInvocationRef,lastTurnPromptSha256:result.lastTurnPromptSha256,lastTurnResponseSha256:result.lastTurnResponseSha256};
            }else if(approved.format==='direct-text-v1'&&result.format==='direct-text-v1'){
              snapshot={format:'direct-text-v1',version:'1',payload:familyTextHistory(step.transcript).payload,checkpointRef:result.checkpointRef,historySha256:result.historySha256,messageCount:result.messageCount,externalSessionRef:step.externalSessionRef};
            }else throw new Error('history_diverged');
            validateFamilySnapshot(snapshot,step.transcript,step.externalSessionRef);
            const envelope:LifecycleTypes.CheckpointEnvelope={version:1,workflowId:input.workflowId,sessionId:step.sessionId,sourceRuntimeRefId:step.runtimeRefId,agentBindingId:step.context.binding.agentBindingId,configRevisionId:step.context.config.id,configVersion:step.context.config.version,configHash:step.configHash,transcriptVersion:step.transcriptVersion,historyDigest:step.historyDigest,forkReceiptHash:step.forkReceiptHash,runtimeKind:'family-federation',runtimeVersion:'family-federation-v1',adapterVersion:snapshot.format,snapshot,payloadHash:digestRuntimeTranscript(step.transcript)};
            await this.repository.sealCheckpoint({...target,envelope});step=(await this.repository.getLifecycle(request)).steps.find(row=>row.sessionId===step.sessionId)!;
          }
          if(['sealed','reconciling'].includes(step.phase)&&step.checkpointId){if(!step.envelope||step.envelope.runtimeKind!=='family-federation')throw new Error('history_diverged');validateFamilySnapshot(step.envelope.snapshot,step.transcript,step.externalSessionRef);if(!await this.repository.claimLifecycleStep({...target,from:step.phase,to:'releasing'}))continue;step.phase='releasing';}
          if(step.phase==='releasing')await this.repository.recordLifecycleResult({...target,phase:'released'});
        }else{
          if(!step.envelope||step.envelope.runtimeKind!=='family-federation'||step.envelope.runtimeVersion!=='family-federation-v1'||!['direct-text-v1','hermes-state-v1'].includes(step.envelope.adapterVersion)||step.envelope.adapterVersion!==step.envelope.snapshot.format||step.envelope.configHash!==step.configHash||step.envelope.transcriptVersion!==step.transcriptVersion||step.envelope.forkReceiptHash!==step.forkReceiptHash)throw new Error('history_diverged');
          const snapshot=validateFamilySnapshot(step.envelope.snapshot,step.transcript,step.externalSessionRef);if(snapshot.format==='hermes-state-v1')verifyFamilyNativeAudit(snapshot,await this.repository.getFamilySessionCompletedTurn({actor:input.actor,sessionId:step.sessionId}));
          if(['sealed','restoring','reconciling'].includes(step.phase)){
            if(step.phase!=='restoring'&&!await this.repository.claimLifecycleStep({...target,from:step.phase,to:'restoring'}))continue;step.phase='restoring';
            const result=await this.familyTransport!.restoreSession!({context,externalSessionRef:snapshot.externalSessionRef,checkpointRef:snapshot.checkpointRef,historySha256:snapshot.historySha256});
            if(result.format!==snapshot.format||result.state!=='restored'||result.checkpointRef!==snapshot.checkpointRef||result.externalSessionRef===snapshot.externalSessionRef||result.historySha256!==snapshot.historySha256||result.messageCount!==snapshot.messageCount)throw new Error('history_diverged');
            if(snapshot.format==='hermes-state-v1'){if(result.format!=='hermes-state-v1')throw new Error('history_diverged');verifyFamilyNativeAudit(result,snapshot);}
            await this.repository.recordLifecycleResult({...target,phase:'known',result:{externalSessionRef:result.externalSessionRef,runtimeVersion:'family-federation-v1',historyDigest:step.historyDigest}});
          }
        }
      }catch(reason){
        try{await this.repository.recordLifecycleResult({...target,phase:'reconciling'});}catch{/* Revoked authority may not publish any result. */}
        if(reason instanceof AuthorizationError||reason instanceof Error&&['history_diverged','checkpoint_payload_invalid'].includes(reason.message))throw reason;
        return (await this.repository.getLifecycle(request)).status;
      }
    }
    const current=await this.repository.getLifecycle(request);
    if(current.steps.every(step=>step.phase===(input.operation==='sleep'?'released':'known')))return this.repository.finalizeLifecycle(request);
    return current.status;
  }

  private readonly activeLifecycleDispatches=new Map<string,Promise<LifecycleTypes.LifecycleStatus>>();
  async lifecycle(input:LifecycleTypes.LifecycleCommand):Promise<LifecycleTypes.LifecycleStatus>{
    const preview=await this.repository.previewLifecycle(input);
    for(const step of preview){const descriptor=await this.runtime.describe(toSessionBinding(step.context.binding));if(descriptor.kind!=='fake'||descriptor.capabilities.sessionRelease!=='native'||descriptor.capabilities.snapshotRestore==='unsupported'||!this.runtime.releaseSession)throw new Error('runtime_capability_unsupported');if(step.context.context.length)throw new Error('checkpoint_context_unsupported');validateCheckpointSnapshot({format:'fake-json',version:'1',payload:step.transcript},step.transcript,step.historyDigest);}
    const prepared=await this.repository.prepareLifecycle({...input,preflight:preview.map(step=>({sessionId:step.sessionId,configHash:step.configHash,runtimeRefId:step.runtimeRefId,historyDigest:step.historyDigest,transcriptVersion:step.transcriptVersion}))});if(['active','dormant'].includes(prepared.status.phase))return prepared.status;
    const existing=this.activeLifecycleDispatches.get(prepared.status.operationId);if(existing)return existing;
    const pending=this.dispatchLifecycle(input,prepared.status.operationId).finally(()=>this.activeLifecycleDispatches.delete(prepared.status.operationId));this.activeLifecycleDispatches.set(prepared.status.operationId,pending);return pending;
  }
  async lifecycleStatus(input:{actor:CoreTypes.ActorContext;workflowId:string;operationId:string}){return (await this.repository.getLifecycle(input)).status;}
  private async dispatchLifecycle(input:LifecycleTypes.LifecycleCommand,operationId:string):Promise<LifecycleTypes.LifecycleStatus>{
    const request={actor:input.actor,workflowId:input.workflowId,operationId};let prepared=await this.repository.getLifecycle(request);
    for(const original of prepared.steps){
      const target={...request,sessionId:original.sessionId};let step=(await this.repository.getLifecycle(request)).steps.find(row=>row.sessionId===original.sessionId)!;
      const binding=toSessionBinding(step.context.binding);
      try{
        if(input.operation==='sleep'){
          if(['prepared','exporting'].includes(step.phase)||(step.phase==='reconciling'&&!step.checkpointId)){
            if(step.phase==='reconciling'){await this.repository.claimLifecycleStep({...target,from:'reconciling',to:'exporting'});step.phase='exporting';}
            if(step.phase==='prepared'&&!await this.repository.claimLifecycleStep({...target,from:'prepared',to:'exporting'}))continue;
            const snapshot=await this.runtime.exportSnapshot({commandId:`export:${operationId}:${step.sessionId}`,binding,canvasSessionId:step.sessionId,externalSessionRef:step.externalSessionRef});
            const safe=validateCheckpointSnapshot(snapshot,step.transcript,step.historyDigest);
            const descriptor=await this.runtime.describe(binding);
            const envelope:LifecycleTypes.CheckpointEnvelope={version:1,workflowId:input.workflowId,sessionId:step.sessionId,sourceRuntimeRefId:step.runtimeRefId,agentBindingId:step.context.binding.agentBindingId,configRevisionId:step.context.config.id,configVersion:step.context.config.version,configHash:step.configHash,transcriptVersion:step.transcriptVersion,historyDigest:step.historyDigest,forkReceiptHash:step.forkReceiptHash,runtimeKind:'fake',runtimeVersion:descriptor.runtimeVersion,adapterVersion:descriptor.adapterVersion,snapshot:safe as LifecycleTypes.CheckpointEnvelope['snapshot'],payloadHash:digestRuntimeTranscript(safe.payload as RuntimeTranscriptMessage[])};
            await this.repository.sealCheckpoint({...target,envelope});step=(await this.repository.getLifecycle(request)).steps.find(row=>row.sessionId===step.sessionId)!;
          }
          if(step.phase==='sealed'){if(!await this.repository.claimLifecycleStep({...target,from:'sealed',to:'releasing'}))continue;step.phase='releasing';}
          if(['releasing','reconciling'].includes(step.phase)){
            const ack=await this.runtime.releaseSession!({commandId:step.releaseCommandId,binding,canvasSessionId:step.sessionId,externalSessionRef:step.externalSessionRef});
            if(ack.outcome!=='released'||ack.externalSessionRef!==step.externalSessionRef)throw new Error('invalid_release_ack');
            if(step.phase==='reconciling'){await this.repository.claimLifecycleStep({...target,from:'reconciling',to:'releasing'});}
            await this.repository.recordLifecycleResult({...target,phase:'released'});
          }
        }else{
          if(!step.envelope||step.envelope.snapshot.format!=='fake-json')throw new Error('history_diverged');const descriptor=await this.runtime.describe(binding);if(descriptor.runtimeVersion!==step.envelope.runtimeVersion||descriptor.adapterVersion!==step.envelope.adapterVersion)throw new Error('checkpoint_version_unsupported');validateCheckpointSnapshot(step.envelope.snapshot,step.transcript,step.historyDigest);
          if(step.envelope.configHash!==step.configHash||step.envelope.forkReceiptHash!==step.forkReceiptHash||step.envelope.transcriptVersion!==step.transcriptVersion)throw new Error('history_diverged');
          const checkpointHash=digestRuntimeTranscript([{canvasMessageId:step.sessionId,role:'system',content:step.envelope}]);
          const restoreInput={commandId:step.restoreCommandId,binding,canvasSessionId:step.sessionId,model:{providerKey:step.context.config.model.providerKey,modelKey:step.context.config.model.modelKey},toolPolicy:toRuntimeToolPolicy(step.context.config.toolPolicy),context:[],snapshot:step.envelope.snapshot,checkpointHash};
          const inputHash=runtimeRestoreInputHash(restoreInput);
          if(['restoring','reconciling'].includes(step.phase)){
            let cursor:string|undefined;let found:RuntimeTypes.RuntimeSessionRef|undefined;
            do{const page=await this.runtime.listSessions({binding,...(cursor?{cursor}:{})});for(const candidate of page.sessions){if(candidate.metadata.canvasSessionId===step.sessionId&&candidate.metadata.restoreCommandId===step.restoreCommandId&&candidate.replayStatus==='complete'&&candidate.runtimeVersion===step.envelope.runtimeVersion&&candidate.historyDigest===step.historyDigest&&candidate.metadata.restoreInputHash===inputHash&&candidate.metadata.checkpointHash===checkpointHash){if(found)throw new Error('restore_identity_ambiguous');found=candidate;}}cursor=page.nextCursor;}while(cursor);
            if(!found)return (await this.repository.getLifecycle(request)).status;
            if(step.phase==='reconciling')await this.repository.claimLifecycleStep({...target,from:'reconciling',to:'restoring'});
            await this.repository.recordLifecycleResult({...target,phase:'known',result:{externalSessionRef:found.externalSessionRef,runtimeVersion:found.runtimeVersion,historyDigest:found.historyDigest!}});
          }else if(step.phase==='sealed'){
            if(!await this.repository.claimLifecycleStep({...target,from:'sealed',to:'restoring'}))continue;
            const restored=await this.runtime.restoreSnapshot(restoreInput);
            if(restored.replayStatus!=='complete'||restored.runtimeVersion!==step.envelope.runtimeVersion||restored.historyDigest!==step.historyDigest)throw new Error('history_diverged');
            await this.repository.recordLifecycleResult({...target,phase:'known',result:{externalSessionRef:restored.externalSessionRef,runtimeVersion:restored.runtimeVersion,historyDigest:restored.historyDigest}});
          }
        }
      }catch(reason){
        // Preserve uncertain effects and stable command identity; never treat absence as not-applied.
        try{await this.repository.recordLifecycleResult({...target,phase:reason instanceof RuntimeAdapterError&&reason.operationEffect==='not-applied'&&step.phase!=='reconciling'?(step.checkpointId?'sealed':'prepared'):'reconciling'});}catch{/* Authorization failure must not publish/activate the result. */}
        if(reason instanceof Error&&['history_diverged','checkpoint_format_unsupported','checkpoint_payload_invalid'].includes(reason.message))throw reason;
        return (await this.repository.getLifecycle(request)).status;
      }
    }
    prepared=await this.repository.getLifecycle(request);if(prepared.steps.every(step=>step.phase===(input.operation==='sleep'?'released':'known')))return this.repository.finalizeLifecycle(request);return prepared.status;
  }

  async bootstrapLocalAlpha(
    input: BootstrapLocalAlphaInput,
  ): Promise<LocalAlphaBootstrapDto> {
    const stored = await this.repository.bootstrapLocalAlpha({
      commandId: input.commandId,
      authSubject: input.authSubject,
      displayName: input.displayName ?? 'Local Alpha',
      availableModels: [{
        providerKey: 'fake',
        modelKey: 'deterministic-v1',
        displayName: 'Deterministic Fake v1',
        capabilities: { text: true, tools: false },
      }],
      defaultModelProviderKey: 'fake',
      defaultModelKey: 'deterministic-v1',
    });
    return {
      accountId: stored.accountId,
      agentId: stored.agentId,
      agentBindingId: stored.agentBindingId,
      workspaceId: stored.workspaceId,
      workflowId: stored.workflowId,
      trunkRevisionId: stored.trunkRevisionId,
    };
  }

  async createRootSession(
    input: CreateRootSessionInput,
  ): Promise<CreatedSessionDto> {
    return this.provisionPreparedSession(input, await this.repository.createRootSession(input));
  }

  async createAnchoredSession(input: PrepareAnchoredSessionInput): Promise<CreatedSessionDto> {
    const command = input.command;
    return this.provisionPreparedSession({ actor: input.actor, commandId: command.commandId },
      await this.repository.prepareAnchoredSession(input));
  }

  async forkMessageSession(input: PrepareForkInput): Promise<CreatedSessionDto> {
    const prepared = await this.repository.prepareFork(input);
    const command = input.command;
    return this.provisionPreparedSession({ actor: input.actor, commandId: command.commandId }, prepared, input);
  }

  private async provisionPreparedSession(input: Pick<CreateRootSessionInput, 'actor' | 'commandId'>, prepared: CreatedSession, fork?: PrepareForkInput): Promise<CreatedSessionDto> {
    if(prepared.status==='active' && prepared.phase==='canvas_prepared'){
      const context=await this.repository.getSessionRuntimeContext({actor:input.actor,sessionId:prepared.sessionId});
      if(context.binding.runtimeKind==='family-federation')return attachedSession(prepared.sessionId,prepared.nodeId);
    }
    if (prepared.phase === 'attached') {
      return attachedSession(prepared.sessionId, prepared.nodeId);
    }
    if (prepared.phase === 'terminal_failure') {
      return nonDispatchable(
        prepared.commandReceiptId,
        prepared.phase,
        prepared.sessionId,
        prepared.nodeId,
      );
    }

    const activeDispatch = this.activeSessionDispatches.get(
      prepared.commandReceiptId,
    );
    if (activeDispatch) return activeDispatch;

    const commandReceiptId = prepared.commandReceiptId;
    const runner = Promise.resolve()
      .then(() => this.dispatchPreparedRootSession(input, prepared, fork))
      .finally(() => {
        if (
          this.activeSessionDispatches.get(commandReceiptId) === runner
        ) {
          this.activeSessionDispatches.delete(commandReceiptId);
        }
      });
    this.activeSessionDispatches.set(commandReceiptId, runner);
    return runner;
  }

  /** Poll durable Family status/results after an accepted turn; never dispatch a new invocation. */
  async getFamilyRunStatus(input:{actor:ActorContext;runId:string;after?:number;family:FamilyRequestAuthority}){
    const current=await this.repository.getRunStatus(input);
    if(current.runtimeKind!=='family-federation')throw new AuthorizationError();
    if(current.familyRecoveryAvailable&&this.familyTransport){
      let dispatch;
      try{dispatch=await this.repository.getFamilyDispatchFacts(input);}
      catch{
        // A read-only viewer can inspect local status without permission to publish recovered results.
        return this.getRunStatus(input);
      }
      if(input.family.product!==dispatch.product||input.family.familyRef!==dispatch.familyRef||input.family.personRef!==dispatch.personRef)throw new AuthorizationError();
      if(dispatch.resultProtocolVersion===1){
        try{await this.recoverDurableFamilyRun({...input,confirmSameRequest:true},dispatch);}
        catch(reason){
          if(reason instanceof AuthorizationError)throw reason;
          if(typeof reason==='object'&&reason!==null&&'code' in reason&&reason.code==='FAMILY_FEDERATION_CONTEXT_INVALID')throw new AuthorizationError();
          // Unavailable, absent or mismatched results remain uncertain; the next read can retry GET.
        }
      }
    }
    return this.getRunStatus(input);
  }

  async getRunStatus(input:{actor:ActorContext;runId:string;after?:number}) {
    const events=await this.getRunEvents({...input,after:input.after??0});
    const status=await this.repository.getRunStatus(input);
    return {...status,...events,events:events.events.map(event=>({ ...event,payload:event.eventType==='model.output.delta'?{text:typeof (event.payload as {text?:unknown})?.text==='string'?(event.payload as {text:string}).text:''}:event.eventType==='run.failed'?{code:'runtime_failed'}:event.eventType==='run.cancelled'?{reason:'user'}:event.eventType==='message.completed'?{canvasMessageId:(event.payload as {canvasMessageId?:unknown})?.canvasMessageId,role:(event.payload as {role?:unknown})?.role}:{} }))};
  }

  async retryRun(input:{actor:ActorContext;runId:string;commandId:string}) {
    const previous=await this.repository.getRetryRunInput(input);
    return this.startRun({...previous,...input,idempotencyKey:input.commandId,previousRunId:input.runId});
  }

  async cancelFamilyRun(input:CancelRunCommand & {family:FamilyRequestAuthority}){
    if(!this.familyTransport?.cancel)throw new Error('runtime_capability_unsupported');
    const facts=await this.repository.getFamilyRunControlFacts(input);
    if(input.family.product!==facts.product||input.family.familyRef!==facts.familyRef||input.family.personRef!==facts.personRef)throw new AuthorizationError();
    const before=await this.repository.getRunStatus(input);
    if(['succeeded','failed','cancelled'].includes(before.status))return this.getRunStatus(input);
    const claim=await this.repository.claimRunCancellation(input);
    if(claim.claimed){
      try{
        // Re-read authorized immutable dispatch facts immediately before the external effect.
        const dispatch=await this.repository.getFamilyRunControlFacts(input);
        if(dispatch.familyRef!==input.family.familyRef||dispatch.personRef!==input.family.personRef||dispatch.product!==input.family.product)throw new AuthorizationError();
        const context={product:'canvas' as const,actorContextRef:input.family.actorContextRef,familyRef:dispatch.familyRef,familyPersonRef:dispatch.personRef,agentRef:dispatch.agentRef,localSessionRef:dispatch.localSessionRef};
        const terminal=await this.familyTransport.cancel({context,dispatch});
        const scope={serviceRef:dispatch.serviceRef,product:'canvas',actorContextRef:context.actorContextRef,familyRef:dispatch.familyRef,personRef:dispatch.personRef,agentRef:dispatch.agentRef,localSessionRef:dispatch.localSessionRef};
        if(terminal.protocolVersion!==1||terminal.invocationRef!==dispatch.invocationRef||terminal.correlationRef!==dispatch.correlationRef||!Object.entries(scope).every(([key,value])=>terminal.scope[key as keyof typeof terminal.scope]===value)||terminal.status==='accepted')throw new Error('invalid_cancel_ack');
        if(terminal.status==='failed'){
          await this.repository.reconcileFamilyRun({actor:input.actor,runId:input.runId,recovery:{status:'failed',completedAt:terminal.completedAt,errorCode:terminal.errorCode}});
        }else{
          await this.recoverDurableFamilyRun({...input,confirmSameRequest:true},dispatch);
        }
        await this.repository.finishRunCancellation({...input,phase:'acknowledged',outcome:terminal.status==='failed'&&terminal.errorCode==='AGENT_INVOCATION_CANCELLED'?'accepted':'already-terminal'});
      }catch(reason){
        await this.repository.finishRunCancellation({...input,phase:'unknown'});
        if(reason instanceof AuthorizationError)throw reason;
      }
    }
    return this.getRunStatus(input);
  }

  async cancelRun(input:CancelRunCommand) {
    const currentStatus=await this.repository.getRunStatus(input);if(currentStatus.runtimeKind==='family-federation')throw new Error('runtime_capability_unsupported');
    const dispatch=await this.repository.claimRunCancellation(input);
    if(dispatch.claimed){
      // Fresh write authorization is required immediately before external effect.
      const current=await this.repository.getRunRuntimeContext({...input,write:true});
      try {
        const binding=current.binding;
        const ack=await this.runtime.cancelRun({commandId:input.commandId,canvasRunId:input.runId,externalRunRef:current.externalRunRef??undefined,binding:{canvasAgentBindingId:binding.canvasAgentBindingId,isolationKey:binding.isolationKey,...(binding.endpointRef?{endpointRef:binding.endpointRef}:{}),...(binding.secretRef?{secretRef:binding.secretRef}:{})}});
        if(!ack || Object.keys(ack).some(key=>!['outcome','externalRunRef','acknowledgedAt','observedTerminal'].includes(key)) || (ack.outcome==='already-terminal' && !['succeeded','failed','cancelled'].includes(ack.observedTerminal!)) || !['accepted','already-terminal'].includes(ack.outcome) || ack.externalRunRef!==current.externalRunRef || typeof ack.acknowledgedAt!=='string' || Number.isNaN(Date.parse(ack.acknowledgedAt)))throw new Error('invalid_cancel_ack');
        await this.repository.finishRunCancellation({...input,phase:'acknowledged',outcome:ack.outcome as 'accepted'|'already-terminal'});
      }catch(reason){
        await this.repository.finishRunCancellation({...input,phase:reason instanceof RuntimeAdapterError&&reason.operationEffect==='not-applied'?'not_applied':'unknown'});
      }
    }
    return this.getRunStatus(input);
  }

  private async flushQueuedCancellations(input:{actor:ActorContext;runId:string}) {
    if(!this.repository.listRequestedCancellations)return;
    for(const descriptor of await this.repository.listRequestedCancellations(input)){
      try{await this.cancelRun({actor:descriptor.actor,runId:input.runId,commandId:descriptor.commandId});}
      catch(reason){if(!(reason instanceof AuthorizationError))throw reason;}
    }
  }

  async startRun(
    input: StartSessionRunInput,
  ): Promise<StartedRunDto> {
    const familyRequest = input.family
      ? parseFamilyOutboundInvocation({
          stage: 'request',
          context: input.family,
          request: { prompt: input.content },
        })
      : null;
    const prepared = await this.repository.prepareRun(
      familyRequest === null
        ? input
        : { ...input, content: familyRequest.request.prompt },
    );

    if (prepared.phase === 'attached') {
      return this.handoffAttachedRun(input, prepared);
    }
    if (prepared.phase === 'terminal_failure') {
      return { runId: prepared.runId, status: 'failed' };
    }

    const activeDispatch = this.activeRunDispatches.get(
      prepared.commandReceiptId,
    );
    if (activeDispatch) return activeDispatch;

    const commandReceiptId = prepared.commandReceiptId;
    const runner = Promise.resolve()
      .then(() => this.dispatchPreparedRun(input, prepared))
      .finally(() => {
        if (this.activeRunDispatches.get(commandReceiptId) === runner) {
          this.activeRunDispatches.delete(commandReceiptId);
        }
      });
    this.activeRunDispatches.set(commandReceiptId, runner);
    return runner;
  }

  async retryFamilyRunAfterNoRecord(
    input: RetryFamilyRunInput,
  ): Promise<StartedRunDto> {
    if (!input.confirmSameRequest || !this.familyTransport) {
      throw familyRetryNotAvailable();
    }
    let dispatch;
    try {
      dispatch = await this.repository.getFamilyDispatchFacts({
        actor: input.actor,
        runId: input.runId,
      });
    } catch {
      throw familyRetryNotAvailable();
    }
    if (dispatch.resultProtocolVersion === 1) return this.recoverDurableFamilyRun(input, dispatch);
    if (
      input.family.product !== dispatch.product
      || input.family.familyRef !== dispatch.familyRef
      || input.family.personRef !== dispatch.personRef
      || !(this.now().getTime() > Date.parse(dispatch.uncertainUntil))
    ) {
      throw familyRetryNotAvailable();
    }
    const retryKey = `${input.actor.accountId}:${input.actor.authSubject}:${input.runId}`;
    const activeRetry = this.activeFamilyRetries.get(retryKey);
    if (activeRetry) return activeRetry;
    const runner = Promise.resolve()
      .then(() => this.performConfirmedFamilyRetry(input, dispatch))
      .finally(() => {
        if (this.activeFamilyRetries.get(retryKey) === runner) {
          this.activeFamilyRetries.delete(retryKey);
        }
      });
    this.activeFamilyRetries.set(retryKey, runner);
    return runner;
  }

  private async recoverDurableFamilyRun(input: RetryFamilyRunInput, dispatch: Awaited<ReturnType<ControlPlaneRepository['getFamilyDispatchFacts']>>): Promise<StartedRunDto> {
    if (input.family.product !== dispatch.product || input.family.familyRef !== dispatch.familyRef || input.family.personRef !== dispatch.personRef) throw familyRetryNotAvailable();
    const context = {product: 'canvas' as const,actorContextRef: input.family.actorContextRef,
      familyRef: dispatch.familyRef,familyPersonRef: dispatch.personRef,agentRef: dispatch.agentRef,localSessionRef: dispatch.localSessionRef};
    const status = await this.familyTransport!.recover({context,dispatch});
    const scope = {serviceRef: dispatch.serviceRef,product: dispatch.product,actorContextRef: context.actorContextRef,
      familyRef: dispatch.familyRef,personRef: dispatch.personRef,agentRef: dispatch.agentRef,localSessionRef: dispatch.localSessionRef};
    if (status.status === 'not_found' || status.protocolVersion !== 1 || status.invocationRef !== dispatch.invocationRef || status.correlationRef !== dispatch.correlationRef ||
      !Object.entries(scope).every(([key,value]) => status.scope[key as keyof typeof scope] === value)) throw familyResultUncertain(input.runId);
    if (status.status === 'accepted') return {runId: input.runId,status:'running'};
    if (status.status === 'failed') {
      const result = await this.repository.reconcileFamilyRun({actor: input.actor,runId: input.runId,
        recovery:{status:'failed',completedAt:status.completedAt,errorCode:status.errorCode}});
      return {runId:result.runId,status:result.state};
    }
    if (!status.outputAvailable || !this.familyTransport?.readResult) throw familyResultUncertain(input.runId);
    const response = await this.familyTransport.readResult({context,dispatch});
    if(response.protocolVersion !== 1 || response.correlationRef !== dispatch.correlationRef ||
      !Object.entries(scope).every(([key,value]) => response.scope[key as keyof typeof scope] === value) ||
      response.result.invocationRef !== dispatch.invocationRef || response.result.correlationRef !== dispatch.correlationRef ||
      response.result.status !== 'succeeded' || response.result.externalSessionRef !== status.externalSessionRef ||
      response.result.completedAt !== status.completedAt || (dispatch.requestedExternalSessionRef !== null && response.result.externalSessionRef !== dispatch.requestedExternalSessionRef)) throw familyResultUncertain(input.runId);
    const finalized = await this.repository.finalizeFamilyRun({actor:input.actor,runId:input.runId,completion:{
      invocationRef:response.result.invocationRef,correlationRef:response.result.correlationRef,product:response.scope.product,
      familyRef:response.scope.familyRef,personRef:response.scope.personRef,agentRef:response.scope.agentRef,
      localSessionRef:response.scope.localSessionRef,status:response.result.status,output:response.result.output,
      completedAt:response.result.completedAt,externalSessionRef:response.result.externalSessionRef}});
    return {runId:finalized.runId,status:finalized.status};
  }

  private async performConfirmedFamilyRetry(
    input: RetryFamilyRunInput,
    dispatch: Awaited<ReturnType<ControlPlaneRepository['getFamilyDispatchFacts']>>,
  ): Promise<StartedRunDto> {
    const familyTransport = this.familyTransport!;
    const context = {
      product: 'canvas' as const,
      actorContextRef: input.family.actorContextRef,
      familyRef: dispatch.familyRef,
      familyPersonRef: dispatch.personRef,
      agentRef: dispatch.agentRef,
      localSessionRef: dispatch.localSessionRef,
    };
    const request = {
      protocolVersion: 1 as const,
      invocationRef: dispatch.invocationRef,
      correlationRef: dispatch.correlationRef,
      product: 'canvas' as const,
      actorContextRef: context.actorContextRef,
      agentRef: dispatch.agentRef,
      localSessionRef: dispatch.localSessionRef,
      ...(dispatch.requestedExternalSessionRef === null
        ? {}
        : { externalSessionRef: dispatch.requestedExternalSessionRef }),
      prompt: dispatch.prompt,
      timeoutMs: dispatch.timeoutMs,
    };
    const outbound = parseFamilyOutboundInvocation({
      stage: 'dispatch',
      context,
      dispatch,
      request,
    });
    const expectedScope = {
      serviceRef: dispatch.serviceRef,
      product: dispatch.product,
      actorContextRef: input.family.actorContextRef,
      familyRef: dispatch.familyRef,
      personRef: dispatch.personRef,
      agentRef: dispatch.agentRef,
      localSessionRef: dispatch.localSessionRef,
    };
    const exactScope = (scope: typeof expectedScope): boolean =>
      Object.keys(expectedScope).every((key) =>
        scope[key as keyof typeof scope] === expectedScope[key as keyof typeof expectedScope]);
    const reconcileStatus = async (
      status: FamilyTransportInvocationStatus,
    ): Promise<StartedRunDto> => {
      if (
        status.protocolVersion !== 1
        || !exactScope(status.scope)
        || status.invocationRef !== dispatch.invocationRef
        || status.correlationRef !== dispatch.correlationRef
      ) throw familyRetryNotAvailable();
      const recovery = status.status === 'accepted'
        ? {
            status: 'accepted' as const,
            leaseExpiresAt: status.leaseExpiresAt,
            retryAfter: status.retryAfter,
          }
        : status.status === 'succeeded'
          ? {
              status: 'succeeded' as const,
              externalSessionRef: status.externalSessionRef,
              completedAt: status.completedAt,
              outputAvailable: false as const,
            }
          : {
              status: 'failed' as const,
              completedAt: status.completedAt,
              errorCode: status.errorCode,
            };
      const reconciled = await this.repository.reconcileFamilyRun({
        actor: input.actor,
        runId: dispatch.runId,
        recovery,
      });
      return { runId: reconciled.runId, status: reconciled.state };
    };

    let recovered;
    try {
      recovered = await familyTransport.recover({
        context: outbound.context,
        dispatch: outbound.dispatch,
      });
    } catch {
      throw familyRetryNotAvailable();
    }
    if (recovered.status !== 'not_found') return reconcileStatus(recovered);

    let outcome;
    try {
      outcome = await familyTransport.invoke({
        context: outbound.context,
        dispatch: outbound.dispatch,
      });
    } catch {
      throw familyResultUncertain('confirmed-family-retry');
    }
    if (outcome.kind === 'existing') return reconcileStatus(outcome.status);
    const { response } = outcome;
    if (
      response.protocolVersion !== 1
      || !exactScope(response.scope)
      || response.correlationRef !== dispatch.correlationRef
      || response.result.invocationRef !== dispatch.invocationRef
      || response.result.correlationRef !== dispatch.correlationRef
    ) throw familyRetryNotAvailable();
    const finalized = await this.repository.finalizeFamilyRun({
      actor: input.actor,
      runId: dispatch.runId,
      completion: {
        invocationRef: response.result.invocationRef,
        correlationRef: response.result.correlationRef,
        product: response.scope.product,
        familyRef: response.scope.familyRef,
        personRef: response.scope.personRef,
        agentRef: response.scope.agentRef,
        localSessionRef: response.scope.localSessionRef,
        status: response.result.status,
        output: response.result.output,
        completedAt: response.result.completedAt,
        externalSessionRef: response.result.externalSessionRef,
      },
    });
    return { runId: finalized.runId, status: finalized.status };
  }

  async resolveRuntimeReconciliation(
    input: ResolveRuntimeReconciliationInput,
  ): Promise<RuntimeReconciliationResult> {
    const result = await this.repository.resolveRuntimeReconciliation(input);
    if (
      result.phase === 'attached'
      && result.outcome === 'adopted'
      && result.resource.kind === 'run'
      && (
        result.resource.status === 'queued'
        || result.resource.status === 'running'
        || result.resource.status === 'waiting_approval'
      )
    ) {
      this.eventPump.start({
        actor: input.actor,
        runId: result.resource.runId,
      });
    }
    return result;
  }

  async getRunEvents(
    input: GetRunEventsInput,
  ): Promise<RunEventsPageDto> {
    // Read status first: a terminal status and its event commit atomically, so
    // the later page read cannot omit a terminal event while telling a client
    // to stop polling.
    const context = await this.repository.getRunRuntimeContext({
      actor: input.actor,
      runId: input.runId,
    });
    const events = await this.repository.listRunEvents(input);
    const nextAfter = events.at(-1)?.sequence ?? input.after;
    const persistedTerminal = terminalStatus(context.status);
    let terminal = persistedTerminal;
    if (
      persistedTerminal !== null
      && !pageIncludesTerminalEvent(events, persistedTerminal)
    ) {
      const unreadEvents = await this.repository.listRunEvents({
        ...input,
        after: nextAfter,
        limit: 1,
      });
      if (unreadEvents.length > 0) terminal = null;
    }
    return {
      events: events.map((event) => ({
        sequence: event.sequence,
        eventType: event.eventType,
        payload: sanitizeRuntimeEventPayload(
          event.payload,
          event.eventType,
        ),
        occurredAt: event.occurredAt,
      })),
      nextAfter,
      terminal,
    };
  }

  async getSessionTranscript(
    input: GetSessionTranscriptInput,
  ): Promise<SessionTranscriptDto> {
    let snapshot = await this.repository.loadSessionSnapshot(input);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (snapshot.familySession) {
        return toTranscriptDto(snapshot, 'available');
      }
      if (snapshot.runtimeRef?.status !== 'active') {
        return toTranscriptDto(snapshot, 'unavailable');
      }

      const context = await this.repository.getSessionRuntimeContext(input);
      const externalSessionRef = context.externalSessionRef;
      if (!externalSessionRef) {
        return toTranscriptDto(snapshot, 'unavailable');
      }

      try {
        await this.runtime.loadSession({
          commandId: `probe-session:${input.sessionId}`,
          binding: toSessionBinding(context.binding),
          canvasSessionId: input.sessionId,
          externalSessionRef,
        });
        return toTranscriptDto(snapshot, 'available');
      } catch (reason) {
        if (
          !(reason instanceof RuntimeAdapterError)
          || reason.code !== 'session_not_found'
          || reason.operationEffect !== 'not-applied'
        ) {
          throw reason;
        }

        const safeError = runtimeFailureCategory(
          reason,
          'runtime_session_probe_failed',
        );
        let markFailed = false;
        let persistenceFailure: unknown;
        try {
          await this.repository.markRuntimeSessionUnavailable({
            ...input,
            externalSessionRef,
            error: safeError,
          });
        } catch (persistenceReason) {
          markFailed = true;
          persistenceFailure = persistenceReason;
        }

        const refreshed = await this.repository.loadSessionSnapshot(input);
        if (refreshed.runtimeRef?.status !== 'active') {
          return toTranscriptDto(refreshed, 'unavailable');
        }
        if (
          refreshed.runtimeRef.externalSessionRef !== externalSessionRef
          && attempt === 0
        ) {
          snapshot = refreshed;
          continue;
        }
        if (markFailed) throw persistenceFailure;
        throw new Error('Runtime Session unavailable mark was not observed');
      }
    }
    throw new Error('Runtime Session reference changed repeatedly during probe');
  }

  private async handoffAttachedRun(
    input: StartSessionRunInput,
    prepared: PreparedRun,
  ): Promise<StartedRunDto> {
    await this.flushQueuedCancellations({actor:input.actor,runId:prepared.runId});
    if (prepared.status === 'reconciling') {
      throw commandRequiresReconciliation(prepared.commandReceiptId);
    }
    if (
      prepared.status === 'queued'
      || prepared.status === 'running'
      || prepared.status === 'waiting_approval'
    ) {
      this.eventPump.start({
        actor: input.actor,
        runId: prepared.runId,
      });
    }
    return { runId: prepared.runId, status: prepared.status };
  }

  private async requireRunReconciliation(
    input: StartSessionRunInput,
    prepared: PreparedRun,
    error: string,
    externalRunRef?: string,
  ): Promise<never> {
    const reconciliationConfirmed = await confirmPersistence(
      () => this.repository.markRuntimeCommandReconciling({
        actor: input.actor,
        commandReceiptId: prepared.commandReceiptId,
        externalResourceKind: 'run',
        ...(externalRunRef === undefined
          ? {}
          : { externalResourceRef: externalRunRef }),
        lookupMetadata: {
          commandId: input.commandId,
          canvasRunId: prepared.runId,
        },
        error,
      }),
    );
    if (!reconciliationConfirmed) {
      throw commandPersistenceUnconfirmed(prepared.commandReceiptId);
    }
    throw commandRequiresReconciliation(prepared.commandReceiptId);
  }

  private async dispatchPreparedRun(
    input: StartSessionRunInput,
    prepared: PreparedRun,
  ): Promise<StartedRunDto> {
    if (prepared.runtime.binding.runtimeKind === 'family-federation') {
      return this.dispatchPreparedFamilyRun(input, prepared);
    }
    const dispatch = await this.repository.beginRuntimeDispatch({
      actor: input.actor,
      commandReceiptId: prepared.commandReceiptId,
    });
    if (!dispatch.dispatchAllowed) {
      if (dispatch.phase === 'attached') {
        const refreshed = await this.repository.prepareRun(input);
        if (refreshed.phase === 'attached') {
          return this.handoffAttachedRun(input, refreshed);
        }
        if (refreshed.phase === 'terminal_failure') {
          return { runId: refreshed.runId, status: 'failed' };
        }
        return this.requireRunReconciliation(
          input,
          refreshed,
          'runtime_attached_replay_unconfirmed',
        );
      }
      if (dispatch.phase === 'terminal_failure') {
        return { runId: prepared.runId, status: 'failed' };
      }
      return this.requireRunReconciliation(
        input,
        prepared,
        'runtime_dispatch_persistence_unconfirmed',
      );
    }

    let failureCategory = 'runtime_run_input_build_failed';
    let knownExternalRunRef: string | undefined;
    try {
      const externalSessionRef = prepared.runtime.externalSessionRef;
      const expectedHistoryDigest = prepared.runtime.expectedHistoryDigest;
      if (externalSessionRef === null || expectedHistoryDigest === null) {
        throw new Error('runtime_run_input_missing');
      }
      await this.repository.getRunRuntimeContext({actor:input.actor,runId:prepared.runId,write:true});
      const binding: RuntimeBindingContext = {
        canvasAgentBindingId:
          prepared.runtime.binding.canvasAgentBindingId,
        isolationKey: prepared.runtime.binding.isolationKey,
        ...(prepared.runtime.binding.endpointRef === undefined
          ? {}
          : { endpointRef: prepared.runtime.binding.endpointRef }),
        ...(prepared.runtime.binding.secretRef === undefined
          ? {}
          : { secretRef: prepared.runtime.binding.secretRef }),
      };
      const runtimeInput: Parameters<RuntimeAdapter['startRun']>[0] = {
        commandId: input.commandId,
        idempotencyKey: input.idempotencyKey,
        binding,
        canvasRunId: prepared.runId,
        canvasSessionId: prepared.sessionId,
        externalSessionRef,
        expectedHistoryDigest,
        prompt: prepared.prompt,
        model: prepared.runtime.model,
        toolPolicy: prepared.runtime.toolPolicy,
        context: prepared.runtime.context,
      };

      failureCategory = 'runtime_run_start_failed';
      let runtimeRun: Awaited<ReturnType<RuntimeAdapter['startRun']>>;
      try {
        runtimeRun = await this.runtime.startRun(runtimeInput);
      } catch (reason) {
        if (
          reason instanceof RuntimeAdapterError
          && reason.operationEffect === 'not-applied'
        ) {
          throw new RuntimeNotAppliedFailure(reason);
        }
        throw reason;
      }

      failureCategory = 'runtime_run_ref_missing';
      knownExternalRunRef = runtimeRun.externalRunRef?.trim()
        ? runtimeRun.externalRunRef
        : undefined;
      if (!knownExternalRunRef) {
        throw new Error(failureCategory);
      }

      failureCategory = 'runtime_run_record_failed';
      await this.repository.recordRuntimeResourceKnown({
        actor: input.actor,
        commandReceiptId: prepared.commandReceiptId,
        externalResourceKind: 'run',
        externalResourceRef: knownExternalRunRef,
      });

      failureCategory = 'runtime_run_attach_failed';
      await this.repository.attachRuntimeRun({
        actor: input.actor,
        commandReceiptId: prepared.commandReceiptId,
        runtimeRun: {
          externalRunRef: knownExternalRunRef,
          acceptedAt: runtimeRun.acceptedAt,
        },
      });
      await this.flushQueuedCancellations({actor:input.actor,runId:prepared.runId});
    } catch (reason) {
      if (reason instanceof RuntimeNotAppliedFailure) {
        const adapterError = reason.adapterError;
        const error = runtimeFailureCategory(
          adapterError,
          failureCategory,
        );
        if (adapterError.code === 'session_not_found') {
          const unavailableConfirmed = await confirmPersistence(
            () => this.repository.markRuntimeSessionUnavailable({
              actor: input.actor,
              sessionId: prepared.sessionId,
              externalSessionRef: prepared.runtime.externalSessionRef!,
              error,
            }),
          );
          if (!unavailableConfirmed) {
            return this.requireRunReconciliation(
              input,
              prepared,
              error,
            );
          }
        }

        const failureConfirmed = await confirmPersistence(
          () => this.repository.markRuntimeCommandFailure({
            actor: input.actor,
            commandReceiptId: prepared.commandReceiptId,
            retryable: adapterError.retryable,
            error,
          }),
        );
        if (!failureConfirmed) {
          return this.requireRunReconciliation(
            input,
            prepared,
            error,
          );
        }
        if (adapterError.code === 'session_not_found') {
          throw runtimeSessionUnavailable(prepared.commandReceiptId);
        }
        throw runtimeOperationFailed(
          prepared.commandReceiptId,
          adapterError.retryable,
        );
      }

      return this.requireRunReconciliation(
        input,
        prepared,
        runtimeFailureCategory(reason, failureCategory),
        knownExternalRunRef,
      );
    }

    this.eventPump.start({
      actor: input.actor,
      runId: prepared.runId,
    });
    return { runId: prepared.runId, status: 'running' };
  }

  private async dispatchPreparedFamilyRun(
    input: StartSessionRunInput,
    prepared: PreparedRun,
  ): Promise<StartedRunDto> {
    if (!input.family || !this.familyTransport) {
      throw runtimeOperationFailed(prepared.commandReceiptId, false);
    }
    const stable = prepared.family;
    if (
      !stable
      || input.family.product !== stable.product
      || input.family.familyRef !== stable.familyRef
      || input.family.personRef !== stable.personRef
    ) {
      throw runtimeOperationFailed(prepared.commandReceiptId, false);
    }
    const firstDispatch = prepared.phase === 'canvas_prepared';
    const permission = firstDispatch
      ? await this.repository.beginFamilyDispatch({
          actor: input.actor,
          runId: prepared.runId,
          requestedAt: new Date().toISOString(),
        })
      : await this.repository.getFamilyDispatchFacts({
          actor: input.actor,
          runId: prepared.runId,
        });
    const {dispatchPermit, ...dispatch} = {...permission, dispatchPermit: 'dispatchPermit' in permission ? permission.dispatchPermit : 'observe'};
    if (dispatch.resultProtocolVersion !== 1) throw familyResultUncertain(prepared.commandReceiptId);
    const acquired = firstDispatch && dispatchPermit === 'acquired';
    if (
      stable.serviceRef !== dispatch.serviceRef
      || stable.product !== dispatch.product
      || stable.familyRef !== dispatch.familyRef
      || stable.personRef !== dispatch.personRef
      || stable.agentRef !== dispatch.agentRef
      || stable.localSessionRef !== dispatch.localSessionRef
    ) throw runtimeOperationFailed(prepared.commandReceiptId, false);
    const context = {
      product: 'canvas' as const,
      actorContextRef: input.family.actorContextRef,
      familyRef: dispatch.familyRef,
      familyPersonRef: dispatch.personRef,
      agentRef: dispatch.agentRef,
      localSessionRef: dispatch.localSessionRef,
    };
    const request = {
      protocolVersion: 1 as const,
      invocationRef: dispatch.invocationRef,
      correlationRef: dispatch.correlationRef,
      product: 'canvas' as const,
      actorContextRef: context.actorContextRef,
      agentRef: dispatch.agentRef,
      localSessionRef: dispatch.localSessionRef,
      ...(dispatch.requestedExternalSessionRef === null
        ? {}
        : { externalSessionRef: dispatch.requestedExternalSessionRef }),
      prompt: dispatch.prompt,
      timeoutMs: dispatch.timeoutMs,
      resultPersistence: "durable-v1" as const,
    };
    const outbound = parseFamilyOutboundInvocation({
      stage: 'dispatch',
      context,
      dispatch,
      request,
    });
    const expectedScope = {
      serviceRef: dispatch.serviceRef,
      product: dispatch.product,
      actorContextRef: input.family.actorContextRef,
      familyRef: dispatch.familyRef,
      personRef: dispatch.personRef,
      agentRef: dispatch.agentRef,
      localSessionRef: dispatch.localSessionRef,
    };
    const exactScope = (scope: typeof expectedScope): boolean =>
      Object.keys(expectedScope).every((key) =>
        scope[key as keyof typeof scope] === expectedScope[key as keyof typeof expectedScope]);
    const reconcileStatus = async (
      status: FamilyTransportInvocationStatus | { status: 'not_found' },
    ): Promise<StartedRunDto> => {
      if (status.status !== 'not_found' && (
        status.protocolVersion !== 1
        || !exactScope(status.scope)
        || status.invocationRef !== dispatch.invocationRef
        || status.correlationRef !== dispatch.correlationRef
      )) throw runtimeOperationFailed(prepared.commandReceiptId, false);
      if (status.status === 'not_found') throw familyResultUncertain(prepared.commandReceiptId);
      if (status.status === 'succeeded') {
        if (!status.outputAvailable || !this.familyTransport?.readResult) throw familyResultUncertain(prepared.commandReceiptId);
        const response = await this.familyTransport.readResult({context: outbound.context, dispatch: outbound.dispatch});
        if (response.protocolVersion !== 1 || !exactScope(response.scope) || response.correlationRef !== dispatch.correlationRef ||
          response.result.invocationRef !== dispatch.invocationRef || response.result.correlationRef !== dispatch.correlationRef ||
          response.result.status !== 'succeeded' || response.result.externalSessionRef !== status.externalSessionRef ||
          response.result.completedAt !== status.completedAt ||
          (dispatch.requestedExternalSessionRef !== null && response.result.externalSessionRef !== dispatch.requestedExternalSessionRef)) throw familyResultUncertain(prepared.commandReceiptId);
        const finalized = await this.repository.finalizeFamilyRun({actor: input.actor, runId: prepared.runId,
          completion: {invocationRef: response.result.invocationRef, correlationRef: response.result.correlationRef,
            product: response.scope.product, familyRef: response.scope.familyRef,personRef: response.scope.personRef,
            agentRef: response.scope.agentRef,localSessionRef: response.scope.localSessionRef,
            status: response.result.status,output: response.result.output,completedAt: response.result.completedAt,
            externalSessionRef: response.result.externalSessionRef}});
        return {runId: finalized.runId,status: finalized.status};
      }
      const recovery = status.status === 'accepted'
        ? {status: 'accepted' as const,leaseExpiresAt: status.leaseExpiresAt,retryAfter: status.retryAfter}
        : {status: 'failed' as const,completedAt: status.completedAt,errorCode: status.errorCode};
      const reconciled = await this.repository.reconcileFamilyRun({
        actor: input.actor,
        runId: prepared.runId,
        recovery,
      });
      return { runId: reconciled.runId, status: reconciled.state };
    };
    if (!acquired) {
      try {
        return await reconcileStatus(
          await this.familyTransport.recover({
            context: outbound.context,
            dispatch: outbound.dispatch,
          }),
        );
      } catch {
        throw familyResultUncertain(prepared.commandReceiptId);
      }
    }
    let outcome;
    try {
      outcome = await this.familyTransport.invoke({
        context: outbound.context,
        dispatch: outbound.dispatch,
      });
    } catch {
      try {
        return await reconcileStatus(
          await this.familyTransport.recover({
            context: outbound.context,
            dispatch: outbound.dispatch,
          }),
        );
      } catch {
        throw familyResultUncertain(prepared.commandReceiptId);
      }
    }
    if (outcome.kind === 'live') {
      const { response } = outcome;
      if (
        response.protocolVersion !== 1
        || !exactScope(response.scope)
        || response.correlationRef !== dispatch.correlationRef
        || response.result.invocationRef !== dispatch.invocationRef
        || response.result.correlationRef !== dispatch.correlationRef
      ) throw runtimeOperationFailed(prepared.commandReceiptId, false);
      const finalized = await this.repository.finalizeFamilyRun({
        actor: input.actor,
        runId: prepared.runId,
        completion: {
          invocationRef: response.result.invocationRef,
          correlationRef: response.result.correlationRef,
          product: response.scope.product,
          familyRef: response.scope.familyRef,
          personRef: response.scope.personRef,
          agentRef: response.scope.agentRef,
          localSessionRef: response.scope.localSessionRef,
          status: response.result.status,
          output: response.result.output,
          completedAt: response.result.completedAt,
          externalSessionRef: response.result.externalSessionRef,
        },
      });
      return { runId: finalized.runId, status: finalized.status };
    }
    return reconcileStatus(outcome.status);
  }

  private async dispatchPreparedRootSession(
    input: Pick<CreateRootSessionInput, 'actor' | 'commandId'>,
    prepared: CreatedSession,
    fork?: PrepareForkInput,
  ): Promise<CreatedSessionDto> {
    const dispatch = await this.repository.beginRuntimeDispatch({
      actor: input.actor,
      commandReceiptId: prepared.commandReceiptId,
    });
    if (
      !dispatch.dispatchAllowed
      && dispatch.phase === 'runtime_dispatched'
    ) {
      await confirmPersistence(
        () => this.repository.markRuntimeCommandReconciling({
          actor: input.actor,
          commandReceiptId: prepared.commandReceiptId,
          externalResourceKind: 'session',
          lookupMetadata: {
            commandId: input.commandId,
            canvasSessionId: prepared.sessionId,
          },
          error: 'runtime_dispatch_persistence_unconfirmed',
        }),
      );
      throw commandRequiresReconciliation(prepared.commandReceiptId);
    }
    if (!dispatch.dispatchAllowed) {
      return nonDispatchable(
        prepared.commandReceiptId,
        dispatch.phase,
        prepared.sessionId,
        prepared.nodeId,
      );
    }

    let failureCategory = 'runtime_session_context_load_failed';
    let knownExternalSessionRef: string | undefined;
    try {
      const context = await this.repository.getSessionRuntimeContext({
        actor: input.actor,
        sessionId: prepared.sessionId,
        write: true,
      });

      failureCategory = 'runtime_session_input_build_failed';
      const runtimeInput: Parameters<RuntimeAdapter['createSession']>[0] = {
        commandId: input.commandId,
        binding: toSessionBinding(context.binding),
        canvasSessionId: prepared.sessionId,
        model: {
          providerKey: context.config.model.providerKey,
          modelKey: context.config.model.modelKey,
        },
        toolPolicy: toRuntimeToolPolicy(context.config.toolPolicy),
        context: toRuntimeContext(context.context),
      };

      failureCategory = fork ? 'runtime_session_fork_failed' : 'runtime_session_create_failed';
      let runtimeSession: Awaited<
        ReturnType<RuntimeAdapter['createSession']>
      >;
      try {
        if (fork) {
          const frozen = prepared as PreparedFork;
          runtimeSession = await this.runtime.forkSession({
            commandId: runtimeInput.commandId,
            binding: runtimeInput.binding,
            parentCanvasSessionId: frozen.parentSessionId,
            parentExternalSessionRef: frozen.parentExternalSessionRef,
            childCanvasSessionId: frozen.sessionId,
            atCanvasMessageId: fork.command.atMessageId,
            sourceRevisionId: fork.command.sourceRevisionId,
            expectedParentHistoryDigest: frozen.expectedParentHistoryDigest,
            transcriptPrefixDigest: frozen.transcriptPrefixDigest,
            transcriptPrefix: frozen.transcriptPrefix,
            model: runtimeInput.model,
            toolPolicy: runtimeInput.toolPolicy,
            context: runtimeInput.context,
          });
        } else {
          runtimeSession = await this.runtime.createSession(runtimeInput);
        }
      } catch (reason) {
        if (
          reason instanceof RuntimeAdapterError
          && reason.operationEffect === 'not-applied'
        ) {
          throw new RuntimeNotAppliedFailure(reason);
        }
        throw reason;
      }

      failureCategory = 'runtime_session_ref_or_history_digest_missing';
      const externalSessionRef = runtimeSession.externalSessionRef;
      knownExternalSessionRef = externalSessionRef?.trim()
        ? externalSessionRef
        : undefined;
      if (!knownExternalSessionRef || !runtimeSession.historyDigest) {
        throw new Error(failureCategory);
      }

      failureCategory = 'runtime_session_record_failed';
      await this.repository.recordRuntimeResourceKnown({
        actor: input.actor,
        commandReceiptId: prepared.commandReceiptId,
        externalResourceKind: 'session',
        externalResourceRef: knownExternalSessionRef,
      });
      failureCategory = 'runtime_session_attach_failed';
      await this.repository.attachRuntimeSession({
        actor: input.actor,
        commandReceiptId: prepared.commandReceiptId,
        runtimeSession,
      });

      return attachedSession(prepared.sessionId, prepared.nodeId);
    } catch (reason) {
      if (reason instanceof RuntimeNotAppliedFailure) {
        const error = runtimeFailureCategory(
          reason.adapterError,
          failureCategory,
        );
        const failureConfirmed = await confirmPersistence(
          () => this.repository.markRuntimeCommandFailure({
            actor: input.actor,
            commandReceiptId: prepared.commandReceiptId,
            retryable: reason.adapterError.retryable,
            error,
          }),
        );
        if (failureConfirmed) {
          throw runtimeOperationFailed(
            prepared.commandReceiptId,
            reason.adapterError.retryable,
          );
        }

        await confirmPersistence(
          () => this.repository.markRuntimeCommandReconciling({
            actor: input.actor,
            commandReceiptId: prepared.commandReceiptId,
            externalResourceKind: 'session',
            lookupMetadata: {
              commandId: input.commandId,
              canvasSessionId: prepared.sessionId,
            },
            error,
          }),
        );
        throw commandRequiresReconciliation(prepared.commandReceiptId);
      }

      await confirmPersistence(
        () => this.repository.markRuntimeCommandReconciling({
          actor: input.actor,
          commandReceiptId: prepared.commandReceiptId,
          externalResourceKind: 'session',
          ...(knownExternalSessionRef === undefined
            ? {}
            : { externalResourceRef: knownExternalSessionRef }),
          lookupMetadata: {
            commandId: input.commandId,
            canvasSessionId: prepared.sessionId,
          },
          error: runtimeFailureCategory(reason, failureCategory),
        }),
      );
      throw commandRequiresReconciliation(prepared.commandReceiptId);
    }
  }
}
