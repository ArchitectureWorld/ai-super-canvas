import { constants } from 'node:fs';
import type { BigIntStats } from 'node:fs';
import { open } from 'node:fs/promises';

export interface CredentialReadOptions {
  currentUid?: number;
}

function invalid(): never {
  throw new Error('AUTH_BRIDGE_CREDENTIAL_INVALID');
}

function assertSafePath(path: string): void {
  if (!path.startsWith('/') || path.includes('\0')) invalid();
}

function assertMetadata(
  metadata: BigIntStats,
  currentUid: number,
): void {
  if (
    !metadata.isFile()
    || metadata.uid !== BigInt(currentUid)
    || metadata.nlink !== 1n
    || (metadata.mode & 0o777n) !== 0o600n
    || metadata.size < 16n
    || metadata.size > 4_096n
  ) invalid();
}

export async function readProtectedCredential(
  path: string,
  options: CredentialReadOptions = {},
): Promise<string> {
  assertSafePath(path);
  const currentUid = options.currentUid ?? process.getuid?.();
  if (!Number.isSafeInteger(currentUid) || currentUid === undefined || currentUid < 0) invalid();
  let file: Awaited<ReturnType<typeof open>> | undefined;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const before = await file.stat({ bigint: true });
    assertMetadata(before, currentUid);
    const bytes = Buffer.alloc(Number(before.size));
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    const after = await file.stat({ bigint: true });
    assertMetadata(after, currentUid);
    if (
      bytesRead !== bytes.length
      || before.dev !== after.dev
      || before.ino !== after.ino
      || before.size !== after.size
    ) invalid();
    if (bytes.some((byte) => byte < 0x21 || byte > 0x7e)) invalid();
    const credential = bytes.toString('ascii');
    if (!/^[\x21-\x7e]{16,4096}$/u.test(credential)) invalid();
    return credential;
  } catch (error) {
    if (error instanceof Error && error.message === 'AUTH_BRIDGE_CREDENTIAL_INVALID') throw error;
    return invalid();
  } finally {
    await file?.close();
  }
}
