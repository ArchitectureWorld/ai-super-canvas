import { chmod, chown, link, lstat, mkdir, mkdtemp, readFile, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import net from 'node:net';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

import type { AuthBridgeConfig } from './config.js';

export interface AuthBridgeRuntimeIds {
  appUid: number;
  appGid: number;
  socketGid: number;
}

interface OwnedSocket {
  uid: bigint;
  dev: bigint;
  ino: bigint;
}

interface OwnerRecord {
  protocolVersion: 1;
  uid: string;
  device: string;
  inode: string;
}

// esbuild emits this module into server.mjs, alongside the installed helper.
const HELPER = fileURLToPath(new URL(
  import.meta.url.endsWith('/server.mjs') ? './rename_noreplace.py' : '../runtime/rename_noreplace.py',
  import.meta.url,
));

function invalid(): never {
  throw new Error('AUTH_BRIDGE_SOCKET_LIFECYCLE_INVALID');
}

function markerPath(runtimeDirectory: string, socketPath: string): string {
  return join(runtimeDirectory, `.${basename(socketPath)}.owner`);
}

function record(socket: OwnedSocket): OwnerRecord {
  return { protocolVersion: 1, uid: socket.uid.toString(), device: socket.dev.toString(), inode: socket.ino.toString() };
}

async function assertRuntimeDirectory(path: string, ids: AuthBridgeRuntimeIds): Promise<void> {
  const metadata = await lstat(path, { bigint: true });
  if (
    !metadata.isDirectory()
    || metadata.isSymbolicLink()
    || metadata.uid !== BigInt(ids.appUid)
    || metadata.gid !== BigInt(ids.socketGid)
    || (metadata.mode & 0o777n) !== 0o750n
  ) invalid();
}

async function assertSocket(path: string, ids: AuthBridgeRuntimeIds): Promise<OwnedSocket> {
  const metadata = await lstat(path, { bigint: true });
  if (
    !metadata.isSocket()
    || metadata.uid !== BigInt(ids.appUid)
    || metadata.gid !== BigInt(ids.socketGid)
    || (metadata.mode & 0o777n) !== 0o660n
  ) invalid();
  return { uid: metadata.uid, dev: metadata.dev, ino: metadata.ino };
}

async function readMarker(path: string, ids: AuthBridgeRuntimeIds): Promise<OwnerRecord> {
  const directory = await lstat(path, { bigint: true });
  const metadataPath = join(path, 'metadata.json');
  const metadata = await lstat(metadataPath, { bigint: true });
  if (
    !directory.isDirectory()
    || directory.isSymbolicLink()
    || directory.uid !== BigInt(ids.appUid)
    || (directory.mode & 0o777n) !== 0o700n
    || !metadata.isFile()
    || metadata.isSymbolicLink()
    || metadata.uid !== BigInt(ids.appUid)
    || metadata.nlink !== 1n
    || (metadata.mode & 0o777n) !== 0o600n
    || metadata.size > 1_024n
  ) invalid();
  const value: unknown = JSON.parse(await readFile(metadataPath, 'utf8'));
  if (
    typeof value !== 'object'
    || value === null
    || Object.keys(value).sort().join(',') !== 'device,inode,protocolVersion,uid'
    || (value as OwnerRecord).protocolVersion !== 1
    || typeof (value as OwnerRecord).uid !== 'string'
    || typeof (value as OwnerRecord).device !== 'string'
    || typeof (value as OwnerRecord).inode !== 'string'
    || !/^[0-9]+$/u.test((value as OwnerRecord).uid)
    || !/^[0-9]+$/u.test((value as OwnerRecord).device)
    || !/^[0-9]+$/u.test((value as OwnerRecord).inode)
    || (value as OwnerRecord).uid !== String(ids.appUid)
  ) invalid();
  return value as OwnerRecord;
}

function matches(owner: OwnerRecord, socket: OwnedSocket): boolean {
  return owner.uid === socket.uid.toString() && owner.device === socket.dev.toString() && owner.inode === socket.ino.toString();
}

async function socketIsActive(path: string): Promise<boolean> {
  return new Promise((resolveActive) => {
    const client = net.createConnection({ path });
    const settle = (active: boolean) => { client.destroy(); resolveActive(active); };
    client.setTimeout(500, () => settle(true));
    client.once('connect', () => settle(true));
    client.once('error', (error: NodeJS.ErrnoException) => settle(error.code !== 'ECONNREFUSED' && error.code !== 'ENOENT'));
  });
}

async function renameNoReplace(runtimeDirectory: string, source: string, destination: string): Promise<'renamed' | 'destination_exists' | 'unsupported' | 'failed'> {
  return new Promise((resolveResult) => {
    const child = spawn('python3', [HELPER], { cwd: runtimeDirectory, stdio: ['pipe', 'pipe', 'ignore'], env: {} });
    let output = '';
    let outputBytes = 0;
    let settled = false;
    const finish = (result: 'renamed' | 'destination_exists' | 'unsupported' | 'failed') => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      resolveResult(result);
    };
    const deadline = setTimeout(() => { child.kill('SIGKILL'); finish('failed'); }, 2_000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      outputBytes += Buffer.byteLength(chunk, 'utf8');
      if (outputBytes > 1_024) { child.kill('SIGKILL'); finish('failed'); return; }
      output += chunk;
    });
    child.once('error', () => finish('failed'));
    child.stdin.on('error', () => { child.kill('SIGKILL'); finish('failed'); });
    child.once('close', (status) => {
      if (status !== 0 || outputBytes > 1_024) return finish('failed');
      try {
        const value: unknown = JSON.parse(output);
        if (typeof value !== 'object' || value === null || Object.keys(value).join(',') !== 'status') return finish('failed');
        const result = (value as { status?: unknown }).status;
        finish(result === 'renamed' || result === 'destination_exists' || result === 'unsupported' || result === 'failed' ? result : 'failed');
      } catch { finish('failed'); }
    });
    child.stdin.end(`${JSON.stringify({ protocolVersion: 1, runtimeDirectory, source, destination })}\n`);
  });
}

