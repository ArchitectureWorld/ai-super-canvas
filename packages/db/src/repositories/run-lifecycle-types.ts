import type {ActorContext} from '@ai-super-canvas/core';
import type {StoredRunStatus} from './control-plane-run-types';
import type {RunRuntimeContext} from './control-plane-run-types';
export type CancellationPhase='requested'|'dispatched'|'acknowledged'|'not_applied'|'unknown';
export interface RunCancellation {phase:CancellationPhase;outcome?:'accepted'|'already-terminal'}
export interface RunStatusRecord {familyRecoveryAvailable?:boolean;runtimeKind?:string;workflowId:string;runId:string;sessionId:string;status:StoredRunStatus;previousRunId:string|null;cancellation:RunCancellation|null}
export interface CancelRunCommand {actor:ActorContext;runId:string;commandId:string}
export interface CancelDispatch {commandId:string;runId:string;claimed:boolean;context:RunRuntimeContext;phase:CancellationPhase}
