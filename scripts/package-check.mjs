import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

const backend = process.argv[2] ?? '/opt/snapotter';
const root = await mkdtemp('/tmp/snapotter-check-');
const data = join(root, 'data');
const receipt = join(root, 'receipt.json');
await mkdir(data, { mode: 0o700 });
let socket;
let child;
let attempt = 0;
const http = path => fetch(`http://acde.local${path}`, {
  unix: socket, signal: AbortSignal.timeout(2_000),
});

async function boot() {
  attempt++;
  // Dopame creates a fresh socket directory for each backend launch.
  const sockets = await mkdtemp(join(root, 'sockets-'));
  socket = join(sockets, '1349.sock');
  child = Bun.spawn(['bun', '--preload', join(backend, 'src/acde-listen.js'), join(backend, 'src/server.js')], {
    cwd: data, detached: true,
    env: { ...process.env, ACDE_APP_DATA: data, ACDE_APP_SOCKETS: sockets, PORT: '1349' },
    stdout: Bun.file(join(root, `server-${attempt}.log`)),
    stderr: Bun.file(join(root, `services-${attempt}.log`)),
  });
  const deadline = Date.now() + 90_000;
  let readiness = 'waiting for the socket';
  while (child.exitCode === null && Date.now() < deadline) {
    try {
      const response = await http('/api/v1/readyz');
      const state = await response.json();
      if (response.ok && state.ok) return;
      readiness = `HTTP ${response.status}: ${JSON.stringify(state)}`;
    } catch (error) { readiness = error.message; }
    await Bun.sleep(250);
  }
  throw new Error(`Backend ${attempt} did not become ready (exit ${child.exitCode}): ${readiness}`);
}

async function stop(processGroup) {
  // acdev sends SIGTERM to the backend and its process group on window close.
  process.kill(processGroup ? -child.pid : child.pid, 'SIGTERM');
  let timer;
  try {
    const exit = await Promise.race([child.exited, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('SnapOtter did not shut down within 8 seconds.')), 8_000);
    })]);
    assert.equal(exit, 0, 'Expected clean backend exit');
    await assert.rejects(stat(join(data, 'postgres/postmaster.pid')), { code: 'ENOENT' });
  } finally { clearTimeout(timer); }
}

try {
  await boot();
  const acceptance = Bun.spawn(['bun', '/tests/acceptance.mjs', socket, backend], {
    env: { ...process.env, SNAPOTTER_RESTART_RECEIPT: receipt }, stdout: 'inherit', stderr: 'inherit',
  });
  assert.equal(await acceptance.exited, 0, 'Core acceptance failed');
  await stop(true);
  console.log('PASS backend and native services exit after a group SIGTERM');
  await boot();
  const { url, zip } = JSON.parse(await readFile(receipt, 'utf8'));
  const response = await http(url);
  assert.equal(response.status, 200);
  assert(Buffer.from(await response.arrayBuffer()).equals(Buffer.from(zip, 'base64')),
    'The batch artifact changed after restart');
  await stop(false);
  console.log('PASS close and reopen: previously generated ZIP is unchanged');
} catch (error) {
  for (const name of [`server-${attempt}.log`, `services-${attempt}.log`]) {
    const file = Bun.file(join(root, name));
    if (await file.exists()) {
      const tail = await file.slice(-4096).text();
      console.error(`--- ${name} ---\n${tail}`);
    }
  }
  throw error;
} finally {
  if (child?.exitCode === null) {
    try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    await child.exited;
  }
}
