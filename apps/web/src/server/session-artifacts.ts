import 'server-only';

import type { ActorContext } from '@ai-super-canvas/core';
import type { ControlPlaneRepository } from '@ai-super-canvas/db';
import { z } from 'zod';

export const createSessionArtifactRequestSchema = z.object({
  runId: z.uuid(),
  idempotencyKey: z.string().trim().min(8).max(160),
  fileName: z.string().trim().min(1).max(255).regex(/^[^/\\]+$/),
  mediaType: z.string().trim().min(3).max(127),
  sensitivity: z.string().trim().min(1).max(40),
  content: z.string().min(1).max(1_000_000),
}).strict();

export async function createSessionArtifact(
  repository: Pick<ControlPlaneRepository, 'createSessionArtifact'>,
  actor: ActorContext,
  sessionId: string,
  raw: z.output<typeof createSessionArtifactRequestSchema>,
) {
  const input = createSessionArtifactRequestSchema.parse(raw);
  const stored = await repository.createSessionArtifact({ actor, sessionId, ...input });
  return { schemaVersion: 'canvas-artifact/1.0' as const, ...stored };
}
