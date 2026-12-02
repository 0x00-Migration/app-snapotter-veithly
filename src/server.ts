import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const payload = resolve(import.meta.dir, '../.stage');
const data = process.env.ACDE_APP_DATA;
const sockets = process.env.ACDE_APP_SOCKETS;
if (!data || !sockets) throw new Error('SnapOtter must run with app-private data and sockets.');
if (process.platform !== 'linux' || process.arch !== 'x64') {
  throw new Error('The SnapOtter package targets Dopame OS on Linux x86_64.');
}

const native = join(payload, 'native');
const pg = join(native, 'usr/lib/postgresql/17/bin');
const bin = join(native, 'commands');
const postgres = join(data, 'postgres');
const queue = join(data, 'queue');
const valkeySocket = join(sockets, 'valkey.sock');
const mediaTmp = join(data, 'tmp');
const postgresEnv = { ...process.env, LD_LIBRARY_PATH: join(native, 'lib'), LC_ALL: 'C' };
const children: ReturnType<typeof Bun.spawn>[] = [];
let stopping = false;
let closeApi: ((signal: string) => Promise<void>) | undefined;
let database: ReturnType<typeof Bun.spawn> | undefined;

async function stop(signal: string, code = 0) {
  if (stopping) return;
  stopping = true;
  // The runtime can signal the whole group at once. If Valkey has already
  // stopped, upstream's BullMQ cleanup may keep waiting for it to reconnect.
  try {
    if (closeApi) await Promise.race([closeApi(signal), Bun.sleep(400)]);
  } catch (error) {
    console.error('[snapotter] API shutdown:', error instanceof Error ? error.message : String(error));
  }
  // Reserve most of the runtime's shutdown window for the database checkpoint.
  if (database?.exitCode === null) database.kill('SIGINT'); // PostgreSQL fast shutdown
  for (const child of children) if (child !== database && child.exitCode === null) child.kill('SIGTERM');
  const nativeStopped = Promise.all(children.map(child => child.exited));
  const clean = await Promise.race([nativeStopped.then(() => true), Bun.sleep(5500).then(() => false)]);
  if (!clean) {
    console.error('[snapotter] Timed out waiting for native services to stop.');
    for (const child of children) if (child.exitCode === null) child.kill('SIGKILL');
    await Promise.race([nativeStopped, Bun.sleep(500)]);
  }
  process.exit(clean ? code : 1);
}
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => void stop(signal));

function start(program: string, args: string[], env = process.env) {
  const child = Bun.spawn([program, ...args], { env, stdout: 'inherit', stderr: 'inherit' });
  children.push(child);
  void child.exited.then((code) => {
    if (stopping) return;
    console.error(`[snapotter] ${program} exited (${code}); restarting the app backend.`);
    void stop('child exit', 1);
  });
  return child;
}

async function ready(program: string, args: string[], env = process.env) {
  const deadline = Date.now() + 25_000;
  do {
    try { await run(program, args, { env, timeout: 1200 }); return; }
    catch (error) {
      if (Date.now() >= deadline) throw new Error(`${program} did not become ready`, { cause: error });
      await Bun.sleep(150);
    }
  } while (true);
}

for (const dir of [data, queue, mediaTmp]) mkdirSync(dir, { mode: 0o700, recursive: true });
if (!existsSync(join(postgres, 'PG_VERSION'))) {
  const initial = mkdtempSync(join(data, 'postgres-init-'));
  try {
    await run(join(pg, 'initdb'), ['-D', initial, '-U', 'snapotter', '--locale=C', '-E', 'UTF8',
      '--auth-local=trust', '--auth-host=reject'], { env: postgresEnv, timeout: 60_000 });
    renameSync(initial, postgres);
  } finally { rmSync(initial, { recursive: true, force: true }); }
}

if (stopping) await new Promise(() => {});
database = start(join(pg, 'postgres'), ['-D', postgres, '-c', 'listen_addresses=', '-c', `unix_socket_directories=${sockets}`,
  '-c', 'unix_socket_permissions=0700', '-c', 'jit=off'], postgresEnv);
start(join(bin, 'valkey-server'), ['--port', '0', '--unixsocket', valkeySocket, '--unixsocketperm', '700',
  '--dir', queue, '--daemonize', 'no', '--appendonly', 'yes', '--maxmemory-policy', 'noeviction']);
await Promise.all([
  ready(join(pg, 'pg_isready'), ['-h', sockets, '-U', 'snapotter', '-d', 'postgres', '-q'], postgresEnv),
  ready(join(bin, 'valkey-cli'), ['-s', valkeySocket, 'ping']),
]);

Object.assign(process.env, {
  NODE_ENV: 'production',
  // Dopame's per-user app boundary supplies authentication for this local-only deployment.
  AUTH_ENABLED: 'false',
  DATABASE_URL: `postgres://snapotter@${encodeURIComponent(sockets)}/postgres`,
  REDIS_URL: valkeySocket,
  STORAGE_MODE: 'local',
  DATA_DIR: data,
  FILES_STORAGE_PATH: join(data, 'files'),
  WORKSPACE_PATH: join(data, 'workspace'),
  SCRATCH_PATH: join(data, 'scratch'),
  LOG_DIR: join(data, 'logs'),
  TMPDIR: mediaTmp,
  TMP: mediaTmp,
  TEMP: mediaTmp,
  PATH: `${bin}:${process.env.PATH ?? '/usr/bin:/bin'}`,
  FFMPEG_PATH: join(bin, 'ffmpeg'),
  FFPROBE_PATH: join(bin, 'ffprobe'),
  QPDF_PATH: join(bin, 'qpdf'),
  EXIFTOOL_PATH: join(bin, 'exiftool'),
  FEATURE_MANIFEST_PATH: join(payload, 'runtime/docker/feature-manifest.json'),
  SNAPOTTER_TELEMETRY: 'off',
  SNAPOTTER_ALLOW_MODEL_DOWNLOAD: 'false',
  SNAPOTTER_DOPAME: '1',
  TRUST_PROXY: 'false',
  CORS_ORIGIN: 'http://acde.local',
  CONCURRENT_JOBS: '4',
  MAX_WORKER_THREADS: '2',
});
const entry = pathToFileURL(join(payload, 'runtime/apps/api/src/index.ts')).href;
try {
  ({ shutdown: closeApi } = await import(entry));
} catch (error) {
  console.error('[snapotter] Backend failed to start:', error);
  await stop('startup failure', 1);
}
