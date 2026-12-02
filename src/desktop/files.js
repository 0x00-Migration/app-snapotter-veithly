import { fs } from 'acde:fs';
import { downloadResult, MAX_FILE } from './jobs.js';

export function downloadPath(value) {
  if (typeof value !== 'string' || !value || value.length > 1024 || /[\\\x00-\x1f\x7f]/.test(value)) {
    throw new Error('Use a relative path inside Downloads.');
  }
  const parts = value.replace(/^Downloads\//i, '').split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) {
    throw new Error('Use a relative path inside Downloads.');
  }
  return parts.join('/');
}

export async function readDownload(path) {
  const relative = downloadPath(path);
  const entry = await fs.stat('downloads', relative);
  if (entry.kind !== 'file' || entry.size < 1 || entry.size > MAX_FILE) {
    throw new Error('Choose a nonempty file in Downloads, up to 64 MiB.');
  }
  const { data, version } = await fs.readBytes('downloads', relative);
  if (version !== entry.version) throw new Error('An input file changed while it was being read. Try again.');
  return new File([data], entry.name);
}

export async function saveDownload(result, signal) {
  const response = await downloadResult(result, signal);
  const requested = `SnapOtter Results/${result.jobId}/${result.filename}`;
  let id;
  try {
    ({ id } = await fs.openWrite('downloads', requested, { create: 'new', mkdirs: true }));
    const reader = response.body.getReader();
    try {
      let offset = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        for (let i = 0; i < value.byteLength; i += 1_048_576) {
          signal?.throwIfAborted();
          const part = value.subarray(i, i + 1_048_576);
          await fs.writeChunk(id, offset, part);
          offset += part.byteLength;
        }
      }
      signal?.throwIfAborted();
      if (result.processedSize !== offset) throw new Error('The result download was incomplete.');
      await fs.commitWrite(id);
      id = undefined;
      return `Downloads/${requested}`;
    } finally {
      await reader.cancel().catch(() => {});
    }
  } finally {
    if (id !== undefined) await fs.abortWrite(id).catch(() => {});
    if (!response.bodyUsed) await response.body?.cancel().catch(() => {});
  }
}

export async function savePicked(handle, response, expectedSize) {
  let writable;
  try {
    writable = await handle.createWritable();
    const reader = response.body.getReader();
    let bytes = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        await writable.write(value);
        bytes += value.byteLength;
      }
    } finally { await reader.cancel().catch(() => {}); }
    if (expectedSize !== undefined && bytes !== expectedSize) throw new Error('The result download was incomplete.');
    await writable.close();
  } catch (error) {
    await writable?.abort().catch(() => {});
    throw error;
  } finally {
    if (!response.bodyUsed) await response.body?.cancel().catch(() => {});
  }
}
