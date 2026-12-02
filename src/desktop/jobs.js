// Both the desktop workbench and the system actions submit jobs to SnapOtter's
// existing Fastify/BullMQ routes. No separate conversion engine runs in the UI.
export const tools = {
  image: { route: 'image/convert', accept: '.png,.jpg,.jpeg,.webp,.avif,.tif,.tiff,.bmp,.gif', min: 1, max: 1 },
  pdf: { route: 'pdf/merge-pdf', accept: '.pdf', min: 2, max: 20 },
  video: { route: 'video/convert-video', accept: '.mp4,.mov,.m4v,.webm,.mkv,.avi', min: 1, max: 1 },
  batch: { route: 'image/convert/batch', accept: '.png,.jpg,.jpeg,.webp,.avif,.tif,.tiff,.bmp,.gif', min: 2, max: 40 },
};
export const MAX_FILE = 64 * 1024 * 1024;
export const MAX_TOTAL = 192 * 1024 * 1024;
const imageFormats = ['webp', 'jpg', 'avif'];
const videoFormats = ['webm', 'mp4', 'mkv', 'mov', 'avi'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function accepts(tool, name) {
  return tools[tool].accept.split(',').some(ext => name.toLowerCase().endsWith(ext));
}

export function validateFiles(tool, files) {
  const { min, max } = tools[tool];
  if (files.length < min || files.length > max) {
    throw new Error(min === max ? `Choose ${min} file.` : `Choose ${min} to ${max} files.`);
  }
  if (files.some(file => !accepts(tool, file.name) || !file.size || file.size > MAX_FILE)) {
    throw new Error('Choose nonempty files of the supported types, up to 64 MiB each.');
  }
  if (files.reduce((sum, file) => sum + file.size, 0) > MAX_TOTAL) {
    throw new Error('The combined input size exceeds 192 MiB. Choose fewer files.');
  }
}

export function newJobId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function settingsFor(tool, format, quality) {
  if (tool === 'pdf') return {};
  if (tool === 'video') {
    if (!videoFormats.includes(format) || !['high', 'balanced', 'small'].includes(quality)) throw new Error('Invalid video format or quality.');
  } else if (!imageFormats.includes(format) || !Number.isInteger(quality) || quality < 1 || quality > 100) {
    throw new Error('Choose WebP, JPEG or AVIF and a quality from 1 to 100.');
  }
  return { format, quality };
}

async function requireOk(response) {
  if (response.ok) return;
  const error = await response.json().catch(() => null);
  throw new Error(typeof error?.error === 'string' ? error.error : `SnapOtter returned HTTP ${response.status}.`);
}

function resultOf(result, progress = {}) {
  const path = result?.downloadUrl;
  if (typeof path !== 'string' || !/^\/api\/v1\/download\/[\w-]+\/[^/?#]+$/.test(path) || typeof result.jobId !== 'string' || !uuid.test(result.jobId) || !Number.isSafeInteger(result.processedSize) || result.processedSize < 1) {
    throw new Error('The conversion did not produce a downloadable result.');
  }
  const filename = decodeURIComponent(path.slice(path.lastIndexOf('/') + 1));
  if (!filename || /[\/\\\x00-\x1f\x7f]/.test(filename) || filename === '.' || filename === '..') {
    throw new Error('The generated file name is invalid.');
  }
  return { ...result, filename, errors: progress.errors ?? [], totalFiles: progress.totalFiles, failedFiles: progress.failedFiles ?? 0 };
}

function subscribe(id, batch, signal, onProgress) {
  if (!uuid.test(id)) throw new Error('The server returned an invalid job ID.');
  const source = new EventSource(`/api/v1/jobs/${id}/progress`);
  let close;
  const result = new Promise((resolve, reject) => {
    const abort = () => { cleanup(); reject(signal.reason ?? new Error('Canceled')); };
    const cleanup = () => { source.close(); signal.removeEventListener('abort', abort); };
    close = abort;
    if (signal.aborted) { abort(); return; }
    signal.addEventListener('abort', abort, { once: true });
    // EventSource reconnects after a transient failure; upstream replays the durable result.
    source.onmessage = ({ data }) => {
      try {
        const event = JSON.parse(data);
        if (event.jobId !== id || event.type !== (batch ? 'batch' : 'single')) return;
        const phase = batch ? event.status : event.phase;
        if (phase === 'failed') throw new Error(event.error || event.errors?.[0]?.error || 'Processing failed.');
        if (phase === 'complete' || phase === 'completed') {
          const final = resultOf(event.result, event);
          onProgress({ ...event, percent: 100 });
          cleanup();
          resolve(final);
          return;
        }
        const percent = batch ? Math.min(99, 100 * event.completedFiles / Math.max(1, event.totalFiles)) : event.percent;
        onProgress({ ...event, percent: Math.max(0, Math.min(99, Number(percent) || 0)) });
      } catch (error) { cleanup(); reject(error); }
    };
  });
  // Upload and observation run concurrently; a response error must not leave
  // a rejected, unobserved promise or a live event source behind.
  void result.catch(() => {});
  return { result, close: () => close?.() };
}

export async function runJob(tool, files, settings, { signal, onProgress = () => {} } = {}) {
  validateFiles(tool, files);
  const batch = tool === 'batch';
  const id = newJobId();
  const controller = new AbortController();
  const cancel = () => controller.abort(signal.reason);
  if (signal?.aborted) cancel();
  else signal?.addEventListener('abort', cancel, { once: true });
  const timeout = setTimeout(() => controller.abort(new Error('The local job took too long. Try a smaller input.')), 10 * 60_000);
  let subscription;
  try {
    controller.signal.throwIfAborted();
    const form = new FormData();
    form.set('settings', JSON.stringify(settings));
    form.set('clientJobId', id);
    for (const file of files) form.append('file', file, file.name);
    if (batch) subscription = subscribe(id, true, controller.signal, onProgress);
    const response = await fetch(`/api/v1/tools/${tools[tool].route}`, { method: 'POST', body: form, signal: controller.signal });
    await requireOk(response);
    if (batch) {
      // The ZIP is available at a durable URL in the terminal event. Avoid
      // downloading a second copy from the POST response.
      await response.body?.cancel().catch(() => {});
      return await subscription.result;
    }
    const answer = await response.json();
    if (response.status !== 202) return resultOf(answer);
    subscription = subscribe(answer.progressJobId ?? answer.jobId, false, controller.signal, onProgress);
    return await subscription.result;
  } finally {
    subscription?.close();
    clearTimeout(timeout);
    signal?.removeEventListener('abort', cancel);
  }
}

export async function downloadResult(result, signal) {
  const response = await fetch(result.downloadUrl, { signal });
  await requireOk(response);
  return response;
}
