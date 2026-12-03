import type { SessionService } from '@ai-super-canvas/control-plane';
import type { ActorContext } from '@ai-super-canvas/core';
import { z } from 'zod';

import { HttpError, parseAfter, parseJson, parseUuid } from '../control-plane/http';
import {
  v1DataResponse,
  v1ErrorResponse,
} from '@/server/http-error';
import type { LocalAlphaActorBootstrap } from '@/server/local-alpha-actor';
import {
  familyActorContextForRequest,
  guardFamilyAccountProjection,
  type CanvasFamilyActorContext,
} from '@/server/family-actor-context';

const EmptyBootstrapSchema = z.object({}).strict();
const CreateSessionSchema = z.object({
  commandId: z.uuid(),
  agentBindingId: z.uuid(),
  title: z.string().trim().min(1).max(160),
}).strict();
const StartRunSchema = z.object({
  commandId: z.uuid(),
  idempotencyKey: z.string().trim().min(8).max(160),
  content: z.string().max(12_000).refine(
    (value) => value.trim().length > 0,
    { message: 'Run content must contain non-whitespace text' },
  ),
}).strict();

type ActorLoader = (
  context?: CanvasFamilyActorContext,
) => ActorContext | Promise<ActorContext>;

function parseLimit(request: Request): number {
  const value = new URL(request.url).searchParams.get('limit') ?? '100';
  if (!/^\d+$/.test(value)) {
    throw new HttpError(400, 'invalid_request', 'Request validation failed');
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new HttpError(400, 'invalid_request', 'Request validation failed');
  }
  return parsed;
}

export function makeV1BootstrapHandler(input: {
  bootstrapActor: () => LocalAlphaActorBootstrap | Promise<LocalAlphaActorBootstrap>;
}) {
  return async (request: Request): Promise<Response> => {
    try {
      guardFamilyAccountProjection(request);
      await parseJson(request, EmptyBootstrapSchema);
      const { bootstrap } = await input.bootstrapActor();
      return v1DataResponse(bootstrap);
    } catch (reason) {
      return v1ErrorResponse(reason, request);
    }
  };
}

export function makeV1CreateSessionHandler(input: {
  service: Pick<SessionService, 'createRootSession'>;
  loadActor: ActorLoader;
}) {
  return async (
    request: Request,
    context: { workflowId: string },
  ): Promise<Response> => {
    try {
      const familyContext = familyActorContextForRequest(request);
      const workflowId = parseUuid(context.workflowId);
      const body = await parseJson(request, CreateSessionSchema);
      const actor = await input.loadActor(familyContext ?? undefined);
      const result = await input.service.createRootSession({
        actor,
        workflowId,
        ...body,
      });
      return v1DataResponse(result, { status: 201 });
    } catch (reason) {
      return v1ErrorResponse(reason, request);
    }
  };
}

export function makeV1StartRunHandler(input: {
  service: Pick<SessionService, 'startRun'>;
  loadActor: ActorLoader;
}) {
  return async (
    request: Request,
    context: { sessionId: string },
  ): Promise<Response> => {
    try {
      const familyContext = familyActorContextForRequest(request);
      const sessionId = parseUuid(context.sessionId);
      const body = await parseJson(request, StartRunSchema);
      const actor = await input.loadActor(familyContext ?? undefined);
      const result = await input.service.startRun({
        actor,
        sessionId,
        ...body,
        ...(familyContext
          ? {
              family: {
                product: 'canvas' as const,
                actorContextRef: familyContext.contextRef,
                familyRef: familyContext.familyRef,
                personRef: familyContext.personRef,
              },
            }
          : {}),
      });
      return v1DataResponse(result, { status: 202 });
    } catch (reason) {
      return v1ErrorResponse(reason, request);
    }
  };
}

export function makeV1RunEventsHandler(input: {
  service: Pick<SessionService, 'getRunEvents'>;
  loadActor: ActorLoader;
}) {
  return async (
    request: Request,
    context: { runId: string },
  ): Promise<Response> => {
    try {
      const familyContext = familyActorContextForRequest(request);
      const runId = parseUuid(context.runId);
      const after = parseAfter(request);
      const limit = parseLimit(request);
      const actor = await input.loadActor(familyContext ?? undefined);
      const result = await input.service.getRunEvents({
        actor,
        runId,
        after,
        limit,
      });
      return v1DataResponse(result);
    } catch (reason) {
      return v1ErrorResponse(reason, request);
    }
  };
}

export function makeV1TranscriptHandler(input: {
  service: Pick<SessionService, 'getSessionTranscript'>;
  loadActor: ActorLoader;
}) {
  return async (
    request: Request,
    context: { sessionId: string },
  ): Promise<Response> => {
    try {
      const familyContext = familyActorContextForRequest(request);
      const sessionId = parseUuid(context.sessionId);
      const actor = await input.loadActor(familyContext ?? undefined);
      const result = await input.service.getSessionTranscript({
        actor,
        sessionId,
      });
      return v1DataResponse(result);
    } catch (reason) {
      return v1ErrorResponse(reason, request);
    }
  };
}
