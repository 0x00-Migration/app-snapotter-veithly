import { registerActions } from './desktop/actions.js';

const root = document.querySelector('#root');
const status = document.querySelector('#startup-status');
const retry = document.querySelector('#startup-retry');
const chinese = navigator.language.toLowerCase().startsWith('zh');
const messages = chinese ? {
  starting: '正在启动本地转换服务…',
  failed: '本地服务还未就绪。可以重试，或关闭窗口后重新打开。',
  loadFailed: '无法加载 SnapOtter 界面。请重新打开应用。',
  retry: '重试',
} : {
  starting: 'Starting local conversion services…',
  failed: 'Local services did not start. Try again, or close and reopen SnapOtter.',
  loadFailed: 'SnapOtter could not load its interface. Reopen the app to try again.',
  retry: 'Try again',
};

retry.textContent = messages.retry;
retry.addEventListener('click', () => void start());
registerActions(waitForBackend);
void start();

async function waitForBackend(signal) {
  const deadline = Date.now() + 75_000;
  do {
    signal?.throwIfAborted();
    try {
      const timeout = AbortSignal.timeout(2_000);
      const response = await fetch('/api/v1/readyz', {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (response.ok && (await response.json()).ok === true) return true;
    } catch { /* The application socket is not available during first launch. */ }
    signal?.throwIfAborted();
    await new Promise(resolve => setTimeout(resolve, 400));
  } while (Date.now() < deadline);
  return false;
}

async function start() {
  retry.hidden = true;
  status.textContent = messages.starting;
  if (!await waitForBackend()) {
    status.textContent = messages.failed;
    retry.hidden = false;
    return;
  }
  try {
    const entry = new URL(root.dataset.entry, document.baseURI).href;
    await import(entry);
  } catch (error) {
    status.textContent = messages.loadFailed;
    console.error('SnapOtter startup:', error);
  }
}
