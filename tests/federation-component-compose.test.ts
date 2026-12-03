import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

describe('internal Canvas component Compose', () => {
  it('renders no host listeners or local/fake authority and mounts only a readonly credential', () => {
    const rendered = JSON.parse(execFileSync('docker', ['compose', '-f', 'compose.yaml', 'config', '--format', 'json'], {
      encoding: 'utf8', timeout: 10000,
      env: {
        ...process.env,
        POSTGRES_PASSWORD: 'compose-test-only-password',
        CANVAS_FEDERATION_CREDENTIAL_FILE: '/tmp/compose-test-only/canvas.token',
        FAMILY_FEDERATION_NETWORK: 'compose-test-private-family',
        // Old environment variables must not restore a direct listener or fake identity.
        APP_BIND_ADDRESS: '0.0.0.0', APP_PORT: '19999', AUTH_MODE: 'local',
        APP_OWNER_ID: 'legacy-owner', AI_DEFAULT_MODEL: 'deterministic-v1',
      },
    }));
    const app = rendered.services.app;
    expect(app.ports).toBeUndefined();
    expect(app.user).toBe('1000:1000');
    expect(app.profiles).toBeUndefined();
    for (const key of ['AUTH_MODE', 'APP_OWNER_ID', 'AI_DEFAULT_MODEL', 'AI_AVAILABLE_MODELS', 'OPENAI_API_KEY', 'OPENAI_MODEL']) {
      expect(app.environment).not.toHaveProperty(key);
    }
    expect(app.environment.FAMILY_AI_FEDERATION_ORIGIN).toBe('http://family:8790');
    expect(app.environment.FAMILY_AI_FEDERATION_CREDENTIAL_PATH).toBe('/run/credentials/canvas-federation.token');
    expect(app.volumes).toEqual([expect.objectContaining({
      type: 'bind', source: '/tmp/compose-test-only/canvas.token',
      target: '/run/credentials/canvas-federation.token', read_only: true,
    })]);
    expect(app.healthcheck.test.join(' ')).toContain('/api/ready');
    expect(app.healthcheck.test.join(' ')).not.toContain('/api/health');
    expect(rendered.services.postgres.ports).toBeUndefined();
    expect(rendered.networks.database.internal).toBe(true);
    expect(rendered.networks.federation).toMatchObject({ external: true, name: 'compose-test-private-family' });
  });
});
