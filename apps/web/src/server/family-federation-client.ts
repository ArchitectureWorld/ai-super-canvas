import 'server-only';

import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

import { parseFamilyOutboundInvocation } from '@ai-super-canvas/ai';
import type {
  FamilyFederationTransport,
  FamilySessionControlInput,
  FamilyRunInvocationContext,
  FamilyTransportDispatchFacts,
  FamilyTransportInvocationResponse,
  FamilyTransportInvocationStatus,
  FamilyTransportInvokeOutcome,
  FamilyTransportScope,
} from '@ai-super-canvas/ai';
import { z } from 'zod';

export type FamilyFederationClientErrorCode =
  | 'CHECKPOINT_PROVIDER_CHANGED' | 'CHECKPOINT_EXTERNAL_STATE_UNSUPPORTED' | 'CHECKPOINT_UNSUPPORTED' | 'CHECKPOINT_BUSY' | 'CHECKPOINT_HISTORY_MISMATCH' | 'CHECKPOINT_SCOPE_MISMATCH' | 'CHECKPOINT_UNSAFE_PATH' | 'CHECKPOINT_UNSAFE_FILE' | 'CHECKPOINT_HISTORY_INVALID' | 'CHECKPOINT_HISTORY_TOO_LARGE' | 'CHECKPOINT_ALREADY_RESUMED' | 'CHECKPOINT_ALREADY_RESTORED' | 'CHECKPOINT_UNAVAILABLE' | 'AGENT_CONTROL_UNAVAILABLE'
  | 'FAMILY_FEDERATION_CONFIG_INVALID'
  | 'FAMILY_FEDERATION_CONTEXT_INVALID'
  | 'FAMILY_FEDERATION_CREDENTIAL_INVALID'
  | 'FAMILY_FEDERATION_PROTOCOL_INVALID'
  | 'FAMILY_FEDERATION_UNAVAILABLE';

export class FamilyFederationClientError extends Error {
  constructor(
    readonly code: FamilyFederationClientErrorCode,
    readonly retryable: boolean,
  ) {
    super(
      code === 'FAMILY_FEDERATION_CONTEXT_INVALID'
        ? 'Family actor context is invalid'
        : code === 'FAMILY_FEDERATION_UNAVAILABLE'
          ? 'Family AI is unavailable'
          : 'Family federation client is not available',
    );
    this.name = 'FamilyFederationClientError';
  }
}

function fail(
  code: FamilyFederationClientErrorCode,
  retryable = false,
): never {
  throw new FamilyFederationClientError(code, retryable);
}

const canonicalTimestampSchema = z.string().refine((value) => {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
});

function refSchema(prefix: string) {
  return z.string().regex(new RegExp(`^${prefix}:[a-z0-9][a-z0-9._:-]{1,126}$`));
}

const serviceRefSchema = refSchema('service');
const serviceStatusSchema = z.object({
  protocolVersion: z.literal(1),
  serviceRef: z.literal('service:canvas'),
  product: z.literal('canvas'),
  status: z.literal('active'),
}).strict();
export type FamilyServiceStatus = z.output<typeof serviceStatusSchema>;
const actorContextRefSchema = refSchema('actor-context');
const familyRefSchema = refSchema('family');
const personRefSchema = refSchema('person');
const agentRefSchema = refSchema('agent');
const localSessionRefSchema = refSchema('local-session');
const invocationRefSchema = refSchema('invocation');
const correlationRefSchema = refSchema('correlation');
const externalSessionRefSchema = refSchema('external-session');

const agentDescriptorSchema = z.object({
  protocolVersion: z.literal(1),
  agentRef: agentRefSchema,
  displayName: z.string().trim().min(1).max(80),
  kind: z.literal('agent'),
  runtime: z.enum(['hermes-local','dsh-local']),
  status: z.enum(['available', 'unavailable', 'disabled']),
  capabilities: z.array(z.string().trim().min(1).max(100)).min(1).max(100),
  system: z.boolean(),
  observedAt: canonicalTimestampSchema,
}).strict();

const agentListSchema = z.object({
  protocolVersion: z.literal(1),
  scope: z.object({
    serviceRef: serviceRefSchema,
    product: z.literal('canvas'),
    actorContextRef: actorContextRefSchema,
    familyRef: familyRefSchema,
    personRef: personRefSchema,
    assignmentVersion: z.number().int().positive().safe(),
    contextVersion: z.number().int().positive().safe(),
  }).strict(),
  agents: z.array(agentDescriptorSchema).max(100),
}).strict();

