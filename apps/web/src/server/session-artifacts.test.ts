import { describe, expect, it, vi } from 'vitest';

import {
  createSessionArtifact,
  createSessionArtifactRequestSchema,
} from './session-artifacts';

describe('Session Artifact application', () => {
  it('passes validated content to the authority repository', async () => {
    const createSessionArtifactRepository = vi.fn(async (input) => ({
      artifact: {
        schemaVersion: 'resource-ref/1.0' as const,
        system: 'super-canvas' as const,
        kind: 'artifact',
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        uri: 'ai://super-canvas/artifact/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      },
      asset: {
        schemaVersion: 'asset-ref/1.0' as const,
        asset: {
          schemaVersion: 'resource-ref/1.0' as const,
          system: 'super-canvas' as const,
          kind: 'artifact',
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          uri: 'ai://super-canvas/artifact/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        },
        fileName: input.fileName,
        mediaType: input.mediaType,
        sizeBytes: 6,
        sha256: 'a'.repeat(64),
        sensitivity: input.sensitivity,
        retrievalMode: 'capability' as const,
      },
      sessionId: input.sessionId,
      runId: input.runId,
      createdAt: '2026-08-27T03:00:00.000Z',
    }));
    const body = {
      runId: '11111111-1111-4111-8111-111111111111',
      idempotencyKey: 'artifact-one',
      fileName: '结论.md',
      mediaType: 'text/markdown',
      sensitivity: 'family-private',
      content: '结论内容',
    };
    const result = await createSessionArtifact(
      { createSessionArtifact: createSessionArtifactRepository },
      {
        accountId: '22222222-2222-4222-8222-222222222222',
        authSubject: 'local:test',
      },
      '33333333-3333-4333-8333-333333333333',
      createSessionArtifactRequestSchema.parse(body),
    );

    expect(result.schemaVersion).toBe('canvas-artifact/1.0');
    expect(createSessionArtifactRepository).toHaveBeenCalledWith(
      expect.objectContaining(body),
    );
  });

  it('rejects path-like filenames and invalid Run IDs', () => {
    const valid = {
      runId: '11111111-1111-4111-8111-111111111111',
      idempotencyKey: 'artifact-one',
      fileName: '结论.md',
      mediaType: 'text/markdown',
      sensitivity: 'family-private',
      content: '结论内容',
    };
    expect(() => createSessionArtifactRequestSchema.parse({
      ...valid,
      fileName: '../secret.md',
    })).toThrow();
    expect(() => createSessionArtifactRequestSchema.parse({
      ...valid,
      runId: 'not-a-uuid',
    })).toThrow();
  });
});
