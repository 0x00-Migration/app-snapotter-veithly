// Exercise the installed UI through acdev's semantic tree and real picker APIs.
// Run within the isolated x86_64 test machine, with a fresh acdev session.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixtures } from './fixtures.mjs';

const [project = '/pkg', sdk = join(homedir(), '.acdev/current/lib/acdev')] = process.argv.slice(2);
const { Acde } = await import(pathToFileURL(join(sdk, 'dist/driver/index.js')).href);
const stage = join(project, 'backend/.stage');
const commands = join(stage, 'native/commands');
const requireApi = createRequire(join(stage, 'runtime/apps/api/package.json'));
const { unzipSync } = requireApi('fflate');
const downloadRoot = join(process.env.XDG_DATA_HOME || join(homedir(), '.local/share'), 'acdev/places/downloads');
await mkdir(downloadRoot, { recursive: true });
const dir = await mkdtemp(join(downloadRoot, 'snapotter-test-'));
const inputs = await createFixtures(dir, commands);
const exports = join(dir, 'exported');
await mkdir(exports);
const tool = (name, ...args) => execFileSync(join(commands, name), args, { encoding: 'utf8', timeout: 30_000 });
const wait = { timeout: 35_000 };
const acde = await Acde.attach({ cwd: project, timeout: 50_000 });
const app = acde.window('snapotter');
const button = name => app.getByRole('button', { name, exact: true });
const status = text => app.getByRole('status').filter({ hasText: text });
const waitFor = locator => locator.waitFor({ state: 'visible', ...wait });
async function click(locator) {
  const result = await acde.act(await locator.ref(wait), 'click');
  assert(result.ok, `${locator}: ${result.text}`);
}

async function choose(files) {
  const label = await button('Change files').isVisible() ? 'Change files' : 'Choose files';
  await acde.chooseFiles(files);
  await click(button(label));
  await waitFor(app.getByRole('list', { name: 'Selected files' }));
}

async function save(label, name) {
  const out = join(exports, name);
  const saveButton = button(label);
  await waitFor(saveButton);
  // The decoded image can move the save controls while the result settles.
  const preview = app.getByRole('img', { name: 'Converted image preview' });
  if (await preview.count()) {
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline && !await preview.evaluate(element => element.complete)) await Bun.sleep(100);
  }
  await acde.chooseSaveFile(out);
  await click(saveButton);
  await app.getByText(/^(Saved |Conversion report saved)/).waitFor({ state: 'visible', ...wait });
  assert((await stat(out)).size > 0, `${out} should exist and be nonempty`);
  return out;
}

try {
  const workbench = app.getByRole('link', { name: 'Local workbench', exact: true });
  if (await app.getByRole('heading', { name: 'Local workbench', exact: true }).isVisible()) {
    await click(app.getByRole('link', { name: 'All SnapOtter tools', exact: true }));
  }
  await workbench.waitFor({ state: 'visible', timeout: 100_000 });
  await click(workbench);
  await waitFor(app.getByRole('heading', { name: 'Local workbench', exact: true }));
  console.log('PASS offline app launch and workbench navigation');

  await choose([inputs.image]);
  await click(button('Convert file'));
  await waitFor(status('Result ready.'));
  const image = await save('Save result', 'converted.webp');
  assert((await stat(image)).size < (await stat(inputs.image)).size * 0.8);
  assert.equal((await readFile(image)).subarray(8, 12).toString(), 'WEBP');
  const report = JSON.parse(await readFile(await save('Export job report', 'report.json'), 'utf8'));
  assert.deepEqual(report.inputs.map(x => x.name), ['sample.png']);
  assert.equal(report.output.bytes, (await stat(image)).size);
  console.log('PASS image compression, native save picker, and job report');

  await button('Compare 3 quality levels').click(wait);
  await waitFor(status('Result ready.'));
  const variants = app.getByRole('radio');
  assert.equal(await variants.count(), 3);
  await variants.nth(2).click(wait);
  const smaller = await save('Save result', 'quality-50.webp');
  assert((await stat(smaller)).size < (await stat(image)).size);
  console.log('PASS three real quality variants');

  await button('Merge PDFs').click(wait);
  await choose(inputs.pages);
  await button('Merge files').click(wait);
  const pdf = await save('Save result', 'merged.pdf');
  const merged = JSON.parse(tool('qpdf', '--json', '--json-key=pages', '--json-key=qpdf', pdf));
  const widths = merged.pages.map(page => merged.qpdf[1][`obj:${page.object}`].value['/MediaBox'][2]);
  assert.deepEqual(widths, [280, 360]);
  console.log('PASS original PDF merger and ordered output via semantic controls');

  await button('Convert video').click(wait);
  await choose([inputs.video]);
  await button('Convert file').click(wait);
  const video = await save('Save result', 'converted.webm');
  assert.equal(tool('ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', video).trim(), 'vp9');
  console.log('PASS video transcode and native save');

  await button('Convert image batch').click(wait);
  await acde.chooseFolder(dir);
  await button('Import image folder').click(wait);
  await waitFor(status('Imported 2 images'));
  await button('Start batch').click(wait);
  await waitFor(app.getByRole('progressbar', { name: 'Processing progress' }));
  const zip = await save('Save ZIP', 'images.zip');
  const names = ['sample.webp', 'second.webp'];
  assert.deepEqual(Object.keys(unzipSync(new Uint8Array(await readFile(zip)))).sort(), names);
  await acde.chooseFolder(exports);
  await button('Export images to folder').click(wait);
  await waitFor(status('Exported 2 files'));
  const folder = (await readdir(exports)).find(name => name.startsWith('SnapOtter-'));
  assert.deepEqual((await readdir(join(exports, folder))).sort(), names);
  console.log('PASS folder import, live batch progress, ZIP save, and direct folder export');

  const rel = path => `${basename(dir)}/${basename(path)}`;
  for (const [name, args, ext] of [
    ['compress_convert_image', { file: rel(inputs.image) }, '.webp'],
    ['merge_pdf', { files: inputs.pages.map(rel) }, '.pdf'],
    ['transcode_video', { file: rel(inputs.video) }, '.webm'],
    ['batch_convert_images', { files: [inputs.image, inputs.secondImage].map(rel) }, '.zip'],
  ]) {
    const stages = [];
    const answer = await acde.action('snapotter', name, args, { update: frame => stages.push(frame) });
    assert.equal(answer.ok, true, JSON.stringify(answer));
    const { path, bytes, failedFiles } = answer.output;
    assert(path.startsWith('Downloads/SnapOtter Results/') && path.endsWith(ext));
    assert.equal((await stat(resolve(downloadRoot, path.slice('Downloads/'.length)))).size, bytes);
    assert.equal(failedFiles, 0);
    if (name === 'batch_convert_images') assert(stages.some(x => /files processed/.test(x.text ?? '')));
    console.log(`PASS action ${name} → ${bytes} bytes`);
  }
  const screenshot = process.env.SNAPOTTER_SCREENSHOT;
  if (screenshot) await app.screenshot({ path: screenshot });
} catch (error) {
  console.error(await app.snapshot().catch(() => 'No window available'));
  console.error(JSON.stringify((await app.console({ level: 'errors' }).catch(() => ({ entries: [] }))).entries.slice(-12)));
  throw error;
} finally {
  await acde.close();
}