const invocationScopeSchema = z.object({
  serviceRef: serviceRefSchema,
  product: z.literal('canvas'),
  actorContextRef: actorContextRefSchema,
  familyRef: familyRefSchema,
  personRef: personRefSchema,
  agentRef: agentRefSchema,
  localSessionRef: localSessionRefSchema,
}).strict();

const invocationResultSchema = z.object({
  protocolVersion: z.literal(1),
  invocationRef: invocationRefSchema,
  correlationRef: correlationRefSchema,
  status: z.enum(['succeeded', 'failed', 'cancelled', 'timed_out']),
  output: z.string().max(12_000).refine((value) => value.trim().length > 0),
  completedAt: canonicalTimestampSchema,
  externalSessionRef: externalSessionRefSchema,
}).strict();

const invocationResponseSchema = z.object({
  protocolVersion: z.literal(1),
  scope: invocationScopeSchema,
  correlationRef: correlationRefSchema,
  result: invocationResultSchema,
}).strict().superRefine((value, issue) => {
  if (value.correlationRef !== value.result.correlationRef) {
    issue.addIssue({ code: 'custom', message: 'correlation mismatch' });
  }
});

const invocationStatusBase = {
  protocolVersion: z.literal(1),
  invocationRef: invocationRefSchema,
  correlationRef: correlationRefSchema,
  scope: invocationScopeSchema,
};
const invocationStatusSchema = z.discriminatedUnion('status', [
  z.object({
    ...invocationStatusBase,
    status: z.literal('accepted'),
    leaseExpiresAt: canonicalTimestampSchema,
    retryAfter: z.number().int().positive().safe(),
  }).strict(),
  z.object({
    ...invocationStatusBase,
    status: z.literal('succeeded'),
    externalSessionRef: externalSessionRefSchema,
    completedAt: canonicalTimestampSchema,
    outputAvailable: z.boolean(),
  }).strict(),
  z.object({
    ...invocationStatusBase,
    status: z.literal('failed'),
    completedAt: canonicalTimestampSchema,
    errorCode: z.string().regex(/^[A-Z][A-Z0-9_]{2,63}$/),
  }).strict(),
]);

const controlErrorSchema=z.object({code:z.enum(['CHECKPOINT_PROVIDER_CHANGED','CHECKPOINT_EXTERNAL_STATE_UNSUPPORTED','CHECKPOINT_UNSUPPORTED','CHECKPOINT_BUSY','CHECKPOINT_HISTORY_MISMATCH','CHECKPOINT_SCOPE_MISMATCH','CHECKPOINT_UNSAFE_PATH','CHECKPOINT_UNSAFE_FILE','CHECKPOINT_HISTORY_INVALID','CHECKPOINT_HISTORY_TOO_LARGE','CHECKPOINT_ALREADY_RESUMED','CHECKPOINT_ALREADY_RESTORED','CHECKPOINT_UNAVAILABLE','AGENT_CONTROL_UNAVAILABLE']),category:z.literal('conflict'),message:z.string().min(1).max(256),retryable:z.boolean()}).strict();
const sessionControlContextSchema=z.object({product:z.literal('canvas'),actorContextRef:actorContextRefSchema,familyRef:familyRefSchema,familyPersonRef:personRefSchema,agentRef:agentRefSchema,localSessionRef:localSessionRefSchema}).strict();
const historySha256Schema=z.string().regex(/^[a-f0-9]{64}$/);
const textDescriptionSchema=z.object({protocolVersion:z.literal(1),format:z.literal('direct-text-v1'),supported:z.literal(true),externalSessionRef:externalSessionRefSchema,historySha256:historySha256Schema,messageCount:z.number().int().min(2).max(200)}).strict();
const textCheckpointSchema=z.object({protocolVersion:z.literal(1),format:z.literal('direct-text-v1'),checkpointRef:z.string().regex(/^checkpoint:[a-z0-9][a-z0-9._:-]{1,126}$/),externalSessionRef:externalSessionRefSchema,historySha256:historySha256Schema,messageCount:z.number().int().min(2).max(200),state:z.enum(['hibernated','restored'])}).strict();

