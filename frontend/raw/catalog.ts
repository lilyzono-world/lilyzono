import { trackEvent, trackFeatureUse, trackUsage } from '../analytics.js';
import { getAppMode, setAppMode, trackVisibleAppScreen } from '../app-mode.js';
import { clearUploadTypeset, importPagesIntoStudio, updateTranslateButton } from '../editor/form.js';
import {
  applyGlossaryToInputs,
  findGlossaryPresetByName,
  refreshGlossaryPresetsUi,
  saveGlossaryPreset,
} from '../editor/glossary-presets.js';
import { runEditorProcess } from '../editor/process.js';
import {
  lockedTargetForModel,
  parseLocalModel,
  readApiKeyConfigFromDom,
  readSelectedJvrModel,
  readSfxModeFromDom,
  readSourceLangFromDom,
} from '../editor/shared-settings.js';
import { editorState as state } from '../editor/state.js';
import { updateWorkbenchFiles } from '../editor/workbench.js';
import { getUiLanguage, onUiLanguageChange, t, tf } from '../i18n.js';
import { CLEANUP_REVISION, CPU_MODE, defaultCleanupStrategy, LIGHT_CLEANUP, NVIDIA_MODE, processingMode } from '../local-typeset/cleanup-version.js';
import { WorkerCancelledError } from '../translation/japanese-page.js';
import { seriesGuide, setActiveSeries } from '../translation/series-memory.js';
import { byId, maybeById } from '../types/dom.js';
import { type ApiKeyConfig, type CleanupStrategy, type ReadingOrder, type TargetLanguage } from '../types/domain.js';
import {
  buildBackupPayload,
  decodeSyncCode,
  encodeSyncCode,
  importBackupPayload,
  parseBackupPayload,
} from './backup.js';
import { setupFollowedLibraryUi } from './library-ui.js';
import {
  chapterId,
  type ChapterHistoryRecord,
  clearAllChapterHistory,
  deleteChapterHistory,
  formatChapterTitle,
  isScannedChapter,
  renameScan,
  readChapterHistory,
  readChapterSource,
  readingHistory,
  saveChapterSource,
} from './history.js';
import {
  CHAPTER_IMAGE_TYPES,
  createLocalChapterLoader,
  RAW_MAX_PAGES,
  type RawChapterLoader,
  type RawChapterPageEntry,
} from './images.js';
import {
  collectDroppedFiles,
  entryKey,
  groupArchiveSeriesName,
  inferSharedSeriesTitle,
  type LocalChapterBundle,
  mergeLocalChapterBundles,
  naturalNames,
  unpackLocalFileBundles,
} from './local-files.js';
import { getTitleMonogram } from './library-presentation.js';
import { setupChapterScan } from './chapter-scan.js';
import { renderQrSvg } from './qr-encode.js';
import { loadedReaderCore, readerCore } from './reader-wasm.js';
import { editorCore, loadedEditorCore } from '../local-typeset/wasm.js';
import { createChapterReader } from './reader.js';
import { readerText, sourceFingerprint, type ReaderScope } from './smart-reader.js';

export { groupArchiveSeriesName, inferSharedSeriesTitle };

interface ChapterData {
  loader: RawChapterLoader;
  entries: RawChapterPageEntry[];
  restoredSource: boolean;
}

const storedImageTypes = new Set<string>([...Object.values(CHAPTER_IMAGE_TYPES), 'image/jpg', '', 'application/octet-stream']);
async function readStoredChapter(id: string): Promise<RawChapterPageEntry[] | undefined> {
  const entries = await readChapterSource(id).catch(() => undefined);
  return entries && entries.length <= RAW_MAX_PAGES && entries.every(entry =>
    entry && typeof entry.filename === 'string' && entry.image instanceof Blob && entry.image.size > 0 &&
    storedImageTypes.has(entry.image.type) && /\.(?:png|jpe?g|gif|webp|avif)$/i.test(entry.filename),
  ) ? entries : undefined;
}

export interface ReaderExtensions {
  series?: (id: string) => string | undefined;
  neighbor?: (id: string, delta: number) => string | undefined;
  newScan?: (id: string) => void;
}

interface QueueRun {
  id: string;
  signature: string;
  paused: boolean;
  complete: boolean;
}

