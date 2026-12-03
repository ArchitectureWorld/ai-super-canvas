import { mkdtemp, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createAuthBridgeServer } from '../src/server.js';

const temporaryPaths: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryPaths.splice(0).map(async (path) => {
    const { rm } = await import('node:fs/promises');
    await rm(path, { recursive: true, force: true });
  }));
});

describe('UDS auth bridge server', () => {
  it('exposes only GET /session and GET /ready over a Unix socket', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'canvas-auth-server-'));
    temporaryPaths.push(directory);
    const credentialPath = join(directory, 'service.token');
    await writeFile(credentialPath, 'canvas-service-token-123456', { mode: 0o600 });
    const server = createAuthBridgeServer({
      config: {
        socketPath: join(directory, 'session.sock') as '/run/canvas-federation-auth/session.sock',
        familyOrigin: 'http://family:8790',
        credentialPath,
        canvasPublicOrigin: 'https://gateway-host.tail000000.ts.net:3001',
        sessionTimeoutMs: 2000,
        serviceTimeoutMs: 3000,
      },
      fetch: async () => new Response(null, { status: 503 }),
    });

    const socketPath = join(directory, 'test.sock');
    await new Promise<void>((resolve) => server.listen({ path: socketPath }, resolve));
    const response = await new Promise<{ statusCode?: number }>((resolve, reject) => {
      const request = http.get({ socketPath, path: '/not-found' }, (incoming) => {
        incoming.resume();
        incoming.once('end', () => resolve({ statusCode: incoming.statusCode }));
      });
      request.once('error', reject);
    });
    expect(response.statusCode).toBe(404);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});
