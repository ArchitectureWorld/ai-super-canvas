import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const args = process.argv.slice(2);
assert.equal(args.length, 2, 'usage: --image IMAGE');
assert.equal(args[0], '--image', 'usage: --image IMAGE');
const image = args[1];
const docker = (args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 30000, maxBuffer: 65536 });
let container;
try {
  container = docker(['create', '--network', 'none', '--env',
    'DATABASE_URL=postgres://fixture:fixture@127.0.0.1:5432/fixture', image]).trim();
  const inspection = JSON.parse(docker(['inspect', container]))[0];
  assert.equal(inspection.HostConfig.NetworkMode, 'none');
  assert.equal(Object.keys(inspection.HostConfig.PortBindings ?? {}).length, 0);
  docker(['start', container]);
  const probe = `
    const health = await fetch('http://127.0.0.1:3000/api/health', { signal: AbortSignal.timeout(1000) });
    const ready = await fetch('http://127.0.0.1:3000/api/ready', { signal: AbortSignal.timeout(3000) });
    process.stdout.write(JSON.stringify({ uid: process.getuid(), gid: process.getgid(),
      health: health.status, ready: ready.status, cacheControl: ready.headers.get('cache-control'),
      body: await ready.json() }));
  `;
  let observation;
  const deadline = Date.now() + 30000;
  do {
    const result = spawnSync('docker', ['exec', container, 'node', '--input-type=module', '-e', probe], {
      encoding: 'utf8', timeout: 6000, maxBuffer: 65536,
    });
    if (result.status === 0) {
      observation = JSON.parse(result.stdout);
      break;
    }
    await delay(200);
  } while (Date.now() < deadline);
  assert.deepEqual(observation, {
    uid: 1000, gid: 1000, health: 200, ready: 503, cacheControl: 'no-store',
    body: { status: 'not-ready', database: 'unavailable', federation: 'unavailable' },
  });
  process.stdout.write('CANVAS_INTERNAL_LIVENESS_AND_FAIL_CLOSED_READINESS_VALID\n');
} finally {
  if (container) docker(['rm', '--force', container]);
}
