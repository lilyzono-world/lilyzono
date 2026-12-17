import { trackFeatureUse } from '../analytics.js';
import { getAppMode, setAppMode } from '../app-mode.js';
import { t, tf } from '../i18n.js';
import { readImageArchive, readProject } from '../local-typeset/project.js';
import { createTypesetSession, type TypesetPageAction } from '../local-typeset/session.js';
import { setStatus } from '../status.js';
import { byId, maybeById } from '../types/dom.js';
import {
  cancelScheduledDraftSave,
  clearDraft,
  loadDraft,
  peekDraft,
  scheduleDraftSave,
} from './draft-store.js';
import { lockedTargetForModel, parseLocalModel } from './shared-settings.js';
import { editorState as state, type TranslationMode } from './state.js';
import { setWorkbenchBusy, showWorkbenchResults, updateWorkbenchFiles } from './workbench.js';
import { type PageState } from '../types/domain.js';

function hideRecoveryBanner(): void {
  const banner = maybeById('draft-recovery-banner');
  if (banner) banner.hidden = true;
}

function triggerAutoSave(kind: 'upload' | 'manual'): void {
  const session = kind === 'manual' ? manualTypeset : uploadTypeset;
  if (!session.completed) return;
  scheduleDraftSave(async () => {
    const snap = await session.snapshotProject();
    return snap ? { ...snap, updatedAt: Date.now() } : null;
  });
}

export const uploadTypeset = createTypesetSession({ onMutate: () => triggerAutoSave('upload') });
export const manualTypeset = createTypesetSession({ onMutate: () => triggerAutoSave('manual') });

export function clearUploadTypeset(): void {
  uploadTypeset.reset();
  const results = byId('local-typeset-results');
  results.replaceChildren();
  results.hidden = true;
  byId('local-typeset-exports').hidden = true;
  updateTranslateButton();
}

function renderFiles(): void {
  updateWorkbenchFiles(state.files);
}

export async function importPagesIntoStudio(
  pages: PageState[],
  allFiles: File[],
  pageAction?: TypesetPageAction,
): Promise<void> {
  if (state.processing) return;
  setProcessing(true);
  try {
    const results = byId('local-typeset-results');
    await uploadTypeset.restore(pages, results, setStatus, pageAction);
    cancelScheduledDraftSave();
    hideRecoveryBanner();
    state.files = allFiles;
    state.resultMode = state.translationMode;
    state.translationJob = null;
    manualTypeset.reset();
    const manualResults = byId('manual-typeset-results');
    manualResults.replaceChildren();
    manualResults.hidden = true;
    byId('manual-typeset-exports').hidden = true;
    byId('local-typeset-exports').hidden = !pages.length;
    showWorkbenchResults(results, state.files);
    updateTranslateButton();
    setStatus(
      pages.length === allFiles.length
        ? tf('dyn.form.importedAll', 'Đã chuyển {count} trang đã dịch sang Studio (không cần dịch lại).', {
            count: pages.length,
          })
        : tf('dyn.form.importedPartial', 'Đã chuyển {done}/{total} trang đã dịch sang Studio.', {
            done: pages.length,
            total: allFiles.length,
          }),
    );
  } finally {
    setProcessing(false);
  }
}

async function restoreStudioProject(file: File): Promise<void> {
  setAppMode('edit');
  const pages = await readProject(file);
  const results = byId('local-typeset-results');
  await uploadTypeset.restore(pages, results, setStatus);
  cancelScheduledDraftSave();
  hideRecoveryBanner();
  state.files = pages.map(page => page.image);
  state.resultMode = state.translationMode;
  state.translationJob = null;
  manualTypeset.reset();
  const manualResults = byId('manual-typeset-results');
  manualResults.replaceChildren();
  manualResults.hidden = true;
  byId('manual-typeset-exports').hidden = true;
  byId('local-typeset-exports').hidden = false;
  renderFiles();
  showWorkbenchResults(results, state.files);
  setStatus(tf('dyn.form.openedLzp', 'Đã mở {count} trang từ dự án.', { count: pages.length }));
  trackFeatureUse('open_project');
}

export async function openProjectFile(file: File): Promise<void> {
  if (state.processing) return;
  setProcessing(true);
  try {
    await restoreStudioProject(file);
  } catch (error) {
    setStatus(error instanceof Error ? error.message : String(error), true);
  } finally {
    setProcessing(false);
  }
}

