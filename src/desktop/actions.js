import { readDownload, saveDownload, downloadPath } from './files.js';
import { MAX_TOTAL, runJob, settingsFor, tools, validateFiles } from './jobs.js';

function unpack(tool, args) {
  if (!args || typeof args !== 'object') throw new Error('Provide an object containing the input paths.');
  const paths = tool === 'pdf' || tool === 'batch' ? args.files : [args.file];
  const { min, max } = tools[tool];
  if (!Array.isArray(paths) || paths.length < min || paths.length > max) {
    throw new Error(`Provide ${min === max ? min : `${min} to ${max}`} file paths inside Downloads.`);
  }
  const files = paths.map(downloadPath);
  const format = args.format ?? (tool === 'video' ? 'webm' : 'webp');
  const quality = args.quality ?? (tool === 'video' ? 'balanced' : 72);
  return { files, settings: settingsFor(tool, format, quality) };
}

export async function registerActions(waitForBackend) {
  // Keep this dependency out of the startup module graph: older Dopame
  // releases can run conversions but don't provide the action module.
  const moduleId = new URL('acde:actions').href;
  const { actions } = await import(moduleId).catch(() => ({}));
  if (!actions) return;

  const names = {
    image: 'compress_convert_image', pdf: 'merge_pdf',
    video: 'transcode_video', batch: 'batch_convert_images',
  };
  for (const [tool, name] of Object.entries(names)) {
    actions.handle(name, async (args, call) => {
      let input;
      try { input = unpack(tool, args); }
      catch (error) { return { error: { code: 'bad_args', message: error.message } }; }
      try {
        const started = Date.now();
        const files = [];
        let bytes = 0;
        for (const path of input.files) {
          call.signal.throwIfAborted();
          const file = await readDownload(path);
          bytes += file.size;
          if (bytes > MAX_TOTAL) throw new Error('Combined input exceeds 192 MiB.');
          files.push(file);
        }
        validateFiles(tool, files);
        call.progress(0, 'Starting SnapOtter');
        if (!await waitForBackend(call.signal)) throw new Error('Local services are not ready.');
        const result = await runJob(tool, files, input.settings, {
          signal: call.signal,
          onProgress(event) {
            const message = event.type === 'batch'
              ? `${event.completedFiles}/${event.totalFiles} files processed` : event.stage;
            call.progress(Math.min(0.94, event.percent / 100 * 0.94), message);
          },
        });
        call.progress(0.95, 'Saving the output to Downloads');
        const path = await saveDownload(result, call.signal);
        call.progress(1, 'Saved');
        return { ok: true, output: {
          path, jobId: result.jobId, bytes: result.processedSize,
          failedFiles: result.failedFiles, elapsedMs: Date.now() - started,
        } };
      } catch (error) {
        return { error: { code: call.signal.aborted ? 'cancelled' : 'job_failed', message: error.message || 'Could not finish the conversion.' } };
      }
    });
  }
}
