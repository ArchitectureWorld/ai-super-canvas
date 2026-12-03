import 'server-only';

import {
  FamilyAgentRuntime,
  type FamilyFederationTransport,
  type RuntimeAdapter,
} from '@ai-super-canvas/ai';
import {
  RunEventPump,
  SessionService,
} from '@ai-super-canvas/control-plane';
import type { ActorContext } from '@ai-super-canvas/core';
import {
  AuthorizationError,
  createPostgresControlPlaneRepository,
  requireDatabaseUrl,
  type ControlPlaneRepository,
  type FamilyAccountProjectionInput,
} from '@ai-super-canvas/db';
import type { CanvasFamilyActorContext } from './family-actor-context';
import {
  FamilyFederationClient,
  type FamilyAgentList,
  type FamilyAgentListAuthority,
  type FamilyServiceStatus,
} from './family-federation-client';
import { checkProductionReadinessWith } from './production-readiness';
export { checkProductionReadinessWith } from './production-readiness';

export interface DatabaseReadinessProbe {
  checkReadiness(timeoutMs?: number): Promise<void>;
}

export type ReadyRepository =
  ControlPlaneRepository
  & DatabaseReadinessProbe;

export interface ControlPlaneContext {
  repository: ReadyRepository;
  familyTransport: FamilyTransportPort;
  runtime: RuntimeAdapter;
  eventPump: RunEventPump;
  service: SessionService;
}

export interface FamilyTransportPort extends FamilyFederationTransport {
  listAgents(authority: FamilyAgentListAuthority): Promise<FamilyAgentList>;
  probeService(): Promise<FamilyServiceStatus>;
}

export interface ControlPlaneFactory {
  createRepository(databaseUrl: string): ReadyRepository;
  createFamilyTransport(): FamilyTransportPort;
  createRuntime(familyTransport: FamilyFederationTransport): RuntimeAdapter;
  createEventPump(
    repository: ControlPlaneRepository,
    runtime: RuntimeAdapter,
  ): RunEventPump;
  createService(
    repository: ControlPlaneRepository,
    runtime: RuntimeAdapter,
    eventPump: RunEventPump,
    familyTransport: FamilyFederationTransport,
  ): SessionService;
}

export interface FamilyFederationEnvironment {
  FAMILY_AI_FEDERATION_ORIGIN?: string;
  FAMILY_AI_FEDERATION_CREDENTIAL_PATH?: string;
}

export function createConfiguredFamilyTransport(
  environment: FamilyFederationEnvironment,
): FamilyFederationClient {
  const keys = Object.keys(environment);
  if (
    keys.some((key) => ![
      'FAMILY_AI_FEDERATION_ORIGIN',
      'FAMILY_AI_FEDERATION_CREDENTIAL_PATH',
    ].includes(key))
    || typeof environment.FAMILY_AI_FEDERATION_ORIGIN !== 'string'
    || typeof environment.FAMILY_AI_FEDERATION_CREDENTIAL_PATH !== 'string'
  ) {
    throw new Error('Family federation configuration is invalid');
  }
  return new FamilyFederationClient({
    origin: environment.FAMILY_AI_FEDERATION_ORIGIN,
    credentialPath: environment.FAMILY_AI_FEDERATION_CREDENTIAL_PATH,
  });
}

export const defaultControlPlaneFactory: ControlPlaneFactory = {
  createRepository(databaseUrl) {
    return createPostgresControlPlaneRepository(databaseUrl);
  },
  createFamilyTransport() {
    return createConfiguredFamilyTransport({
      FAMILY_AI_FEDERATION_ORIGIN: process.env.FAMILY_AI_FEDERATION_ORIGIN,
      FAMILY_AI_FEDERATION_CREDENTIAL_PATH:
        process.env.FAMILY_AI_FEDERATION_CREDENTIAL_PATH,
    });
  },
  createRuntime(familyTransport) {
    return new FamilyAgentRuntime(familyTransport);
  },
  createEventPump(repository, runtime) {
    return new RunEventPump(repository, runtime);
  },
  createService(repository, runtime, eventPump, familyTransport) {
    return new SessionService(repository, runtime, eventPump, familyTransport);
  },
};

export async function createControlPlaneContext(input: {
  repository: ReadyRepository;
  factory?: ControlPlaneFactory;
}): Promise<ControlPlaneContext> {
  const factory = input.factory ?? defaultControlPlaneFactory;

  try {
    const familyTransport = factory.createFamilyTransport();
    const runtime = factory.createRuntime(familyTransport);
    const eventPump = factory.createEventPump(input.repository, runtime);
    const service = factory.createService(
      input.repository,
      runtime,
      eventPump,
      familyTransport,
    );
    await eventPump.reconcileAfterRestart();
    return {
      repository: input.repository,
      familyTransport,
      runtime,
      eventPump,
      service,
    };
  } catch (reason) {
    try {
      await input.repository.close();
    } catch {
      // Initialization failure remains authoritative over cleanup failure.
    }
    throw reason;
  }
}

