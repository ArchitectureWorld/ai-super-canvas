import { chmod, mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';

import { readProtectedCredential } from '../src/credential.js';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map(async (directory) => {
    const { rm } = await import('node:fs/promises');
    await rm(directory, { recursive: true, force: true });
  }));
});

describe('protected service credential', () => {
  it('reads only a current-UID exact-0600 regular credential', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'canvas-auth-credential-'));
    directories.push(directory);
    const path = join(directory, 'service.token');
    await writeFile(path, 'canvas-service-token-123456', { mode: 0o600 });

    await expect(readProtectedCredential(path, { currentUid: process.getuid!() }))
      .resolves.toBe('canvas-service-token-123456');

    await chmod(path, 0o640);
    await expect(readProtectedCredential(path, { currentUid: process.getuid!() }))
      .rejects.toThrow('AUTH_BRIDGE_CREDENTIAL_INVALID');
  });

  it('rejects paths and values that could disclose or alter the credential boundary', async () => {
    await expect(readProtectedCredential('relative.token', { currentUid: 1000 }))
      .rejects.toThrow('AUTH_BRIDGE_CREDENTIAL_INVALID');
  });

  it('rejects high-bit bytes instead of changing them into an ASCII credential', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'canvas-auth-credential-'));
    directories.push(directory);
    const path = join(directory, 'service.token');
    await writeFile(path, Buffer.alloc(16, 0xc1), { mode: 0o600 });
    await expect(readProtectedCredential(path)).rejects.toThrow('AUTH_BRIDGE_CREDENTIAL_INVALID');
  });
});