const nativeAuditSchema={lastInvocationRef:invocationRefSchema,lastTurnPromptSha256:historySha256Schema,lastTurnResponseSha256:historySha256Schema};
const nativeDescriptionSchema=textDescriptionSchema.extend({format:z.literal('hermes-state-v1'),messageCount:z.number().int().min(2).max(1000),...nativeAuditSchema}).strict();
const nativeCheckpointSchema=textCheckpointSchema.extend({format:z.literal('hermes-state-v1'),messageCount:z.number().int().min(2).max(1000),...nativeAuditSchema}).strict();
const sessionDescriptionSchema=z.discriminatedUnion('format',[textDescriptionSchema,nativeDescriptionSchema]);
const sessionCheckpointSchema=z.discriminatedUnion('format',[textCheckpointSchema,nativeCheckpointSchema]);

export type FamilyAgentList = z.output<typeof agentListSchema>;
export interface FamilyAgentListAuthority {
  product: 'canvas';
  actorContextRef: string;
  familyRef: string;
  personRef: string;
  assignmentVersion: number;
  contextVersion: number;
  expectedServiceRef?: string;
}

export async function readFamilyServiceCredential(
  credentialPath: string,
  currentUid: () => number = () => process.getuid!(),
): Promise<string> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(
      credentialPath,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const stat = await handle.stat();
    if (
      !stat.isFile()
      || stat.uid !== currentUid()
      || stat.nlink !== 1
      || (stat.mode & 0o7777) !== 0o600
      || stat.size < 16
      || stat.size > 4096
    ) {
      return fail('FAMILY_FEDERATION_CREDENTIAL_INVALID');
    }
    const bytes = await handle.readFile();
    if (bytes.byteLength !== stat.size) {
      return fail('FAMILY_FEDERATION_CREDENTIAL_INVALID');
    }
    const value = bytes.toString('ascii');
    if (
      bytes.some((byte) => byte < 0x21 || byte > 0x7e)
      ||
      !/^[!-~]{16,4096}$/.test(value)
    ) {
      return fail('FAMILY_FEDERATION_CREDENTIAL_INVALID');
    }
    return value;
  } catch (reason) {
    if (reason instanceof FamilyFederationClientError) throw reason;
    return fail('FAMILY_FEDERATION_CREDENTIAL_INVALID');
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function trustedOrigin(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return fail('FAMILY_FEDERATION_CONFIG_INVALID');
  }
  if (
    !['http:', 'https:'].includes(parsed.protocol)
    || parsed.username
    || parsed.password
    || parsed.pathname !== '/'
    || parsed.search
    || parsed.hash
  ) {
    return fail('FAMILY_FEDERATION_CONFIG_INVALID');
  }
  return parsed.origin;
}

