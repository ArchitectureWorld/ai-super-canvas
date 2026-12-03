import type {ActorContext} from '@ai-super-canvas/core';
import type {SessionRuntimeContext} from './control-plane-repository';
export type LifecycleState='pending'|'dormant'|'restoring'|'active'|'reconciling';
export interface RuntimeLifecycleProjection {state:LifecycleState;operationId:string|null;supported:boolean;format?:'direct-text-v1'|'hermes-state-v1'|'mixed'|null;reason?:string|null}
export interface LifecycleCommand {actor:ActorContext;workflowId:string;commandId:string;operation:'sleep'|'wake';sessionId?:string;preflight?:Array<{sessionId:string;configHash:string;runtimeRefId:string;historyDigest:string;transcriptVersion:number}>}
export interface LifecycleStatus {operationId:string;commandKey:string;workflowId:string;scope:'project'|'session';operation:'sleep'|'wake';phase:LifecycleState;sessions:Array<{sessionId:string;state:LifecycleState}>}
export interface CheckpointEnvelope {version:1;workflowId:string;sessionId:string;sourceRuntimeRefId:string;agentBindingId:string;configRevisionId:string;configVersion:number;configHash:string;transcriptVersion:number;historyDigest:string;forkReceiptHash:string|null;runtimeKind:'fake'|'family-federation';runtimeVersion:string;adapterVersion:string;snapshot:FakeTextSnapshot|FamilyTextSnapshot|FamilyNativeSnapshot;payloadHash:string}
export interface LifecycleStep {controlEvidence?:FamilySessionControlEvidence|null;sessionId:string;phase:string;releaseCommandId:string;restoreCommandId:string;checkpointId:string|null;envelope:CheckpointEnvelope|null;externalSessionRef:string;runtimeRefId:string;historyDigest:string;transcriptVersion:number;configHash:string;forkReceiptHash:string|null;transcript:Array<{canvasMessageId:string;role:'user'|'assistant'|'system'|'tool';content:unknown}>;context:SessionRuntimeContext;knownResult:{externalSessionRef:string;runtimeVersion:string;historyDigest:string}|null}
export interface PreparedLifecycle {status:LifecycleStatus;steps:LifecycleStep[]}

export interface FakeTextSnapshot {format:'fake-json';version:'1';payload:Array<{canvasMessageId:string;role:'user'|'assistant'|'system'|'tool';content:string}>}
export interface FamilyTextSnapshot {format:'direct-text-v1';version:'1';payload:Array<{canvasMessageId:string;role:'user'|'assistant';content:string}>;checkpointRef:string;historySha256:string;messageCount:number;externalSessionRef:string}
export interface FamilySessionControlScope {serviceRef:string;product:'canvas';familyRef:string;personRef:string;agentRef:string;localSessionRef:string;externalSessionRef:string}

export interface FamilyNativeTurnEvidence {lastInvocationRef:string;lastTurnPromptSha256:string;lastTurnResponseSha256:string}
export interface FamilyNativeSnapshot extends FamilyNativeTurnEvidence {format:'hermes-state-v1';version:'1';canvasTranscript:Array<{canvasMessageId:string;role:'user'|'assistant';content:string}>;checkpointRef:string;historySha256:string;messageCount:number;externalSessionRef:string}
export type FamilySessionControlEvidence={protocolVersion:1;supported:true;format:'direct-text-v1';externalSessionRef:string;historySha256:string;messageCount:number}|({protocolVersion:1;supported:true;format:'hermes-state-v1';externalSessionRef:string;historySha256:string;messageCount:number}&FamilyNativeTurnEvidence);