export function setupDropzone(
  openLayerFile?: (file: File) => Promise<boolean>,
): (fileList: FileList | File[] | null | undefined) => void {
  const dropzone = byId('dropzone');
  const surface = byId('canvas-surface');
  const fileInput = byId<HTMLInputElement>('file-input');
  const clearPages = byId<HTMLDialogElement>('clear-pages-dialog');
  const filenames = new Intl.Collator('vi', { numeric: true, sensitivity: 'base' });

  function setFiles(files: File[]): void {
    hideRecoveryBanner();
    if (!files.length) void clearDraft();
    else cancelScheduledDraftSave();
    manualTypeset.reset();
    const manualResults = byId('manual-typeset-results');
    manualResults.replaceChildren();
    manualResults.hidden = true;
    byId('manual-typeset-exports').hidden = true;
    state.files = files;
    state.translationJob = null;
    clearUploadTypeset();
    updateTranslateButton();
    renderFiles();
    setStatus('');
  }

  function addImages(valid: File[]): void {
    hideRecoveryBanner();
    setAppMode('edit');
    valid.sort((a, b) => filenames.compare(a.name, b.name) || a.name.localeCompare(b.name, 'vi'));
    if (!valid.length) return;
    if (state.files.length + valid.length > 50) {
      setStatus(t('dyn.form.max50', 'Bộ ảnh tối đa 50 trang.'), true);
      return;
    }
    if (!state.files.length) setFiles(valid);
    else {
      state.files.push(...valid);
      renderFiles();
      updateTranslateButton();
      setStatus(tf('dyn.form.addedImages', 'Đã thêm {count} ảnh.', { count: valid.length }));
    }
    trackFeatureUse('import_images');
  }

  async function importArchives(archives: File[], initialImages: File[]): Promise<void> {
    setProcessing(true);
    try {
      const collected = [...initialImages];
      for (const archive of archives) {
        const remaining = 50 - state.files.length - collected.length;
        if (remaining <= 0) {
          throw new Error(t('dyn.form.max50', 'Bộ ảnh tối đa 50 trang.'));
        }
        setStatus(tf('dyn.form.extracting', 'Đang giải nén ảnh từ {name}…', { name: archive.name }));
        collected.push(...(await readImageArchive(archive, remaining)));
      }
      addImages(collected);
      trackFeatureUse('import_archive');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), true);
    } finally {
      setProcessing(false);
    }
  }

  function acceptFiles(fileList: FileList | File[] | null | undefined): void {
    if (state.processing) return;
    const all = Array.from(fileList || []);
    if (!all.length) return;
    const images: File[] = [];
    const archives: File[] = [];
    const projects: File[] = [];
    const psdFiles: File[] = [];
    for (const file of all) {
      if (/\.(zip|cbz|pdf)$/i.test(file.name)) archives.push(file);
      else if (/\.lzp$/i.test(file.name)) projects.push(file);
      else if (/\.(psd|psb)$/i.test(file.name)) psdFiles.push(file);
      else if (file.type.startsWith('image/') || (!file.type && /\.(png|jpe?g|webp|gif|avif)$/i.test(file.name))) {
        images.push(file);
      }
    }
    if (projects.length === 1 && !images.length && !archives.length && !psdFiles.length) {
      void openProjectFile(projects[0]);
      return;
    }
    if (psdFiles.length === 1 && !images.length && !archives.length && !projects.length && openLayerFile) {
      setAppMode('edit');
      void openLayerFile(psdFiles[0]);
      return;
    }
    if (archives.length) {
      void importArchives(archives, images);
      return;
    }
    if (!images.length) {
      setStatus(
        t('dyn.form.unsupported', 'Chỉ hỗ trợ ảnh PNG, JPG, WEBP, GIF, AVIF, tệp ZIP/CBZ/PDF, dự án LZP hoặc PSD/PSB.'),
        true,
      );
      return;
    }
    addImages(images);
  }

  dropzone.addEventListener('click', () => fileInput.click());
  byId('clear-files').addEventListener('click', () => clearPages.showModal());
  byId('cancel-clear-pages').addEventListener('click', () => clearPages.close());
  byId('confirm-clear-pages').addEventListener('click', () => {
    clearPages.close();
    if (state.processing) return;
    if (state.files.length) trackFeatureUse('clear_pages');
    setFiles([]);
    fileInput.value = '';
    dropzone.focus();
  });
  fileInput.addEventListener('change', () => {
    acceptFiles(fileInput.files);
    fileInput.value = '';
  });

  surface.addEventListener('dragover', e => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    if (!state.processing) surface.classList.add('dragover');
  });
  surface.addEventListener('dragleave', e => {
    if (!surface.contains(e.relatedTarget as Node | null)) surface.classList.remove('dragover');
  });
  surface.addEventListener('drop', e => {
    e.preventDefault();
    surface.classList.remove('dragover');
    acceptFiles(e.dataTransfer?.files);
  });
  document.addEventListener('paste', event => {
    const target = event.target as { closest?: (selector: string) => Element | null } | null;
    if (
      getAppMode() !== 'edit' ||
      state.processing ||
      event.defaultPrevented ||
      maybeById<HTMLDialogElement>('layer-dialog')?.open ||
      target?.closest?.('textarea, input:not([type="file"]), [contenteditable]:not([contenteditable="false"])')
    ) {
      return;
    }
    const clipboard = event.clipboardData;
    const supported = (file: File | null | undefined): file is File => Boolean(file?.type.startsWith('image/'));
    const files = Array.from(clipboard?.files ?? []).filter(supported);
    if (!files.length) {
      files.push(
        ...Array.from(clipboard?.items ?? [])
          .filter(item => item.kind === 'file' && item.type.startsWith('image/'))
          .map(item => item.getAsFile())
          .filter(supported),
      );
    }
    if (!files.length) return;
    event.preventDefault();
    acceptFiles(files);
  });
  return acceptFiles;
}

