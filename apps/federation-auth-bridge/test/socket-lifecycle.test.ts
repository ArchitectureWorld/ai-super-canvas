import * as fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AuthBridgeConfig } from '../src/config.js';
import { startAuthBridgeUds } from '../src/socket-lifecycle.js';

const race = vi.hoisted(() => ({
  beforeRename: undefined as undefined | ((source: string) => Promise<void>),
  afterRename: undefined as undefined | ((source: string, destination: string) => Promise<void>),
  beforeLink: undefined as undefined | ((source: string, destination: string) => Promise<void>),
}));
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>();
  return { ...actual, rename: async (source: string, destination: string) => {
    await race.beforeRename?.(source);
    await actual.rename(source, destination);
    await race.afterRename?.(source, destination);
  }, link: async (source: string, destination: string) => {
    await race.beforeLink?.(source, destination);
    return actual.link(source, destination);
  } };
});

const directories: string[] = [];
const servers: http.Server[] = [];
const ids = { appUid: process.getuid!(), appGid: process.getgid!(), socketGid: process.getgid!() };

afterEach(async () => {
  race.beforeRename = undefined;
  race.afterRename = undefined;
  race.beforeLink = undefined;
  for (const server of servers.splice(0)) {
    if (server.listening) await new Promise<void>((done) => server.close(() => done()));
  }
  for (const path of directories.splice(0)) await fs.rm(path, { recursive: true, force: true });
});

async function fixture(stale = false) {
  const directory = await fs.mkdtemp('/tmp/auth-uds-');
  directories.push(directory);
  await fs.chmod(directory, 0o750);
  const socketPath = join(directory, 'session.sock');
  const marker = join(directory, '.session.sock.owner');
  if (stale) {
    const server = net.createServer();
    const privatePath = join(directory, 'old');
    await new Promise<void>((done) => server.listen(privatePath, done));
    await fs.chmod(privatePath, 0o660);
    await fs.link(privatePath, socketPath);
    await new Promise<void>((done) => server.close(() => done()));
    const metadata = await fs.lstat(socketPath, { bigint: true });
    await fs.mkdir(marker, { mode: 0o700 });
    await fs.writeFile(join(marker, 'metadata.json'), JSON.stringify({
      protocolVersion: 1, uid: String(metadata.uid), device: String(metadata.dev), inode: String(metadata.ino),
    }), { mode: 0o600 });
  }
  const server = http.createServer();
  servers.push(server);
  const start = () => startAuthBridgeUds({ server, config: { socketPath } as AuthBridgeConfig, ids });
  return { directory, socketPath, marker, start };
}

