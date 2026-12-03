import { beforeEach, describe, expect, it, vi } from 'vitest';

const probes = vi.hoisted(() => ({
  controlsLoaded: 0,
  catalogLoaded: 0,
  connection: vi.fn(async () => undefined),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));

vi.mock('next/navigation', () => ({ notFound: probes.notFound }));
vi.mock('next/server', () => ({ connection: probes.connection }));
vi.mock('@ai-super-canvas/ai', () => {
  probes.catalogLoaded += 1;
  return { getModelCatalog: vi.fn(() => ({ models: [], defaultModel: '' })) };
});
vi.mock('@/components/workspace-prototype', () => {
  probes.controlsLoaded += 1;
  return { WorkspacePrototype: vi.fn(() => null) };
});

describe('/legacy-prototype', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllEnvs();
    probes.controlsLoaded = 0;
    probes.catalogLoaded = 0;
    probes.connection.mockClear();
    probes.notFound.mockClear();
  });

  it('returns production not-found before importing prototype controls or catalog', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const page = await import('./page');

    await expect(page.default()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(probes.notFound).toHaveBeenCalledOnce();
    expect(probes.connection).not.toHaveBeenCalled();
    expect(probes.controlsLoaded).toBe(0);
    expect(probes.catalogLoaded).toBe(0);
  });

  it.each(['test', 'development'])('keeps the %s-only prototype available', async (nodeEnv) => {
    vi.stubEnv('NODE_ENV', nodeEnv);
    const page = await import('./page');

    await expect(page.default()).resolves.toBeTruthy();
    expect(probes.notFound).not.toHaveBeenCalled();
    expect(probes.connection).toHaveBeenCalledOnce();
  });
});
