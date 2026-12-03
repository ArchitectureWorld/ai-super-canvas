export interface AuthBridgeConfig {
  socketPath: '/run/canvas-federation-auth/session.sock';
  familyOrigin: 'http://family:8790';
  credentialPath: string;
  canvasPublicOrigin: 'https://gateway-host.tail000000.ts.net:3001';
  sessionTimeoutMs: 2000;
  serviceTimeoutMs: 3000;
}

export const AUTH_BRIDGE_PRODUCTION_IDS = Object.freeze({
  appUid: 1000,
  appGid: 1000,
  socketGid: 2001,
} as const);

const FAMILY_ORIGIN = 'http://family:8790' as const;
const CANVAS_PUBLIC_ORIGIN = 'https://gateway-host.tail000000.ts.net:3001' as const;
const SOCKET_PATH = '/run/canvas-federation-auth/session.sock' as const;

export function createAuthBridgeConfig(input: unknown): AuthBridgeConfig {
  if (
    typeof input !== 'object'
    || input === null
    || Object.keys(input).length !== 1
    || !Object.hasOwn(input, 'credentialPath')
    || typeof (input as { credentialPath?: unknown }).credentialPath !== 'string'
  ) {
    throw new Error('AUTH_BRIDGE_CONFIG_INVALID');
  }
  const credentialPath = (input as { credentialPath: string }).credentialPath;
  if (!credentialPath.startsWith('/') || credentialPath.includes('\0')) {
    throw new Error('AUTH_BRIDGE_CONFIG_INVALID');
  }
  return {
    socketPath: SOCKET_PATH,
    familyOrigin: FAMILY_ORIGIN,
    credentialPath,
    canvasPublicOrigin: CANVAS_PUBLIC_ORIGIN,
    sessionTimeoutMs: 2_000,
    serviceTimeoutMs: 3_000,
  };
}

export function createAuthBridgeConfigFromEnvironment(
  environment: NodeJS.ProcessEnv = process.env,
): AuthBridgeConfig {
  return createAuthBridgeConfig({
    credentialPath: environment.FAMILY_SERVICE_CREDENTIAL_PATH,
  });
}
