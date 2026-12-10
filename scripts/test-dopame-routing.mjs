import assert from 'node:assert/strict';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const source = resolve(process.argv[2]);
async function load(deployment) {
  // Each deployment needs its own module instance; Bun can cache by file path.
  const directory = await mkdtemp(join(tmpdir(), 'snapotter-routing-'));
  try {
    const copy = join(directory, 'app-url.ts');
    await copyFile(source, copy);
    globalThis.document = { querySelector: () => ({ getAttribute: () => deployment }) };
    return await import(pathToFileURL(copy).href);
  } finally {
    delete globalThis.document;
    await rm(directory, { recursive: true, force: true });
  }
}

const dopame = await load('/app/snapotter/');
assert.equal(dopame.redirectIfUnprefixed({
  pathname: '/', search: '', hash: '',
  replace: url => assert.fail('A cold Dopame action must keep its original page: ' + url),
}, null), false);

const web = await load('/snapotter/');
let destination;
assert.equal(web.redirectIfUnprefixed({
  pathname: '/tools/image/convert', search: '?mode=web', hash: '#example',
  replace: url => { destination = url; },
}, null), true);
assert.equal(destination, '/snapotter/tools/image/convert?mode=web#example');
console.log('PASS Dopame cold-launch routing preserves the action page; web subpath redirects still work.');
