import { setupAppShell } from './app-shell.js';
import { setStudioReading, setupAppMode } from './app-mode.js';
import { getUiLanguage, localize, setupUiLanguageToggle, t } from './i18n.js';
import { setupStudioBatch } from './batch/batch.js';
import { setupLibrary } from './library/library.js';
import { setupStudioAgent } from './agent/agent.js';
import { setupOnboarding } from './onboarding.js';
import { openProjectFile, saveStudioDraft, uploadTypeset } from './editor/form.js';
import { setupGlossary } from './translation/glossary.js';
import { editorState } from './editor/state.js';
import { setupEditor } from './editor/index.js';
import { setupDeskMenus } from './editor/desk-menus.js';
import { setupModelPicker } from './editor/model-picker.js';
import { setupSharedTranslationSettings } from './editor/shared-settings.js';
import { setupPresetFonts } from './lettering/preset-fonts.js';
import { setupDefaultFont } from './editor/font-choices.js';
import { setupFindReplace } from './editor/find-replace.js';
import { setupSeriesMemory } from './translation/series-memory.js';
import { setupQualityTools } from './quality/quality.js';
import { setStatus } from './status.js';
import { maybeById } from './types/dom.js';

function bootstrap(): void {
  setupUiLanguageToggle();
  setupAppMode();
  setupAppShell();
  const openLayersLazy = async (file: File): Promise<boolean> => {
    setStudioReading(false);
    const { openLayerEditor } = await import('./layer-editor/editor.js');
    return openLayerEditor(file);
  };
  const acceptFiles = setupEditor(openLayersLazy);
  setupPresetFonts();
  setupDefaultFont();

  const layerInput = maybeById<HTMLInputElement>('layer-file');
  maybeById('open-layer-file')?.addEventListener('click', () => layerInput?.click());
  layerInput?.addEventListener('change', async () => {
    const selection = layerInput.files?.[0];
    layerInput.value = '';
    if (!selection) return;
    try {
      const { openLayerEditor } = await import('./layer-editor/editor.js');
      await openLayerEditor(selection);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), true);
    }
  });

  setupSharedTranslationSettings();
  const addToBatch = setupStudioBatch();
  if (addToBatch) setupLibrary({ openChapter: files => acceptFiles(files, true), addToBatch });
  setupStudioAgent();
  setupQualityTools();
  setupGlossary(() => {
    // Without a page open, saving would delete the draft that Studio offers to restore.
    if (uploadTypeset.completed) saveStudioDraft();
  });
  setupFindReplace();
  setupSeriesMemory();

  setupDeskMenus();
  setupModelPicker();
  setupStudioSample();
  registerServiceWorker();
  setupOnboarding(acceptFiles);
}

/** The sample is a Vietnamese project. An English interface gets its names and dialogue in English. */
function sampleInUiLanguage<T>(manifest: T): T {
  if (getUiLanguage() !== 'en') return manifest;
  return JSON.parse(JSON.stringify(manifest), (key, value: unknown) =>
    key === 'language' ? 'en' : typeof value === 'string' ? localize(value) : value) as T;
}

function setupStudioSample(): void {
  const button = maybeById<HTMLButtonElement>('welcome-sample-btn');
  let loading = false;
  // Never replace the user's pages, even if they import a file while the sample loads.
  const canOpen = (): boolean => !editorState.processing && !editorState.files.length;
  const open = async (): Promise<void> => {
    if (loading || !canOpen()) return;
    loading = true;
    if (button) button.disabled = true;
    try {
      const response = await fetch('./assets/studio-sample.lzp', { mode: 'same-origin', redirect: 'error' });
      if (!response.ok) throw new Error();
      const blob = await response.blob();
      if (!canOpen()) return;
      await openProjectFile(new File([blob], 'studio-sample.lzp', { type: 'application/zip' }), sampleInUiLanguage);
      if (editorState.files.length === 4) {
        document.querySelectorAll<HTMLButtonElement>('#file-list .page-select')[2]?.click();
        const boxes = maybeById<HTMLButtonElement>('canvas-toggle-boxes');
        if (window.matchMedia?.('(min-width: 761px)').matches && boxes?.getAttribute('aria-pressed') === 'true') boxes.click();
      }
      if (!editorState.files.length) return;
      // The sample's third page is its lettering spread; select it just like a thumbnail click.
      maybeById('file-list')?.querySelectorAll<HTMLButtonElement>('.page-select')[2]?.click();
      if (window.matchMedia?.('(min-width: 761px)').matches) maybeById<HTMLButtonElement>('dock-layers')?.click();
    } catch {
      if (canOpen()) setStatus(t('studio.sampleUnavailable', 'Không mở được trang mẫu. Hãy thử lại hoặc chọn tệp trên máy.'), true);
    } finally {
      loading = false;
      if (button) button.disabled = false;
    }
  };
  const followLink = (): void => { if (location.hash === '#studio-demo') void open(); };
  button?.addEventListener('click', () => void open());
  window.addEventListener?.('hashchange', followLink);
  followLink();
}

function showAppUpdateBanner(): void {
  const banner = maybeById('app-update-banner');
  if (!banner) return;
  banner.hidden = false;
  maybeById('app-update-reload')?.addEventListener('click', () => {
    window.location?.reload?.();
  }, { once: true });
  maybeById('app-update-dismiss')?.addEventListener('click', () => {
    banner.hidden = true;
  }, { once: true });
}

export function bindServiceWorkerUpdates(sw: Pick<ServiceWorkerContainer, 'controller' | 'register' | 'addEventListener'>): void {
  const hadController = Boolean(sw.controller);
  let prompted = false;
  const promptUpdate = (): void => {
    if (!hadController || prompted) return;
    prompted = true;
    showAppUpdateBanner();
  };
  sw.addEventListener?.('controllerchange', promptUpdate);
  const register = (): void => {
    let lastCheckedAt = Date.now();
    sw.register('./sw.js', { scope: './', updateViaCache: 'none' })
      .then(reg => {
        if (hadController && reg.waiting) promptUpdate();
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState !== 'visible') return;
          if (Date.now() - lastCheckedAt < 5 * 60_000) return;
          lastCheckedAt = Date.now();
          reg.update().catch(() => {});
        });
      })
      .catch(() => {});
  };
  if (document.readyState === 'complete') register();
  else window.addEventListener?.('load', register, { once: true });
}

function registerServiceWorker(): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  const proto = window.location?.protocol;
  const host = window.location?.hostname;
  const secure = proto === 'https:' || host === 'localhost' || host === '127.0.0.1';
  if (!secure) return;
  bindServiceWorkerUpdates(navigator.serviceWorker);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}
