import { isLibraryShown, setStudioReading } from '../app-mode.js';
import { getUiLanguage, isFirstRun, onUiLanguageChange, t, tf, type UiLanguage } from '../i18n.js';
import { readImageArchive, readProject } from '../project/project.js';
import { unreadPagesMessage } from '../project/pdf-import.js';
import { createTypesetSession } from './session.js';
import { splitLongStrips } from '../project/strip-split.js';
import { setSavedFolder, setStatus, setStatusProgress } from '../status.js';
import { chatGptModels } from '../agent/native-agent.js';
import { byId, maybeById } from '../types/dom.js';
import {
  cancelScheduledDraftSave,
  clearDraft,
  loadDraft,
  peekDraft,
  scheduleDraftSave,
} from '../project/draft-store.js';
import { setGlossary } from '../translation/glossary.js';
import { lockedTargetForModel, parseLocalModel } from './shared-settings.js';
import { editorState as state, STUDIO_PAGE_LIMIT, type TranslationMode } from './state.js';
import { setWorkbenchBusy, updateWorkbenchFiles } from './workbench.js';

function hideRecoveryBanner(): void {
  const banner = maybeById('draft-recovery-banner');
  if (banner) banner.hidden = true;
}

/** The last draft of these pages could not be saved, and whether the user knows. */
let draftRefused = false, refusalTold = false;

function forgetRefusedDraft(): void {
  draftRefused = refusalTold = false;
}

/** Said once, and not during a run, whose progress would replace it at once. */
function tellRefusedDraft(): void {
  if (!draftRefused || refusalTold || state.processing) return;
  refusalTold = true;
  setStatus([
    byId('status-banner').textContent,
    t('dyn.form.draftRefused', 'Không tự lưu được bản nháp của bộ trang này. Hãy tự lưu dự án (.lzp) để không mất công.'),
  ].filter(Boolean).join(' '), true);
}

export function saveStudioDraft(): void {
  if (!uploadTypeset.completed) {
    forgetRefusedDraft();
    void clearDraft();
    return;
  }
  scheduleDraftSave(async () => {
    const snap = await uploadTypeset.snapshotProject();
    return snap ? { ...snap, updatedAt: Date.now() } : null;
  }, undefined, saved => {
    if (saved) forgetRefusedDraft();
    else draftRefused = true;
    tellRefusedDraft();
  });
}

export const uploadTypeset = createTypesetSession({ onMutate: saveStudioDraft, files: () => state.files, glossary: () => state.glossary });

