export interface FamilyRequestAuthority {
  product: 'canvas';
  actorContextRef: string;
  familyRef: string;
  personRef: string;
}

export interface FamilyRunInvocationContext {
  product: 'canvas';
  actorContextRef: string;
  familyRef: string;
  familyPersonRef: string;
  agentRef: string;
  localSessionRef: string;
}

export interface FamilyTransportDispatchFacts {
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

export interface FamilyTransportInvocationResult {
  protocolVersion: 1;
  invocationRef: string;
  correlationRef: string;
  status: 'succeeded' | 'failed' | 'cancelled' | 'timed_out';
  output: string;
  completedAt: string;
  externalSessionRef: string;
}

export interface FamilyTransportScope {
  serviceRef: string;
  product: 'canvas';
  actorContextRef: string;
  familyRef: string;
  personRef: string;
  agentRef: string;
  localSessionRef: string;
}

export interface FamilyTransportInvocationResponse {
  protocolVersion: 1;
  scope: FamilyTransportScope;
  correlationRef: string;
  result: FamilyTransportInvocationResult;
}

interface FamilyTransportStatusBase {
  protocolVersion: 1;
  invocationRef: string;
  correlationRef: string;
  scope: FamilyTransportScope;
}

export type FamilyTransportInvocationStatus =
  | (FamilyTransportStatusBase & {
      status: 'accepted';
      leaseExpiresAt: string;
      retryAfter: number;
    })
  | (FamilyTransportStatusBase & {
      status: 'succeeded';
      externalSessionRef: string;
      completedAt: string;
      outputAvailable: boolean;
    })
  | (FamilyTransportStatusBase & {
      status: 'failed';
      completedAt: string;
      errorCode: string;
    });

export type FamilyTransportInvokeOutcome =
  | { kind: 'live'; response: FamilyTransportInvocationResponse }
  | { kind: 'existing'; status: FamilyTransportInvocationStatus };

export interface FamilySessionControlInput {context:FamilyRunInvocationContext;externalSessionRef:string}
export interface FamilyTextSessionDescription {protocolVersion:1;format:'direct-text-v1';supported:true;externalSessionRef:string;historySha256:string;messageCount:number}
export interface FamilyTextCheckpointResult {protocolVersion:1;format:'direct-text-v1';checkpointRef:string;historySha256:string;messageCount:number;externalSessionRef:string;state:'hibernated'|'restored'}
export interface FamilyNativeTurnAudit {lastInvocationRef:string;lastTurnPromptSha256:string;lastTurnResponseSha256:string}
export interface FamilyNativeSessionDescription extends FamilyNativeTurnAudit {protocolVersion:1;format:'hermes-state-v1';supported:true;externalSessionRef:string;historySha256:string;messageCount:number}
export interface FamilyNativeCheckpointResult extends FamilyNativeTurnAudit {protocolVersion:1;format:'hermes-state-v1';checkpointRef:string;externalSessionRef:string;historySha256:string;messageCount:number;state:'hibernated'|'restored'}
export type FamilySessionDescription=FamilyTextSessionDescription|FamilyNativeSessionDescription;
export type FamilySessionCheckpointResult=FamilyTextCheckpointResult|FamilyNativeCheckpointResult;
export interface FamilyFederationTransport {
  cancel?(input:{context:FamilyRunInvocationContext;dispatch:FamilyTransportDispatchFacts}):Promise<FamilyTransportInvocationStatus>;
  describeSession?(input:FamilySessionControlInput):Promise<FamilySessionDescription>;
  checkpointSession?(input:FamilySessionControlInput & {historySha256:string}):Promise<FamilySessionCheckpointResult>;
  restoreSession?(input:FamilySessionControlInput & {checkpointRef:string;historySha256:string}):Promise<FamilySessionCheckpointResult>;
  invoke(input: {
    context: FamilyRunInvocationContext;
    dispatch: FamilyTransportDispatchFacts;
  }): Promise<FamilyTransportInvokeOutcome>;
  readResult?(input: {context: FamilyRunInvocationContext; dispatch: FamilyTransportDispatchFacts}): Promise<FamilyTransportInvocationResponse>;
  recover(input: {
    context: FamilyRunInvocationContext;
    dispatch: FamilyTransportDispatchFacts;
  }): Promise<FamilyTransportInvocationStatus | { status: 'not_found' }>;
}
