import { createHash } from 'node:crypto';

import { z } from 'zod';

import { RuntimeAdapterError } from './contract';
import type {
  FamilyRequestAuthority,
  FamilyRunInvocationContext,
  FamilyTransportDispatchFacts,
} from './family-federation-transport';

const exactTimestampSchema = z.string().refine((value) => {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
});

function refSchema(prefix: string) {
  return z.string().regex(new RegExp(`^${prefix}:[a-z0-9][a-z0-9._:-]{1,126}$`));
}

const promptSchema = z.string().max(12_000).refine(
  (value) => value.trim().length > 0,
  { message: 'Family invocation prompt must contain non-whitespace content' },
).refine(
  (value) => !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value),
  { message: 'Family invocation prompt is not persistable' },
);
const actorContextRefSchema = refSchema('actor-context');
const familyRefSchema = refSchema('family');
const personRefSchema = refSchema('person');
const agentRefSchema = refSchema('agent');
const localSessionRefSchema = refSchema('local-session');
const invocationRefSchema = refSchema('invocation');
const correlationRefSchema = refSchema('correlation');
const serviceRefSchema = refSchema('service');
const externalSessionRefSchema = refSchema('external-session');

const requestAuthoritySchema = z.object({
  product: z.literal('canvas'),
  actorContextRef: actorContextRefSchema,
  familyRef: familyRefSchema,
  personRef: personRefSchema,
}).strict();

const runContextSchema = z.object({
  product: z.literal('canvas'),
  actorContextRef: actorContextRefSchema,
  familyRef: familyRefSchema,
  familyPersonRef: personRefSchema,
  agentRef: agentRefSchema,
  localSessionRef: localSessionRefSchema,
}).strict();

const dispatchFactsSchema = z.object({
  resultProtocolVersion: z.union([z.literal(0),z.literal(1)]).optional(),
  runId: z.uuid(),
  invocationRef: invocationRefSchema,
  correlationRef: correlationRefSchema,
  requestSha256: z.string().regex(/^[a-f0-9]{64}$/),
  serviceRef: serviceRefSchema,
  product: z.literal('canvas'),
  familyRef: familyRefSchema,
  personRef: personRefSchema,
  agentRef: agentRefSchema,
  localSessionRef: localSessionRefSchema,
  requestedExternalSessionRef: externalSessionRefSchema.nullable(),
  prompt: promptSchema,
  timeoutMs: z.number().int().min(1_000).max(300_000),
  requestedAt: exactTimestampSchema,
  uncertainUntil: exactTimestampSchema,
}).strict();

const invocationRequestSchema = z.object({
  protocolVersion: z.literal(1),
  invocationRef: invocationRefSchema,
  correlationRef: correlationRefSchema,
  product: z.literal('canvas'),
  actorContextRef: actorContextRefSchema,
  agentRef: agentRefSchema,
  localSessionRef: localSessionRefSchema,
  resultPersistence: z.literal("durable-v1").optional(),
  externalSessionRef: externalSessionRefSchema.optional(),
  prompt: promptSchema,
  timeoutMs: z.number().int().min(1_000).max(300_000),
}).strict();

const familyOutboundSchema = z.discriminatedUnion('stage', [
  z.object({
    stage: z.literal('request'),
    context: requestAuthoritySchema,
    request: z.object({ prompt: promptSchema }).strict(),
  }).strict(),
  z.object({
    stage: z.literal('dispatch'),
    context: runContextSchema,
    dispatch: dispatchFactsSchema,
    request: invocationRequestSchema,
  }).strict(),
]);

export interface FamilyInvocationRequestBody {
  protocolVersion: 1;
  invocationRef: string;
  correlationRef: string;
  product: 'canvas';
  actorContextRef: string;
  agentRef: string;
  localSessionRef: string;
  externalSessionRef?: string;
  prompt: string;
  timeoutMs: number;
  resultPersistence?: "durable-v1";
}

export interface FamilyOutboundRequestValidation {
  stage: 'request';
  context: FamilyRequestAuthority;
  request: { prompt: string };
}

export interface FamilyOutboundDispatchValidation {
  stage: 'dispatch';
  context: FamilyRunInvocationContext;
  dispatch: FamilyTransportDispatchFacts;
  request: FamilyInvocationRequestBody;
}

export type FamilyOutboundInvocationValidation =
  | FamilyOutboundRequestValidation
  | FamilyOutboundDispatchValidation;

function invalid(): never {
  throw new RuntimeAdapterError(
    'context_rejected',
    'Family invocation intent is invalid',
    false,
    'not-applied',
  );
}

function canonicalRequestSha256(
  dispatch: FamilyTransportDispatchFacts,
  request: FamilyInvocationRequestBody,
): string {
  const canonical = {
    protocolVersion: 1,
    invocationRef: request.invocationRef,
    correlationRef: request.correlationRef,
    serviceRef: dispatch.serviceRef,
    product: request.product,
    familyRef: dispatch.familyRef,
    personRef: dispatch.personRef,
    agentRef: request.agentRef,
    localSessionRef: request.localSessionRef,
    ...(request.externalSessionRef === undefined
      ? {}
      : { externalSessionRef: request.externalSessionRef }),
    prompt: request.prompt,
    timeoutMs: request.timeoutMs,
    ...(request.resultPersistence === undefined ? {} : {resultPersistence: request.resultPersistence}),
  };
  return createHash('sha256')
    .update(JSON.stringify(canonical), 'utf8')
    .digest('hex');
}

export function parseFamilyOutboundInvocation(
  input: FamilyOutboundRequestValidation,
): FamilyOutboundRequestValidation;
export function parseFamilyOutboundInvocation(
  input: FamilyOutboundDispatchValidation,
): FamilyOutboundDispatchValidation;
export function parseFamilyOutboundInvocation(
  input: FamilyOutboundInvocationValidation,
): FamilyOutboundInvocationValidation {
  const parsed = familyOutboundSchema.safeParse(input);
  if (!parsed.success) return invalid();
  if (parsed.data.stage === 'request') return parsed.data;

  const { context, dispatch, request } = parsed.data;
  const expectedUncertainUntil = new Date(
    Date.parse(dispatch.requestedAt) + dispatch.timeoutMs + 35_000,
  ).toISOString();
  if (
    context.product !== dispatch.product
    || context.familyRef !== dispatch.familyRef
    || context.familyPersonRef !== dispatch.personRef
    || context.agentRef !== dispatch.agentRef
    || context.localSessionRef !== dispatch.localSessionRef
    || request.invocationRef !== dispatch.invocationRef
    || request.correlationRef !== dispatch.correlationRef
    || request.product !== dispatch.product
    || request.actorContextRef !== context.actorContextRef
    || request.agentRef !== dispatch.agentRef
    || request.localSessionRef !== dispatch.localSessionRef
    || request.prompt !== dispatch.prompt
    || request.timeoutMs !== dispatch.timeoutMs
    || (
      dispatch.requestedExternalSessionRef === null
        ? request.externalSessionRef !== undefined
        : request.externalSessionRef !== dispatch.requestedExternalSessionRef
    )
    || dispatch.uncertainUntil !== expectedUncertainUntil
    || (dispatch.resultProtocolVersion === 1) !== (request.resultPersistence === "durable-v1")
    || canonicalRequestSha256(dispatch, request) !== dispatch.requestSha256
  ) return invalid();
  return parsed.data;
}
