import {createHash} from 'node:crypto';

const FORMAT = /^[A-Za-z0-9_-]{43}$/;
const WORKER = 'CSADI-Linux';

const proofHash = proof => {
  if (typeof proof !== 'string' || !FORMAT.test(proof)) return null;
  const secret = Buffer.from(proof, 'base64url');
  // Canonical encoding: aliases, non-exact lengths, and whitespace are not accepted.
  if (secret.length !== 32 || secret.toString('base64url') !== proof) return null;
  return createHash('sha256').update(secret).digest('hex');
};

// Platform-owned query capability. Do not use this auth mechanism on public Family
// routes; enable the result route only over the separately enrolled private ingress.
export function createPostgresBlenderAuthenticator({sql}) {
  if (typeof sql !== 'function') throw new Error('Canvas SQL connection required');
  return async function authenticatePrivateWorker(proof) {
    const digest = proofHash(proof);
    if (!digest) return null;
    const [record] = await sql`
      SELECT id FROM canvas_blender_enrollments
      WHERE worker_subject = ${WORKER}
        AND callback_token_sha256 = ${digest}
        AND revoked_at IS NULL
    `;
    return record ? {id: record.id, active: true} : null;
  };
}

// Enrollment administrative tooling may compute/store the digest, never the bearer.
// Rotation MUST create a new enrollment id and revoke the old id atomically; the
// DB permits no in-place changes to a set digest. Existing leases then fail closed.
export function hashBlenderCallbackProof(proof) {
  const digest = proofHash(proof);
  if (!digest) throw new Error('Expected canonical 32-byte base64url secret');
  return digest;
}
