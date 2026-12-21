import { localize, t, tf } from './i18n.js';
import {
  ENGINE_ORIGIN, engineInstallCuda, engineInstallOpenVino, engineStatus,
  type EnginePack, type EngineStatus,
} from './translation/native-engine.js';
import { maybeById } from './types/dom.js';

/**
 * Lilyzono Desktop (the Windows app) opens Studio with `?shell=desktop`.
 * theme.js marks `<html data-shell="desktop">` before first paint; this module
 * adds the few DOM pieces the app layout needs. Browsers never get the flag,
 * so the web layout is unchanged.
 */
function isDesktopShell(): boolean {
  return typeof document !== 'undefined' && document.documentElement?.dataset?.shell === 'desktop';
}

export function setupAppShell(): void {
  if (!isDesktopShell()) return;
  const translate = maybeById<HTMLButtonElement>('window-translate');
  if (translate) {
    translate.hidden = false;
    translate.addEventListener('click', async () => {
      translate.disabled = true;
      try {
        const { callCompanion } = await import('./local-typeset/companion.js');
        await callCompanion();
      } finally {
        translate.disabled = false;
      }
    });
  }
  setupScopeSwitch();
  labelToolShortcuts();
  mirrorDocumentTitle();
  describeCleanupModes();
  void setupEnginePacks();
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

/** The browser's note on the cleanup modes is about Chrome and Edge; the app has its own. */
function describeCleanupModes(): void {
  const note = maybeById('cleanup-note');
  if (!note) return;
  const [key, vi] = ['appShell.cleanupNote', 'Không có NVIDIA, app vẫn chạy bình thường. Card chỉ góp phần tăng tốc độ xử lý, không thay đổi chất lượng. Quét và xóa chữ một trang mất khoảng 10 giây khi có NVIDIA (đo trên RTX 4060) và khoảng 35 giây khi không có. Trang đầu sau khi mở app lâu hơn.'] as const;
  note.dataset.i18n = key;
  note.dataset.i18nVi = vi;
  note.textContent = t(key, vi);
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

interface PackCopy {
  id: string;
  key: string;
  offer: [string, string];
  download: [string, string];
  retry: [string, string];
  progress: [string, string];
  active: [string, string];
  failed: [string, string];
}

const CUDA_COPY: PackCopy = {
  id: 'app-cuda-pack',
  key: 'appShell.cuda',
  offer: ['Offer', 'Tải gói CUDA cho card NVIDIA (khoảng 1,5 GB). Nhận diện chữ nhanh hơn khoảng 40%.'],
  download: ['Download', 'Tải gói CUDA'],
  retry: ['Retry', 'Tải lại gói CUDA'],
  progress: ['Progress', 'Đang tải gói CUDA: {percent}%'],
  active: ['Active', 'Đang dùng CUDA trên card NVIDIA.'],
  failed: ['Failed', 'Không tải hoặc chạy được CUDA. App vẫn dùng DirectML.'],
};

const OPENVINO_COPY: PackCopy = {
  id: 'app-openvino-pack',
  key: 'appShell.openvino',
  offer: ['Offer', 'Tải gói tăng tốc CPU (khoảng 80 MB). Nhận diện chữ nhanh hơn khi máy không có card đồ hoạ rời.'],
  download: ['Download', 'Tải gói tăng tốc CPU'],
  retry: ['Retry', 'Tải lại gói tăng tốc CPU'],
  progress: ['Progress', 'Đang tải gói tăng tốc CPU: {percent}%'],
  active: ['Active', 'Đang dùng gói tăng tốc CPU.'],
  failed: ['Failed', 'Không tải hoặc chạy được gói tăng tốc CPU. App vẫn chạy bình thường trên CPU.'],
};

/**
 * Offers the engine's optional packs in the cleanup settings: CUDA when the
 * engine finds an NVIDIA driver, the CPU (OpenVINO) pack when no GPU provider
 * works. The app downloads them; Studio only starts the download and shows
 * progress.
 */
async function setupEnginePacks(): Promise<void> {
  const settings = maybeById('workspace-settings');
  if (!settings || maybeById('app-engine-packs')) return;
  const status = await settledEngineStatus();
  if (!status) return;
  const cuda = status.cuda ?? undefined;
  const openvino = status.openvino ?? undefined;
  const wrap = document.createElement('div');
  wrap.id = 'app-engine-packs';
  if (cuda?.driver) wrap.append(packControl(CUDA_COPY, cuda, async () => (await engineStatusFresh())?.cuda ?? undefined, engineInstallCuda));
  if (openvino && (status.highres === 'cpu' || openvino.state !== 'absent')) {
    wrap.append(packControl(OPENVINO_COPY, openvino, async () => (await engineStatusFresh())?.openvino ?? undefined, engineInstallOpenVino));
  }
  if (!wrap.childElementCount) return;
  const help = settings.querySelector('.field-note');
  if (help) help.after(wrap);
  else settings.append(wrap);
}

/** The engine's status once it has picked its providers (models loaded or failed). */
async function settledEngineStatus(): Promise<EngineStatus | undefined> {
  for (let tries = 0; tries < 120; tries++) {
    const status = await engineStatus().catch(() => undefined);
    if (!status) return undefined;
    if (status.state.phase === 'ready' || status.state.phase === 'failed') return status;
    await new Promise(resolve => window.setTimeout(resolve, 3000));
  }
  return undefined;
}

async function engineStatusFresh(): Promise<EngineStatus | undefined> {
  const response = await fetch(`${ENGINE_ORIGIN}/status`, { cache: 'no-store', signal: AbortSignal.timeout(3000) }).catch(() => undefined);
  return response?.ok ? response.json() as Promise<EngineStatus> : undefined;
}

function packControl(
  copy: PackCopy,
  initial: EnginePack,
  refresh: () => Promise<EnginePack | undefined>,
  install: () => Promise<EnginePack>,
): HTMLElement {
  let pack = initial;
  const say = ([suffix, vi]: [string, string]): string => t(copy.key + suffix, vi);
  const box = document.createElement('div');
  box.id = copy.id;
  box.className = 'app-engine-pack';
  const text = document.createElement('p');
  text.className = 'field-note';
  text.setAttribute('role', 'status');
  const bar = document.createElement('progress');
  bar.max = 1;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn btn-secondary btn-sm';
  box.append(text, bar, button);

  let timer: number | undefined;
  const render = (): void => {
    const state = pack.state;
    const fraction = pack.total ? Math.min(1, (pack.done ?? 0) / pack.total) : 0;
    box.dataset.state = state;
    bar.hidden = state !== 'downloading';
    bar.value = fraction;
    button.hidden = state !== 'absent' && state !== 'failed';
    button.disabled = false;
    button.textContent = say(state === 'failed' ? copy.retry : copy.download);
    text.title = state === 'failed' ? localize(pack.error ?? '') : '';
    text.textContent = state === 'downloading'
      ? tf(copy.key + copy.progress[0], copy.progress[1], { percent: Math.floor(fraction * 100) })
      : state === 'restart'
        ? t('appShell.packRestart', 'Đã tải xong. Khởi động lại app để dùng.')
        : say(state === 'active' ? copy.active : state === 'failed' ? copy.failed : copy.offer);
  };
  const poll = (): void => {
    window.clearTimeout(timer);
    if (pack.state !== 'downloading') return;
    timer = window.setTimeout(async () => {
      const next = await refresh().catch(() => undefined);
      if (next) pack = next;
      render();
      poll();
    }, 1000);
  };
  const update = (next: EnginePack | undefined): void => {
    if (next) pack = next;
    render();
    poll();
  };
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      update(await install());
    } catch (error) {
      update({ ...pack, state: 'failed', error: error instanceof Error ? error.message : String(error) });
    }
  });
  window.addEventListener('lilyzono:langchange', render);
  update(pack);
  return box;
}
