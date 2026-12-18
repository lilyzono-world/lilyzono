import { t, tf } from './i18n.js';
import { engineCuda, engineInstallCuda, type EngineCuda } from './translation/native-engine.js';
import { maybeById } from './types/dom.js';

/**
 * Lilyzono Desktop (the Windows app) opens Studio with `?shell=desktop`.
 * theme.js marks `<html data-shell="desktop">` before first paint; this module
 * adds the few DOM pieces the app layout needs. Browsers never get the flag,
 * so the web layout is unchanged.
 */
export function isDesktopShell(): boolean {
  return typeof document !== 'undefined' && document.documentElement?.dataset?.shell === 'desktop';
}

export function setupAppShell(): void {
  if (!isDesktopShell()) return;
  setupScopeSwitch();
  labelToolShortcuts();
  mirrorDocumentTitle();
  void setupCudaPack();
}

/** The app window shows the open chapter and page, e.g. "Chuyến tàu cuối / Trang 03". */
function mirrorDocumentTitle(): void {
  const source = maybeById('desk-document-title');
  if (!source) return;
  const sync = (): void => {
    const name = source.textContent?.trim() ?? '';
    document.title = name ? `${name} · Lilyzono` : 'Lilyzono';
  };
  sync();
  new MutationObserver(sync).observe(source, { childList: true, characterData: true, subtree: true });
}

/** Replaces the "Tất cả" toggle with an explicit "Trang này | Tất cả trang" choice. */
function setupScopeSwitch(): void {
  const toggle = maybeById<HTMLButtonElement>('process-all-pages');
  if (!toggle || maybeById('app-scope-switch')) return;
  const group = document.createElement('div');
  group.id = 'app-scope-switch';
  group.className = 'app-scope-switch';
  group.setAttribute('role', 'radiogroup');
  const make = (all: boolean): HTMLButtonElement => {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('role', 'radio');
    button.dataset.scope = all ? 'all' : 'page';
    button.addEventListener('click', () => {
      if ((toggle.getAttribute('aria-pressed') === 'true') !== all) toggle.click();
    });
    group.append(button);
    return button;
  };
  const page = make(false);
  const all = make(true);
  const sync = (): void => {
    const pressed = toggle.getAttribute('aria-pressed') === 'true';
    page.setAttribute('aria-checked', String(!pressed));
    all.setAttribute('aria-checked', String(pressed));
    page.disabled = all.disabled = toggle.disabled;
  };
  const label = (): void => {
    group.setAttribute('aria-label', t('appShell.scopeAria', 'Phạm vi xử lý'));
    page.textContent = t('appShell.scopePage', 'Trang này');
    all.textContent = t('appShell.scopeAll', 'Tất cả trang');
  };
  label();
  sync();
  toggle.after(group);
  new MutationObserver(sync).observe(toggle, { attributes: true, attributeFilter: ['aria-pressed', 'disabled'] });
  window.addEventListener('lilyzono:langchange', label);
}

/** Shows each tool's single-key shortcut, read from its tooltip, as a small badge. */
function labelToolShortcuts(): void {
  for (const button of document.querySelectorAll<HTMLButtonElement>('#canvas-toolrail [data-page-tool]')) {
    const key = /\(([A-Z])\b/.exec(button.title)?.[1];
    if (key) button.dataset.key = key;
  }
}

/**
 * Offers the optional CUDA pack in the cleanup settings, only when the app's
 * engine reports an NVIDIA driver. The app downloads it; Studio only starts
 * the download and shows progress.
 */
async function setupCudaPack(): Promise<void> {
  const settings = maybeById('workspace-settings');
  if (!settings || maybeById('app-cuda-pack')) return;
  let cuda = await engineCuda().catch(() => undefined);
  if (!cuda?.driver) return;

  const box = document.createElement('div');
  box.id = 'app-cuda-pack';
  box.className = 'app-cuda-pack';
  const text = document.createElement('p');
  text.className = 'field-help';
  text.setAttribute('role', 'status');
  const bar = document.createElement('progress');
  bar.max = 1;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn btn-secondary btn-sm';
  box.append(text, bar, button);
  const help = settings.querySelector('.field-help');
  if (help) help.after(box);
  else settings.append(box);

  let timer: number | undefined;
  const render = (): void => {
    if (!cuda) return;
    const state = cuda.state;
    const fraction = cuda.total ? Math.min(1, (cuda.done ?? 0) / cuda.total) : 0;
    box.dataset.state = state;
    bar.hidden = state !== 'downloading';
    bar.value = fraction;
    button.hidden = state !== 'absent' && state !== 'failed';
    button.disabled = false;
    button.textContent = state === 'failed'
      ? t('appShell.cudaRetry', 'Tải lại gói CUDA')
      : t('appShell.cudaDownload', 'Tải gói CUDA');
    text.title = state === 'failed' ? cuda.error ?? '' : '';
    text.textContent = state === 'downloading'
      ? tf('appShell.cudaProgress', 'Đang tải gói CUDA: {percent}%', { percent: Math.floor(fraction * 100) })
      : state === 'restart'
        ? t('appShell.cudaRestart', 'Đã tải xong. Khởi động lại app để dùng CUDA.')
        : state === 'active'
          ? t('appShell.cudaActive', 'Đang dùng CUDA trên card NVIDIA.')
          : state === 'failed'
            ? t('appShell.cudaFailed', 'Không tải hoặc chạy được CUDA. App vẫn dùng DirectML.')
            : t('appShell.cudaOffer', 'Tải gói CUDA cho card NVIDIA (khoảng 1,5 GB). Nhận diện chữ nhanh hơn khoảng 40%.');
  };
  const poll = (): void => {
    window.clearTimeout(timer);
    if (cuda?.state !== 'downloading') return;
    timer = window.setTimeout(async () => {
      const next = await engineCuda().catch(() => undefined);
      if (next) cuda = next;
      render();
      poll();
    }, 1000);
  };
  const update = (next: EngineCuda | undefined): void => {
    if (next) cuda = next;
    render();
    poll();
  };

  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      update(await engineInstallCuda());
    } catch (error) {
      update(cuda && { ...cuda, state: 'failed', error: error instanceof Error ? error.message : String(error) });
    }
  });
  window.addEventListener('lilyzono:langchange', render);
  update(cuda);
}