function validateCredentialPath(value: string): string {
  if (!isAbsolute(value) || value.includes('\0')) {
    return fail('FAMILY_FEDERATION_CONFIG_INVALID');
  }
  return value;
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

export class FamilyFederationClient implements FamilyFederationTransport {
  readonly #origin: string;
  readonly #credentialPath: string;
  readonly #requestTimeoutMs: number;

  constructor(input: {
    origin: string;
    credentialPath: string;
    requestTimeoutMs?: number;
  }) {
    this.#origin = trustedOrigin(input.origin);
    this.#credentialPath = validateCredentialPath(input.credentialPath);
    const timeout = input.requestTimeoutMs ?? 5_000;
    if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 30_000) {
      fail('FAMILY_FEDERATION_CONFIG_INVALID');
    }
    this.#requestTimeoutMs = timeout;
  }

  async probeService(): Promise<FamilyServiceStatus> {
    const raw = await this.#request('/api/v1/federation/service', { method: 'GET', headers: {} }, false,
      Math.min(this.#requestTimeoutMs, 3000));
    const parsed = serviceStatusSchema.safeParse(raw);
    if (!parsed.success) return fail('FAMILY_FEDERATION_PROTOCOL_INVALID');
    return parsed.data;
  }

  async listAgents(authority: FamilyAgentListAuthority): Promise<FamilyAgentList> {
    const raw = await this.#request('/api/v1/federation/agents', {
      method: 'GET',
      headers: { 'X-Family-AI-Context-Ref': authority.actorContextRef },
    });
    const parsed = agentListSchema.safeParse(raw);
    if (!parsed.success) return fail('FAMILY_FEDERATION_PROTOCOL_INVALID');
    const value = parsed.data;
    if (
      value.scope.product !== authority.product
      || value.scope.actorContextRef !== authority.actorContextRef
      || value.scope.familyRef !== authority.familyRef
      || value.scope.personRef !== authority.personRef
      || value.scope.assignmentVersion < authority.assignmentVersion
      || value.scope.contextVersion < authority.contextVersion
      || (
        authority.expectedServiceRef !== undefined
        && value.scope.serviceRef !== authority.expectedServiceRef
      )
    ) return fail('FAMILY_FEDERATION_PROTOCOL_INVALID');
    return value;
  }

  async invoke(input: {
    context: FamilyRunInvocationContext;
    dispatch: FamilyTransportDispatchFacts;
  }): Promise<FamilyTransportInvokeOutcome> {
    const outbound = this.#validateOutbound(input.context, input.dispatch);
    const raw = await this.#request('/api/v1/federation/invocations', {
      method: 'POST',
      body: JSON.stringify(outbound.request),
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
    const live = invocationResponseSchema.safeParse(raw);
    if (live.success) {
      this.#assertInvocationResponse(outbound.context, outbound.dispatch, live.data);
      return { kind: 'live', response: live.data };
    }
    const existing = invocationStatusSchema.safeParse(raw);
    if (!existing.success) return fail('FAMILY_FEDERATION_PROTOCOL_INVALID');
    this.#assertInvocationStatus(outbound.context, outbound.dispatch, existing.data);
    return { kind: 'existing', status: existing.data };
  }

  async recover(input: {
    context: FamilyRunInvocationContext;
    dispatch: FamilyTransportDispatchFacts;
  }): Promise<FamilyTransportInvocationStatus | { status: 'not_found' }> {
    const outbound = this.#validateOutbound(input.context, input.dispatch);
    const raw = await this.#request(
      `/api/v1/federation/invocations/${encodeURIComponent(outbound.dispatch.invocationRef)}`,
      {
        method: 'GET',
        headers: {
          'X-Family-AI-Context-Ref': outbound.context.actorContextRef,
          'X-Family-AI-Agent-Ref': outbound.dispatch.agentRef,
          'X-Family-AI-Local-Session-Ref': outbound.dispatch.localSessionRef,
        },
      },
      true,
    );
    if (raw === null) return { status: 'not_found' };
    const parsed = invocationStatusSchema.safeParse(raw);
    if (!parsed.success) return fail('FAMILY_FEDERATION_PROTOCOL_INVALID');
    this.#assertInvocationStatus(outbound.context, outbound.dispatch, parsed.data);
    return parsed.data;
  }

  async readResult(input: {context: FamilyRunInvocationContext; dispatch: FamilyTransportDispatchFacts}) {
    const outbound = this.#validateOutbound(input.context, input.dispatch);
    const raw = await this.#request(`/api/v1/federation/invocations/${encodeURIComponent(outbound.dispatch.invocationRef)}/result`, {
      method: 'GET', headers: {'X-Family-AI-Context-Ref': outbound.context.actorContextRef,
      'X-Family-AI-Agent-Ref': outbound.dispatch.agentRef,'X-Family-AI-Local-Session-Ref': outbound.dispatch.localSessionRef}});
    const parsed = invocationResponseSchema.safeParse(raw);
    if (!parsed.success) return fail('FAMILY_FEDERATION_PROTOCOL_INVALID');
    this.#assertInvocationResponse(outbound.context, outbound.dispatch, parsed.data);
    if(parsed.data.result.status !== 'succeeded') return fail('FAMILY_FEDERATION_PROTOCOL_INVALID');
    return parsed.data;
  }

  async cancel(input:{context:FamilyRunInvocationContext;dispatch:FamilyTransportDispatchFacts}) {
    const outbound=this.#validateOutbound(input.context,input.dispatch);
    const raw=await this.#request(`/api/v1/federation/invocations/${encodeURIComponent(outbound.dispatch.invocationRef)}/cancel`,{method:'POST',headers:this.#controlHeaders(outbound.context)});
    const parsed=invocationStatusSchema.safeParse(raw);if(!parsed.success||parsed.data.status==='accepted')return fail('FAMILY_FEDERATION_PROTOCOL_INVALID');
    this.#assertInvocationStatus(outbound.context,outbound.dispatch,parsed.data);return parsed.data;
  }
  #controlHeaders(context:FamilyRunInvocationContext){
    const parsed=sessionControlContextSchema.safeParse(context);if(!parsed.success)return fail('FAMILY_FEDERATION_CONTEXT_INVALID');
    return {'X-Family-AI-Context-Ref':parsed.data.actorContextRef,'X-Family-AI-Agent-Ref':parsed.data.agentRef,'X-Family-AI-Local-Session-Ref':parsed.data.localSessionRef};
  }
  async describeSession(input:FamilySessionControlInput){
    const headers=this.#controlHeaders(input.context);if(!externalSessionRefSchema.safeParse(input.externalSessionRef).success)return fail('FAMILY_FEDERATION_CONTEXT_INVALID');
    const raw=await this.#request('/api/v1/federation/sessions/describe',{method:'POST',headers:{...headers,'Content-Type':'application/json; charset=utf-8'},body:JSON.stringify({externalSessionRef:input.externalSessionRef})},false,40_000);
    const result=sessionDescriptionSchema.safeParse(raw);if(!result.success||result.data.externalSessionRef!==input.externalSessionRef)return fail('FAMILY_FEDERATION_PROTOCOL_INVALID');return result.data;
  }
  async checkpointSession(input:FamilySessionControlInput & {historySha256:string}){return this.#textCheckpoint('checkpoint',input);}
  async restoreSession(input:FamilySessionControlInput & {checkpointRef:string;historySha256:string}){return this.#textCheckpoint('restore',input);}
  async #textCheckpoint(operation:'checkpoint'|'restore',input:FamilySessionControlInput & {historySha256:string;checkpointRef?:string}){
    const headers=this.#controlHeaders(input.context);const body={externalSessionRef:input.externalSessionRef,...(operation==='restore'?{checkpointRef:input.checkpointRef}:{}),historySha256:input.historySha256};
    const bodySchema=z.object({externalSessionRef:externalSessionRefSchema,historySha256:historySha256Schema,...(operation==='restore'?{checkpointRef:textCheckpointSchema.shape.checkpointRef}:{})}).strict();if(!bodySchema.safeParse(body).success)return fail('FAMILY_FEDERATION_CONTEXT_INVALID');
    const raw=await this.#request(`/api/v1/federation/sessions/${operation}`,{method:'POST',headers:{...headers,'Content-Type':'application/json; charset=utf-8'},body:JSON.stringify(body)},false,40_000);
    const result=sessionCheckpointSchema.safeParse(raw);if(!result.success||result.data.historySha256!==input.historySha256||result.data.state!==(operation==='checkpoint'?'hibernated':'restored')||(operation==='checkpoint'?result.data.externalSessionRef!==input.externalSessionRef:result.data.externalSessionRef===input.externalSessionRef||result.data.checkpointRef!==input.checkpointRef))return fail('FAMILY_FEDERATION_PROTOCOL_INVALID');return result.data;
  }

  #validateOutbound(
    context: FamilyRunInvocationContext,
    dispatch: FamilyTransportDispatchFacts,
  ) {
    return parseFamilyOutboundInvocation({
      stage: 'dispatch',
      context,
      dispatch,
      request: {
        protocolVersion: 1,
        invocationRef: dispatch.invocationRef,
        correlationRef: dispatch.correlationRef,
        product: 'canvas',
        actorContextRef: context.actorContextRef,
        agentRef: dispatch.agentRef,
        localSessionRef: dispatch.localSessionRef,
        ...(dispatch.requestedExternalSessionRef === null
          ? {}
          : { externalSessionRef: dispatch.requestedExternalSessionRef }),
        prompt: dispatch.prompt,
        timeoutMs: dispatch.timeoutMs,
        ...(dispatch.resultProtocolVersion === 1 ? {resultPersistence: "durable-v1" as const} : {}),
      },
    });
  }

  #assertInvocationResponse(
    context: FamilyRunInvocationContext,
    dispatch: FamilyTransportDispatchFacts,
    response: FamilyTransportInvocationResponse,
  ): void {
    const expected = this.#expectedScope(context, dispatch);
    if (
      !sameScope(response.scope, expected)
      || response.correlationRef !== dispatch.correlationRef
      || response.result.invocationRef !== dispatch.invocationRef
      || response.result.correlationRef !== dispatch.correlationRef
      || (
        dispatch.requestedExternalSessionRef !== null
        && response.result.externalSessionRef !== dispatch.requestedExternalSessionRef
      )
    ) fail('FAMILY_FEDERATION_PROTOCOL_INVALID');
  }

  #assertInvocationStatus(
    context: FamilyRunInvocationContext,
    dispatch: FamilyTransportDispatchFacts,
    status: FamilyTransportInvocationStatus,
  ): void {
    if (
      !sameScope(status.scope, this.#expectedScope(context, dispatch))
      || status.invocationRef !== dispatch.invocationRef
      || status.correlationRef !== dispatch.correlationRef
      || (
        dispatch.requestedExternalSessionRef !== null
        && status.status === 'succeeded'
        && status.externalSessionRef !== dispatch.requestedExternalSessionRef
      )
    ) fail('FAMILY_FEDERATION_PROTOCOL_INVALID');
  }

  #expectedScope(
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

  async #controlError(response:Response):Promise<never>{
    if(response.headers.get('content-type')!=='application/json; charset=utf-8'||!response.body)return fail('FAMILY_FEDERATION_PROTOCOL_INVALID');
    const reader=response.body.getReader();const chunks:Uint8Array[]=[];let size=0;
    while(true){const next=await reader.read();if(next.done)break;size+=next.value.byteLength;if(size>4096){await reader.cancel();return fail('FAMILY_FEDERATION_PROTOCOL_INVALID');}chunks.push(next.value);}
    const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
    let value:unknown;try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{return fail('FAMILY_FEDERATION_PROTOCOL_INVALID');}
    const error=controlErrorSchema.safeParse(value);if(!error.success)return fail('FAMILY_FEDERATION_PROTOCOL_INVALID');return fail(error.data.code,error.data.retryable);
  }

  async #request(
    path: string,
    init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string },
    notFoundIsNull = false,
    timeoutMs = this.#requestTimeoutMs,
  ): Promise<unknown | null> {
    const credential = await readFamilyServiceCredential(this.#credentialPath);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
      response = await fetch(new URL(path, this.#origin), {
        ...init,
        headers: { ...init.headers, Authorization: `Bearer ${credential}` },
        redirect: 'error',
        signal: controller.signal,
      });
    } catch {
      clearTimeout(timeout);
      return fail('FAMILY_FEDERATION_UNAVAILABLE', true);
    }
    try {
      if (notFoundIsNull && response.status === 404) return null;
      if (!response.ok) {
        if(response.status===409&&(path.startsWith('/api/v1/federation/sessions/')||path.endsWith('/cancel')))return await this.#controlError(response);
        if ([401, 403, 404].includes(response.status)) {
          return fail('FAMILY_FEDERATION_CONTEXT_INVALID');
        }
        return fail('FAMILY_FEDERATION_UNAVAILABLE', response.status >= 500);
      }
      if (path === '/api/v1/federation/service' &&
          (response.status !== 200 || response.headers.get('cache-control') !== 'no-store')) {
        return fail('FAMILY_FEDERATION_PROTOCOL_INVALID');
      }
      if (response.headers.get('content-type') !== 'application/json; charset=utf-8') {
        return fail('FAMILY_FEDERATION_PROTOCOL_INVALID');
      }
      const declared = response.headers.get('content-length');
      if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > 65_536)) {
        return fail('FAMILY_FEDERATION_PROTOCOL_INVALID');
      }
      if (!response.body) return fail('FAMILY_FEDERATION_PROTOCOL_INVALID');
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          size += part.value.byteLength;
          if (size > 65_536) return fail('FAMILY_FEDERATION_PROTOCOL_INVALID');
          chunks.push(part.value);
        }
      } catch {
        return fail('FAMILY_FEDERATION_PROTOCOL_INVALID');
      }
      if (declared !== null && size !== Number(declared)) {
        return fail('FAMILY_FEDERATION_PROTOCOL_INVALID');
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        return JSON.parse(text) as unknown;
      } catch {
        return fail('FAMILY_FEDERATION_PROTOCOL_INVALID');
      }
    } finally {
      // Also release the upstream body when validation rejects before it is consumed.
      controller.abort();
      clearTimeout(timeout);
    }
  }
}