const WEB_PREFS_STORAGE_KEY = 'lilyzono.web.prefs';

interface WebPrefs {
  mode?: TranslationMode;
  localModel?: string;
  jvrModel?: string;
  sfxMode?: string;
  sourceLang?: string;
  readingOrder?: string;
  keepScreentone?: boolean;
  freeTarget?: string;
  localTarget?: string;
  fileTarget?: string;
  apiTarget?: string;
}

function readWebPrefs(): WebPrefs {
  try {
    const raw = globalThis.localStorage?.getItem(WEB_PREFS_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as WebPrefs) : {};
  } catch {
    return {};
  }
}

function saveWebPrefs(patch: Partial<WebPrefs>): void {
  try {
    const next = { ...readWebPrefs(), ...patch };
    globalThis.localStorage?.setItem(WEB_PREFS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Preference storage is optional in private browsing contexts.
  }
}

function hasSavedApiKey(): boolean {
  try {
    if (globalThis.sessionStorage?.getItem('lilyzono.api.key')?.trim()) return true;
    const raw = globalThis.localStorage?.getItem('lilyzono.api.config');
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { apiKey?: unknown };
    return typeof parsed.apiKey === 'string' && parsed.apiKey.trim().length > 0;
  } catch {
    return false;
  }
}

export function setupTranslationTabs(): void {
  const modes: TranslationMode[] = ['free', 'api', 'local', 'file', 'jvr'];
  const tabs = modes.map(mode => byId(`script-${mode}-tab`));
  const scriptFile = byId<HTMLInputElement>('translation-file');
  const scriptName = byId('script-file-name');
  const clearScript = byId<HTMLButtonElement>('clear-script-file');
  let prefs = readWebPrefs();

  function renderScriptFile(): void {
    const file = scriptFile.files?.[0];
    scriptName.textContent = file?.name || 'TXT, DOCX, XLSX';
    scriptName.title = file?.name || '';
    clearScript.hidden = !file;
  }

  scriptFile.addEventListener('change', renderScriptFile);
  clearScript.addEventListener('click', () => {
    if (scriptFile.files?.length) trackFeatureUse('remove_script');
    scriptFile.value = '';
    renderScriptFile();
    scriptFile.focus();
  });

  function activate(index: number, persist = true): void {
    if (state.translationMode !== modes[index]) setStatus('');
    state.translationMode = modes[index];
    if (persist) {
      prefs.mode = state.translationMode;
      saveWebPrefs({ mode: state.translationMode });
    }
    const onDevice = state.translationMode === 'local' || state.translationMode === 'jvr';
    tabs.forEach((tab, i) => {
      tab.tabIndex = i === index ? 0 : -1;
      tab.setAttribute('aria-selected', String(i === index));
      byId(tab.getAttribute?.('aria-controls') || `script-${modes[i]}-panel`).hidden = i !== index;
    });
    updateTranslateButton();
    byId('workspace-settings').hidden = onDevice;
    byId('image-limit').hidden = onDevice;
    document.dispatchEvent?.(new Event('translationmodechange'));
  }

  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => activate(i, true));
    tab.addEventListener('keydown', event => {
      if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const last = modes.length - 1;
      const next =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? last
            : (i + (event.key === 'ArrowRight' ? 1 : last)) % modes.length;
      activate(next, true);
      tabs[next].focus();
    });
  });
  byId('local-download-text').addEventListener('click', () => {
    uploadTypeset.downloadText().catch(error => setStatus(error instanceof Error ? error.message : String(error), true));
  });
  const projectFile = byId<HTMLInputElement>('project-file');
  byId('open-project').addEventListener('click', () => projectFile.click());
  projectFile.addEventListener('change', () => {
    const file = projectFile.files?.[0];
    projectFile.value = '';
    if (file) void openProjectFile(file);
  });
  for (const [id, session] of [
    ['local-typeset-exports', uploadTypeset],
    ['manual-typeset-exports', manualTypeset],
  ] as const) {
    const toolbar = byId(id);
    toolbar.addEventListener('click', async event => {
      const format = (event.target as { dataset?: DOMStringMap } | null)?.dataset?.format;
      if (!format || state.processing) return;
      setProcessing(true);
      try {
        if (format === 'lzp') {
          await session.downloadProject(setStatus);
          setStatus(t('dyn.form.savedLzp', 'Đã lưu dự án LZP.'));
        } else if (format === 'pdf') {
          await session.downloadPdf('lilyzono-manga', setStatus);
          setStatus(t('dyn.form.createdPdf', 'Đã tạo tệp PDF.'));
        } else {
          await session.downloadPages(format as 'png' | 'psd', setStatus);
          setStatus(tf('dyn.form.createdZip', 'Đã tạo ZIP {fmt}.', { fmt: format.toUpperCase() }));
        }
      } catch (error) {
        setStatus(error instanceof Error ? error.message : String(error), true);
      } finally {
        setProcessing(false);
      }
    });
  }

  const restoreSelect = (id: string, key: keyof WebPrefs, value: string | undefined): void => {
    const el = maybeById<HTMLSelectElement>(id);
    if (!el) return;
    if (typeof value === 'string' && Array.from(el.options ?? []).some(opt => opt.value === value)) {
      el.value = value;
    }
    el.addEventListener?.('change', () => saveWebPrefs({ [key]: el.value }));
  };
  restoreSelect('local-model', 'localModel', prefs.localModel);
  restoreSelect('jvr-model', 'jvrModel', prefs.jvrModel);
  restoreSelect('sfx-mode', 'sfxMode', prefs.sfxMode);
  restoreSelect('source-lang', 'sourceLang', prefs.sourceLang);
  restoreSelect('reading-order', 'readingOrder', prefs.readingOrder);
  restoreSelect('free-target', 'freeTarget', prefs.freeTarget);
  restoreSelect('local-target', 'localTarget', prefs.localTarget);
  restoreSelect('file-target', 'fileTarget', prefs.fileTarget);
  restoreSelect('api-target', 'apiTarget', prefs.apiTarget);
  const keepScreentone = maybeById<HTMLInputElement>('keep-screentone');
  if (keepScreentone) {
    if (typeof prefs.keepScreentone === 'boolean') keepScreentone.checked = prefs.keepScreentone;
    keepScreentone.addEventListener?.('change', () =>
      saveWebPrefs({ keepScreentone: keepScreentone.checked }),
    );
  }

  const preferredMode: TranslationMode =
    prefs.mode && modes.includes(prefs.mode)
      ? prefs.mode
      : hasSavedApiKey()
        ? 'api'
        : 'free';
  activate(modes.indexOf(preferredMode), false);

  for (const [id, feature] of [
    ['reading-order', 'reading_order'],
    ['keep-screentone', 'keep_screentone'],
  ] as const) {
    byId(id).addEventListener('change', () => trackFeatureUse(feature));
  }

  if (typeof globalThis.window?.addEventListener === 'function') {
    globalThis.window.addEventListener('beforeunload', event => {
      if (state.processing || uploadTypeset.completed > 0 || manualTypeset.completed > 0) {
        event.preventDefault();
        event.returnValue = '';
      }
    });
  }
}