async function removeMarker(path: string): Promise<void> {
  await unlink(join(path, 'metadata.json'));
  await rmdir(path);
}

async function claimMarker(runtimeDirectory: string, marker: string): Promise<{ parent: string; directory: string } | undefined> {
  const parent = await mkdtemp(join(runtimeDirectory, '.session-owner-claim-'));
  const directory = join(parent, 'owner');
  try {
    await rename(marker, directory);
    return { parent, directory };
  } catch (error) {
    await rmdir(parent);
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function prepareStaleSocket(runtimeDirectory: string, socketPath: string, ids: AuthBridgeRuntimeIds): Promise<void> {
  const marker = markerPath(runtimeDirectory, socketPath);
  const claim = await claimMarker(runtimeDirectory, marker);
  let quarantine: string | undefined;
  let quarantined: string | undefined;
  let moved = false;
  try {
    let socket: OwnedSocket | undefined;
    try { socket = await assertSocket(socketPath, ids); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (!socket) {
      // Another publisher may have written its marker but not linked its socket.
      // Absence is not proof of staleness: the catch restores the claim without overwrite.
      if (claim) invalid();
      return;
    }
    if (!claim) invalid();
    const owner = await readMarker(claim.directory, ids);
    if (!matches(owner, socket) || await socketIsActive(socketPath)) invalid();
    quarantine = await mkdtemp(join(runtimeDirectory, `.${basename(socketPath)}.stale-`));
    quarantined = join(quarantine, 'socket');
    await rename(socketPath, quarantined);
    moved = true;
    const current = await assertSocket(quarantined, ids);
    if (!matches(owner, current)) invalid();
    await unlink(quarantined);
    moved = false;
    await rmdir(quarantine);
    quarantine = undefined;
    await discardClaim(claim);
  } catch (error) {
    if (moved && quarantined) {
      moved = await renameNoReplace(runtimeDirectory, quarantined, socketPath) !== 'renamed';
    }
    if (!moved && quarantine) {
      try { await rmdir(quarantine); } catch { /* retain unexpected contents */ }
    }
    if (claim) {
      try { await restoreClaim(runtimeDirectory, claim, marker); } catch { /* retain claimed replacement */ }
    }
    throw error;
  }
}

async function discardClaim(claim: { parent: string; directory: string }): Promise<void> {
  await removeMarker(claim.directory);
  await rmdir(claim.parent);
}

async function restoreClaim(runtimeDirectory: string, claim: { parent: string; directory: string }, marker: string): Promise<void> {
  if (await renameNoReplace(runtimeDirectory, claim.directory, marker) !== 'renamed') invalid();
  await rmdir(claim.parent);
}

async function removeOwnedPublication(runtimeDirectory: string, socketPath: string, owned: OwnedSocket, ids: AuthBridgeRuntimeIds): Promise<void> {
  const quarantine = await mkdtemp(join(runtimeDirectory, `.${basename(socketPath)}.close-`));
  const quarantined = join(quarantine, 'socket');
  let moved = false;
  let failure: unknown;
  try {
    await rename(socketPath, quarantined);
    moved = true;
    const current = await lstat(quarantined, { bigint: true });
    if (current.isSocket() && current.uid === owned.uid && current.dev === owned.dev && current.ino === owned.ino) {
      await unlink(quarantined);
      moved = false;
    } else {
      if (await renameNoReplace(runtimeDirectory, quarantined, socketPath) === 'renamed') moved = false;
      invalid();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') failure = error;
  }
  if (!moved) {
    try { await rmdir(quarantine); } catch (error) { failure ??= error; }
  }
  const marker = markerPath(runtimeDirectory, socketPath);
  const claim = await claimMarker(runtimeDirectory, marker);
  if (!claim) invalid();
  try {
    const owner = await readMarker(claim.directory, ids);
    if (!matches(owner, owned)) invalid();
    await discardClaim(claim);
  } catch (error) {
    try { await restoreClaim(runtimeDirectory, claim, marker); } catch { /* retain claimed replacement */ }
    failure ??= error;
  }
  if (failure) throw failure;
}

export async function startAuthBridgeUds(input: {
  server: Server;
  config: AuthBridgeConfig;
  ids: AuthBridgeRuntimeIds;
}): Promise<() => Promise<void>> {
  const runtimeDirectory = dirname(input.config.socketPath);
  if (
    resolve(input.config.socketPath) !== input.config.socketPath
    || resolve(runtimeDirectory) !== runtimeDirectory
    || !input.config.socketPath.startsWith(`${runtimeDirectory}/`)
  ) invalid();
  process.umask(0o007);
  await assertRuntimeDirectory(runtimeDirectory, input.ids);
  await prepareStaleSocket(runtimeDirectory, input.config.socketPath, input.ids);
  const privateDirectory = await mkdtemp(join(runtimeDirectory, '.session-private-'));
  const privateSocket = join(privateDirectory, 'socket');
  try {
    await new Promise<void>((resolveListen, rejectListen) => {
      input.server.once('error', rejectListen);
      input.server.listen({ path: privateSocket }, () => {
        input.server.off('error', rejectListen);
        resolveListen();
      });
    });
    await chown(privateSocket, input.ids.appUid, input.ids.socketGid);
    await chmod(privateSocket, 0o660);
    const owned = await assertSocket(privateSocket, input.ids);
    const marker = markerPath(runtimeDirectory, input.config.socketPath);
    await mkdir(marker, { mode: 0o700 });
    await writeFile(join(marker, 'metadata.json'), JSON.stringify(record(owned)), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    await link(privateSocket, input.config.socketPath);
    const published = await assertSocket(input.config.socketPath, input.ids);
    if (published.dev !== owned.dev || published.ino !== owned.ino) invalid();
    await unlink(privateSocket);
    await rmdir(privateDirectory);
    return async () => {
      await new Promise<void>((resolveClose, rejectClose) => input.server.close((error) => error ? rejectClose(error) : resolveClose()));
      await removeOwnedPublication(runtimeDirectory, input.config.socketPath, published, input.ids);
    };
  } catch (error) {
    await new Promise<void>((resolveClose) => input.server.close(() => resolveClose()));
    try { await unlink(privateSocket); } catch { /* private state is inspected */ }
    throw error;
  }
}
