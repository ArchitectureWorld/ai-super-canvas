import 'server-only';

import { createHash } from 'node:crypto';

import type {
  LocalAlphaBootstrapDto,
  SessionService,
} from '@ai-super-canvas/control-plane';
import type { ActorContext } from '@ai-super-canvas/core';
import { AuthorizationError } from '@ai-super-canvas/db';

const DEFAULT_OWNER_ID = 'local-owner';
const COMMAND_NAMESPACE = 'ai-super-canvas:local-alpha-bootstrap:v1:';

export interface LocalAlphaEnvironment {
  APP_OWNER_ID?: string;
}

export interface LocalAlphaActorBootstrap {
  actor: ActorContext;
  bootstrap: LocalAlphaBootstrapDto;
}

type BootstrapService = Pick<SessionService, 'bootstrapLocalAlpha'>;

function ownerId(environment: LocalAlphaEnvironment): string {
  const value = environment.APP_OWNER_ID?.trim() || DEFAULT_OWNER_ID;
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(value)) {
    throw new AuthorizationError();
  }
  return value;
}

function assertTestOnly(): void {
  if (process.env.NODE_ENV !== 'test') throw new AuthorizationError();
}

function replayableBootstrapCommandId(value: string): string {
  const bytes = createHash('sha256')
    .update(`${COMMAND_NAMESPACE}${value}`, 'utf8')
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function localAlphaAuthSubject(
  environment: LocalAlphaEnvironment = {
    APP_OWNER_ID: process.env.APP_OWNER_ID,
  },
): string {
  assertTestOnly();
  return `local:${ownerId(environment)}`;
}

export async function bootstrapLocalAlphaActorWith(
  service: BootstrapService,
  environment: LocalAlphaEnvironment = {
    APP_OWNER_ID: process.env.APP_OWNER_ID,
  },
): Promise<LocalAlphaActorBootstrap> {
  assertTestOnly();
  const resolvedOwnerId = ownerId(environment);
  const authSubject = `local:${resolvedOwnerId}`;
  const bootstrap = await service.bootstrapLocalAlpha({
    authSubject,
    commandId: replayableBootstrapCommandId(resolvedOwnerId),
    displayName: resolvedOwnerId,
  });
  return {
    bootstrap,
    actor: {
      accountId: bootstrap.accountId,
      authSubject,
    },
  };
}