export function setupLocalReader(extensions: ReaderExtensions = {}) {
  const results = byId('raw-results');
  const series = byId<HTMLSelectElement>('raw-series');
  const chapters = byId<HTMLSelectElement>('raw-chapter');
  const read = byId<HTMLButtonElement>('raw-read');
  const clean = maybeById<HTMLButtonElement>('raw-clean');
  const openEditorBtn = maybeById<HTMLButtonElement>('raw-open-editor');
  const readerOpenEditBtn = maybeById<HTMLButtonElement>('chapter-reader-open-edit');
  const prevChapBtn = maybeById<HTMLButtonElement>('chapter-reader-prev-chap');
  const nextChapBtn = maybeById<HTMLButtonElement>('chapter-reader-next-chap');
  const backBtn = maybeById<HTMLButtonElement>('chapter-reader-back');
  const readerRename = maybeById<HTMLButtonElement>('chapter-reader-rename');
  const renameDialog = maybeById<HTMLDialogElement>('scan-rename-dialog');
  const renameName = maybeById<HTMLInputElement>('scan-rename-name');
  const renameError = maybeById('scan-rename-error');
  const renameSave = maybeById<HTMLButtonElement>('scan-rename-save');
  let renameId = '';
  const endNav = maybeById('chapter-reader-end-nav');
  const endPrevBtn = maybeById<HTMLButtonElement>('chapter-end-prev');
  const endNextBtn = maybeById<HTMLButtonElement>('chapter-end-next');
  const seriesShelf = maybeById('raw-series-shelf');
  const addFilesBtn = maybeById<HTMLButtonElement>('raw-add-files');
  const addFolderBtn = maybeById<HTMLButtonElement>('raw-add-folder');
  const chapterSortBtn = maybeById<HTMLButtonElement>('raw-chapter-sort');
  const chapterGrid = maybeById('raw-chapter-grid');
  const chapterFilter = maybeById<HTMLInputElement>('raw-chapter-filter');
  const dropzone = maybeById('reader-local-dropzone');
  const fileInput = maybeById<HTMLInputElement>('reader-file-input');
  const folderInput = maybeById<HTMLInputElement>('reader-folder-input');
  const openFilesBtn = maybeById<HTMLButtonElement>('reader-open-files');
  const openFolderBtn = maybeById<HTMLButtonElement>('reader-open-folder');
  const providerPills = Array.from(
    maybeById('reader-provider-pills')?.querySelectorAll?.<HTMLButtonElement>('[data-reader-provider]') ?? [],
  );
  const apiInline = maybeById('reader-api-inline');
  const translate = byId<HTMLButtonElement>('raw-translate');
  const guide = byId<HTMLInputElement | HTMLTextAreaElement>('raw-translation-guide');
  const provider = byId<HTMLSelectElement>('raw-translation-provider');
  const localModel = maybeById<HTMLSelectElement>('raw-local-model');
  const localModelField = maybeById('raw-local-model-field');
  const jvrModel = maybeById<HTMLSelectElement>('raw-jvr-model');
  const jvrModelField = maybeById('raw-jvr-model-field');
  const rawJvrNote = maybeById('raw-jvr-note');
  const rawApiNote = maybeById('raw-api-note');
  const target = byId<HTMLSelectElement>('raw-target');
  const options = byId('raw-reader-options');
  const retry = byId<HTMLButtonElement>('chapter-reader-retry');
  const skipBtn = maybeById<HTMLButtonElement>('chapter-reader-skip');
  const rawSfxMode = maybeById<HTMLSelectElement>('raw-sfx-mode');
  const rawSourceLang = maybeById<HTMLSelectElement>('raw-source-lang');
  const rawSourceField = maybeById('raw-source-field');
  const reader = createChapterReader(scope => readChapter('translate', undefined, false, scope));
  const readerAhead = maybeById('chapter-reader-ahead');
  const readerTranslateAll = maybeById('chapter-reader-translate-all');
  const readerProvider = maybeById<HTMLSelectElement>('chapter-reader-provider');
  const chapterApiModel = maybeById<HTMLSelectElement>('chapter-reader-api-model');
  const readerTranslatePage = maybeById('chapter-reader-translate-page');
  const saveGlossaryBtn = maybeById<HTMLButtonElement>('reader-save-glossary');
  const glossaryHint = maybeById('reader-glossary-hint');
  const exportBackupBtn = maybeById<HTMLButtonElement>('reader-export-backup');
  const importBackupBtn = maybeById<HTMLButtonElement>('reader-import-backup');
  const backupFileInput = maybeById<HTMLInputElement>('reader-backup-file');
  const historySection = byId('raw-reading-history');
  const historyList = byId('raw-history-list');
  const historyCount = maybeById('reader-history-count');
  const clearHistoryBtn = maybeById<HTMLButtonElement>('reader-clear-history');
  const windowDropOverlay = maybeById('reader-window-drop-overlay');
  const homeTabLocal = maybeById<HTMLButtonElement>('home-tab-local');
  const homeTabLibrary = maybeById<HTMLButtonElement>('home-tab-library');
  const homePanelLocal = maybeById('home-panel-local');
  const homePanelLibrary = maybeById('home-panel-library');
  const continueBar = maybeById('reader-continue-bar');
  const continueTitle = maybeById('reader-continue-title');
  const continueMeta = maybeById('reader-continue-meta');
  const continueFill = maybeById('reader-continue-fill');
  const continueBtn = maybeById<HTMLButtonElement>('reader-continue-btn');
  const toastEl = maybeById('lilyzono-toast');
  const status = byId('raw-status');

  const HOME_TAB_KEY = 'lilyzono.home.tab';
  type HomeTab = 'local' | 'library';
  const hasHomeTabs = Boolean(homeTabLocal && homeTabLibrary && homePanelLocal && homePanelLibrary);
  let activeHomeTab: HomeTab = (() => {
    if (globalThis.window?.location?.hash === '') return 'local';
    try {
      const saved = globalThis.localStorage?.getItem(HOME_TAB_KEY);
      return saved === 'library' ? 'library' : 'local';
    } catch {
      return 'local';
    }
  })();

  let busy = false;
  // Reader jobs keep their saved mode independent of the single-page Studio preference.
  const cleanupKey = 'lilyzono.reader.cleanup.strategy';
  const cleanupModels: [CleanupStrategy, string][] = [
    [NVIDIA_MODE, 'Có NVIDIA'],
    [CPU_MODE, 'Không có NVIDIA'],
  ];
  const cleanupPickers = ['raw-cleanup-strategy', 'chapter-reader-cleanup-strategy', 'scan-cleanup-strategy']
    .map(id => maybeById<HTMLSelectElement>(id)).filter(el => el !== null);
  const cleanupChoice = (value?: string | null) => processingMode(value);
  let cleanupStrategy: CleanupStrategy = defaultCleanupStrategy();
  try {
    cleanupStrategy = cleanupChoice(globalThis.localStorage?.getItem(cleanupKey)) ?? cleanupStrategy;
  } catch {}
  for (const picker of cleanupPickers) {
    picker.replaceChildren(...cleanupModels.map(([key, label]) => new Option(label, key)));
    picker.value = cleanupStrategy;
    picker.addEventListener('change', () => {
      const choice = cleanupChoice(picker.value);
      if (busy || !choice || choice === cleanupStrategy) {
        picker.value = cleanupStrategy;
        return;
      }
      cleanupStrategy = choice;
      for (const other of cleanupPickers) other.value = choice;
      try { globalThis.localStorage?.setItem(cleanupKey, choice); } catch {}
      // Keep the displayed page intact. A new model only runs after a user action.
      reader.stopLookahead();
    });
  }
  let activeJob: QueueRun | undefined;
  let lastCleanup = false;
  let activeReadSeq = 0;
  let latestHistoryRecords: ChapterHistoryRecord[] = [];
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  let autoLoadedGlossary = '';
  let lastGlossaryName = '';
  let clearConfirmArmed = false;
  let clearConfirmTimer: ReturnType<typeof setTimeout> | undefined;
  let chapterData: ChapterData | null = null;
  let allChapters: string[] = [];
  let appendNextPick = false;
  let localChapterSortDesc = false;
  let showAllLocalChapters = false;
  let shelfThumbUrls: string[] = [];
  const loadedBundles = new Map<string, LocalChapterBundle>();
  const restoredBundles = new WeakSet<LocalChapterBundle>();
  const scanBundles = new WeakSet<LocalChapterBundle>();
  const seriesChapters = new Map<string, LocalChapterBundle[]>();
  let libraryUi: { render: () => void } | undefined;

  function showToast(message: string, isError = false): void {
    if (!toastEl) return;
    clearTimeout(toastTimer);
    if (!message) {
      toastEl.hidden = true;
      return;
    }
    toastEl.textContent = message;
    toastEl.classList.toggle('is-error', isError);
    toastEl.hidden = false;
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
    }, 2800);
  }

  function setHomeTab(nextTab: HomeTab, { focus = false }: { focus?: boolean } = {}): void {
    activeHomeTab = nextTab;
    try {
      globalThis.localStorage?.setItem(HOME_TAB_KEY, nextTab);
    } catch {}
    if (!hasHomeTabs) return;
    homeTabLocal!.setAttribute('aria-selected', String(nextTab === 'local'));
    homeTabLibrary!.setAttribute('aria-selected', String(nextTab === 'library'));
    homeTabLocal!.tabIndex = nextTab === 'local' ? 0 : -1;
    homeTabLibrary!.tabIndex = nextTab === 'library' ? 0 : -1;
    homePanelLocal!.hidden = nextTab !== 'local';
    homePanelLibrary!.hidden = nextTab !== 'library';

    results.hidden = nextTab !== 'local' || !allChapters.length;
    historySection.hidden = nextTab !== 'library' || !latestHistoryRecords.length;
    if (focus) {
      const targetBtn = nextTab === 'local' ? homeTabLocal : homeTabLibrary;
      targetBtn?.focus?.();
    }
  }

  homeTabLocal?.addEventListener('click', () => setHomeTab('local'));
  homeTabLibrary?.addEventListener('click', () => setHomeTab('library'));
  if (hasHomeTabs) {
    const tabOrder: HomeTab[] = ['local', 'library'];
    for (const [idx, tabBtn] of [homeTabLocal, homeTabLibrary].entries()) {
      tabBtn?.addEventListener('keydown', (event: KeyboardEvent) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const nextIdx =
          event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? tabOrder.length - 1
              : event.key === 'ArrowRight'
                ? (idx + 1) % tabOrder.length
                : (idx + tabOrder.length - 1) % tabOrder.length;
        setHomeTab(tabOrder[nextIdx], { focus: true });
      });
    }
    setHomeTab(activeHomeTab);
  }

  function announce(message: string, error = false): void {
    status.hidden = !message;
    status.textContent = message;
    status.classList.toggle('error', error);
  }

  function currentSeriesTitle(): string {
    const selectedLabel = series.selectedOptions?.[0]?.textContent?.trim();
    if (selectedLabel) return selectedLabel;
    return series.value.replace(/^local:/, '').trim();
  }

  function syncSeriesGlossary(seriesTitle: string): void {
    const preset = findGlossaryPresetByName(seriesTitle);
    const current = guide.value.trim();
    if (preset && (!current || current === autoLoadedGlossary)) {
      applyGlossaryToInputs(preset.content);
      autoLoadedGlossary = preset.content.trim();
      lastGlossaryName = preset.name;
      if (glossaryHint) {
        glossaryHint.textContent = tf('dyn.catalog.glossaryLoaded', 'Đã tự nạp sổ tay "{name}"', {
          name: preset.name,
        });
        glossaryHint.hidden = false;
      }
    } else if (!preset && autoLoadedGlossary && current === autoLoadedGlossary) {
      applyGlossaryToInputs('');
      autoLoadedGlossary = '';
      lastGlossaryName = '';
      if (glossaryHint) {
        glossaryHint.textContent = '';
        glossaryHint.hidden = true;
      }
    } else if (glossaryHint) {
      const matched = Boolean(preset && current === preset.content.trim());
      lastGlossaryName = matched && preset ? preset.name : '';
      glossaryHint.hidden = !matched;
      if (matched && preset) {
        glossaryHint.textContent = tf('dyn.catalog.glossaryUsing', 'Đang dùng sổ tay "{name}"', {
          name: preset.name,
        });
      }
    }
  }

  function resetChapter(): void {
    chapterData = null;
    reader.reset();
  }

  function clearShelfThumbs(): void {
    if (typeof URL?.revokeObjectURL === 'function') {
      for (const u of shelfThumbUrls) {
        try {
          URL.revokeObjectURL(u);
        } catch {}
      }
    }
    shelfThumbUrls = [];
  }

  function renderSeriesShelf(): void {
    if (!seriesShelf) return;
    clearShelfThumbs();
    const list = Array.from(seriesChapters.entries());
    if (!list.length) {
      seriesShelf.hidden = true;
      seriesShelf.replaceChildren?.();
      return;
    }
    const historyByKey = new Map(latestHistoryRecords.map(r => [r.id, r]));
    seriesShelf.hidden = false;
    seriesShelf.replaceChildren?.(
      ...list.map(([mangaId, bundles]) => {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'local-series-card';
        card.setAttribute('aria-pressed', String(series.value === mangaId));
        if (card.dataset) card.dataset.gaButton = 'local_series_card';

        const title = bundles[0]?.seriesTitle || mangaId.replace(/^local:/, '');
        const totalPages = bundles.reduce((acc, b) => acc + b.entries.length, 0);
        const readChapters = bundles.filter(b => {
          const rec = historyByKey.get(chapterId(mangaId, b.chapter));
          const tot = rec?.total || b.entries.length;
          return Boolean(rec && tot > 0 && rec.position + 1 >= tot);
        }).length;

        const thumbWrap = document.createElement('span');
        thumbWrap.className = 'local-series-thumb';
        const firstBlob = bundles[0]?.entries[0]?.image;
        if (firstBlob && typeof URL?.createObjectURL === 'function') {
          const url = URL.createObjectURL(firstBlob);
          shelfThumbUrls.push(url);
          const img = document.createElement('img');
          img.alt = '';
          img.loading = 'lazy';
          img.src = url;
          thumbWrap.append(img);
        } else {
          const mono = document.createElement('span');
          mono.className = 'local-series-monogram';
          mono.textContent = getTitleMonogram(title);
          thumbWrap.append(mono);
        }

        const copy = document.createElement('span');
        copy.className = 'local-series-copy';
        const strong = document.createElement('strong');
        strong.textContent = title;
        const meta = document.createElement('small');
        const baseMeta = tf('dyn.local.seriesSummary', '{chapters} chương · {pages} trang', {
          chapters: bundles.length,
          pages: totalPages,
        });
        meta.textContent =
          readChapters > 0
            ? `${baseMeta} · ${tf('dyn.local.seriesReadProgress', 'Đã đọc {done}/{total}', {
                done: readChapters,
                total: bundles.length,
              })}`
            : baseMeta;
        copy.append(strong, meta);

        card.append(thumbWrap, copy);
        card.addEventListener('click', () => {
          if (busy || series.value === mangaId) return;
          series.value = mangaId;
          selectActiveSeriesChapters();
        });
        return card;
      }),
    );
  }

  function groupedNeighbor(delta: number): string | undefined {
    // History knows only the chapters opened so far. Never hide unread siblings
    // in an imported folder in favor of a partial history list.
    if ((chapters.options?.length ?? 0) > 1) return;
    return series.value && chapters.value ? extensions.neighbor?.(chapterId(series.value, chapters.value), delta) : undefined;
  }
  function syncReaderChapterNav(): void {
    const idx = chapters.selectedIndex ?? 0;
    const count = chapters.options?.length ?? 0;
    const previous = groupedNeighbor(-1), next = groupedNeighbor(1);
    const grouped = !!(previous || next);
    const valid = Boolean(chapters.value) && (grouped || count > 1);
    const hasPrevious = grouped ? !!previous : idx > 0;
    const hasNext = grouped ? !!next : idx < count - 1;
    if (prevChapBtn) {
      prevChapBtn.hidden = !valid;
      prevChapBtn.disabled = busy || !hasPrevious;
    }
    if (nextChapBtn) {
      nextChapBtn.hidden = !valid;
      nextChapBtn.disabled = busy || !hasNext;
    }
    if (endNav) endNav.hidden = !valid;
    if (endPrevBtn) {
      endPrevBtn.disabled = busy || !hasPrevious;
      endPrevBtn.textContent = t('reader.prevChapLong', '‹ Chương trước');
    }
    if (endNextBtn) {
      endNextBtn.disabled = busy || !hasNext;
      const nextLabel = grouped ? latestHistoryRecords.find(record => record.id === next)?.title
        : hasNext ? chapters.options?.[idx + 1]?.textContent?.trim() : '';
      endNextBtn.textContent = nextLabel
        ? tf('dyn.local.nextChapNamed', 'Chương tiếp: {chap} ›', { chap: nextLabel })
        : t('reader.nextChapLong', 'Chương tiếp theo ›');
    }
  }

  function renderChapterGrid(): void {
    if (!chapterGrid) return;
    const filter = chapterFilter?.value.trim().toLowerCase() ?? '';
    const current = chapters.value;
    const baseOrder = localChapterSortDesc ? allChapters.slice().reverse() : allChapters;
    const visible = baseOrder.filter(label => !filter || label.toLowerCase().includes(filter));
    if (chapterSortBtn) {
      chapterSortBtn.textContent = localChapterSortDesc
        ? t('local.sortNewest', 'Mới → Cũ')
        : t('local.sortOldest', 'Cũ → Mới');
    }
    const bundles = seriesChapters.get(series.value) ?? [];
    const byChapter = new Map(bundles.map(b => [b.chapter, b]));
    const historyByKey = new Map(latestHistoryRecords.map(r => [r.id, r]));
    const limit = showAllLocalChapters || visible.length <= 80 ? visible.length : 80;

    chapterGrid.hidden = !allChapters.length;
    const cards: HTMLElement[] = visible.slice(0, limit).map(num => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'reader-chap-card';
      if (card.dataset) card.dataset.gaButton = 'raw_chapter_card';
      card.setAttribute('aria-pressed', String(num === current));

      const bundle = byChapter.get(num);
      const rec = series.value ? historyByKey.get(chapterId(series.value, num)) : undefined;
      const pageCount = bundle?.entries.length ?? rec?.total ?? 0;
      const pct =
        rec && pageCount > 0 ? Math.min(100, Math.max(4, Math.round(((rec.position + 1) / pageCount) * 100))) : 0;

      const copy = document.createElement('div');
      copy.className = 'reader-chap-card-copy';
      const label = document.createElement('strong');
      label.textContent = bundle && scanBundles.has(bundle) ? bundle.seriesTitle : num;
      copy.append(label);
      if (pageCount > 0) {
        const meta = document.createElement('small');
        meta.className = 'reader-chap-card-meta';
        meta.textContent = tf('dyn.local.chapPages', '{pages} trang', { pages: pageCount });
        copy.append(meta);
      }

      const hint = document.createElement('span');
      hint.className = 'reader-chap-card-hint';
      if (rec && pageCount > 0 && rec.position + 1 >= pageCount) {
        hint.textContent = t('dyn.local.chapReadDone', '✓ Đã đọc');
        card.classList?.add?.('is-completed');
      } else if (rec && pageCount > 0) {
        hint.textContent = `${rec.position + 1}/${pageCount}`;
      } else {
        hint.textContent = t('dyn.catalog.chapCardHint', 'Đọc →');
      }
      card.append(copy, hint);

      if (pct > 0) {
        const meter = document.createElement('span');
        meter.className = 'reader-chap-progress';
        const fill = document.createElement('span');
        fill.style?.setProperty?.('width', `${pct}%`);
        meter.append(fill);
        card.append(meter);
      }

      card.addEventListener('click', () => {
        if (busy) return;
        if (chapters.value !== num) {
          chapters.value = num;
          resetChapter();
          refreshTranslateButton();
        }
        void readChapter('read');
      });
      return card;
    });

    if (visible.length > limit) {
      const expandBtn = document.createElement('button');
      expandBtn.type = 'button';
      expandBtn.className = 'btn btn-secondary btn-sm reader-chap-expand';
      if (expandBtn.dataset) expandBtn.dataset.gaButton = 'local_chap_expand';
      expandBtn.textContent = tf('dyn.local.chapExpandAll', 'Xem tất cả ({count} chương)', {
        count: visible.length,
      });
      expandBtn.addEventListener('click', () => {
        showAllLocalChapters = true;
        renderChapterGrid();
      });
      cards.push(expandBtn);
    }

    chapterGrid.replaceChildren?.(...cards);
  }

  function refreshTranslateButton(): void {
    const local = provider.value === 'local';
    const jvr = provider.value === 'jvr';
    const api = provider.value === 'api';
    const file = provider.value === 'file';
    if (readerAhead) readerAhead.hidden = file;
    if (readerTranslateAll) readerTranslateAll.hidden = file;
    if (readerTranslatePage) readerTranslatePage.hidden = file;
    if (readerProvider) {
      readerProvider.value = local ? localModel?.value || 'index-translate-9b' : jvr ? readSelectedJvrModel() : provider.value;
      readerProvider.disabled = busy;
      readerProvider.title = file ? '' : api
        ? readerText('Dùng API bạn đã chọn; có thể gửi ảnh trang nếu đã bật.', 'Uses your chosen API; may send page images if enabled.')
        : local || jvr
          ? readerText('Dịch trên thiết bị. Có thể phải tải model lần đầu.', 'Translates on-device. A first-time model download may be needed.')
          : readerText('Chỉ gửi chữ nhận diện được đến Google Dịch.', 'Sends recognized text, not page images, to Google Translate.');
    }
    if (chapterApiModel) {
      chapterApiModel.hidden = !api;
      chapterApiModel.disabled = busy;
    }
    options.hidden = file;
    if (localModelField) localModelField.hidden = !local;
    if (jvrModelField) jvrModelField.hidden = !jvr;
    if (rawJvrNote) rawJvrNote.hidden = !jvr;
    if (rawApiNote) rawApiNote.hidden = !api;
    if (apiInline) apiInline.hidden = !api;
    for (const pill of providerPills) {
      pill.setAttribute('aria-pressed', String(pill.dataset.readerProvider === provider.value));
    }
    byId('raw-target-field').hidden = file;
    if (rawSourceField) rawSourceField.hidden = file;
    byId('raw-local-note').hidden = !local;
    byId('raw-file-note').hidden = !file;
    translate.textContent = jvr
      ? t('dyn.reader.translateJvr', 'Dịch JVR và dàn chữ chương này')
      : api
        ? t('dyn.reader.translateApi', 'Dịch bằng API Key và đọc')
        : local
          ? t('dyn.reader.translateLocal', 'Dịch và dàn chữ chương này')
          : file
            ? t('dyn.reader.translateFile', 'Dàn chữ bằng bản có sẵn')
            : t('dyn.reader.translateFree', 'Dịch bằng Google và đọc');
    translate.disabled = busy || !chapters.value;
    read.disabled = busy || !chapters.value;
    if (openEditorBtn) openEditorBtn.disabled = busy || !chapters.value;
    if (clean) clean.disabled = busy || !chapters.value;
    syncReaderChapterNav();
    renderChapterGrid();
  }

  function setChapterBusy(active: boolean): void {
    busy = active;
    byId('process-form').inert = active;
    for (const button of [read, retry, openFilesBtn, openFolderBtn]) {
      if (button) button.disabled = active;
    }
    refreshTranslateButton();
    series.disabled = active;
    chapters.disabled = active;
    if (readerRename) readerRename.disabled = active;
    for (const picker of cleanupPickers) picker.disabled = active;
    if (localModel) localModel.disabled = active;
    if (jvrModel) jvrModel.disabled = active;
    if (rawSourceLang) rawSourceLang.disabled = active;
    if (rawSfxMode) rawSfxMode.disabled = active;
    for (const input of [guide, provider, target]) {
      const chosen =
        provider.value === 'jvr'
          ? readSelectedJvrModel()
          : parseLocalModel(localModel?.value || byId<HTMLSelectElement>('local-model').value);
      input.disabled =
        active ||
        (input === target &&
          (provider.value === 'local' || provider.value === 'jvr') &&
          Boolean(lockedTargetForModel(chosen)));
    }
  }

  function resetClearConfirm(): void {
    clearConfirmArmed = false;
    if (clearConfirmTimer !== undefined) {
      clearTimeout(clearConfirmTimer);
      clearConfirmTimer = undefined;
    }
    if (clearHistoryBtn) clearHistoryBtn.textContent = t('dyn.history.clearAll', 'Xóa tất cả');
  }

  async function reopenHistoryRecord(record: ChapterHistoryRecord, job?: QueueRun): Promise<void> {
    if (busy || activeJob !== job || record.id !== chapterId(record.manga, record.chapter)) return;
    const seq = ++activeReadSeq;
    const key = entryKey(record.manga, record.chapter);
    const bundles: LocalChapterBundle[] = [
      {
        manga: record.manga,
        seriesTitle: record.title,
        chapter: record.chapter,
        entries: [],
      },
    ];
    if (!loadedBundles.has(key)) {
      const stored = await readStoredChapter(record.id);
      if (seq !== activeReadSeq || busy) return;
      if (!stored?.length) {
        const msg =
          getUiLanguage() === 'en'
            ? 'Images for this chapter are no longer cached in browser storage. Please open files from disk again.'
            : 'Tệp ảnh của chương này không còn trong bộ nhớ đệm trình duyệt. Vui lòng chọn lại tệp từ máy.';
        announce(msg, true);
        showToast(msg, true);
        return;
      }
      bundles[0].entries = stored;
      loadedBundles.set(key, bundles[0]);
      restoredBundles.add(bundles[0]);
    } else {
      bundles[0] = loadedBundles.get(key)!;
    }

    if (isScannedChapter(record)) {
      bundles[0].seriesTitle = record.title;
      scanBundles.add(bundles[0]);
    }
    const siblings = job ? [] : latestHistoryRecords.filter(
      item => item.manga === record.manga && item.chapter !== record.chapter,
    );
    for (const sib of siblings) {
      const sibKey = entryKey(sib.manga, sib.chapter);
      let sibBundle = loadedBundles.get(sibKey);
      if (!sibBundle) {
        const sibStored = await readStoredChapter(sib.id);
        if (seq !== activeReadSeq || busy) return;
        if (sibStored?.length) {
          sibBundle = {
            manga: sib.manga,
            seriesTitle: sib.title,
            chapter: sib.chapter,
            entries: sibStored,
          };
          loadedBundles.set(sibKey, sibBundle);
          restoredBundles.add(sibBundle);
        }
      }
      if (sibBundle) bundles.push(sibBundle);
    }
    if (job && (job.paused || job.signature !== queueSettings().signature)) return;
    resetChapter();
    setAppMode('read');
    bundles.sort((a, b) => naturalNames.compare(a.chapter, b.chapter));
    seriesChapters.set(record.manga, bundles);
    allChapters = bundles.map(b => b.chapter);
    showAllLocalChapters = false;
    setHomeTab('local');
    results.hidden = false;
    series.replaceChildren(new Option(record.title, record.manga));
    chapters.replaceChildren(...bundles.map(chapterOption));
    chapters.value = record.chapter;
    series.disabled = chapters.disabled = false;
    renderSeriesShelf();
    syncSeriesGlossary(extensions.series?.(record.id) || record.title);
    refreshTranslateButton();
    await readChapter(job ? 'translate' : 'read', record, false, 'chapter', job);
  }

  document.addEventListener?.('lilyzono:resume-local', event => {
    const detail: unknown = (event as CustomEvent).detail;
    const id = typeof detail === 'string' ? detail :
      detail && typeof detail === 'object' && 'id' in detail ? detail.id : undefined;
    if (typeof id !== 'string') return;
    const record = latestHistoryRecords.find(item => item.id === id);
    if (record) return reopenHistoryRecord(record);
  });

  function renderContinueBanner(records: ReadonlyArray<ChapterHistoryRecord>): void {
    if (!continueBar) return;
    const latest = records[0];
    if (!latest) {
      continueBar.hidden = true;
      return;
    }
    const total = typeof latest.total === 'number' && latest.total > 0 ? latest.total : undefined;
    const pct = total
      ? Math.min(100, Math.max(4, Math.round(((latest.position + 1) / total) * 100)))
      : 0;
    if (continueTitle) continueTitle.textContent = formatChapterTitle(latest.title, latest.chapter);
    if (continueMeta) {
      continueMeta.textContent = total
        ? tf('dyn.catalog.continuePageTotal', 'Trang {pos} / {total} ({pct}%)', {
            pos: latest.position + 1,
            total,
            pct,
          })
        : tf('dyn.catalog.continuePage', 'Trang {pos}', { pos: latest.position + 1 });
    }
    if (continueFill) {
      continueFill.style?.setProperty?.('width', `${pct || 18}%`);
    }
    continueBar.hidden = false;
  }

  continueBtn?.addEventListener('click', () => {
    const latest = latestHistoryRecords[0];
    if (latest) void reopenHistoryRecord(latest);
  });

  function renderHistoryList(records: ReadonlyArray<ChapterHistoryRecord>): void {
    renderContinueBanner(records);
    historySection.hidden = !records.length || (hasHomeTabs && activeHomeTab !== 'library');
    resetClearConfirm();
    if (historyCount) {
      historyCount.textContent = records.length
        ? tf('dyn.history.count', '{count} chương đã lưu trên máy', { count: records.length })
        : '';
    }
    historyList.replaceChildren(
      ...records.slice(0, 30).map(record => {
        const row = document.createElement('li');
        row.className = 'reader-history-item';
        const button = document.createElement('button');
        if (button.dataset) button.dataset.gaButton = 'raw_history_open';
        button.type = 'button';
        button.className = 'btn btn-secondary reader-history-open';
        const total = typeof record.total === 'number' && record.total > 0 ? record.total : undefined;
        const pagePart = total
          ? tf('dyn.catalog.historyPageTotal', 'Trang {pos}/{total}', { pos: record.position + 1, total })
          : tf('dyn.catalog.historyPage', 'Trang {pos}', { pos: record.position + 1 });
        const labelText = `${formatChapterTitle(record.title, record.chapter)} · ${pagePart}`;
        const label = document.createElement('span');
        label.className = 'reader-history-label';
        label.textContent = labelText;
        button.title = labelText;
        if (total) {
          const meter = document.createElement('span');
          meter.className = 'reader-history-meter';
          const fill = document.createElement('span');
          const pct = Math.min(100, Math.max(4, Math.round(((record.position + 1) / total) * 100)));
          fill.style?.setProperty?.('width', `${pct}%`);
          meter.append?.(fill);
          button.append?.(label, meter);
        } else {
          button.append?.(label);
        }
        button.addEventListener('click', () => {
          void reopenHistoryRecord(record);
        });
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'reader-history-remove';
        remove.textContent = '×';
        remove.title = t('dyn.catalog.historyDeleteTitle', 'Xóa khỏi lịch sử');
        remove.setAttribute(
          'aria-label',
          tf('dyn.catalog.historyDeleteAria', 'Xóa {title} {chapter}', {
            title: record.title,
            chapter: record.chapter,
          }),
        );
        if (remove.dataset) remove.dataset.gaButton = 'history_delete';
        remove.addEventListener('click', async event => {
          event.stopPropagation?.();
          await removeSavedChapter(record.id);
        });
        row.append(button);
        if (isScannedChapter(record)) {
          const rename = document.createElement('button');
          rename.type = 'button';
          rename.className = 'btn btn-ghost reader-history-rename';
          rename.textContent = t('scan.rename', 'Đổi tên');
          rename.setAttribute('aria-label', `${rename.textContent}: ${record.title}`);
          if (rename.dataset) rename.dataset.gaButton = 'history_rename_scan';
          rename.addEventListener('click', () => askRename(record.id, record.title));
          row.append(rename);
        }
        row.append(remove);
        return row;
      }),
    );
  }

  function askRename(id: string, title: string): void {
    if (busy || !renameDialog || !renameName || !renameError || renameDialog.open) return;
    renameId = id;
    renameName.value = title;
    renameError.hidden = true;
    renameDialog.showModal();
    renameName.select();
  }
  readerRename?.addEventListener('click', () => askRename(chapterId(series.value, chapters.value), currentSeriesTitle()));
  maybeById('scan-rename-cancel')?.addEventListener('click', () => renameDialog?.close());
  renameDialog?.addEventListener('cancel', event => { if (renameSave?.disabled) event.preventDefault(); });
  maybeById('scan-rename-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    if (!renameDialog?.open || !renameName || !renameError || !renameSave || renameSave.disabled) return;
    const title = renameName.value.trim();
    if (!title || title.length > 120) {
      renameError.textContent = readerText('Nhập tên từ 1 đến 120 ký tự.', 'Enter a name of 1 to 120 characters.');
      renameError.hidden = false;
      renameName.focus();
      return;
    }
    const cancel = maybeById<HTMLButtonElement>('scan-rename-cancel');
    if (cancel) cancel.disabled = true;
    renameSave.disabled = renameName.disabled = true;
    const updated = await renameScan(renameId, title).catch(() => undefined);
    if (cancel) cancel.disabled = false;
    renameSave.disabled = renameName.disabled = false;
    if (!updated) {
      renameError.textContent = readerText('Không lưu được tên. Hãy kiểm tra bộ nhớ trình duyệt.', 'Could not save the name. Check browser storage.');
      renameError.hidden = false;
      return;
    }
    const bundle = loadedBundles.get(entryKey(updated.manga, updated.chapter));
    if (bundle) bundle.seriesTitle = updated.title;
    const option = Array.from(series.options).find(item => item.value === updated.manga);
    if (option) option.textContent = updated.title;
    if (series.value === updated.manga) {
      const chapter = Array.from(chapters.options).find(item => item.value === updated.chapter);
      if (chapter) chapter.textContent = updated.title;
    }
    reader.setScanTitle(updated.id, updated.title);
    renameDialog.close();
    await refreshHistory();
  });

  async function removeSavedChapter(id: string): Promise<void> {
    if (isBusy() && (reader.activeChapterId === id || activeJob?.id === id)) {
      showToast(readerText('Hãy đợi chương này xử lý xong rồi gỡ.', 'Wait for this chapter to finish processing before removing it.'), true);
      return;
    }
    try {
      await deleteChapterHistory(id);
      await refreshHistory();
    } catch {
      showToast(readerText('Không thể gỡ chương. Hãy thử lại.', 'Could not remove this chapter. Try again.'), true);
    }
  }

  async function refreshHistory(): Promise<void> {
    const records = await readingHistory().catch(() => [] as ChapterHistoryRecord[]);
    records.sort((a, b) => b.time - a.time);
    latestHistoryRecords = records;
    renderHistoryList(records);
    if (seriesChapters.size > 0) {
      renderSeriesShelf();
      renderChapterGrid();
    }
    if (typeof CustomEvent === 'function' && typeof document.dispatchEvent === 'function') {
      // Home needs reading progress, not private guides or provider cache signatures.
      const detail = records.map(({ id, manga, chapter, title, position, total, time, scanned }) =>
        ({ id, manga, chapter, title, position, total, time, ...(scanned && { scanned: true }) }),
      );
      document.dispatchEvent(new CustomEvent('lilyzono:history-updated', { detail }));
      syncReaderChapterNav();
    }
  }

  byId('dock-raw').addEventListener('click', refreshHistory);
  clearHistoryBtn?.addEventListener('click', async () => {
    if (!clearConfirmArmed) {
      clearConfirmArmed = true;
      clearHistoryBtn.textContent = t('dyn.catalog.clearConfirm', 'Bấm lần nữa để xóa hết');
      clearConfirmTimer = setTimeout(resetClearConfirm, 4000);
      return;
    }
    resetClearConfirm();
    await clearAllChapterHistory().catch(() => {});
    await refreshHistory();
    announce(
      getUiLanguage() === 'en'
        ? 'Cleared all reading history from browser.'
        : 'Đã xóa toàn bộ lịch sử đọc trên trình duyệt.',
    );
    trackFeatureUse('history_clear_all');
  });
  void refreshHistory();

  function chapterOption(bundle: LocalChapterBundle): HTMLOptionElement {
    return new Option(scanBundles.has(bundle) ? bundle.seriesTitle : bundle.chapter, bundle.chapter);
  }

  function selectActiveSeriesChapters(): void {
    const list = seriesChapters.get(series.value) ?? [];
    resetChapter();
    if (chapterFilter) chapterFilter.value = '';
    showAllLocalChapters = false;
    allChapters = list.map(item => item.chapter);
    chapters.replaceChildren(...list.map(chapterOption));
    chapters.disabled = !allChapters.length;
    renderSeriesShelf();
    syncSeriesGlossary(currentSeriesTitle());
    refreshTranslateButton();
  }

  async function loadChapter(manga: string, chapter: string): Promise<ChapterData> {
    if (!chapterData) {
      let bundle = loadedBundles.get(entryKey(manga, chapter));
      if (!bundle) {
        const stored = await readStoredChapter(chapterId(manga, chapter));
        if (stored?.length) {
          bundle = { manga, seriesTitle: series.value || manga, chapter, entries: stored };
          loadedBundles.set(entryKey(manga, chapter), bundle);
          restoredBundles.add(bundle);
        }
      }
      if (!bundle || !bundle.entries.length) {
        throw new Error(
          getUiLanguage() === 'en'
            ? 'No images found for this chapter. Please open your CBZ, ZIP, or image files again.'
            : 'Chưa có ảnh cho chương này. Hãy chọn lại tệp CBZ, ZIP hoặc ảnh từ máy.',
        );
      }
      chapterData = {
        loader: createLocalChapterLoader(bundle.entries),
        entries: [...bundle.entries],
        restoredSource: restoredBundles.has(bundle),
      };
    }
    return chapterData;
  }

  async function openLocalFiles(
    fileList: FileList | File[],
    autoStart: boolean | 'original' = false,
    droppedPaths?: WeakMap<File, string>,
    append = false,
    scanTitle?: string,
    derivedCopy = false,
  ): Promise<void> {
    if (busy || activeJob) return;
    const rawFiles = Array.from(fileList ?? []);
    if (!rawFiles.length) return;

    const relPathFor = (file: File): string =>
      droppedPaths?.get(file) ||
      (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
      '';

    setChapterBusy(true);
    announce(t('dyn.catalog.preparingFiles', 'Đang chuẩn bị tệp truyện trên máy…'));
    try {
      const unpacked = await unpackLocalFileBundles(rawFiles, relPathFor);
      if (!unpacked.bundles.length) {
        announce(
          t(
            'dyn.catalog.noValidFiles',
            'Không tìm thấy tệp CBZ, ZIP hoặc ảnh (PNG, JPG, WEBP, GIF, AVIF) hợp lệ.',
          ),
          true,
        );
        return;
      }

      // A restored page is a new book. Retain the source in memory even when
      // browser storage is full, but do not relabel it as the new scan.
      const selected = derivedCopy ? unpacked.bundles[0].manga : append ? series.value : '';
      const merged =
        (append || derivedCopy) && loadedBundles.size > 0
          ? mergeLocalChapterBundles(Array.from(loadedBundles.values()), unpacked.bundles)
          : unpacked;

      loadedBundles.clear();
      seriesChapters.clear();
      for (const bundle of merged.bundles) {
        if (scanTitle !== undefined && unpacked.bundles.includes(bundle)) {
          scanBundles.add(bundle);
          // Never use a display name as a folder path or storage key.
          bundle.seriesTitle = scanTitle.trim() || bundle.seriesTitle;
          merged.seriesTitles.set(bundle.manga, bundle.seriesTitle);
        }
        loadedBundles.set(entryKey(bundle.manga, bundle.chapter), bundle);
        const list = seriesChapters.get(bundle.manga) ?? [];
        list.push(bundle);
        seriesChapters.set(bundle.manga, list);
      }

      series.replaceChildren(...Array.from(merged.seriesTitles, ([id, name]) => new Option(name, id)));
      if (selected && seriesChapters.has(selected)) series.value = selected;
      setHomeTab('local');
      results.hidden = false;
      selectActiveSeriesChapters();
      announce(
        tf('dyn.catalog.loadedSummary', 'Đã nạp {chapters} chương ({pages} trang).', {
          chapters: merged.bundles.length,
          pages: merged.totalPages,
        }),
      );
      trackFeatureUse('local_open_reader');
    } catch (error) {
      announce(error instanceof Error ? error.message : String(error), true);
      return;
    } finally {
      setChapterBusy(false);
    }

    if (scanTitle !== undefined && series.value && chapters.value) {
      const id = chapterId(series.value, chapters.value);
      if (!derivedCopy) extensions.newScan?.(id);
      const group = extensions.series?.(id);
      if (group) syncSeriesGlossary(group);
    }
    if (autoStart) {
      await readChapter(autoStart === true ? 'translate' : 'read');
    }
  }

  async function readChapter(
    action: 'read' | 'translate',
    reopening?: ChapterHistoryRecord,
    cleanupOnly = false,
    scope: ReaderScope = 'chapter',
    job?: QueueRun,
  ): Promise<void> {
    const withTranslation = action !== 'read';
    if (busy || activeJob !== job || !series.value || !chapters.value || (withTranslation && state.processing)) return;
    const seq = ++activeReadSeq;
    const manga = series.value;
    const chapter = chapters.value;
    const seriesTitle = reopening?.title || currentSeriesTitle() || manga;
    const id = chapterId(manga, chapter);
    const seriesName = extensions.series?.(id) || seriesTitle;
    const chosenProvider = provider.value;
    if (job && (id !== job.id || job.paused || chosenProvider === 'file' || queueSettings().signature !== job.signature)) return;
    if (withTranslation) lastCleanup = cleanupOnly;
    const local = !cleanupOnly && chosenProvider === 'local';
    const jvr = !cleanupOnly && chosenProvider === 'jvr';
    const api = !cleanupOnly && chosenProvider === 'api';
    const onDevice = local || jvr;
    const file = !cleanupOnly && withTranslation && chosenProvider === 'file';
    if (file && scope !== 'chapter') return;

    setChapterBusy(true);
    announce('');
    const opening = !reader.hasPages || maybeById('chapter-reader')?.hidden === true;
    let apiKeyConfig: ApiKeyConfig | undefined;
    try {
      const data = await loadChapter(manga, chapter);
      if (seq !== activeReadSeq) return;
      if (file) {
        setAppMode('edit', { track: true });
        byId('workspace').scrollIntoView({ block: 'start' });
        await runEditorProcess({
          chapterKey: `${manga}/${chapter}`,
          chapterFiles: data.entries.map(({ image, filename }) => new File([image], filename, { type: image.type })),
        });
        return;
      }
      if (opening) {
        const saved = reopening ?? (await readChapterHistory(id).catch(() => undefined));
        if (seq !== activeReadSeq) return;
        if (loadedEditorCore()) setActiveSeries(seriesName);
        else if (seriesName) void editorCore().then(() => { if (seq === activeReadSeq) setActiveSeries(seriesName); }, () => {});
        const bundle = loadedBundles.get(entryKey(manga, chapter));
        const scanned = Boolean((bundle && scanBundles.has(bundle)) || (saved && isScannedChapter(saved)));
        if (readerRename) readerRename.hidden = !scanned;
        reader.open(data.loader.count, { id, manga, chapter, title: seriesTitle, scanned }, saved, data.restoredSource);
        reader.setOriginals(data.entries);
        if (!data.restoredSource) void saveChapterSource(id, data.entries);
      }
      if (opening || !withTranslation) reader.show(Boolean(reopening), !opening);
      if (opening || !withTranslation) {
        trackEvent('lilyzono_raw_read');
        trackFeatureUse('raw_read');
        trackUsage('read', { surface: 'reader', page_count: data.loader.count });
      }
      if (reopening) trackFeatureUse('raw_history');
      if (!withTranslation) {
        if (opening) await reader.restore(data.loader.page);
        if (reopening && seq === activeReadSeq && !reader.hasTranslation) reader.show(false, true);
        return;
      }

      if (seriesName) await editorCore();
      if (seq !== activeReadSeq) return;
      if (job && (job.paused || job.signature !== queueSettings().signature)) return;
      // Always open and retain originals, including scans made before the user
      // has configured an API. Only the batch queue asks for a cost estimate.
      if (chosenProvider !== provider.value) return;
      if (api) apiKeyConfig = readApiKeyConfigFromDom();
      setActiveSeries(seriesName);
      const chosenModel = jvr ? readSelectedJvrModel() : local
        ? parseLocalModel(localModel?.value || byId<HTMLSelectElement>('local-model').value)
        : 'index-translate-9b';
      const language: TargetLanguage = cleanupOnly ? 'vi'
        : (onDevice ? lockedTargetForModel(chosenModel) : null) ?? ((target.value || 'vi') as TargetLanguage);
      const baseGuide = cleanupOnly ? '' : guide.value.trim();
      const settings = {
        translationModel: cleanupOnly ? undefined : chosenModel,
        guide: cleanupOnly ? baseGuide : seriesGuide(baseGuide, seriesName, language),
        sourceLang: readSourceLangFromDom(),
        target: language,
        readingOrder: (byId<HTMLSelectElement>('reading-order').value || 'rtl') as ReadingOrder,
        keepScreentone: byId<HTMLInputElement>('keep-screentone').checked,
        sfxMode: readSfxModeFromDom(),
      };
      // Custom endpoint URLs can contain private path/query tokens. Do not write them or API keys to reading history.
      const apiVariant = apiKeyConfig ? [apiKeyConfig.provider, await sourceFingerprint(new Blob([JSON.stringify([
        apiKeyConfig.model, apiKeyConfig.baseUrl ?? null, apiKeyConfig.sendImage !== false,
      ])]))] : null;
      // Do not persist per-series notes that may have been enabled only for this tab.
      const cacheGuide = settings.guide === baseGuide ? baseGuide
        : `series-sha256:${await sourceFingerprint(new Blob([settings.guide])) ?? ''}`;
      if (seq !== activeReadSeq) return;
      const signature = JSON.stringify([
        cleanupOnly ? 'cleanup' : chosenProvider,
        { ...settings, guide: cacheGuide },
        onDevice ? settings.translationModel : null,
        apiVariant,
        ...(onDevice ? ['browser-llm-v1'] : []),
        // Keep pre-selector Medium pages readable without mixing cleanup masks.
        cleanupStrategy === LIGHT_CLEANUP.strategy ? LIGHT_CLEANUP : { strategy: cleanupStrategy },
        CLEANUP_REVISION,
      ]);
      if (job && (job.paused || job.signature !== queueSettings().signature)) return;
      await reader.translate({
        ...settings,
        seriesName,
        cleanupStrategy,
        apiKeyConfig,
        cleanupOnly,
        local: onDevice,
        scope,
        variant: signature,
        loadPage: data.loader.page,
      });
      if (job && seq === activeReadSeq && !job.paused && reader.activeChapterId === job.id) {
        job.complete = reader.translationComplete;
      }
      if (scope === 'chapter' && !cleanupOnly && seq === activeReadSeq) {
        void reader.getGlossarySuggestions(guide.value).then(suggestions => {
          if (!suggestions.length || seq !== activeReadSeq) return;
          const hint = maybeById('reader-glossary-hint');
          if (hint) {
            const preview = suggestions.slice(0, 3).map(s => `${s.source} → ${s.target}`).join(', ');
            hint.textContent = tf('dyn.glossary.suggested', 'Gợi ý tên nhân vật mới: {preview}', { preview });
            hint.hidden = false;
          }
        }).catch(() => {});
      }
    } catch (error) {
      if (seq !== activeReadSeq || error instanceof WorkerCancelledError) return;
      let message = error instanceof Error ? error.message : String(error);
      if (apiKeyConfig?.apiKey) message = message.replaceAll(apiKeyConfig.apiKey, '••••');
      if (reader.hasPages && withTranslation) reader.showTranslationError(message, scope);
      else announce(message, true);
    } finally {
      if (seq === activeReadSeq) {
        setChapterBusy(false);
        void refreshHistory();
      }
    }
  }

  series.addEventListener('change', selectActiveSeriesChapters);
  chapters.addEventListener('change', () => {
    resetChapter();
    refreshTranslateButton();
    announce('');
  });
  chapterFilter?.addEventListener('input', renderChapterGrid);

  for (const pill of providerPills) {
    pill.addEventListener('click', () => {
      const next = pill.dataset.readerProvider;
      if (!next || provider.value === next) return;
      provider.value = next;
      provider.dispatchEvent(new Event('change'));
    });
  }

  openFilesBtn?.addEventListener('click', () => {
    appendNextPick = false;
    fileInput?.click();
  });
  openFolderBtn?.addEventListener('click', () => {
    appendNextPick = false;
    folderInput?.click();
  });
  addFilesBtn?.addEventListener('click', () => {
    appendNextPick = true;
    fileInput?.click();
  });
  addFolderBtn?.addEventListener('click', () => {
    appendNextPick = true;
    folderInput?.click();
  });
  chapterSortBtn?.addEventListener('click', () => {
    localChapterSortDesc = !localChapterSortDesc;
    renderChapterGrid();
    trackFeatureUse('local_chap_sort');
  });
  fileInput?.addEventListener('change', () => {
    const picked = fileInput.files ? Array.from(fileInput.files) : [];
    const append = appendNextPick;
    appendNextPick = false;
    fileInput.value = '';
    if (picked.length) void openLocalFiles(picked, false, undefined, append);
  });
  folderInput?.addEventListener('change', () => {
    const picked = folderInput.files ? Array.from(folderInput.files) : [];
    const append = appendNextPick;
    appendNextPick = false;
    folderInput.value = '';
    if (picked.length) void openLocalFiles(picked, false, undefined, append);
  });
  dropzone?.addEventListener('dragover', event => {
    event.preventDefault();
    if (!busy) dropzone.classList.add('dragover');
  });
  dropzone?.addEventListener('dragleave', event => {
    if (!dropzone.contains(event.relatedTarget as Node | null)) dropzone.classList.remove('dragover');
  });
  dropzone?.addEventListener('drop', event => {
    event.preventDefault();
    dropzone.classList.remove('dragover');
    const transfer = event.dataTransfer;
    void collectDroppedFiles(transfer).then(({ files, paths }) => {
      if (files.length) void openLocalFiles(files, false, paths);
    });
  });

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    let windowDragDepth = 0;
    const hasDraggedFiles = (event: DragEvent): boolean =>
      Array.from(event.dataTransfer?.types ?? []).includes('Files');

    window.addEventListener('dragenter', event => {
      if (getAppMode() !== 'read' || !hasDraggedFiles(event)) return;
      event.preventDefault();
      windowDragDepth++;
      if (windowDropOverlay) windowDropOverlay.hidden = false;
    });
    window.addEventListener('dragover', event => {
      if (getAppMode() !== 'read' || !hasDraggedFiles(event)) return;
      event.preventDefault();
      if (windowDropOverlay) windowDropOverlay.hidden = false;
    });
    window.addEventListener('dragleave', () => {
      if (getAppMode() !== 'read') return;
      windowDragDepth = Math.max(0, windowDragDepth - 1);
      if (windowDragDepth === 0 && windowDropOverlay) {
        windowDropOverlay.hidden = true;
      }
    });
    window.addEventListener('drop', event => {
      windowDragDepth = 0;
      if (windowDropOverlay) windowDropOverlay.hidden = true;
      if (getAppMode() !== 'read' || !hasDraggedFiles(event)) return;
      event.preventDefault();
      if (dropzone && dropzone.contains?.(event.target as Node | null)) return;
      const transfer = event.dataTransfer;
      void collectDroppedFiles(transfer).then(({ files, paths }) => {
        if (!files.length) return;
        if (busy || reader.hasPages) {
          activeReadSeq++;
          resetChapter();
          trackVisibleAppScreen();
          maybeById('reader-view')?.classList.toggle('is-reading', false);
          if (busy) setChapterBusy(false);
        }
        trackFeatureUse('reader_drop_window');
        void openLocalFiles(files, false, paths);
      });
    });
  }

  if (typeof document !== 'undefined') {
    document.addEventListener?.('paste', event => {
      const targetNode = event.target as { closest?: (selector: string) => Element | null } | null;
      if (
        getAppMode() !== 'read' ||
        busy ||
        event.defaultPrevented ||
        maybeById<HTMLDialogElement>('layer-dialog')?.open ||
        maybeById<HTMLDialogElement>('chapter-scan')?.open ||
        targetNode?.closest?.(
          'textarea, input:not([type="file"]), [contenteditable]:not([contenteditable="false"])',
        )
      ) {
        return;
      }
      const clipboard = event.clipboardData;
      const supported = (file: File | null | undefined): file is File =>
        Boolean(file?.type.startsWith('image/'));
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
      void openLocalFiles(files, 'original');
    });
  }

  saveGlossaryBtn?.addEventListener('click', () => {
    const title = currentSeriesTitle();
    if (!title) {
      announce(
        getUiLanguage() === 'en'
          ? 'Open a series first before saving a series glossary.'
          : 'Hãy mở một bộ truyện trước khi lưu sổ tay theo bộ.',
        true,
      );
      return;
    }
    try {
      const saved = saveGlossaryPreset(title, guide.value);
      autoLoadedGlossary = saved.content.trim();
      lastGlossaryName = saved.name;
      refreshGlossaryPresetsUi();
      if (glossaryHint) {
        glossaryHint.textContent = tf('dyn.catalog.glossarySaved', 'Đã lưu sổ tay "{name}"', {
          name: saved.name,
        });
        glossaryHint.hidden = false;
      }
      announce(
        getUiLanguage() === 'en'
          ? `Saved character glossary for "${saved.name}".`
          : `Đã lưu sổ tay xưng hô cho "${saved.name}".`,
      );
      trackFeatureUse('reader_glossary_save');
    } catch (error) {
      announce(error instanceof Error ? error.message : String(error), true);
    }
  });

  exportBackupBtn?.addEventListener('click', async () => {
    try {
      const payload = await buildBackupPayload();
      const json = JSON.stringify(payload, null, 2);
      if (typeof URL?.createObjectURL === 'function') {
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `lilyzono-backup-${new Date(payload.exportedAt).toISOString().slice(0, 10)}.json`;
        document.body?.append?.(anchor);
        anchor.click?.();
        anchor.remove?.();
        URL.revokeObjectURL?.(url);
      }
      const isEn = getUiLanguage() === 'en';
      announce(
        isEn
          ? `Exported backup (${payload.history.length} history, ${payload.glossaries.length} glossaries${payload.library?.length ? `, ${payload.library.length} followed` : ''}).`
          : `Đã xuất sao lưu (${payload.history.length} lịch sử, ${payload.glossaries.length} sổ tay${payload.library?.length ? `, ${payload.library.length} tủ truyện` : ''}).`,
      );
      showToast(isEn ? 'Downloaded backup .json file.' : 'Đã tải xuống tệp sao lưu .json.');
      trackFeatureUse('reader_backup_export');
    } catch (error) {
      announce(error instanceof Error ? error.message : String(error), true);
    }
  });

  importBackupBtn?.addEventListener('click', () => backupFileInput?.click());
  backupFileInput?.addEventListener('change', async () => {
    const file = backupFileInput.files?.[0];
    backupFileInput.value = '';
    if (!file) return;
    try {
      const rawText = typeof file.text === 'function' ? await file.text() : await new Response(file).text();
      await readerCore();
      const parsed = parseBackupPayload(rawText);
      const result = await importBackupPayload(parsed);
      await refreshHistory();
      libraryUi?.render();
      if (series.value) syncSeriesGlossary(currentSeriesTitle());
      const isEn = getUiLanguage() === 'en';
      const msg = isEn
        ? `Restored ${result.historyMerged} history entries, ${result.glossariesMerged} glossaries${result.libraryMerged ? `, and ${result.libraryMerged} followed series` : ''}.`
        : result.libraryMerged
          ? `Đã khôi phục ${result.historyMerged} lịch sử, ${result.glossariesMerged} sổ tay và ${result.libraryMerged} truyện theo dõi.`
          : `Đã khôi phục ${result.historyMerged} lịch sử đọc và ${result.glossariesMerged} sổ tay xưng hô.`;
      announce(msg);
      showToast(msg);
      trackFeatureUse('reader_backup_import');
    } catch (error) {
      announce(error instanceof Error ? error.message : String(error), true);
    }
  });

  const syncCodeBtn = maybeById<HTMLButtonElement>('reader-sync-code-btn');
  const syncDialog = maybeById<HTMLDialogElement>('sync-code-dialog');
  const closeSyncDialogBtn = maybeById<HTMLButtonElement>('close-sync-dialog');
  const syncTextarea = maybeById<HTMLTextAreaElement>('sync-code-textarea');
  const syncStatusEl = maybeById('sync-code-status');
  const syncGenerateBtn = maybeById<HTMLButtonElement>('sync-code-generate');
  const syncQrBtn = maybeById<HTMLButtonElement>('sync-code-qr');
  const syncQrWrap = maybeById('sync-qr-wrap');
  const syncImportBtn = maybeById<HTMLButtonElement>('sync-code-import');

  function setSyncDialogStatus(message: string, isError = false): void {
    if (!syncStatusEl) return;
    syncStatusEl.hidden = !message;
    syncStatusEl.textContent = message;
    syncStatusEl.classList?.toggle?.('error', isError);
  }

  async function generateAndCopySyncCode(copyToClipboard: boolean): Promise<void> {
    if (!syncTextarea) return;
    const payload = await buildBackupPayload();
    const code = await encodeSyncCode(payload);
    syncTextarea.value = code;
    if (!copyToClipboard) {
      setSyncDialogStatus(
        tf('dyn.sync.ready', 'Đã tạo mã ({chars} ký tự) · {history} lịch sử · {glossaries} sổ tay · {library} tủ truyện.', {
          chars: code.length,
          history: payload.history.length,
          glossaries: payload.glossaries.length,
          library: payload.library?.length ?? 0,
        }),
      );
      return;
    }
    try {
      await navigator.clipboard?.writeText?.(code);
      setSyncDialogStatus(t('dyn.sync.copied', 'Đã sao chép mã đồng bộ vào bộ nhớ tạm.'));
      showToast(t('dyn.sync.copied', 'Đã sao chép mã đồng bộ vào bộ nhớ tạm.'));
    } catch {
      syncTextarea.focus?.();
      syncTextarea.select?.();
      setSyncDialogStatus(t('dyn.sync.copyFallback', 'Đã tạo mã trong ô trên — hãy nhấn Ctrl+C để sao chép.'));
    }
    trackFeatureUse('reader_sync_export');
  }

  syncCodeBtn?.addEventListener('click', () => {
    setSyncDialogStatus('');
    if (syncQrWrap) {
      syncQrWrap.hidden = true;
      syncQrWrap.replaceChildren?.();
    }
    syncDialog?.showModal?.();
    void generateAndCopySyncCode(false).catch(error => {
      setSyncDialogStatus(error instanceof Error ? error.message : String(error), true);
    });
  });
  syncQrBtn?.addEventListener('click', () => {
    if (!syncQrWrap) return;
    if (!syncQrWrap.hidden) {
      syncQrWrap.hidden = true;
      return;
    }
    const showQr = (): void => {
      const code = syncTextarea?.value.trim() ?? '';
      const svg = renderQrSvg(code);
      if (!svg) {
        setSyncDialogStatus(
          t('dyn.sync.qrTooLarge', 'Mã quá dài để nén vào 1 QR Code — hãy dùng Sao chép mã hoặc Sao lưu .json.'),
          true,
        );
        return;
      }
      syncQrWrap.replaceChildren?.(svg);
      syncQrWrap.hidden = false;
      trackFeatureUse('sync_code_qr');
    };
    if (syncTextarea?.value.trim() && loadedReaderCore()) {
      showQr();
      return;
    }
    void (async () => {
      if (!syncTextarea?.value.trim()) {
        await generateAndCopySyncCode(false).catch(() => {});
      }
      if (!loadedReaderCore()) await readerCore();
      showQr();
    })();
  });
  syncGenerateBtn?.addEventListener('click', () => {
    void generateAndCopySyncCode(true).catch(error => {
      setSyncDialogStatus(error instanceof Error ? error.message : String(error), true);
    });
  });
  syncImportBtn?.addEventListener('click', async () => {
    try {
      const parsed = await decodeSyncCode(syncTextarea?.value ?? '');
      const result = await importBackupPayload(parsed);
      await refreshHistory();
      libraryUi?.render();
      if (series.value) syncSeriesGlossary(currentSeriesTitle());
      const msg = tf(
        'dyn.sync.imported',
        'Đã nhập mã: {history} lịch sử, {glossaries} sổ tay, {library} truyện theo dõi.',
        {
          history: result.historyMerged,
          glossaries: result.glossariesMerged,
          library: result.libraryMerged,
        },
      );
      setSyncDialogStatus('');
      syncDialog?.close?.();
      announce(msg);
      showToast(msg);
      trackFeatureUse('reader_sync_import');
    } catch (error) {
      setSyncDialogStatus(error instanceof Error ? error.message : String(error), true);
    }
  });
  closeSyncDialogBtn?.addEventListener('click', () => syncDialog?.close?.());
  syncDialog?.addEventListener('click', event => {
    if (event.target === syncDialog) syncDialog.close?.();
  });

  backBtn?.addEventListener('click', () => {
    activeReadSeq++;
    resetChapter();
    trackVisibleAppScreen();
    maybeById('reader-view')?.classList.toggle('is-reading', false);
    if (busy) setChapterBusy(false);
    void refreshHistory();
  });
  const stepChapterBy = (delta: number): void => {
    if (busy || activeJob) return;
    const nextId = groupedNeighbor(delta);
    if (nextId) {
      const next = latestHistoryRecords.find(record => record.id === nextId);
      if (next) void reopenHistoryRecord(next);
      else showToast(readerText('Không tìm thấy chương này trong lịch sử.', 'Chapter not found in history.'), true);
      return;
    }
    const nextIndex = (chapters.selectedIndex ?? 0) + delta;
    if (nextIndex < 0 || nextIndex >= chapters.options.length) return;
    chapters.selectedIndex = nextIndex;
    resetChapter();
    refreshTranslateButton();
    void readChapter('read');
  };
  for (const [btn, delta] of [
    [prevChapBtn, -1],
    [nextChapBtn, 1],
    [endPrevBtn, -1],
    [endNextBtn, 1],
  ] as const) {
    btn?.addEventListener('click', () => stepChapterBy(delta));
  }

  async function openCurrentChapterInEditor(): Promise<void> {
    if (busy || !series.value || !chapters.value) return;
    setChapterBusy(true);
    try {
      const exported = reader.hasTranslation ? await reader.exportTranslatedPages() : [];
      const data = await loadChapter(series.value, chapters.value);
      const rawEntries = data.entries ?? [];
      if (!rawEntries.length && !exported.length) return;
      if (Math.max(rawEntries.length, exported.length) > 50) {
        announce(
          getUiLanguage() === 'en'
            ? 'Studio currently supports up to 50 pages at once.'
            : 'Trình chỉnh sửa hiện hỗ trợ tối đa 50 trang cùng lúc.',
          true,
        );
        return;
      }
      const byIndex = new Map<number, (typeof exported)[number]>();
      exported.forEach((page, pos) => byIndex.set(page.index ?? pos, page));
      const loaded = rawEntries.length
        ? rawEntries.map(
            ({ image, filename }, idx) =>
              byIndex.get(idx)?.image ?? new File([image], filename, { type: image.type }),
          )
        : exported.map(page => page.image);
      if (exported.length) {
        setAppMode('edit', { track: true });
        await importPagesIntoStudio(exported, loaded);
        trackFeatureUse('reader_handoff_studio');
      } else {
        state.files = loaded;
        state.translationJob = null;
        clearUploadTypeset();
        updateWorkbenchFiles(state.files);
        updateTranslateButton();
        setAppMode('edit', { track: true });
      }
    } catch (error) {
      announce(error instanceof Error ? error.message : String(error), true);
    } finally {
      setChapterBusy(false);
    }
  }

  openEditorBtn?.addEventListener('click', () => openCurrentChapterInEditor());
  readerOpenEditBtn?.addEventListener('click', () => openCurrentChapterInEditor());
  readerProvider?.addEventListener('change', () => {
    if (busy || !readerProvider.value) return;
    const choice = readerProvider.value;
    const isJvrChoice = choice === 'jvr' || choice === 'jvr-lite' || choice === 'jvr-9-quality';
    const next = choice === 'free' || choice === 'api' ? choice : isJvrChoice ? 'jvr' : 'local';
    // Reuse the existing target-language locks and preferences. Never start a job here.
    if (provider.value !== next) {
      provider.value = next;
      provider.dispatchEvent(new Event('change'));
    }
    if (isJvrChoice) {
      const studioJvr = maybeById<HTMLSelectElement>('jvr-model');
      if (jvrModel && jvrModel.value !== choice) {
        jvrModel.value = choice;
        jvrModel.dispatchEvent(new Event('change'));
      } else if (studioJvr && studioJvr.value !== choice) {
        studioJvr.value = choice;
        studioJvr.dispatchEvent(new Event('change'));
      }
    } else if (next === 'local' && localModel && localModel.value !== choice) {
      localModel.value = choice;
      localModel.dispatchEvent(new Event('change'));
    }
    refreshTranslateButton();
  });
  chapterApiModel?.addEventListener('change', () => {
    if (busy || provider.value !== 'api') return;
    const model = maybeById<HTMLSelectElement>('api-model');
    if (!model || !chapterApiModel.value || model.value === chapterApiModel.value) return;
    model.value = chapterApiModel.value;
    model.dispatchEvent(new Event('change'));
  });
  function onModelChange(): void {
    // Keep the current translation on screen until the next explicit request.
    // reader.translate compares the full model signature before reusing any page.
    if (reader.hasPages && !maybeById('chapter-reader')?.hidden) reader.stopLookahead();
    else reader.clearTranslation();
    announce('');
    refreshTranslateButton();
  }
  provider.addEventListener('change', onModelChange);
  localModel?.addEventListener('change', onModelChange);
  jvrModel?.addEventListener('change', onModelChange);
  rawSfxMode?.addEventListener('change', () => {
    const studioSfx = maybeById<HTMLSelectElement>('sfx-mode');
    if (studioSfx) {
      const next = rawSfxMode.value === 'remove' ? 'remove' : 'keep';
      if (studioSfx.value !== next) {
        studioSfx.value = next;
        studioSfx.dispatchEvent(new Event('change'));
        return;
      }
    }
    reader.clearTranslation();
    announce('');
  });
  for (const settingEl of [
    maybeById('sfx-mode'),
    maybeById('source-lang'),
    rawSourceLang,
    maybeById('reading-order'),
    maybeById('keep-screentone'),
    target,
    guide,
  ]) {
    settingEl?.addEventListener('change', () => {
      reader.clearTranslation();
      announce('');
    });
  }
  read.addEventListener('click', () => readChapter('read'));
  translate.addEventListener('click', () => readChapter('translate'));
  clean?.addEventListener('click', () => {
    if (!series.value || !chapters.value || chapters.disabled) {
      announce(
        getUiLanguage() === 'en'
          ? 'Select a local chapter first before cleaning text.'
          : 'Hãy chọn tệp truyện trước khi xóa chữ.',
        true,
      );
      return;
    }
    return readChapter('translate', undefined, true);
  });
  window.addEventListener?.('pageshow', refreshTranslateButton);
  refreshTranslateButton();
  retry.addEventListener('click', () => readChapter('translate', undefined, lastCleanup, reader.retryScope));
  skipBtn?.addEventListener('click', () => {
    if (reader.skipFailedPage()) return readChapter('translate', undefined, lastCleanup, reader.retryScope);
  });
  for (const id of ['api-key', 'reader-api-key', 'api-key-clear', 'api-provider', 'api-model', 'api-model-custom', 'api-base-url', 'api-send-image', 'reader-api-model', 'reader-api-provider']) {
    const field = maybeById(id);
    field?.addEventListener(id === 'api-key-clear' ? 'click' : 'change', reader.stopLookahead);
    if (id === 'api-key' || id === 'reader-api-key' || id === 'api-base-url' || id === 'api-model-custom') {
      field?.addEventListener('input', reader.stopLookahead);
    }
  }

  // The display title never determines the storage identity, even for two
  // copies made within one clock tick.
  let lastScanTime = 0;
  function freshScanFolder(): string {
    lastScanTime = Math.max(Date.now(), lastScanTime + 1);
    const stamp = new Date(lastScanTime).toISOString().replace('T', ' ').replace(/[:Z]/g, '-').slice(0, -1);
    return `${getUiLanguage() === 'en' ? 'Scan' : 'Bản quét'} ${stamp}`;
  }
  setupChapterScan({
    busy: () => busy || state.processing || Boolean(activeJob),
    source: () => readSourceLangFromDom(),
    provider: () => provider.value,
    async open(files, translate, source, title) {
      setAppMode('read');
      if (rawSourceLang && rawSourceLang.value !== source) {
        rawSourceLang.value = source;
        rawSourceLang.dispatchEvent(new Event('change'));
      }
      // Use a fresh local chapter identity so a previous scan with the same
      // number of pages can never supply stale artwork, translations or progress.
      const name = freshScanFolder();
      const paths = new WeakMap(files.map(file => [file, `${name}/${file.name}`]));
      await openLocalFiles(files, translate ? true : 'original', paths, false, title);
    },
  });

  libraryUi = setupFollowedLibraryUi({ setHomeTab, showToast, syncSeriesGlossary });

  function applyHomeRoute(): boolean {
    if (!hasHomeTabs) return false;
    const hash = globalThis.window?.location?.hash;
    // Old discovery bookmarks open local tools; never resolve an external series ID.
    const tab = hash === '#library' || /^#series(?:\/|$)/.test(hash ?? '') ? 'library'
      : hash === '#local' || hash === '#discover' ? 'local' : null;
    if (!tab) return false;
    if (getAppMode() !== 'read') setAppMode('read');
    setHomeTab(tab, { focus: true });
    return true;
  }

  if (!applyHomeRoute()) setHomeTab(activeHomeTab);
  globalThis.window?.addEventListener?.('hashchange', applyHomeRoute);

  onUiLanguageChange(() => {
    refreshTranslateButton();
    renderSeriesShelf();
    renderHistoryList(latestHistoryRecords);
    if (glossaryHint && !glossaryHint.hidden && lastGlossaryName) {
      glossaryHint.textContent = tf('dyn.catalog.glossaryUsing', 'Đang dùng sổ tay "{name}"', {
        name: lastGlossaryName,
      });
    }
  });

  // Do not serialize API credentials, endpoint URLs or private translation notes
  // into a queue. A configuration edit invalidates the current confirmation.
  let configRevision = 0;
  for (const id of ['api-key', 'reader-api-key', 'api-model-custom', 'api-base-url', 'raw-translation-guide']) {
    maybeById(id)?.addEventListener('input', () => { configRevision++; });
  }
  maybeById('api-key-clear')?.addEventListener('click', () => { configRevision++; });
  function queueSettings() {
    const api = provider.value === 'api';
    const sendsImages = api && maybeById<HTMLInputElement>('api-send-image')?.checked !== false;
    const engine = api ? maybeById<HTMLSelectElement>('api-provider')?.value : provider.value;
    const model = api ? maybeById<HTMLSelectElement>('api-model')?.value
      : provider.value === 'local' ? localModel?.value : provider.value === 'jvr' ? readSelectedJvrModel() : provider.value;
    const label = api ? `API · ${engine} · ${model === '__custom__' ? readerText('Tùy chọn', 'Custom') : model}`
      : readerProvider?.selectedOptions?.[0]?.textContent || model || '';
    return {
      signature: JSON.stringify([configRevision, provider.value, engine, model, sendsImages, cleanupStrategy,
        target.value, readSourceLangFromDom(), readSfxModeFromDom(), maybeById<HTMLInputElement>('api-chapter-prepass')?.checked,
        maybeById<HTMLSelectElement>('reading-order')?.value, maybeById<HTMLInputElement>('keep-screentone')?.checked]),
      label: `${label} · ${readSourceLangFromDom()} → ${target.value || 'vi'} · ${cleanupModels.find(([key]) => key === cleanupStrategy)?.[1]}`,
      api, sendsImages,
    };
  }
  const isBusy = () => busy || state.processing || Boolean(activeJob);
  async function runQueuedChapter(id: string): Promise<void> {
    if (isBusy() || provider.value === 'file') throw new Error(readerText('Chọn bộ dịch và đợi tác vụ hiện tại.', 'Choose a translator and wait for the current job.'));
    const job: QueueRun = { id, signature: queueSettings().signature, paused: false, complete: false };
    activeJob = job;
    reader.stopLookahead();
    const seq = activeReadSeq;
    try {
      const record = await readChapterHistory(id);
      if (!record || seq !== activeReadSeq || job.paused) throw new Error(readerText('Không mở được chương.', 'Chapter unavailable.'));
      if (provider.value === 'api') readApiKeyConfigFromDom(); // validate before navigating away
      await reopenHistoryRecord(record, job);
      if (!job.complete) throw new Error(readerText('Chương chưa hoàn tất. Kiểm tra ảnh và cấu hình rồi tiếp tục.', 'Chapter incomplete. Check the images and settings before resuming.'));
    } finally {
      activeJob = undefined;
    }
  }
  const currentId = () => reader.activeChapterId;
  function chapterLabel(id: string) {
    const record = latestHistoryRecords.find(item => item.id === id);
    if (record) return formatChapterTitle(record.title, record.chapter);
    return id === currentId() ? formatChapterTitle(currentSeriesTitle(), chapters.value) : 'Lilyzono';
  }
  return {
    openLocalFiles, removeSavedChapter, currentId, label: chapterLabel, toast: showToast, settings: queueSettings, busy: isBusy,
    run: runQueuedChapter,
    pause() { if (activeJob) { activeJob.paused = true; reader.requestPause(); } },
    current() {
      const id = currentId();
      const index = reader.currentPageIndex;
      const entry = chapterData?.entries[index];
      if (!entry || !id || maybeById('chapter-reader')?.hidden) return;
      const name = extensions.series?.(id) || currentSeriesTitle();
      return { ...entry, index, series: name, guide: guide.value.trim() };
    },
    async original(id: string) {
      const record = latestHistoryRecords.find(item => item.id === id);
      const loaded = record && loadedBundles.get(entryKey(record.manga, record.chapter));
      const entries = (id === currentId() ? chapterData?.entries : loaded?.entries) ?? await readStoredChapter(id);
      if (entries?.length && (!record?.total || record.total === entries.length)) return { title: chapterLabel(id), entries };
    },
    translated: () => reader.exportTranslatedPages(),
    jump(index: number) {
      const picker = maybeById<HTMLSelectElement>('chapter-reader-jump');
      if (picker && chapterData?.entries[index] && !isBusy()) {
        picker.value = String(index);
        picker.dispatchEvent(new Event('change'));
      }
    },
    async openCopy(file: File) {
      if (isBusy()) throw new Error(readerText('Trình đọc đang bận.', 'Reader is busy.'));
      const label = `${chapterLabel(currentId() || '').slice(0, 90)} · ${reader.currentPageIndex + 1} · HD`;
      const copy = new File([file], '001.png', { type: file.type });
      const folder = freshScanFolder();
      await openLocalFiles([copy], 'original', new WeakMap([[copy, `${folder}/${copy.name}`]]), false, label, true);
      if (currentId() !== chapterId(`local:${folder}`, folder)) {
        throw new Error(readerText('Không mở được bản sao.', 'Could not open the copy.'));
      }
    },
  };
}

export { setupLocalReader as setupRawDownload };
