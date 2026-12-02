import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { ArrowLeft, Files, FolderOpen, Image, Video } from 'lucide-react';
import { unzipSync } from 'fflate';
import { AppLayout } from '@/components/layout/app-layout';
import { useTranslation } from '@/contexts/i18n-context';
import { accepts, downloadResult, MAX_FILE, MAX_TOTAL, runJob, settingsFor, tools, validateFiles } from './jobs';
import { saveDownload, savePicked } from './files';

const modes = [
  ['image', Image, 'Compress image', '压缩并转换图片'],
  ['pdf', Files, 'Merge PDFs', '合并 PDF'],
  ['video', Video, 'Convert video', '视频转码'],
  ['batch', FolderOpen, 'Convert image batch', '批量转换图片'],
];
const imageFormats = [['webp', 'WebP'], ['jpg', 'JPEG'], ['avif', 'AVIF']];
const videoFormats = [['webm', 'WebM'], ['mp4', 'MP4'], ['mkv', 'MKV'], ['mov', 'MOV'], ['avi', 'AVI']];
const primary = 'rounded-md bg-primary px-4 py-2 font-medium text-primary-foreground hover:bg-primary-light disabled:cursor-not-allowed disabled:opacity-50';
const secondary = 'rounded-md border border-border bg-background px-3 py-2 font-medium hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50';
const input = 'w-full rounded-md border border-border bg-background px-3 py-2 text-foreground';
const previewable = /\.(?:jpe?g|png|webp|gif|avif|bmp)$/i;

