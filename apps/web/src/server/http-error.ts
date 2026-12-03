import { ControlPlaneApplicationError } from '@ai-super-canvas/control-plane';
import {
  ActiveRunConflictError,
  AuthorizationError,
  CommandPayloadConflictError,
  RunIdempotencyConflictError,
  RunStateConflictError,
} from '@ai-super-canvas/db';

import {
  HttpError,
  noStoreJson,
  type SafeErrorLogger,
} from '@/app/api/control-plane/http';
import {
  FamilyAccountProjectionRequiredError,
  FamilyActorContextError,
} from '@/server/family-actor-context';
import { FamilyFederationClientError } from '@/server/family-federation-client';

type ErrorCategory =
  | 'authorization'
  | 'availability'
  | 'conflict'
  | 'internal'
  | 'not_found'
  | 'validation';

const defaultLogger: SafeErrorLogger = {
  error(event, context) {
    console.error(event, context);
  },
};

function requestId(request?: Request): string {
  const supplied = request?.headers.get('x-request-id')?.trim();
  if (supplied && /^request:[A-Za-z0-9._:-]{1,111}$/.test(supplied)) {
    return supplied;
  }
  return `request:${crypto.randomUUID()}`;
}

export function v1DataResponse(
  data: unknown,
  init: ResponseInit = {},
): Response {
  return noStoreJson({ ok: true, data }, init);
}

function v1ErrorBody(input: {
  category: ErrorCategory;
  code: string;
  message: string;
  request?: Request;
  retryable?: boolean;
}) {
  return {
    ok: false,
    error: {
      code: input.code,
      category: input.category,
      message: input.message,
      retryable: input.retryable ?? false,
      requestId: requestId(input.request),
    },
  };
}

function errorResponse(input: {
  category: ErrorCategory;
  code: string;
  message: string;
  request?: Request;
  retryable?: boolean;
  status: number;
  retryAfter?: string;
}): Response {
  return noStoreJson(v1ErrorBody(input), {
    status: input.status,
    ...(input.retryAfter
      ? { headers: { 'Retry-After': input.retryAfter } }
      : {}),
  });
}

export function v1ErrorResponse(
  reason: unknown,
  request?: Request,
  logger: SafeErrorLogger = defaultLogger,
): Response {
  if (reason instanceof FamilyActorContextError) {
    return errorResponse({
      status: 401,
      code: 'FAMILY_CONTEXT_INVALID',
      category: 'authorization',
      message: 'Family AI 身份无效或已经过期。',
      request,
    });
  }
  if (reason instanceof FamilyAccountProjectionRequiredError) {
    return errorResponse({
      status: 503,
      code: 'FAMILY_ACCOUNT_PROJECTION_REQUIRED',
      category: 'availability',
      message: 'Family AI 账户投影尚未就绪。',
      request,
      retryable: true,
    });
  }
  if (reason instanceof FamilyFederationClientError) {
    if (reason.code === 'FAMILY_FEDERATION_CONTEXT_INVALID') {
      return errorResponse({
        status: 401,
        code: 'FAMILY_CONTEXT_INVALID',
        category: 'authorization',
        message: 'Family AI 身份无效或已经过期。',
        request,
      });
    }
    return errorResponse({
      status: 503,
      code: 'FAMILY_AI_UNAVAILABLE',
      category: 'availability',
      message: 'Family AI 暂时不可用。',
      request,
      retryable: reason.retryable,
    });
  }
  if (reason instanceof HttpError) {
    if (reason.status === 403) {
      return errorResponse({
        status: 403,
        code: 'CANVAS_FORBIDDEN',
        category: 'authorization',
        message: '请求来源不受信任。',
        request,
      });
    }
    if (reason.status === 415) {
      return errorResponse({
        status: 415,
        code: 'CANVAS_UNSUPPORTED_MEDIA_TYPE',
        category: 'validation',
        message: '请求必须使用 application/json。',
        request,
      });
    }
    if (reason.status === 404) {
      return errorResponse({
        status: 404,
        code: 'CANVAS_RESOURCE_NOT_FOUND',
        category: 'not_found',
        message: '资源不存在或当前身份不可访问。',
        request,
      });
    }
    return errorResponse({
      status: 400,
      code: 'CANVAS_INVALID_REQUEST',
      category: 'validation',
      message: '请求参数无效。',
      request,
    });
  }

  if (
    reason instanceof CommandPayloadConflictError
    || reason instanceof ActiveRunConflictError
    || reason instanceof RunIdempotencyConflictError
    || reason instanceof RunStateConflictError
  ) {
    return errorResponse({
      status: 409,
      code: 'CANVAS_COMMAND_CONFLICT',
      category: 'conflict',
      message: '请求与当前运行状态冲突。',
      request,
    });
  }

  if (reason instanceof AuthorizationError) {
    return errorResponse({
      status: 404,
      code: 'CANVAS_RESOURCE_NOT_FOUND',
      category: 'not_found',
      message: '资源不存在或当前身份不可访问。',
      request,
    });
  }

  if (reason instanceof ControlPlaneApplicationError) {
    if (reason.code === 'family_retry_not_available') {
      return errorResponse({
        status: 409,
        code: 'FAMILY_RETRY_NOT_AVAILABLE',
        category: 'conflict',
        message: '当前请求不能安全重试。',
        request,
        retryable: false,
      });
    }
    if (reason.code === 'command_requires_reconciliation') {
      return errorResponse({
        status: 409,
        code: 'CANVAS_COMMAND_RECONCILING',
        category: 'conflict',
        message: '命令正在对账，请稍后刷新。',
        request,
        retryable: true,
        retryAfter: '2',
      });
    }
    if (reason.code === 'runtime_session_unavailable') {
      return errorResponse({
        status: 409,
        code: 'CANVAS_RUNTIME_SESSION_UNAVAILABLE',
        category: 'conflict',
        message: '原运行会话不可用，历史记录未被覆盖。',
        request,
        retryable: false,
      });
    }
    return errorResponse({
      status: 503,
      code: 'CANVAS_RUNTIME_UNAVAILABLE',
      category: 'availability',
      message: '运行服务暂时不可用。',
      request,
      retryable: reason.retryable,
      ...(reason.code === 'command_persistence_unconfirmed'
        ? { retryAfter: '2' }
        : {}),
    });
  }

  const errorName = reason instanceof Error ? reason.name : 'UnknownError';
  logger.error('canvas_v1_request_failed', { errorName });
  return errorResponse({
    status: 500,
    code: 'CANVAS_INTERNAL_ERROR',
    category: 'internal',
    message: '服务暂时无法处理请求。',
    request,
  });
}