function formatDraftTimestamp(ms: number): string {
  const date = new Date(ms);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const mo = String(date.getMonth() + 1).padStart(2, '0');
  return `${hh}:${mm} ${dd}/${mo}`;
}

export function setupDraftRecovery(): void {
  const banner = maybeById('draft-recovery-banner');
  const text = maybeById('draft-recovery-text');
  const restoreBtn = maybeById<HTMLButtonElement>('draft-restore-btn');
  const discardBtn = maybeById<HTMLButtonElement>('draft-discard-btn');
  if (!banner || !text || !restoreBtn || !discardBtn) return;

  restoreBtn.addEventListener('click', async () => {
    if (state.processing || state.files.length || uploadTypeset.completed || manualTypeset.completed) return;
    setProcessing(true);
    try {
      const record = await loadDraft();
      if (!record) {
        banner.hidden = true;
        setStatus(t('dyn.form.noDraft', 'Không tìm thấy dữ liệu bản nháp để khôi phục.'), true);
        return;
      }
      await restoreStudioProject(new File([record.blob], 'autosave.lzp', { type: 'application/zip' }));
      trackFeatureUse('draft_restore');
    } catch (error) {
      // A failed restore should leave the saved copy (and retry/discard controls) intact.
      setStatus(error instanceof Error ? error.message : String(error), true);
    } finally {
      setProcessing(false);
    }
  });
  discardBtn.addEventListener('click', () => {
    if (state.processing) return;
    void clearDraft();
    banner.hidden = true;
    trackFeatureUse('draft_discard');
  });

  void peekDraft().then(summary => {
    if (!summary || state.files.length || uploadTypeset.completed > 0 || manualTypeset.completed > 0) {
      return;
    }
    text.textContent = tf('dyn.draft.found', 'Tìm thấy bản nháp chưa xuất: {count} trang · {name} ({time})', {
      count: summary.pageCount,
      name: summary.firstPageName,
      time: formatDraftTimestamp(summary.updatedAt),
    });
    banner.hidden = false;
  });
}