function size(bytes) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MiB` : `${(bytes / 1024).toFixed(1)} KiB`;
}

function abortPicker(error) { return error?.name === 'AbortError'; }

export function Workbench() {
  const { locale } = useTranslation();
  const zh = locale.startsWith('zh');
  const t = (en, cn) => zh ? cn : en;
  const picker = useRef(null);
  const [mode, setMode] = useState('image');
  const [files, setFiles] = useState([]);
  const [imageFormat, setImageFormat] = useState('webp');
  const [imageQuality, setImageQuality] = useState(72);
  const [videoFormat, setVideoFormat] = useState('webm');
  const [videoQuality, setVideoQuality] = useState('balanced');
  const [active, setActive] = useState(false);
  const [progress, setProgress] = useState(null);
  const [outputs, setOutputs] = useState([]);
  const [selected, setSelected] = useState(0);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const current = outputs[selected];
  const format = mode === 'video' ? videoFormat : imageFormat;
  const quality = mode === 'video' ? videoQuality : imageQuality;
  const tool = tools[mode];
  const disabled = active || saving;

  function clearResult() {
    setOutputs([]);
    setSelected(0);
    setProgress(null);
    setError('');
    setNotice('');
  }

  function chooseMode(next) {
    if (next === mode) return;
    setMode(next);
    setFiles([]);
    clearResult();
  }

  function changeFiles(next) {
    clearResult();
    setFiles(next);
  }

  async function importFolder() {
    setError('');
    setSaving(true);
    try {
      const folder = await showDirectoryPicker({ mode: 'read' });
      const images = [];
      for await (const handle of folder.values()) {
        if (handle.kind !== 'file' || handle.name.startsWith('.') || !accepts('batch', handle.name)) continue;
        if (images.length >= tools.batch.max) throw new Error(t('This folder contains more than 40 images. Select a smaller folder or pick files individually.', '文件夹里有超过 40 张图片，请选较小的文件夹或逐个选文件。'));
        images.push(await handle.getFile());
      }
      if (!images.length) throw new Error(t('No supported images in this folder.', '这个文件夹没有支持的图片。'));
      images.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      changeFiles(images);
      setNotice(t(`Imported ${images.length} images from ${folder.name}. Subfolders were skipped.`, `从 ${folder.name} 载入了 ${images.length} 张图片，未读取子文件夹。`));
    } catch (err) { if (!abortPicker(err)) setError(err.message); }
    finally { setSaving(false); }
  }

  function pickFiles(event) {
    const next = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (next.length) changeFiles(next);
  }

  async function convert(compare = false) {
    clearResult();
    setActive(true);
    const variants = compare ? [90, 72, 50] : [quality];
    try {
      validateFiles(mode, files);
      const results = [];
      for (const [index, value] of variants.entries()) {
        const settings = settingsFor(mode, format, value);
        const started = Date.now();
        setProgress({ percent: Math.floor(index / variants.length * 100), completedFiles: 0, totalFiles: files.length });
        const result = await runJob(mode, files, settings, { onProgress(event) {
          setProgress({ ...event, percent: (index + event.percent / 100) / variants.length * 100 });
        } });
        results.push({ ...result, settings, elapsedMs: Date.now() - started });
      }
      setOutputs(results);
      setSelected(compare ? 1 : 0);
      setProgress({ percent: 100, completedFiles: files.length, totalFiles: files.length });
      setNotice(t('Result ready.', '处理完成。'));
    } catch (err) { setError(err.message); }
    finally { setActive(false); }
  }

  async function save(where) {
    setError('');
    setSaving(true);
    try {
      if (where === 'downloads') {
        const path = await saveDownload(current);
        setNotice(t(`Saved to ${path}`, `已保存到 ${path}`));
      } else if (where === 'report') {
        const handle = await showSaveFilePicker({ suggestedName: 'snapotter-report.json' });
        const report = {
          app: 'SnapOtter for Dopame OS', jobId: current.jobId, tool: mode, settings: current.settings,
          inputs: files.map(file => ({ name: file.name, bytes: file.size })),
          output: { name: current.filename, bytes: current.processedSize },
          elapsedMs: current.elapsedMs, failedFiles: current.failedFiles,
          batchOutputs: current.fileResults, errors: current.errors,
        };
        await savePicked(handle, new Response(JSON.stringify(report, null, 2) + '\n'));
        setNotice(t('Conversion report saved.', '处理报告已保存。'));
      } else if (where === 'folder') {
        const picked = await showDirectoryPicker({ mode: 'readwrite' });
        if (current.processedSize > MAX_TOTAL) throw new Error(t('This archive is too large to expand here. Save the ZIP instead.', '压缩包太大，请直接保存 ZIP。'));
        const response = await downloadResult(current);
        const archive = new Uint8Array(await response.arrayBuffer());
        if (archive.length !== current.processedSize) throw new Error(t('The ZIP download was incomplete.', 'ZIP 下载不完整。'));
        // Only expand the named, flat outputs; check declared size before any decompression.
        const names = new Set(Object.values(current.fileResults ?? {}));
        let bytes = 0;
        const entries = unzipSync(archive, { filter(file) {
          if (!names.has(file.name) || !accepts('batch', file.name) || /[\/\\\x00-\x1f\x7f]/.test(file.name)) return false;
          bytes += file.originalSize;
          if (bytes > MAX_TOTAL || file.originalSize > MAX_FILE) throw new Error(t('Expanded outputs are too large. Save the ZIP instead.', '解包后的结果过大，请直接保存 ZIP。'));
          return true;
        } });
        if (!names.size || Object.keys(entries).length !== names.size) throw new Error(t('The ZIP is missing expected files.', 'ZIP 缺少应有的文件。'));
        // Export into a new subfolder instead of modifying the input directory or overwriting existing files.
        const folderName = `SnapOtter-${current.jobId}`;
        try {
          await picked.getDirectoryHandle(folderName);
          throw new Error(t('This batch was already exported there. Choose another folder.', '这个批次已导出到此处。请选择另一个文件夹。'));
        } catch (err) { if (err.name !== 'NotFoundError') throw err; }
        const folder = await picked.getDirectoryHandle(folderName, { create: true });
        try {
          for (const [name, data] of Object.entries(entries)) {
            const handle = await folder.getFileHandle(name, { create: true });
            await savePicked(handle, new Response(data));
          }
        } catch (err) {
          throw new Error(t(`Export interrupted. Check ${folderName} for partially saved files: ${err.message}`, `导出中断。${folderName} 可能有部分文件：${err.message}`));
        }
        setNotice(t(`Exported ${names.size} files to ${folderName}.`, `已导出 ${names.size} 个文件到 ${folderName}。`));
      } else {
        const handle = await showSaveFilePicker({ suggestedName: current.filename });
        await savePicked(handle, await downloadResult(current), current.processedSize);
        setNotice(t(`Saved ${current.filename}.`, `已保存 ${current.filename}。`));
      }
    } catch (err) { if (!abortPicker(err)) setError(err.message); }
    finally { setSaving(false); }
  }

  const shownProgress = progress && active;
  return (
    <AppLayout>
      <div className="mx-auto max-w-6xl px-5 py-7 sm:px-8">
        <Link to="/" className="inline-flex items-center gap-2 text-sm font-medium text-primary-ink"><ArrowLeft size={15} aria-hidden="true" />{t('All SnapOtter tools', '全部 SnapOtter 工具')}</Link>
        <h1 className="mt-3 text-2xl font-semibold text-foreground">{t('Local workbench', '本地文件工作台')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('Convert files on this device. Pick a task to get started.', '文件只在本机处理。选择一种任务开始。')}</p>
        <div role="group" aria-label={t('Task', '任务')} className="mt-5 flex flex-wrap gap-2">
          {modes.map(([id, Icon, en, cn]) => (
            <button key={id} type="button" aria-pressed={id === mode} disabled={disabled} onClick={() => chooseMode(id)} className={`${id === mode ? primary : secondary} inline-flex items-center gap-2 text-sm`}>
              <Icon size={16} aria-hidden="true" />{t(en, cn)}
            </button>
          ))}
        </div>
        <div className="mt-6 grid gap-5 lg:grid-cols-2">
          <section aria-labelledby="inputs-heading" className="min-w-0 rounded-xl border border-border bg-card p-5">
            <h2 id="inputs-heading" className="text-lg font-semibold">{t('Input and settings', '输入与设置')}</h2>
            <div className="mt-4 flex flex-wrap gap-2">
              <input type="file" ref={picker} accept={tool.accept} multiple={tool.max > 1} hidden onChange={pickFiles} />
              <button type="button" className={secondary} disabled={disabled} onClick={() => picker.current.click()}>{files.length ? t('Change files', '更换文件') : t('Choose files', '选择文件')}</button>
              {mode === 'batch' && <button type="button" className={secondary} disabled={disabled} onClick={() => void importFolder()}>{t('Import image folder', '导入图片文件夹')}</button>}
            </div>
            {!files.length ? <p className="mt-3 text-sm text-muted-foreground">{mode === 'pdf' ? t('Choose at least two PDFs, then put them in page order.', '请选择至少两份 PDF，再排好合并顺序。') : mode === 'batch' ? t('Choose 2–40 images or import a folder.', '选择 2 至 40 张图片，或导入文件夹。') : t('Choose a file up to 64 MiB.', '选择不超过 64 MiB 的文件。')}</p> : (
              <ol aria-label={t('Selected files', '已选文件')} className="mt-4 max-h-44 divide-y divide-border overflow-auto">
                {files.map((file, index) => <li key={`${file.name}:${index}`} className="flex items-center gap-2 py-2 text-sm"><span className="min-w-0 flex-1 truncate" title={file.name}>{file.name}</span><span className="shrink-0 text-xs text-muted-foreground">{size(file.size)}</span>
                  {mode === 'pdf' && <button type="button" className={secondary} disabled={disabled || index === 0} aria-label={t(`Move ${file.name} earlier`, `上移 ${file.name}`)} onClick={() => {
                    const next = [...files]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; changeFiles(next);
                  }}>↑</button>}
                </li>)}
              </ol>
            )}
            {mode !== 'pdf' && <div className="mt-4 grid grid-cols-2 gap-3">
              <label className="text-sm font-medium">{t('Output format', '输出格式')}<select className={`${input} mt-1`} value={format} disabled={disabled} onChange={event => {
                (mode === 'video' ? setVideoFormat : setImageFormat)(event.target.value); clearResult();
              }}>{(mode === 'video' ? videoFormats : imageFormats).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
              <label className="text-sm font-medium">{t('Quality', '质量')}{mode === 'video' ? <select className={`${input} mt-1`} value={videoQuality} disabled={disabled} onChange={event => { setVideoQuality(event.target.value); clearResult(); }}>
                <option value="high">{t('High', '高画质')}</option><option value="balanced">{t('Balanced', '均衡')}</option><option value="small">{t('Smaller file', '更小文件')}</option>
              </select> : <input className={`${input} mt-1`} type="number" min="1" max="100" value={imageQuality} disabled={disabled} onChange={event => { setImageQuality(event.target.valueAsNumber || ''); clearResult(); }} />}</label>
            </div>}
            <div className="mt-5 flex flex-wrap gap-2">
              <button type="button" className={primary} disabled={disabled || files.length < tool.min} onClick={() => void convert()}>{mode === 'pdf' ? t('Merge files', '合并文件') : mode === 'batch' ? t('Start batch', '启动批量任务') : t('Convert file', '转换文件')}</button>
              {mode === 'image' && <button type="button" className={secondary} disabled={disabled || !files.length} onClick={() => void convert(true)}>{t('Compare 3 quality levels', '比较三档质量')}</button>}
            </div>
          </section>
          <section aria-labelledby="result-heading" className="min-w-0 rounded-xl border border-border bg-card p-5">
            <h2 id="result-heading" className="text-lg font-semibold">{t('Progress and result', '进度与结果')}</h2>
            {shownProgress && <div className="mt-4">
              <label className="text-sm" htmlFor="job-progress">{t('Processing progress', '处理进度')}</label>
              <progress className="mt-2 h-2 w-full accent-primary" id="job-progress" max={100} value={Math.round(progress.percent)} />
              <p role="status" className="mt-2 text-sm text-muted-foreground">{mode === 'batch' ? t(`${progress.completedFiles ?? 0} of ${progress.totalFiles ?? files.length} files processed`, `已处理 ${progress.completedFiles ?? 0}/${progress.totalFiles ?? files.length} 个文件`) : `${Math.round(progress.percent)}%${progress.stage ? ` · ${progress.stage}` : ''}`}</p>
            </div>}
            {error && <p role="alert" className="mt-3 text-sm text-destructive-ink">{error}</p>}
            {notice && <p role="status" className="mt-3 break-words text-sm text-success-ink">{notice}</p>}
            {!current && !shownProgress && !error && !notice && <p className="mt-3 text-sm text-muted-foreground">{t('Your output will appear here after processing.', '处理完成后，结果会显示在这里。')}</p>}
            {current && <div className="mt-4 space-y-4">
              {outputs.length > 1 && <fieldset className="flex flex-wrap gap-2"><legend className="mb-2 text-sm font-medium">{t('Choose a quality result', '选择一档结果')}</legend>
                {outputs.map((output, index) => <label className="flex cursor-pointer items-center gap-2 rounded-md border border-border px-2 py-1 text-sm" key={output.jobId}><input type="radio" name="quality-result" checked={index === selected} disabled={disabled} onChange={() => setSelected(index)} />{output.settings.quality} · {size(output.processedSize)}</label>)}
              </fieldset>}
              <div className="min-w-0 text-sm"><strong className="break-words">{current.filename}</strong><p className="text-muted-foreground">{current.originalSize > 0 ? `${size(current.originalSize)} → ` : ''}{size(current.processedSize)}{mode === 'batch' ? t(` · ${current.failedFiles} failed`, ` · ${current.failedFiles} 个失败`) : ''}</p></div>
              {current.errors.length > 0 && <ul aria-label={t('Failed files', '失败文件')} className="text-sm text-destructive-ink">{current.errors.map((entry, i) => <li key={i}>{entry.filename ? `${entry.filename}: ` : ''}{entry.error}</li>)}</ul>}
              <div className="flex flex-wrap gap-2">
                <button type="button" className={primary} disabled={disabled} onClick={() => void save('pick')}>{mode === 'batch' ? t('Save ZIP', '保存 ZIP') : t('Save result', '保存结果')}</button>
                <button type="button" className={secondary} disabled={disabled} onClick={() => void save('downloads')}>{t('Save to Downloads', '保存到下载目录')}</button>
                {mode === 'batch' && <button type="button" className={secondary} disabled={disabled} onClick={() => void save('folder')}>{t('Export images to folder', '将图片导出到文件夹')}</button>}
                <button type="button" className={secondary} disabled={disabled} onClick={() => void save('report')}>{t('Export job report', '导出处理报告')}</button>
              </div>
              {previewable.test(current.filename) && <img key={current.jobId} src={current.downloadUrl} alt={t('Converted image preview', '转换后的图片预览')} className="h-44 w-full rounded-md border border-border bg-muted object-contain" />}
              {mode === 'video' && ['mp4', 'webm'].includes(current.settings.format) && <video key={current.jobId} src={current.downloadUrl} controls preload="metadata" aria-label={t('Converted video preview', '转码视频预览')} className="h-44 w-full rounded-md bg-muted" />}
            </div>}
          </section>
        </div>
      </div>
    </AppLayout>
  );
}
