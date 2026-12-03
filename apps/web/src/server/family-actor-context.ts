import 'server-only';

import {
  FAMILY_ISSUED_HEADER_NAMES,
  parseCanvasTrustedHeaders,
  type TrustedFamilyActorContext,
} from '@ai-super-canvas/core';

export type CanvasFamilyActorContext = TrustedFamilyActorContext;

export class FamilyActorContextError extends Error {
  readonly code = 'FAMILY_CONTEXT_INVALID';

  constructor() {
    super('Family actor context is invalid');
    this.name = 'FamilyActorContextError';
  }
}

export class FamilyAccountProjectionRequiredError extends Error {
  readonly code = 'FAMILY_ACCOUNT_PROJECTION_REQUIRED';

  constructor() {
    super('Family account projection is required');
    this.name = 'FamilyAccountProjectionRequiredError';
  }
}

export interface FamilyContextEnvironment {
  NODE_ENV?: string;
}

type HeaderReader = {
  get(name: string): unknown;
};

const headerNames = [
  'x-canvas-federation-verified',
  ...FAMILY_ISSUED_HEADER_NAMES,
] as const;

export function parseCanvasFamilyActorContext(
  headers: HeaderReader,
  now: () => Date = () => new Date(),
): CanvasFamilyActorContext {
  try {
    return parseCanvasTrustedHeaders(headers, now);
  } catch {
    throw new FamilyActorContextError();
  }
}

function hasAnyFamilyHeader(headers: HeaderReader): boolean {
  return headerNames.some((name) => headers.get(name) !== null);
}

export function guardFamilyAccountProjection(
  request: Request,
  environment: FamilyContextEnvironment = { NODE_ENV: process.env.NODE_ENV },
): null {
  const context = familyActorContextForRequest(request, environment);
  if (context === null) return null;
  throw new FamilyAccountProjectionRequiredError();
}

export function familyActorContextForRequest(
  request: Request,
  environment: FamilyContextEnvironment = { NODE_ENV: process.env.NODE_ENV },
): CanvasFamilyActorContext | null {
  if (
    environment.NODE_ENV === 'test'
    && !hasAnyFamilyHeader(request.headers)
  ) {
    return null;
  }
  return parseCanvasFamilyActorContext(request.headers);
}