export function updateTranslateButton(): void {
  const localModel = parseLocalModel(byId<HTMLSelectElement>('local-model').value);
  byId<HTMLSelectElement>('local-target').disabled = state.processing || Boolean(lockedTargetForModel(localModel));
  const button = byId<HTMLButtonElement>('translate-submit-btn');
  byId<HTMLButtonElement>('export-ocr-project').disabled = state.processing || !state.files.length;
  const pending = state.translationMode === state.translationJob?.provider;
  const count = uploadTypeset.completed;
  byId('clean-submit-btn').textContent = state.translationJob?.provider === 'cleanup'
    ? t('dyn.btn.cleanResume', 'Xóa chữ tiếp') : t('dyn.btn.cleanStart', 'Xóa chữ');
  button.textContent = pending ? t('dyn.btn.resume', 'Dịch tiếp') : t('dyn.btn.start', 'Dịch và dàn chữ');
  button.disabled = state.processing;
  byId('local-download-text').hidden =
    (state.resultMode !== 'local' && state.resultMode !== 'jvr' && state.resultMode !== 'api') || !count;
  for (const id of ['file-target', 'free-target', 'free-guide', 'api-target', 'api-guide']) {
    const el = maybeById<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(id);
    if (el) el.disabled = state.processing || (pending && id.startsWith(state.translationMode));
  }
}

const processingListeners = new Set<() => void>();

export function onStudioProcessingChange(listener: () => void): void {
  processingListeners.add(listener);
}

export function setProcessing(active: boolean): void {
  state.processing = active;
  setWorkbenchBusy(active);
  byId('raw-download-section').inert = active;
  byId<HTMLButtonElement>('chapter-reader-retry').disabled = active;
  byId<HTMLButtonElement>('submit-btn').disabled = active;
  byId<HTMLButtonElement>('clean-submit-btn').disabled = active;
  const detectBtn = maybeById<HTMLButtonElement>('detect-submit-btn');
  if (detectBtn) detectBtn.disabled = active;
  for (const id of [
    'dropzone',
    'add-pages',
    'clear-files',
    'script-local-tab',
    'script-file-tab',
    'script-free-tab',
    'file-input',
    'local-target',
    'local-model',
    'local-guide',
    'sfx-mode',
    'source-lang',
    'open-project',
  ]) {
    byId<HTMLButtonElement | HTMLInputElement>(id).disabled = active;
  }
  for (const id of [
    'process-all-pages',
    'raw-source-lang',
    'script-jvr-tab',
    'jvr-model',
    'jvr-install-model',
    'jvr-import-model',
    'jvr-import-files',
    'jvr-clear-models',
    'jvr-guide',
    'script-api-tab',
    'api-provider',
    'api-key',
    'api-key-toggle',
    'api-key-clear',
    'api-test-connection',
    'api-model',
    'api-model-custom',
    'api-base-url',
    'api-target',
    'api-guide',
    'draft-restore-btn',
    'draft-discard-btn',
  ]) {
    const el = maybeById<HTMLButtonElement | HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(id);
    if (el) el.disabled = active;
  }
  updateTranslateButton();
  for (const id of ['local-typeset-results', 'manual-typeset-results', 'dock-edit-panel']) {
    byId(id).inert = active;
  }
  for (const listener of processingListeners) listener();
}