export type ControlPlaneLoader<T> =
  (() => Promise<T>)
  & { clear(): void };

export function createControlPlaneLoader<T>(
  factory: () => T | Promise<T>,
): ControlPlaneLoader<T> {
  let cached: Promise<T> | undefined;

  const load = (() => {
    if (cached) return cached;

    let attempt: Promise<T>;
    try {
      attempt = Promise.resolve(factory());
    } catch (reason) {
      attempt = Promise.reject(reason);
    }
    cached = attempt;
    void attempt.catch(() => {
      if (cached === attempt) cached = undefined;
    });
    return attempt;
  }) as ControlPlaneLoader<T>;

  load.clear = () => {
    cached = undefined;
  };
  return load;
}

export interface ControlPlaneLoaders {
  getRepository: ControlPlaneLoader<ReadyRepository>;
  getControlPlane: ControlPlaneLoader<ControlPlaneContext>;
}

export function createControlPlaneLoaders(input: {
  getDatabaseUrl: () => string;
  factory?: ControlPlaneFactory;
}): ControlPlaneLoaders {
  const factory = input.factory ?? defaultControlPlaneFactory;
  const getRepository = createControlPlaneLoader(() =>
    factory.createRepository(input.getDatabaseUrl()));
  const getControlPlane = createControlPlaneLoader(async () => {
    const repository = await getRepository();
    try {
      return await createControlPlaneContext({ repository, factory });
    } catch (reason) {
      getRepository.clear();
      throw reason;
    }
  });
  return { getRepository, getControlPlane };
}

export function localAuthSubject(
  environment: {
    AUTH_MODE?: string;
    APP_OWNER_SUBJECT?: string;
  } = {
    AUTH_MODE: process.env.AUTH_MODE,
    APP_OWNER_SUBJECT: process.env.APP_OWNER_SUBJECT,
  },
): string {
  if (
    process.env.NODE_ENV !== 'test'
    || environment.AUTH_MODE?.trim() !== 'local'
  ) {
    throw new AuthorizationError();
  }

  const authSubject =
    environment.APP_OWNER_SUBJECT === undefined
      ? 'local:owner'
      : environment.APP_OWNER_SUBJECT.trim();
  if (!/^local:.+/.test(authSubject)) {
    throw new AuthorizationError();
  }
  return authSubject;
}

export async function resolveLocalActorContext(
  repository: ControlPlaneRepository,
  authSubject: string,
): Promise<ActorContext> {
  const actor = await repository.resolveActorContext({ authSubject });
  if (!actor) throw new AuthorizationError();
  return actor;
}

export async function resolveFamilyActorContext(
  repository: ControlPlaneRepository,
  context: CanvasFamilyActorContext,
): Promise<ActorContext> {
  const projection: FamilyAccountProjectionInput = {
    familyPersonRef: context.personRef,
    familyRef: context.familyRef,
    personDisplayName: context.personDisplayName,
    familyDisplayName: context.familyDisplayName,
    familyRole: context.familyRole,
    contextVersion: context.contextVersion,
    familyStatus: 'active',
  };
  return repository.resolveFamilyAccount(projection);
}

const controlPlaneGlobal = globalThis as typeof globalThis & {
  __aiSuperCanvasControlPlaneLoaders?: ControlPlaneLoaders;
};

const productionLoaders =
  controlPlaneGlobal.__aiSuperCanvasControlPlaneLoaders
  ?? createControlPlaneLoaders({
    getDatabaseUrl: () => requireDatabaseUrl(),
  });
controlPlaneGlobal.__aiSuperCanvasControlPlaneLoaders = productionLoaders;

export const getRepository = productionLoaders.getRepository;
export const getControlPlane = productionLoaders.getControlPlane;

export async function getLocalActorContext(): Promise<ActorContext> {
  const repository = await getRepository();
  return resolveLocalActorContext(repository, localAuthSubject());
}

export async function checkDatabaseReadinessWith(
  loadRepository: () => Promise<ReadyRepository>,
): Promise<void> {
  const repository = await loadRepository();
  await repository.checkReadiness(1000);
}

export async function checkDatabaseReadiness(): Promise<void> {
  await checkDatabaseReadinessWith(getRepository);
}

export async function checkProductionReadiness(): Promise<void> {
  await checkProductionReadinessWith({
    loadRepository: getRepository,
    createFamilyTransport: () => defaultControlPlaneFactory.createFamilyTransport(),
  });
}
