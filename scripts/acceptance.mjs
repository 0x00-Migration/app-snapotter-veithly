import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const [socket, backend = resolve(import.meta.dirname, '..')] = process.argv.slice(2);
const usage = 'Usage: bun scripts/acceptance.mjs /path/to/backend.sock [built-backend-dir]\n'
  + 'The backend directory must contain .stage/native/commands and .stage/runtime/apps/api.';
if (!socket || socket === '--help' || process.argv.length > 4) {
  console.error(usage);
  process.exit(socket === '--help' ? 0 : 2);
}

const stage = resolve(backend, '.stage');
const commands = join(stage, 'native', 'commands');
const origin = 'http://acde.local';
const api = '/api/v1';
const nonce = `acceptance-${randomUUID().slice(0, 8)}`;
const dir = await mkdtemp(join(tmpdir(), 'snapotter-acceptance-'));
let step = 'backend health';

function run(name, ...args) {
  return execFileSync(join(commands, name), args, { encoding: 'utf8', timeout: 30_000 });
}

async function request(path, options) {
  const response = await fetch(origin + path, {
    unix: socket, redirect: 'error', signal: AbortSignal.timeout(120_000), ...options,
  });
  if (!response.ok) {
    throw new Error(`${options?.method ?? 'GET'} ${path}: HTTP ${response.status} ${(await response.text()).slice(0, 800)}`);
  }
  return response;
}

function post(tool, files, settings, jobId) {
  const body = new FormData();
  body.set('settings', JSON.stringify(settings));
  if (jobId) body.set('clientJobId', jobId);
  for (const { path, type, bytes } of files) {
    body.append('file', new Blob([bytes], { type }), basename(path));
  }
  return request(`${api}/tools/${tool}`, { method: 'POST', body });
}

async function progress(jobId, type, onEvent = () => {}) {
  const response = await request(`${api}/jobs/${jobId}/progress`, {
    headers: { accept: 'text/event-stream' },
  });
  assert.match(response.headers.get('content-type') ?? '', /^text\/event-stream\b/);
  // The upstream route emits JSON as `data: ...\n\n`; chunks can split any frame.
  let pending = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    pending += chunk;
    let end;
    while ((end = pending.indexOf('\n\n')) >= 0) {
      const frame = pending.slice(0, end);
      pending = pending.slice(end + 2);
      if (!frame.startsWith('data: ')) continue;
      const event = JSON.parse(frame.slice(6));
      if (event.type === 'heartbeat') continue;
      assert.equal(event.type, type);
      assert.equal(event.jobId, jobId);
      onEvent(event);
      const status = type === 'batch' ? event.status : event.phase;
      assert.notEqual(status, 'failed', `Job failed: ${JSON.stringify(event)}`);
      if (status === 'completed' || status === 'complete') return event;
    }
  }
  throw new Error(`Progress stream for ${jobId} closed without a successful terminal frame`);
}

async function download(result, type) {
  assert.equal(typeof result?.downloadUrl, 'string', 'Missing result downloadUrl');
  assert(result.downloadUrl.startsWith(`${api}/download/`), `Unexpected download URL: ${result.downloadUrl}`);
  const response = await request(result.downloadUrl);
  assert.equal(response.headers.get('content-type')?.split(';')[0], type);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert(bytes.length > 0, 'Download was empty');
  assert.equal(bytes.length, result.processedSize, 'Downloaded size disagrees with the reported size');
  return bytes;
}

async function convert(tool, files, settings, type) {
  const response = await post(tool, files, settings);
  let result = await response.json();
  if (response.status === 202) {
    assert.equal(result.async, true);
    assert.equal(typeof result.jobId, 'string');
    result = (await progress(result.progressJobId ?? result.jobId, 'single')).result;
  }
  return download(result, type);
}

async function fixture(name, type, generate) {
  const path = join(dir, `${nonce}-${name}`);
  await generate(path);
  return { path, type, bytes: await readFile(path) };
}

