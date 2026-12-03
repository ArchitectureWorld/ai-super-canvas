import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const image = 'ai-super-canvas-auth-bridge:task3-fix';

function command(file, args, options = {}) {
  return execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options });
}

test('auth bridge runner is a bundled non-TCP UID1000 UDS runtime', () => {
  assert.match(command('docker', ['build', '--call=targets', '.']), /^runner \(default\)\s*$/m);
  command('docker', ['build', '--target', 'auth-bridge-runner', '--tag', image, '.']);
  const config = JSON.parse(command('docker', ['image', 'inspect', image, '--format', '{{json .Config}}']));
  assert.equal(config.ExposedPorts, undefined);
  assert.deepEqual(config.Entrypoint, ['node', '/app/server.mjs']);
  const fixture = readFileSync(new URL('./federation-auth-bridge-runtime-fixture.mjs', import.meta.url), 'utf8');
  const container = command('docker', ['create', '--network', 'none', '--entrypoint', 'node', image,
    '--input-type=module', '-e', fixture]).trim();
  assert.match(container, /^[a-f0-9]{64}$/);
  try {
    console.log(command('docker', ['start', '--attach', container], { timeout: 60_000 }));
    const state = JSON.parse(command('docker', ['inspect', container, '--format', '{{json .State}}']));
    assert.equal(state.Running, false);
    assert.equal(state.ExitCode, 0);
  } finally {
    command('docker', ['rm', '--force', container]);
  }
});