describe('owned UDS lifecycle', () => {
  it('preserves an in-flight publisher marker and refuses a second publisher before the public link exists', async () => {
    const input = await fixture();
    let resume!: () => void;
    let paused!: () => void;
    const publicationPaused = new Promise<void>((resolve) => { paused = resolve; });
    const resumePublication = new Promise<void>((resolve) => { resume = resolve; });
    race.beforeLink = async (_, destination) => {
      if (destination !== input.socketPath) return;
      race.beforeLink = undefined;
      paused();
      await resumePublication;
    };
    const firstAttempt = input.start().then((cleanup) => ({ cleanup }), (error: unknown) => ({ error }));
    await publicationPaused;
    const originalMarker = await fs.readFile(join(input.marker, 'metadata.json'), 'utf8');
    const originalMarkerInode = (await fs.lstat(input.marker)).ino;
    const second = http.createServer();
    servers.push(second);
    let secondRejected = false;
    try {
      await startAuthBridgeUds({ server: second, config: { socketPath: input.socketPath } as AuthBridgeConfig, ids });
    } catch {
      secondRejected = true;
    } finally {
      resume();
    }
    const first = await firstAttempt;
    expect(secondRejected).toBe(true);
    expect(first).toHaveProperty('cleanup');
    expect(await fs.readFile(join(input.marker, 'metadata.json'), 'utf8')).toBe(originalMarker);
    expect((await fs.lstat(input.marker)).ino).toBe(originalMarkerInode);
    expect((await fs.readdir(input.directory)).some((name) => name.startsWith('.session-owner-claim-'))).toBe(false);
    if ('cleanup' in first) await first.cleanup();
  });

  it('reclaims a marked stale socket and removes only its own state on close', async () => {
    const input = await fixture(true);
    const cleanup = await input.start();
    expect((await fs.lstat(input.socketPath)).isSocket()).toBe(true);
    await cleanup();
    await expect(fs.lstat(input.socketPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.lstat(input.marker)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('preserves a concurrent marker replacement during stale socket reclamation', async () => {
    const input = await fixture(true);
    race.beforeRename = async (source) => {
      if (source !== input.socketPath) return;
      race.beforeRename = undefined;
      try { await fs.rename(input.marker, `${input.marker}-old`); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      await fs.mkdir(input.marker, { mode: 0o700 });
      await fs.writeFile(join(input.marker, 'metadata.json'), 'replacement-sentinel', { mode: 0o600 });
    };
    await expect(input.start()).rejects.toBeDefined();
    expect(await fs.readFile(join(input.marker, 'metadata.json'), 'utf8')).toBe('replacement-sentinel');
  });

  it('restores a regular-file replacement when closing its listener', async () => {
    const input = await fixture();
    const cleanup = await input.start();
    await fs.rename(input.socketPath, join(input.directory, 'owned-original'));
    await fs.writeFile(input.socketPath, 'replacement-sentinel');
    await expect(cleanup()).rejects.toBeDefined();
    expect(await fs.readFile(input.socketPath, 'utf8')).toBe('replacement-sentinel');
  });

  it('restores a socket-path replacement discovered after stale quarantine', async () => {
    const input = await fixture(true);
    race.beforeRename = async (source) => {
      if (source !== input.socketPath) return;
      race.beforeRename = undefined;
      await fs.rename(input.socketPath, join(input.directory, 'old-owned'));
      await fs.writeFile(input.socketPath, 'replacement-sentinel');
    };
    await expect(input.start()).rejects.toBeDefined();
    expect(await fs.readFile(input.socketPath, 'utf8')).toBe('replacement-sentinel');
    expect((await fs.lstat(input.marker)).isDirectory()).toBe(true);
  });

  it('keeps both quarantined and newer public replacements when NOREPLACE finds a destination', async () => {
    const input = await fixture();
    const cleanup = await input.start();
    await fs.rename(input.socketPath, join(input.directory, 'owned-original'));
    await fs.writeFile(input.socketPath, 'first-replacement');
    race.afterRename = async (source) => {
      if (source !== input.socketPath) return;
      race.afterRename = undefined;
      await fs.writeFile(input.socketPath, 'newer-replacement');
    };
    await expect(cleanup()).rejects.toBeDefined();
    expect(await fs.readFile(input.socketPath, 'utf8')).toBe('newer-replacement');
    const quarantine = (await fs.readdir(input.directory)).find((name) => name.startsWith('.session.sock.close-'))!;
    expect(await fs.readFile(join(input.directory, quarantine, 'socket'), 'utf8')).toBe('first-replacement');
  });

  it('restores an invalid replacement marker claimed during close', async () => {
    const input = await fixture();
    const cleanup = await input.start();
    await fs.rename(input.marker, `${input.marker}-saved`);
    await fs.mkdir(input.marker, { mode: 0o700 });
    await fs.writeFile(join(input.marker, 'metadata.json'), 'marker-replacement', { mode: 0o600 });
    await expect(cleanup()).rejects.toBeDefined();
    expect(await fs.readFile(join(input.marker, 'metadata.json'), 'utf8')).toBe('marker-replacement');
  });

  it('preserves an unmarked socket and refuses to take it over', async () => {
    const input = await fixture(true);
    await fs.unlink(join(input.marker, 'metadata.json'));
    await fs.rmdir(input.marker);
    const before = await fs.lstat(input.socketPath);
    await expect(input.start()).rejects.toBeDefined();
    expect((await fs.lstat(input.socketPath)).ino).toBe(before.ino);
  });
});