function onePagePdf(width) {
  const content = '0.15 0.45 0.75 rg\n36 36 120 80 re f\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} 400] /Resources << >> /Contents 4 0 R >>`,
    `<< /Length ${content.length} >>\nstream\n${content}endstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const xref = ['0000000000 65535 f \n'];
  for (const [index, object] of objects.entries()) {
    xref.push(`${String(pdf.length).padStart(10, '0')} 00000 n \n`);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  return `${pdf}xref\n0 ${xref.length}\n${xref.join('')}trailer\n<< /Root 1 0 R /Size ${xref.length} >>\nstartxref\n${pdf.length}\n%%EOF\n`;
}

function probe(path) {
  return JSON.parse(run('ffprobe', '-v', 'error', '-count_frames', '-select_streams', 'v:0',
    '-show_entries', 'format=format_name,duration:stream=codec_name,width,height,nb_read_frames',
    '-of', 'json', path));
}

async function assertWebp(bytes, output, width, height) {
  await writeFile(output, bytes);
  const stream = probe(output).streams?.[0];
  assert.deepEqual([stream?.codec_name, stream?.width, stream?.height, Number(stream?.nb_read_frames)],
    ['webp', width, height, 1], `Expected one decodable ${width}x${height} WebP frame in ${basename(output)}`);
}

try {
  assert.equal((await (await request(`${api}/health`)).json()).status, 'healthy');

  step = 'PNG to WebP';
  const png = (name, size) => fixture(name, 'image/png', path =>
    run('ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=1`,
      '-frames:v', '1', '-threads', '1', path));
  const first = await png('first.png', '640x360');
  const webpSettings = { format: 'webp', quality: 72 };
  const webp = await convert('image/convert', [first], webpSettings, 'image/webp');
  await assertWebp(webp, join(dir, 'single.webp'), 640, 360);
  assert(webp.length <= first.bytes.length * 0.8, `Expected ≥20% smaller: ${first.bytes.length} → ${webp.length} bytes`);
  console.log(`PASS ${step}: ${first.bytes.length} → ${webp.length} bytes`);

  step = 'PDF merge';
  const page1 = await fixture('page-1.pdf', 'application/pdf', path => writeFile(path, onePagePdf(280)));
  const page2 = await fixture('page-2.pdf', 'application/pdf', path => writeFile(path, onePagePdf(360)));
  const merged = join(dir, 'merged.pdf');
  await writeFile(merged, await convert('pdf/merge-pdf', [page1, page2], {}, 'application/pdf'));
  assert.equal(run('qpdf', '--show-npages', merged).trim(), '2');
  const { pages, qpdf } = JSON.parse(run('qpdf', '--json', '--json-key=pages', '--json-key=qpdf', merged));
  assert.deepEqual(pages.map(page => qpdf[1][`obj:${page.object}`].value['/MediaBox'][2]), [280, 360]);
  console.log(`PASS ${step}: 2 pages in upload order`);

  step = 'MP4 to WebM';
  const source = await fixture('clip.mp4', 'video/mp4', path =>
    run('ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=12',
      '-t', '1.5', '-c:v', 'mpeg4', '-pix_fmt', 'yuv420p', path));
  const output = join(dir, 'clip.webm');
  await writeFile(output, await convert('video/convert-video', [source], { format: 'webm' }, 'video/webm'));
  const { streams: [video], format } = probe(output);
  assert(format.format_name.split(',').includes('webm'), `Unexpected format: ${format.format_name}`);
  assert.deepEqual([video.codec_name, video.width, video.height, Number(video.nb_read_frames)], ['vp9', 320, 180, 18]);
  assert(Math.abs(Number(format.duration) - 1.5) < 0.15, `Unexpected video duration: ${format.duration}`);
  console.log(`PASS ${step}: VP9 at 320×180, 18 frames, ${format.duration}s`);

  step = 'batch WebP + SSE + ZIP';
  const requireApi = createRequire(join(stage, 'runtime/apps/api/package.json'));
  const { unzipSync } = requireApi('fflate');
  const second = await png('second.png', '768x432');
  const batchId = `${nonce}-${randomUUID()}`;
  const processing = [];
  const [terminal, batchResponse] = await Promise.all([
    progress(batchId, 'batch', event => {
      if (event.status === 'processing') processing.push(event);
    }),
    // Connect with a fresh clientJobId before uploading so a fast batch cannot leave only terminal replay.
    Bun.sleep(150).then(() => post('image/convert/batch', [first, second], webpSettings, batchId)),
  ]);
  assert(processing.some(e => e.totalFiles === 2 && e.completedFiles >= 0 && e.completedFiles < 2 && e.failedFiles === 0),
    `No nonterminal batch work observed: ${JSON.stringify(processing)}`);
  assert.deepEqual([terminal.totalFiles, terminal.completedFiles, terminal.failedFiles], [2, 2, 0]);
  assert.deepEqual(terminal.errors, []);
  assert.equal(terminal.result?.jobId, batchId);
  const archive = await download(terminal.result, 'application/zip');
  if (batchResponse.status === 202) {
    assert.deepEqual(await batchResponse.json(), { jobId: batchId, async: true });
  } else {
    assert.equal(batchResponse.headers.get('content-type'), 'application/zip');
    assert.equal(batchResponse.headers.get('x-job-id'), batchId);
    assert(Buffer.from(await batchResponse.arrayBuffer()).equals(archive), 'POST ZIP disagrees with terminal download');
  }
  const entries = unzipSync(archive);
  const names = [first, second].map(item => basename(item.path, '.png') + '.webp');
  assert.deepEqual(Object.keys(entries).sort(), [...names].sort());
  assert.deepEqual(terminal.result.fileResults, { 0: names[0], 1: names[1] });
  await assertWebp(entries[names[0]], join(dir, names[0]), 640, 360);
  await assertWebp(entries[names[1]], join(dir, names[1]), 768, 432);
  console.log(`PASS ${step}: processing → completed; 2 decodable WebPs in ${archive.length}-byte ZIP`);
  if (process.env.SNAPOTTER_RESTART_RECEIPT) {
    await writeFile(process.env.SNAPOTTER_RESTART_RECEIPT, JSON.stringify({
      url: terminal.result.downloadUrl,
      zip: archive.toString('base64'),
    }));
  }
} catch (error) {
  console.error(`FAIL ${step}: ${error.stack ?? error}`);
  process.exitCode = 1;
} finally {
  await rm(dir, { recursive: true, force: true });
}
