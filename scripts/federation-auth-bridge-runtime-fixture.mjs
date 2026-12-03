// Executed inside a disposable --network none image; never uses host credentials.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

const directory = '/run/canvas-federation-auth';
const socketPath = `${directory}/session.sock`;
const marker = `${directory}/.session.sock.owner`;
const sentinel = 'runtime-secret-sentinel-123456';
const credentialPath = '/tmp/service.token';
const children = new Set();

async function absent(path) {
  await assert.rejects(fs.lstat(path), { code: 'ENOENT' });
}

async function bounded(promise) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('RUNTIME_DEADLINE')), 7000);
    })]);
  } finally { clearTimeout(timer); }
}

async function start() {
  const child = spawn(process.execPath, ['/app/server.mjs'], {
    env: { PATH: process.env.PATH, FAMILY_SERVICE_CREDENTIAL_PATH: credentialPath },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.add(child);
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const exited = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => { children.delete(child); resolve({ code, signal }); });
  });
  await bounded((async () => {
    for (;;) {
      assert.equal(child.exitCode, null, 'bundle exited before publishing UDS');
      try {
        if ((await fs.lstat(socketPath)).isSocket()
          && !(await fs.readdir(directory)).some((name) => name.startsWith('.session-private-'))
          && (await request('/not-found')).status === 404) break;
      } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ECONNREFUSED') throw error;
      }
      await delay(20);
    }
  })());
  return {
    async stop(signal = 'SIGTERM', expectedCode = 0) {
      child.kill(signal);
      const result = await bounded(exited);
      if (signal === 'SIGKILL') assert.equal(result.signal, 'SIGKILL');
      else assert.equal(result.code, expectedCode);
      assert.equal(output, '', 'bundle must emit no raw errors or credential material');
      assert.equal(output.includes(sentinel), false);
    },
  };
}

async function request(path) {
  return bounded(new Promise((resolve, reject) => {
    const request = http.get({ socketPath, path, headers: { 'x-canvas-original-method': 'GET' } }, (response) => {
      response.resume();
      response.once('end', () => resolve({ status: response.statusCode, headers: response.headers }));
    });
    request.once('error', reject);
  }));
}

try {
  assert.equal(process.getuid(), 1000);
  assert.equal(process.getgid(), 1000);
  assert.ok(process.getgroups().includes(2001));
  const runtime = await fs.lstat(directory);
  assert.deepEqual([runtime.uid, runtime.gid, runtime.mode & 0o777], [1000, 2001, 0o750]);
  await absent('/app/node_modules');
  await fs.access('/app/rename_noreplace.py');
  await fs.writeFile(credentialPath, sentinel, { mode: 0o600 });

  const first = await start();
  const published = await fs.lstat(socketPath);
  assert.deepEqual([published.uid, published.gid, published.mode & 0o777], [1000, 2001, 0o660]);
  assert.equal((await request('/not-found')).status, 404);
  const denied = await request('/session');
  assert.equal(denied.status, 401);
  assert.equal(denied.headers['x-canvas-family-clear-state'], 'none');
  assert.equal((await request('/ready')).status, 503);
  for (const protocol of ['tcp', 'tcp6']) {
    const rows = (await fs.readFile(`/proc/net/${protocol}`, 'utf8')).trim().split('\n').slice(1);
    assert.equal(rows.some((row) => row.trim().split(/\s+/)[3] === '0A'), false);
  }
  await first.stop();
  await absent(socketPath);
  await absent(marker);
  console.log('PASS bundled UID1000 HTTP-over-UDS startup, no TCP, fail-closed readiness, SIGTERM cleanup');

  const crashed = await start();
  await crashed.stop('SIGKILL');
  const recovered = await start();
  await recovered.stop();
  console.log('PASS bundled marked-stale restart');

  for (const kind of ['file', 'symlink', 'directory', 'socket']) {
    const bridge = await start();
    const ownedPath = `${directory}/saved-owned`;
    await fs.rename(socketPath, ownedPath);
    let replacementServer;
    const replacementPath = `${directory}/replacement-private`;
    if (kind === 'file') await fs.writeFile(socketPath, 'replacement-sentinel');
    if (kind === 'symlink') await fs.symlink('replacement-target', socketPath);
    if (kind === 'directory') await fs.mkdir(socketPath);
    if (kind === 'socket') {
      replacementServer = http.createServer((_, response) => { response.writeHead(204); response.end(); });
      await new Promise((done) => replacementServer.listen(replacementPath, done));
      await fs.chown(replacementPath, 1000, 2001);
      await fs.chmod(replacementPath, 0o660);
      await fs.link(replacementPath, socketPath);
    }
    const replacement = await fs.lstat(socketPath);
    await bridge.stop('SIGTERM', 1);
    const restored = await fs.lstat(socketPath);
    assert.deepEqual([restored.dev, restored.ino, restored.mode], [replacement.dev, replacement.ino, replacement.mode]);
    if (kind === 'socket') {
      assert.equal((await request('/')).status, 204);
      await new Promise((done) => replacementServer.close(done));
    }
    if (kind === 'directory') await fs.rmdir(socketPath);
    else await fs.unlink(socketPath);
    await fs.unlink(ownedPath);
    await absent(marker);
    console.log(`PASS bundled NOREPLACE helper restores ${kind} replacement`);
  }
  assert.deepEqual(await fs.readdir(directory), []);
} finally {
  for (const child of children) child.kill('SIGKILL');
}