function clearUploadTypeset(): void {
  forgetRefusedDraft();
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

async function restoreStudioProject(file: File, edit?: Parameters<typeof readProject>[1]): Promise<void> {
  setStudioReading(false);
  const { pages, glossary } = await readProject(file, edit);
  const results = byId('local-typeset-results');
  await uploadTypeset.restore(pages, results, setStatus);
  cancelScheduledDraftSave();
  forgetRefusedDraft();
  hideRecoveryBanner();
  state.files = pages.map(page => page.image);
  state.translationJob = null;
  setGlossary(glossary);
  byId('local-typeset-exports').hidden = false;
  renderFiles();
  setStatus(tf('dyn.form.openedLzp', 'Đã mở {count} trang từ dự án.', { count: pages.length }));
}

export async function openProjectFile(file: File, edit?: Parameters<typeof readProject>[1]): Promise<void> {
  if (state.processing) return;
  setProcessing(true);
  try {
    await restoreStudioProject(file, edit);
  } catch (error) {
    setStatus(error instanceof Error ? error.message : String(error), true);
  } finally {
    setProcessing(false);
  }
}

export const tooManyPages = (): string => tf('dyn.form.tooManyPages', 'Bộ ảnh tối đa {max} trang.', { max: STUDIO_PAGE_LIMIT });

/** Keep the same array so existing Studio results and their undo history stay attached. */
export function appendStudioPages(files: File[]): void {
  state.files.push(...files);
  renderFiles();
  updateTranslateButton();
  setStatus(tf('dyn.form.addedImages', 'Đã thêm {count} ảnh.', { count: files.length }));
}

const filenames = new Intl.Collator('vi', { numeric: true, sensitivity: 'base' });

/** For loose images and archives. The pages inside an archive already come in reading order. */
const sortByFileName = (files: File[]): File[] =>
  [...files].sort((a, b) => filenames.compare(a.name, b.name) || a.name.localeCompare(b.name, 'vi'));

/** `chapter`: a whole chapter, its pages in order, that takes the place of the open pages. */
export type AcceptFiles = (fileList: FileList | File[] | null | undefined, chapter?: boolean) => Promise<void>;

export function setupDropzone(
  openLayerFile?: (file: File) => Promise<boolean>,
): AcceptFiles {
  const dropzone = byId('dropzone');
  const surface = byId('canvas-surface');
  const fileInput = byId<HTMLInputElement>('file-input');
  const clearPages = byId<HTMLDialogElement>('clear-pages-dialog');

  function setFiles(files: File[]): void {
    hideRecoveryBanner();
    if (!files.length) void clearDraft();
    else cancelScheduledDraftSave();
    state.files = files;
    state.translationJob = null;
    clearUploadTypeset();
    renderFiles();
    setStatus('');
  }

  async function addImages(valid: File[], chapter: boolean, warnings: string[]): Promise<void> {
    hideRecoveryBanner();
    setStudioReading(false);
    if (!valid.length) return;
    const open = chapter ? 0 : state.files.length;
    if (open + valid.length > STUDIO_PAGE_LIMIT) throw new Error(tooManyPages());
    const { files, strips, rough } = await splitLongStrips(valid, setStatus);
    if (open + files.length > STUDIO_PAGE_LIMIT) {
      throw new Error(tf('dyn.strip.tooManyPages', 'Sau khi tách trang, chương này cần {count} trang, còn Studio mở tối đa {max} trang một lần.', { count: open + files.length, max: STUDIO_PAGE_LIMIT }));
    }
    if (!open) setFiles(files);
    else appendStudioPages(files);
    const count = files.length;
    if (rough) warnings.push(tf('dyn.strip.rough', 'Đã tách {strips} dải ảnh dài: thêm {count} trang. {rough} chỗ cắt không có khoảng trống giữa các khung nên đi qua tranh.', { strips, count, rough }));
    // Shown as an error because the edit view hides every other message, and these pages need a look.
    if (warnings.length) setStatus(warnings.join(' '), true);
    else if (strips) setStatus(tf('dyn.strip.done', 'Đã tách {strips} dải ảnh dài: thêm {count} trang.', { strips, count }));
  }

  async function importFiles(archives: File[], images: File[], chapter: boolean): Promise<void> {
    setProcessing(true);
    try {
      if (!chapter) [images, archives] = [images, archives].map(sortByFileName);
      const collected = [...images];
      const warnings: string[] = [];
      for (const archive of archives) {
        const remaining = STUDIO_PAGE_LIMIT - (chapter ? 0 : state.files.length) - collected.length;
        if (remaining <= 0) {
          throw new Error(tooManyPages());
        }
        setStatus(tf('dyn.form.extracting', 'Đang giải nén ảnh từ {name}…', { name: archive.name }));
        collected.push(...(await readImageArchive(archive, remaining, unread => {
          warnings.push(unreadPagesMessage(archive.name, unread));
        })));
      }
      await addImages(collected, chapter, warnings);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), true);
    } finally {
      setProcessing(false);
    }
  }

  async function acceptFiles(fileList: FileList | File[] | null | undefined, chapter = false): Promise<void> {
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
      await openProjectFile(projects[0]);
      return;
    }
    if (psdFiles.length === 1 && !images.length && !archives.length && !projects.length && openLayerFile) {
      setStudioReading(false);
      await openLayerFile(psdFiles[0]);
      return;
    }
    if (!archives.length && !images.length) {
      setStatus(
        t('dyn.form.unsupported', 'Chỉ hỗ trợ ảnh PNG, JPG, WEBP, GIF, AVIF, tệp ZIP/CBZ/PDF, dự án LZP hoặc PSD/PSB.'),
        true,
      );
      return;
    }
    await importFiles(archives, images, chapter);
  }

  dropzone.addEventListener('click', () => fileInput.click());
  byId('clear-files').addEventListener('click', () => clearPages.showModal());
  byId('cancel-clear-pages').addEventListener('click', () => clearPages.close());
  byId('confirm-clear-pages').addEventListener('click', () => {
    clearPages.close();
    if (state.processing) return;
    setFiles([]);
    fileInput.value = '';
    dropzone.focus();
  });
  fileInput.addEventListener('change', () => {
    void acceptFiles(fileInput.files);
    fileInput.value = '';
  });

  // Dragging the page's own picture and letting go over the canvas would add it as another page.
  surface.addEventListener('dragstart', e => e.preventDefault());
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
    void acceptFiles(e.dataTransfer?.files);
  });
  document.addEventListener('paste', event => {
    const target = event.target as { closest?: (selector: string) => Element | null } | null;
    if (
      state.processing ||
      isLibraryShown() ||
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
    void acceptFiles(files);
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
  /** Translate into the language of the interface, until the user picks another one. */
  targetFollowsInterface?: boolean;
}

const TARGETS = { 'free-target': 'freeTarget', 'local-target': 'localTarget', 'file-target': 'fileTarget', 'api-target': 'apiTarget' } as const;

export function readWebPrefs(): WebPrefs {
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

/** Every way to get a translation, in the order the choices are listed. */
const TRANSLATION_MODES: readonly TranslationMode[] = ['free', 'api', 'jvr', 'local', 'file'];

/** Picks the translator and shows what it needs in Settings. Google needs nothing, so the API key setup stays. */
export function setTranslationMode(mode: TranslationMode, persist = true): void {
  if (state.processing) return;
  if (state.translationMode !== mode) setStatus('');
  state.translationMode = mode;
  if (persist) saveWebPrefs({ mode });
  const setup = mode === 'free' ? 'api' : mode;
  for (const item of TRANSLATION_MODES) {
    const panel = maybeById(`script-${item}-panel`);
    if (panel) panel.hidden = item !== setup;
    const target = maybeById(`${item}-target-field`);
    if (target) target.hidden = item !== mode;
  }
  updateTranslateButton();
  byId('image-limit').hidden = mode === 'local' || mode === 'jvr';
  document.dispatchEvent?.(new Event('translationmodechange'));
}

export function setupTranslationSettings(): void {
  const scriptFile = byId<HTMLInputElement>('translation-file');
  const scriptName = byId('script-file-name');
  const clearScript = byId<HTMLButtonElement>('clear-script-file');
  // Someone who reads the interface in a language most likely wants the comic in it as well.
  const translateInto = (language: UiLanguage): void => {
    for (const [id, key] of Object.entries(TARGETS)) {
      const target = maybeById<HTMLSelectElement>(id);
      // It stays as it is for work that is under way.
      if (!target || target.disabled) continue;
      target.value = language;
      saveWebPrefs({ [key]: language });
    }
  };
  if (isFirstRun()) {
    saveWebPrefs({ targetFollowsInterface: true });
    translateInto(getUiLanguage());
  }
  onUiLanguageChange(language => {
    if (readWebPrefs().targetFollowsInterface) translateInto(language);
  });
  const prefs = readWebPrefs();

  function renderScriptFile(): void {
    const file = scriptFile.files?.[0];
    scriptName.textContent = file?.name || 'TXT, DOCX, XLSX';
    scriptName.title = file?.name || '';
    clearScript.hidden = !file;
  }

  scriptFile.addEventListener('change', renderScriptFile);
  clearScript.addEventListener('click', () => {
    scriptFile.value = '';
    renderScriptFile();
    scriptFile.focus();
  });

  byId('local-download-text').addEventListener('click', () => exportStudio('txt'));
  const projectFile = byId<HTMLInputElement>('project-file');
  byId('open-project').addEventListener('click', () => projectFile.click());
  projectFile.addEventListener('change', () => {
    const file = projectFile.files?.[0];
    projectFile.value = '';
    if (file) void openProjectFile(file);
  });
  byId('local-typeset-exports').addEventListener('click', event => {
    const format = (event.target as HTMLElement | null)?.dataset?.format;
    if (format === 'lzp' || format === 'pdf' || format === 'png' || format === 'psd') return exportStudio(format);
  });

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
  for (const [id, key] of Object.entries(TARGETS)) {
    restoreSelect(id, key, prefs[key]);
    maybeById(id)?.addEventListener?.('change', () => saveWebPrefs({ targetFollowsInterface: false }));
  }
  const keepScreentone = maybeById<HTMLInputElement>('keep-screentone');
  if (keepScreentone) {
    if (typeof prefs.keepScreentone === 'boolean') keepScreentone.checked = prefs.keepScreentone;
    keepScreentone.addEventListener?.('change', () =>
      saveWebPrefs({ keepScreentone: keepScreentone.checked }),
    );
  }

  const preferredMode: TranslationMode =
    prefs.mode && TRANSLATION_MODES.includes(prefs.mode)
      ? prefs.mode
      : hasSavedApiKey()
        ? 'api'
        : 'free';
  setTranslationMode(preferredMode, false);
  // Filling in a key while Google is chosen means the key should be used, and so does choosing ChatGPT once signed in.
  byId('script-api-panel').addEventListener('change', event => {
    const field = event.target as HTMLInputElement | null;
    const ready = byId<HTMLInputElement>('api-key').value.trim() || (byId<HTMLSelectElement>('api-provider').value === 'chatgpt' && chatGptModels().length);
    if (event.isTrusted && field?.type !== 'checkbox' && state.translationMode === 'free' && ready) {
      setTranslationMode('api');
    }
  });

  if (typeof globalThis.window?.addEventListener === 'function') {
    globalThis.window.addEventListener('beforeunload', event => {
      if (state.processing || uploadTypeset.completed > 0) {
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

// A scan can arrive during startup, before the recovery banner has been populated.
export let draftRecoveryReady = Promise.resolve();

export function setupDraftRecovery(): void {
  const banner = maybeById('draft-recovery-banner');
  const text = maybeById('draft-recovery-text');
  const restoreBtn = maybeById<HTMLButtonElement>('draft-restore-btn');
  const discardBtn = maybeById<HTMLButtonElement>('draft-discard-btn');
  if (!banner || !text || !restoreBtn || !discardBtn) return;

  restoreBtn.addEventListener('click', async () => {
    if (state.processing || state.files.length || uploadTypeset.completed) return;
    setProcessing(true);
    try {
      const record = await loadDraft();
      if (!record) {
        banner.hidden = true;
        setStatus(t('dyn.form.noDraft', 'Không tìm thấy dữ liệu bản nháp để khôi phục.'), true);
        return;
      }
      await restoreStudioProject(new File([record.blob], 'autosave.lzp', { type: 'application/zip' }));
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
  });

  draftRecoveryReady = peekDraft().then(summary => {
    if (!summary || state.files.length || uploadTypeset.completed > 0) {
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

async function exportStudio(format: 'lzp' | 'pdf' | 'png' | 'psd' | 'txt'): Promise<void> {
  if (state.processing) return;
  if (!uploadTypeset.completed) {
    setStatus(t('dyn.form.noExportPages', 'Chưa có trang nào sẵn sàng để xuất.'), true);
    return;
  }
  setProcessing(true);
  try {
    setStatus(t('dyn.form.preparingExport', 'Đang chuẩn bị tệp xuất…'));
    // The final archive/write still takes time after the last page is rendered.
    setStatusProgress(0, uploadTypeset.completed, true);
    if (format === 'txt') {
      if (!await uploadTypeset.downloadText()) {
        setStatus(t('dyn.form.noExportText', 'Không có văn bản để xuất.'), true);
        return;
      }
    } else if (format === 'lzp') await uploadTypeset.downloadProject(setStatus);
    else if (format === 'pdf') await uploadTypeset.downloadPdf('lilyzono-manga', setStatus);
    else setSavedFolder(await uploadTypeset.savePages(format, setStatus));
    if (format !== 'txt' && format !== 'lzp' && uploadTypeset.translated && uploadTypeset.completed === state.files.length) {
      for (const listener of exportListeners) listener();
    }
    if (format === 'png' || format === 'psd') return;
    setStatus(t('dyn.form.downloadRequested', 'Đã gửi yêu cầu tải tệp.'));
  } catch (error) {
    setStatus(error instanceof Error ? error.message : String(error), true);
  } finally {
    setStatusProgress();
    setProcessing(false);
  }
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
  const textExport = byId<HTMLButtonElement>('local-download-text');
  textExport.hidden = !count;
  textExport.disabled = state.processing;
  for (const button of byId('local-typeset-exports').querySelectorAll?.<HTMLButtonElement>('[data-format]') ?? []) {
    button.disabled = state.processing;
  }
  for (const id of ['file-target', 'free-target', 'api-target']) {
    const el = maybeById<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(id);
    if (el) el.disabled = state.processing || (pending && id.startsWith(state.translationMode));
  }
}

const exportListeners = new Set<() => void>();

/** After the translated chapter was saved as pictures or a PDF, with every page done. */
export function onStudioExported(listener: () => void): void {
  exportListeners.add(listener);
}

const processingListeners = new Set<() => void>();

export function onStudioProcessingChange(listener: () => void): void {
  processingListeners.add(listener);
}

// The run's own last message comes first, and another run may follow at once.
onStudioProcessingChange(() => setTimeout(tellRefusedDraft));

export function setProcessing(active: boolean): void {
  state.processing = active;
  setWorkbenchBusy(active);
  byId<HTMLButtonElement>('submit-btn').disabled = active;
  byId<HTMLButtonElement>('clean-submit-btn').disabled = active;
  const detectBtn = maybeById<HTMLButtonElement>('detect-submit-btn');
  if (detectBtn) detectBtn.disabled = active;
  for (const id of [
    'dropzone',
    'add-pages',
    'clear-files',
    'file-input',
    'local-target',
    'local-model',
    'sfx-mode',
    'source-lang',
    'open-project',
  ]) {
    byId<HTMLButtonElement | HTMLInputElement>(id).disabled = active;
  }
  for (const id of [
    'process-all-pages',
    'jvr-model',
    'jvr-install-model',
    'jvr-import-model',
    'jvr-import-files',
    'jvr-clear-models',
    'api-provider',
    'api-key',
    'api-key-toggle',
    'api-key-clear',
    'api-test-connection',
    'api-model',
    'api-model-custom',
    'api-base-url',
    'api-timeout',
    'api-target',
    'draft-restore-btn',
    'draft-discard-btn',
  ]) {
    const el = maybeById<HTMLButtonElement | HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(id);
    if (el) el.disabled = active;
  }
  updateTranslateButton();
  for (const id of ['local-typeset-results', 'dock-edit-panel']) {
    byId(id).inert = active;
  }
  for (const listener of processingListeners) listener();
}
