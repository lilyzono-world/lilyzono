import { thinkingProgress } from '../thinking-progress.js';
import { nextPageSide, pageSide, saveNextPageSide, type PageSide } from './page-turn.js';
import { createFeatureRun, trackEvent, trackFeatureUse } from '../analytics.js';
import { trackVisibleAppScreen } from '../app-mode.js';
import { onUiLanguageChange, t, tf } from '../i18n.js';
import { altWheelZoom, attachTouchZoom, zoomAround } from '../editor/page-zoom.js';
import { localTranslationFeature } from '../editor/shared-settings.js';
import { cleanupLayoutDetector, defaultCleanupStrategy, processingMode } from '../local-typeset/cleanup-version.js';
import { googleProvider } from '../local-typeset/providers.js';
import { createTypesetSession, getPageEditor } from '../local-typeset/session.js';
import { setStatus } from '../status.js';
import { isVisionCapableApiConfig } from '../translation/api-providers.js';
import { extractGlossarySuggestions, type GlossarySuggestion } from '../translation/glossary-extract.js';
import { cancelJapaneseWorker, detectLayout, readJapaneseLayout, WorkerCancelledError } from '../translation/japanese-page.js';
import { byId, maybeById } from '../types/dom.js';
import {
  type ApiKeyConfig,
  type CleanupStrategy,
  type DetectedLayoutEntry,
  type LocalTranslationMode,
  type PageState,
  type ReadingOrder,
  type SavedPageData,
  type SfxMode,
  type SourceLanguage,
  type TargetLanguage,
  type TranslationProvider,
} from '../types/domain.js';
import {
  type ChapterHistoryRecord,
  formatChapterTitle,
  readLettering,
  savedPageIndices,
  saveChapterHistory,
  saveLettering,
} from './history.js';
import { type RawChapterPageEntry } from './images.js';
import { readerBudget, readerDecodeWindow } from './reader-budget.js';
import { pageCrop, type PageCrop } from './reader-fit.js';
import { loadedReaderCore, readerCoreReady } from './reader-wasm.js';
import { editorCore } from '../local-typeset/wasm.js';
import { bindReaderEditor, dialogueAt, openReaderDialogue } from './reader-tools.js';
import { anchorDelta, captureViewport, restorePan, restoreZoom, savedViewport, type ReaderHistory, type ReaderViewport } from './reader-tools-position.js';
import { downloadReaderPages } from './smart-reader-export.js';
import {
  inferReaderLayout, isMatchingReaderPage, nextReaderPage, readerCacheSignature, readerText,
  savedSceneForReading, sourceFingerprint, verifiedReaderVariant,
  type CachedReaderPage, type Lookahead, type ReaderLayout, type ReaderScope,
} from './smart-reader.js';

interface ReaderPage {
  figure: HTMLElement;
  img: HTMLImageElement;
  option: HTMLOptionElement;
  lettering: HTMLDivElement;
  view: HTMLDivElement;
  index: number;
  originalUrl?: string;
  image?: Blob;
  filename?: string;
  input?: File;
  fingerprint?: Promise<string | undefined>;
  dimensions?: { width: number; height: number };
  dimensionsFailed?: boolean;
  crop?: PageCrop | null;
}

export interface ReaderTranslateOptions {
  scope?: ReaderScope;
  seriesName?: string;
  translationModel?: LocalTranslationMode;
  apiKeyConfig?: ApiKeyConfig;
  guide: string;
  sourceLang?: SourceLanguage;
  target: TargetLanguage;
  readingOrder: ReadingOrder;
  keepScreentone: boolean;
  sfxMode?: SfxMode;
  cleanupOnly?: boolean;
  cleanupStrategy?: CleanupStrategy;
  local?: boolean;
  variant: string;
  loadPage: (index: number, signal?: AbortSignal) => Promise<RawChapterPageEntry>;
}

export interface ChapterReaderHandle {
  open(
    total: number,
    record: Omit<ChapterHistoryRecord, 'position' | 'variant' | 'time'>,
    saved?: ChapterHistoryRecord,
    allowLegacyCache?: boolean,
  ): void;
  reset(): void;
  setScanTitle(id: string, title: string): void;
  clearTranslation(preserveLookahead?: boolean): void;
  show(translated: boolean, stay?: boolean): void;
  stopLookahead(): void;
  translate(options: ReaderTranslateOptions): Promise<void>;
  restore(loadPage: (index: number) => Promise<RawChapterPageEntry>): Promise<void>;
  showTranslationError(message: string, attempted?: ReaderScope): void;
  readonly retryScope: ReaderScope;
  requestPause(): void;
  skipFailedPage(): boolean;
  exportTranslatedPages(): Promise<PageState[]>;
  getGlossarySuggestions(existingGlossary?: string): Promise<GlossarySuggestion[]>;
  setOriginals(entries: ReadonlyArray<RawChapterPageEntry>): void;
  readonly currentPageIndex: number;
  readonly activeChapterId: string | undefined;
  readonly translationComplete: boolean;
  readonly hasPages: boolean;
  readonly hasTranslation: boolean;
  readonly isPaused: boolean;
}

type ReaderLayoutChoice = ReaderLayout | 'auto';
type ReaderWidth = 'narrow' | 'medium' | 'wide';
type ReaderSurface = 'auto' | 'light' | 'sepia' | 'dark';

const READER_LAYOUT_KEY = 'lilyzono.reader.layout';
const READER_WIDTH_KEY = 'lilyzono.reader.width';
const READER_SURFACE_KEY = 'lilyzono.reader.surface';
const READER_SEAMLESS_KEY = 'lilyzono.reader.seamless';

function parseReaderLayout(value: string | null | undefined): ReaderLayoutChoice {
  return value === 'horizontal-rtl' || value === 'horizontal-ltr' || value === 'spread-rtl' || value === 'vertical'
    ? value
    : 'auto';
}

function parseReaderWidth(value: string | null | undefined): ReaderWidth {
  return value === 'narrow' || value === 'wide' ? value : 'medium';
}

function parseReaderSurface(value: string | null | undefined): ReaderSurface {
  return value === 'light' || value === 'sepia' || value === 'dark' ? value : 'auto';
}

export function createChapterReader(requestTranslation?: (scope: ReaderScope) => Promise<void>): ChapterReaderHandle {
  const section = byId('chapter-reader');
  const toolbar = maybeById('chapter-reader-bar');
  const toolbarEdge = maybeById('chapter-reader-edge');
  const heading = byId('chapter-reader-heading');
  const statusId = 'chapter-reader-status';
  const picker = byId<HTMLSelectElement>('chapter-reader-jump');
  const layoutSelect = maybeById<HTMLSelectElement>('chapter-reader-layout');
  const layoutPills = Array.from(
    maybeById('chapter-reader-layout-pills')?.querySelectorAll?.<HTMLButtonElement>('[data-layout]') ?? [],
  );
  const widthGroup = maybeById('chapter-reader-width-pills');
  const widthPills = Array.from(
    widthGroup?.querySelectorAll?.<HTMLButtonElement>('[data-reader-width]') ?? [],
  );
  const surfacePills = Array.from(
    maybeById('chapter-reader-surface-pills')?.querySelectorAll?.<HTMLButtonElement>('[data-reader-surface]') ?? [],
  );
  const list = byId('chapter-reader-pages');
  const navBar = maybeById('chapter-reader-nav');
  const prevBtn = maybeById<HTMLButtonElement>('chapter-reader-prev');
  const nextBtn = maybeById<HTMLButtonElement>('chapter-reader-next');
  const counterEl = maybeById('chapter-reader-counter');
  const version = byId<HTMLButtonElement>('chapter-reader-version');
  const compare = maybeById<HTMLButtonElement>('chapter-reader-compare');
  const advanced = maybeById('chapter-reader-advanced');
  const advancedToggle = maybeById<HTMLButtonElement>('chapter-reader-advanced-toggle');
  const peekBtn = maybeById<HTMLButtonElement>('chapter-reader-peek');
  const peekBadge = maybeById('chapter-reader-peek-badge');
  const endBadge = maybeById('chapter-reader-end');
  let atEnd = false;
  let endTimer: ReturnType<typeof setTimeout> | undefined;
  let checkScrollEnd = false;

  function updateEndNotice(reached: boolean, repeat = false): void {
    if (!endBadge || (reached && atEnd && !repeat)) return;
    atEnd = reached;
    clearTimeout(endTimer);
    endBadge.hidden = !reached;
    if (!reached) return;
    endBadge.textContent = readerText('Đã hết chương', 'End of chapter');
    endTimer = setTimeout(() => { endBadge.hidden = true; }, 2200);
  }

  function pageTurnNotice(): void {
    if (isHorizontal()) updateEndNotice(visibleIndicesFor(currentIndex).includes(pages.length - 1));
  }
  const exportCbzBtn = maybeById<HTMLButtonElement>('chapter-reader-export-cbz');
  const exportPdfBtn = maybeById<HTMLButtonElement>('chapter-reader-export-pdf');
  const translatePage = maybeById<HTMLButtonElement>('chapter-reader-translate-page');
  const translateAll = maybeById<HTMLButtonElement>('chapter-reader-translate-all');
  const lookahead = maybeById<HTMLSelectElement>('chapter-reader-lookahead');
  const retry = byId<HTMLButtonElement>('chapter-reader-retry');
  const pauseBtn = maybeById<HTMLButtonElement>('chapter-reader-pause');
  const skipBtn = maybeById<HTMLButtonElement>('chapter-reader-skip');
  const fit = byId<HTMLButtonElement>('chapter-reader-fit');
  const seamlessBtn = maybeById<HTMLButtonElement>('chapter-reader-seamless');
  const fullscreenBtn = maybeById<HTMLButtonElement>('chapter-reader-fullscreen');
  const cropBtn = maybeById<HTMLButtonElement>('chapter-reader-crop');
  const controlsSheet = maybeById('chapter-reader-controls');
  const mobileControlsBtn = maybeById<HTMLButtonElement>('chapter-reader-mobile-controls');
  const mobileControlsCloseBtn = maybeById<HTMLButtonElement>('chapter-reader-controls-close');
  const sheetBackdrop = maybeById<HTMLElement>('chapter-reader-sheet-backdrop');
  const livePill = maybeById('chapter-reader-live-pill');
  const progressFill = maybeById('chapter-reader-progress');
  const scrubber = maybeById('chapter-reader-scrubber');
  const scrubRange = maybeById<HTMLInputElement>('chapter-reader-range');
  const scrubLabel = maybeById('chapter-reader-scrub-label');
  const scrubPct = maybeById('chapter-reader-scrub-pct');

  let layoutChoice = parseReaderLayout(
    (() => {
      try {
        return globalThis.localStorage?.getItem(READER_LAYOUT_KEY);
      } catch {
        return null;
      }
    })(),
  );
  let layout: ReaderLayout = layoutChoice === 'auto' ? 'vertical' : layoutChoice;
  let pageWidth: ReaderWidth = parseReaderWidth(
    (() => {
      try {
        return globalThis.localStorage?.getItem(READER_WIDTH_KEY);
      } catch {
        return null;
      }
    })(),
  );
  let surface: ReaderSurface = parseReaderSurface(
    (() => {
      try {
        return globalThis.localStorage?.getItem(READER_SURFACE_KEY);
      } catch {
        return null;
      }
    })(),
  );
  let seamlessStored: string | null = null;
  try {
    seamlessStored = globalThis.localStorage?.getItem(READER_SEAMLESS_KEY) ?? null;
  } catch {
    seamlessStored = null;
  }
  let seamless = seamlessStored === 'true';
  if (layoutSelect) layoutSelect.value = layoutChoice;
  list.setAttribute?.('data-layout', layout);
  section.setAttribute?.('data-reader-width', pageWidth);
  list.setAttribute?.('data-reader-width', pageWidth);

  function syncSeamlessView(): void {
    if (seamless && !isHorizontal()) list.setAttribute?.('data-reader-seamless', 'true');
    else list.removeAttribute?.('data-reader-seamless');
    seamlessBtn?.setAttribute?.('aria-pressed', String(seamless));
  }
  syncSeamlessView();

  function syncSurfaceView(): void {
    section.setAttribute?.('data-reader-surface', surface);
    maybeById('reader-view')?.setAttribute?.('data-reader-surface', surface);
    for (const pill of surfacePills) {
      pill.setAttribute('aria-pressed', String(pill.dataset?.readerSurface === surface));
    }
  }
  syncSurfaceView();

  let pages: ReaderPage[] = [];
  const translatedIndices = new Set<number>();
  const translatedStates = new Map<number, PageState>();
  let scannedVariant: string | undefined;
  let scope: ReaderScope = 'chapter';
  let ahead: Lookahead = 0;
  let lookaheadTimer: ReturnType<typeof setTimeout> | undefined;
  let processingPage: number | undefined;
  let viewportFrame: number | undefined;
  let printing = false;
  const skippedIndices = new Set<number>();
  let cleanupOnly = false;
  let showingTranslation = false;
  let localProvider: TranslationProvider | undefined;
  let activeOnRecognized: ((regions: DetectedLayoutEntry[]) => void) | undefined;
  let prefetchedOcr:
    | { variant: string; index: number; promise: Promise<DetectedLayoutEntry[] | null>; cancel: () => void }
    | undefined;
  let history: ReaderHistory | undefined;
  let pendingViewport: ReaderViewport | undefined;
  const readingLine = () => (window.innerHeight || 900) * 0.42;
  let legacyVariant: string | undefined;
  let controller: AbortController | undefined;
  let activeVariant: string | undefined;
  let resume: number | undefined;
  let currentIndex = 0;
  let runToken = 0;
  let restoring = false;
  let activeTranslating = false;
  let pauseRequested = false;
  let paused = false;
  let failedPageIndex: number | undefined;
  const translatedCount = (): number => translatedIndices.size;
  const nextPage = (exclude?: number): number | undefined =>
    nextReaderPage(scope, currentIndex, ahead, pages.length, translatedIndices, skippedIndices, exclude);
  let fitFrame: number | undefined;
  let historySaveTimer: ReturnType<typeof setTimeout> | undefined;
  let historyDirty = false;
  let exportingCbz = false;
  let autoCrop = true;
  let immersive = false;
  let nativeFullscreenActive = false;
  let chromeHidden = false;
  let hideToolsTimer: ReturnType<typeof setTimeout> | undefined;
  let mobileControlsOpen = false;
  let lastScrollY = 0;
  let peekingOriginal = false;
  let longPressPeeking = false;
  let longPressTimer: ReturnType<typeof setTimeout> | undefined;
  let longPressOrigin: { x: number; y: number } | undefined;
  let sheetSwipeStart: { x: number; y: number } | undefined;
  let touchStart: { x: number; y: number } | undefined;

  function setLivePill(message?: string): void {
    if (!livePill) return;
    livePill.textContent = message || '';
    livePill.hidden = !message;
  }

  const isMobileViewport = (): boolean =>
    typeof window !== 'undefined' && Boolean(window.innerWidth) && window.innerWidth <= 760;

  function setMobileControlsOpen(open: boolean): void {
    mobileControlsOpen = open;
    section.classList?.toggle?.('is-controls-open', open);
    mobileControlsBtn?.setAttribute?.('aria-expanded', String(open));
    if (sheetBackdrop) sheetBackdrop.hidden = !open;
    if (open) setChromeHidden(false);
  }

  const scanDesktop = () => history?.scanned && !isMobileViewport();
  function cancelToolbarHide(): void {
    clearTimeout(hideToolsTimer);
    hideToolsTimer = undefined;
  }
  function hideAfterLeave(): void {
    cancelToolbarHide();
    if (!scanDesktop() || section.hidden || chromeHidden) return;
    hideToolsTimer = setTimeout(() => {
      hideToolsTimer = undefined;
      if (!scanDesktop() || section.hidden || toolbar?.matches?.(':hover')) return;
      // Do not dismiss native select menus, keyboard navigation or a field being edited.
      if (toolbar?.querySelector?.('input:focus, textarea:focus, :focus-visible:not(h2)')) return;
      if (typeof CSS !== 'undefined' && CSS.supports('selector(:open)') && toolbar?.querySelector?.('select:open')) return;
      setChromeHidden(true);
    }, 450);
  }
  toolbarEdge?.addEventListener('pointerenter', event => {
    if (event.pointerType === 'touch') return;
    setChromeHidden(false);
    // A quick pass across the edge may never enter the newly shown toolbar.
    hideAfterLeave();
  });
  toolbarEdge?.addEventListener('click', () => {
    setChromeHidden(false);
    maybeById('chapter-reader-back')?.focus?.({ preventScroll: true });
  });
  toolbar?.addEventListener('pointerenter', cancelToolbarHide);
  toolbar?.addEventListener('pointerleave', hideAfterLeave);
  toolbar?.addEventListener('focusout', hideAfterLeave);
  toolbar?.addEventListener('focusin', event => {
    cancelToolbarHide();
    if (scanDesktop() && event.target !== heading) setChromeHidden(false);
  });
  toolbar?.addEventListener('change', hideAfterLeave);

  function toggleReadingControls(event: MouseEvent): void {
    if (mobileControlsOpen) setMobileControlsOpen(false);
    else setChromeHidden(!chromeHidden);
    if (scanDesktop() && !chromeHidden && (event as PointerEvent).pointerType !== 'touch') hideAfterLeave();
  }

  function setChromeHidden(hidden: boolean): void {
    cancelToolbarHide();
    if (hidden && mobileControlsOpen) setMobileControlsOpen(false);
    chromeHidden = hidden;
    section.classList?.toggle?.('is-chrome-hidden', hidden);
    maybeById('reader-view')?.classList?.toggle?.('is-chrome-hidden', hidden);
    if (hidden) section.setAttribute?.('data-chrome-hidden', 'true');
    else section.removeAttribute?.('data-chrome-hidden');
  }

  const typeset = createTypesetSession();
  const pageByFigure = new WeakMap<Element, ReaderPage>();

  function isHorizontal(): boolean { return layout !== 'vertical'; }
  const isRtlLayout = (): boolean => layout === 'horizontal-rtl' || layout === 'spread-rtl';
  const isSpreadActive = (): boolean =>
    layout === 'spread-rtl' &&
    (typeof window === 'undefined' || !window.innerWidth || window.innerWidth >= 820);

  const visiblePages =
    typeof IntersectionObserver === 'function'
      ? new IntersectionObserver(
          () => scheduleViewportUpdate(),
          { rootMargin: '-25% 0px -45% 0px' },
        )
      : null;

  function captureReadingPosition(): void {
    if (!history?.id || resume !== undefined || printing || section.hidden || maybeById('reader-view')?.hidden ||
        !pages[currentIndex]?.image || pages[currentIndex].figure.hidden) return;
    const viewport = captureViewport(pages, currentIndex, readingLine());
    if (viewport.anchor === undefined && !viewport.zoom.length) return;
    history.readerViewport = viewport;
  }

  function viewportChanged(): void {
    if (history && !section.hidden && !printing && resume === undefined && !maybeById('reader-view')?.hidden) void saveHistory();
  }

  function flushHistory(): void {
    if (historySaveTimer !== undefined) {
      clearTimeout(historySaveTimer);
      historySaveTimer = undefined;
    }
    if (!historyDirty || !history) return;
    historyDirty = false;
    captureReadingPosition();
    const saved: ChapterHistoryRecord = { ...history, time: Date.now() };
    saveChapterHistory(saved).catch(() => {});
  }

  function saveHistory(immediate = false): Promise<unknown> {
    if (!history) return Promise.resolve();
    if (immediate) {
      flushHistory();
      const saved: ChapterHistoryRecord = { ...history, time: Date.now() };
      return saveChapterHistory(saved).catch(() => {});
    }
    historyDirty = true;
    clearTimeout(historySaveTimer);
    historySaveTimer = setTimeout(flushHistory, 450);
    return Promise.resolve();
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('beforeunload', flushHistory);
    window.addEventListener('pagehide', flushHistory);
    window.addEventListener('beforeprint', () => {
      if (section.hidden) return;
      printing = true;
      syncImageWindow();
    });
    window.addEventListener('afterprint', () => {
      printing = false;
      syncImageWindow();
    });
  }

  function updateProgressBar(): void {
    const total = pages.length;
    const pct = total > 0
      ? Math.min(100, Math.max(0, Math.round(((currentIndex + 1) / total) * 100)))
      : 0;
    if (progressFill) {
      progressFill.style?.setProperty?.('width', `${pct}%`);
    }
    if (scrubber) scrubber.hidden = total === 0 || section.hidden;
    if (scrubRange) {
      scrubRange.max = String(Math.max(1, total));
      scrubRange.value = String(total > 0 ? Math.min(total, currentIndex + 1) : 1);
      scrubRange.disabled = total <= 1;
    }
    if (scrubLabel) {
      scrubLabel.textContent = total > 0
        ? tf('dyn.reader.scrubPage', 'Trang {current} / {total}', { current: currentIndex + 1, total })
        : t('dyn.reader.scrubZero', 'Trang 0 / 0');
    }
    if (scrubPct) {
      scrubPct.textContent = `${pct}%`;
    }
  }

  function syncFullscreenUi(): void {
    maybeById('reader-view')?.classList?.toggle?.('is-immersive', immersive);
    if (fullscreenBtn) {
      fullscreenBtn.setAttribute('aria-pressed', String(immersive));
      fullscreenBtn.title = readerText('Phím F · Bấm giữa trang để ẩn/hiện công cụ', 'F · Tap the center to show or hide controls');
      fullscreenBtn.textContent = immersive
        ? t('dyn.reader.fullscreenExit', 'Thoát toàn màn hình')
        : t('dyn.reader.fullscreenEnter', 'Toàn màn hình');
    }
  }

  function setImmersive(active: boolean): void {
    if (active === immersive) return;
    if (!isHorizontal()) rememberPosition(viewportPage());
    immersive = active;
    setMobileControlsOpen(false);
    setChromeHidden(active || Boolean(scanDesktop()));
    syncFullscreenUi();
    resetZoom();
    // A CSS-only fullscreen transition may never fire a resize event.
    refreshAutoLayout();
    syncLayoutView(true);
  }

  function toggleFullscreen(): void {
    const doc = typeof document !== 'undefined'
      ? (document as Document & {
          fullscreenElement?: Element | null;
          exitFullscreen?: () => Promise<void>;
          documentElement?: HTMLElement & { requestFullscreen?: () => Promise<void> };
        })
      : undefined;
    if (immersive) {
      setImmersive(false);
      if (doc?.fullscreenElement) void doc.exitFullscreen?.()?.catch?.(() => {});
      return;
    }
    setImmersive(true);
    trackFeatureUse('reader_fullscreen');
    try {
      void doc?.documentElement?.requestFullscreen?.()?.catch?.(() => {});
    } catch {
      // Fullscreen API may be blocked in embedded views; keep CSS immersive mode active.
    }
  }

  cropBtn?.addEventListener('click', () => {
    autoCrop = !autoCrop;
    cropBtn.setAttribute('aria-pressed', String(autoCrop));
    resetZoom();
    scheduleFit();
    trackFeatureUse('reader_auto_crop');
  });

  function setAdvanced(open: boolean): void {
    if (advanced) advanced.hidden = !open;
    advancedToggle?.setAttribute?.('aria-expanded', String(open));
  }
  setAdvanced(false);
  advancedToggle?.addEventListener('click', () => {
    setAdvanced(Boolean(advanced?.hidden));
    if (mobileControlsOpen && advanced && !advanced.hidden) advanced.scrollIntoView?.({ block: 'nearest' });
  });
  fullscreenBtn?.addEventListener('click', () => {
    toggleFullscreen();
  });
  mobileControlsBtn?.addEventListener('click', () => {
    setMobileControlsOpen(!mobileControlsOpen);
  });
  mobileControlsCloseBtn?.addEventListener('click', () => {
    setMobileControlsOpen(false);
  });
  sheetBackdrop?.addEventListener('click', () => {
    setMobileControlsOpen(false);
  });
  controlsSheet?.addEventListener?.(
    'touchstart',
    event => {
      if (!mobileControlsOpen || event.touches.length !== 1 || (controlsSheet.scrollTop || 0) > 2) {
        sheetSwipeStart = undefined;
        return;
      }
      sheetSwipeStart = { x: event.touches[0].clientX, y: event.touches[0].clientY };
    },
    { passive: true },
  );
  controlsSheet?.addEventListener?.(
    'touchend',
    event => {
      const start = sheetSwipeStart;
      sheetSwipeStart = undefined;
      if (!start || !mobileControlsOpen || event.changedTouches.length !== 1) return;
      const dx = event.changedTouches[0].clientX - start.x;
      const dy = event.changedTouches[0].clientY - start.y;
      if (dy > 64 && Math.abs(dy) > Math.abs(dx) * 1.2) {
        setMobileControlsOpen(false);
      }
    },
    { passive: true },
  );
  seamlessBtn?.addEventListener('click', () => {
    seamless = !seamless;
    seamlessStored = String(seamless);
    try {
      globalThis.localStorage?.setItem(READER_SEAMLESS_KEY, seamlessStored);
    } catch {}
    syncSeamlessView();
    trackFeatureUse('reader_seamless');
  });
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener(
      'scroll',
      () => {
        checkScrollEnd = !section.hidden && !isHorizontal() && resume === undefined && !printing;
        scheduleViewportUpdate();
        viewportChanged();
        if (section.hidden || isHorizontal() || (!isMobileViewport() && !immersive)) return;
        const y = Math.max(0, window.scrollY || 0);
        if (y <= 12 && !immersive) {
          setChromeHidden(false);
        } else if (y > 36 && y - lastScrollY > 6) {
          setChromeHidden(true);
        }
        lastScrollY = y;
      },
      { passive: true },
    );
  }
  if (typeof document !== 'undefined') {
    document.addEventListener?.('fullscreenchange', () => {
      if (!document.fullscreenElement && nativeFullscreenActive) setImmersive(false);
      nativeFullscreenActive = immersive && Boolean(document.fullscreenElement);
      if (!section.hidden) scheduleFit();
    });
  }

  function rememberPosition(index: number): void {
    if (!pages[index] || resume !== undefined) return;
    currentIndex = index;
    updateProgressBar();
    syncTranslationControls();
    if (!history || history.position === index) return;
    history.position = index;
    picker.value = String(index);
    saveHistory();
    scheduleLookahead();
  }

  function viewportPage(): number {
    if (isHorizontal() || resume !== undefined || !pages.length) return resume ?? currentIndex;
    const y = readingLine();
    const current = pages[currentIndex]?.figure.getBoundingClientRect?.();
    if (!current || (current.top <= y && current.bottom >= y)) return currentIndex;
    // The vertical list is ordered. Avoid measuring the entire chapter on every scroll.
    let low = 0;
    let high = pages.length - 1;
    while (low < high) {
      const mid = (low + high) >> 1;
      const bounds = pages[mid].figure.getBoundingClientRect?.();
      if (!bounds || bounds.bottom <= bounds.top) return currentIndex;
      if (bounds.bottom < y) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  function scheduleViewportUpdate(): void {
    if (!history || printing || section.hidden || isHorizontal() || resume !== undefined || viewportFrame !== undefined) return;
    const update = (): void => {
      viewportFrame = undefined;
      if (section.hidden || printing || isHorizontal()) return;
      rememberPosition(viewportPage());
      syncImageWindow();
      if (checkScrollEnd) {
        checkScrollEnd = false;
        const last = pages.at(-1);
        const box = last?.image && last.figure.getBoundingClientRect?.();
        updateEndNotice(Boolean(box && box.bottom > 0 && box.bottom <= window.innerHeight + 1));
      }
    };
    if (typeof requestAnimationFrame === 'function') viewportFrame = requestAnimationFrame(update);
    else update();
  }

  function canFollow(): boolean {
    return ahead > 0 && !section.hidden && !maybeById('reader-view')?.hidden && document.visibilityState !== 'hidden';
  }

  function scheduleLookahead(): void {
    if (!canFollow() || paused || activeTranslating || failedPageIndex !== undefined) return;
    clearTimeout(lookaheadTimer);
    lookaheadTimer = setTimeout(() => {
      if (canFollow() && !paused && !activeTranslating && failedPageIndex === undefined &&
          nextReaderPage('follow', currentIndex, ahead, pages.length, translatedIndices, skippedIndices) !== undefined) {
        void requestTranslation?.('follow');
      }
    }, 180);
  }

  function stopLookahead(): void {
    clearTimeout(lookaheadTimer);
    ahead = 0;
    if (lookahead) lookahead.value = '0';
    section.setAttribute?.('data-lookahead', '0');
  }

  stopLookahead();
  translatePage?.addEventListener('click', () => {
    if (activeTranslating || restoring || section.hidden) return;
    const page = viewportPage();
    rememberPosition(page);
    setMobileControlsOpen(false);
    return requestTranslation?.({ page });
  });
  translateAll?.addEventListener('click', () => {
    if (activeTranslating || restoring || section.hidden) return;
    stopLookahead();
    setMobileControlsOpen(false);
    return requestTranslation?.('chapter');
  });
  lookahead?.addEventListener('change', () => {
    if (section.hidden || restoring || (activeTranslating && scope !== 'follow')) return;
    const enabling = ahead === 0;
    ahead = lookahead.value === '2' ? 2 : lookahead.value === '3' ? 3 : 0;
    section.setAttribute?.('data-lookahead', String(ahead));
    clearTimeout(lookaheadTimer);
    if (!ahead) {
      if (scope === 'follow' && !activeTranslating) {
        paused = false;
        failedPageIndex = undefined;
        retry.hidden = true;
        if (skipBtn) skipBtn.hidden = true;
        showVersion(showingTranslation);
      }
      return;
    }
    rememberPosition(viewportPage());
    if (enabling && !showingTranslation) showVersion(true);
    setMobileControlsOpen(false);
    if (!activeTranslating) return requestTranslation?.('follow');
  });
  function cancelOcrPrefetch(): void {
    prefetchedOcr?.cancel();
    prefetchedOcr = undefined;
  }

  document.addEventListener?.('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushHistory();
      clearTimeout(lookaheadTimer);
      cancelOcrPrefetch();
    } else scheduleLookahead();
    syncImageWindow();
  });
  for (const id of ['brand-home', 'reader-mode-pill', 'mode-edit-tab', 'chapter-reader-open-edit']) {
    maybeById(id)?.addEventListener('click', stopLookahead);
  }

  function visibleImage(page: ReaderPage): HTMLImageElement | undefined {
    return page.img.hidden ? getPageEditor(page.lettering.children[0] as HTMLElement | undefined)?.image : page.img;
  }

  const decodeBudget = () => readerBudget(pages.length, isMobileViewport(), globalThis.navigator?.deviceMemory);

  // The Blob belongs to the chapter. Only the active original <img> owns a URL;
  // typeset previews, edits and exports have their own lifetime in the session.
  function parkOriginal(page: ReaderPage): void {
    if (page.originalUrl) {
      page.img.removeAttribute?.('src');
      URL.revokeObjectURL(page.originalUrl);
      page.originalUrl = undefined;
    }
    page.view.setAttribute?.('data-parked-original', 'true');
    page.img.style?.setProperty?.('visibility', 'hidden');
  }

  function syncImageWindow(): void {
    if (!pages.length || section.hidden) return;
    const center = resume ?? currentIndex;
    const required = new Set<number>([center]);
    const hidden = document.visibilityState === 'hidden';
    if (printing) {
      for (const page of pages) if (!page.figure.hidden && !page.img.hidden) required.add(page.index);
    } else if (isHorizontal()) {
      for (const i of visibleIndicesFor(center)) required.add(i);
    } else if (!hidden && resume === undefined) {
      // The list is ordered: stop measuring at the first offscreen sibling.
      for (const step of [-1, 1]) {
        for (let i = center + step; pages[i]; i += step) {
          if (pages[i].figure.hidden) continue;
          const rect = pages[i].figure.getBoundingClientRect?.();
          if (!rect || rect.bottom <= rect.top || rect.bottom <= 0 || rect.top >= (window.innerHeight || 900)) break;
          required.add(i);
        }
      }
    }
    if (!hidden && layoutChoice === 'auto') {
      for (const page of pages.slice(0, 3)) {
        if (!page.dimensions && !page.dimensionsFailed) required.add(page.index);
      }
    }
    const wanted = hidden || printing ? required : readerDecodeWindow(pages, center, required, decodeBudget());
    // Retire stale requests before starting any new ones, including on fast jumps.
    for (const page of pages) if (page.originalUrl && !wanted.has(page.index)) parkOriginal(page);
    for (const index of wanted) {
      const page = pages[index];
      if (!page?.image || page.originalUrl) continue;
      page.view.removeAttribute?.('data-parked-original');
      page.img.style?.removeProperty?.('visibility');
      page.img.loading = 'eager';
      page.originalUrl = URL.createObjectURL(page.image);
      page.img.src = page.originalUrl;
    }
  }

  function fitVisiblePages(): void {
    fitFrame = undefined;
    const spread = isSpreadActive();
    const rawWidth = list.clientWidth || 0;
    const availableW = spread && rawWidth > 8 ? Math.floor((rawWidth - 8) / 2) : rawWidth;
    const pagedFullscreen = immersive && isHorizontal();
    const viewportH = (pagedFullscreen && list.clientHeight) || window.innerHeight || 900;
    // A newly measured strip above a jump target may be much taller than its
    // placeholder. Compensate only for movement left over after native anchoring.
    const anchor = !isHorizontal() && currentIndex > 0 && !section.hidden && !printing
      ? pages[currentIndex]?.figure : undefined;
    const before = anchor?.getBoundingClientRect?.().top;
    const fullBleed = isMobileViewport() || immersive;
    const availableH = Math.max(120, viewportH - (fullBleed ? 0 : isHorizontal() ? 160 : 44));

    for (const page of pages) {
      if (page.figure.hidden || !page.image) continue;
      const image = visibleImage(page) ?? page.img;
      const w = page.dimensions?.width || image.naturalWidth;
      const h = page.dimensions?.height || image.naturalHeight;
      if (!w || !h) continue;
      if (page.dimensions) page.view.style?.setProperty?.('--reader-page-ratio', `${w} / ${h}`);
      const maxWidth = availableW > 0 ? availableW : w;
      // Use one rectangle for the original and lettering, even when peeking.
      // naturalWidth can be available before the first frame can be drawn.
      // Do not cache a false negative: the load event schedules another fit.
      if (autoCrop && page.crop === undefined && page.img.complete && page.img.naturalWidth) {
        if (loadedReaderCore()) {
          page.crop = pageCrop(page.img);
        } else {
          void readerCoreReady().then(ready => { if (ready) scheduleFit(); });
        }
      }
      const crop = autoCrop ? page.crop : null;
      const width = crop?.width ?? w, height = crop?.height ?? h;
      const scale = !isHorizontal() && height / width >= 2.2 ? Math.min(maxWidth / width, 1)
        : Math.min(maxWidth / width, availableH / height);
      const style = page.view.style;
      style?.setProperty?.('--reader-fit', `${scale * w}px`);
      if (pagedFullscreen || crop) style?.setProperty?.('--reader-window', `${width * scale}px`);
      if (crop) {
        const inset = [crop.y, w - crop.x - width, h - crop.y - height, crop.x];
        style?.setProperty?.('--reader-clip', inset.map(n => `${n * scale}px`).join(' '));
        style?.setProperty?.('--reader-inset-left', `${crop.x * scale}px`);
        style?.setProperty?.('--reader-inset-right', `${inset[1] * scale}px`);
        style?.setProperty?.('--reader-inset-top', `${crop.y * scale}px`);
        style?.setProperty?.('--reader-offset', inset.map(n => `${-n * scale}px`).join(' '));
        page.view.setAttribute('data-cropped', 'true');
      } else page.view.removeAttribute?.('data-cropped');
      if (pendingViewport && !section.hidden && page.view.dataset?.zoomed === 'true' && image.complete) {
        restorePan(page.view, pendingViewport, page.index);
        pendingViewport.zoom = pendingViewport.zoom.filter(item => item.index !== page.index);
        if (!pendingViewport.zoom.length) pendingViewport = undefined;
      }
    }
    const after = anchor?.getBoundingClientRect?.().top;
    if (before !== undefined && after !== undefined && before !== after) window.scrollBy?.(0, after - before);
  }

  function scheduleFit(): void {
    if (typeof requestAnimationFrame !== 'function') {
      fitVisiblePages();
      return;
    }
    if (fitFrame !== undefined) return;
    fitFrame = requestAnimationFrame(fitVisiblePages);
  }

  function nearestLoadedIndex(preferred: number): number {
    if (pages[preferred]?.image) return preferred;
    for (let offset = 1; offset < pages.length; offset++) {
      if (preferred - offset >= 0 && pages[preferred - offset]?.image) return preferred - offset;
      if (preferred + offset < pages.length && pages[preferred + offset]?.image) return preferred + offset;
    }
    return 0;
  }

  function visibleIndicesFor(index: number): number[] {
    if (!isHorizontal()) {
      return pages.filter(page => Boolean(page.image)).map(page => page.index);
    }
    if (isSpreadActive()) {
      const start = index - (index % 2);
      const pair = [start, start + 1].filter(i => i < pages.length && Boolean(pages[i]?.image));
      if (pair.length) return pair;
    }
    return pages[index]?.image ? [index] : [];
  }

  function syncWidthView(): void {
    section.setAttribute?.('data-reader-width', pageWidth);
    list.setAttribute?.('data-reader-width', pageWidth);
    for (const pill of widthPills) {
      pill.setAttribute('aria-pressed', String(pill.dataset?.readerWidth === pageWidth));
    }
    if (widthGroup) widthGroup.hidden = isHorizontal();
  }
  syncWidthView();

  function syncLayoutView(scrollIntoView = false): void {
    syncWidthView();
    list.setAttribute?.('data-layout', layout);
    list.setAttribute?.('data-layout-choice', layoutChoice);
    for (const pill of layoutPills) {
      pill.setAttribute('aria-pressed', String(pill.dataset.layout === layoutChoice));
    }
    const horizontal = isHorizontal();
    if (navBar) navBar.hidden = !horizontal || !pages.length;
    updateProgressBar();

    if (!horizontal) {
      for (const page of pages) {
        page.figure.hidden = !page.image;
      }
      if (scrollIntoView && pages[currentIndex]?.image) {
        pages[currentIndex].figure.scrollIntoView({ block: 'start' });
      }
      syncImageWindow();
      syncTranslationControls();
      scheduleFit();
      return;
    }

    if (pages.length) {
      currentIndex = nearestLoadedIndex(Math.max(0, Math.min(pages.length - 1, currentIndex)));
    } else {
      currentIndex = 0;
    }
    const shownList = visibleIndicesFor(currentIndex);
    const shown = new Set(shownList);
    for (const page of pages) {
      page.figure.hidden = !shown.has(page.index);
    }

    if (counterEl) {
      counterEl.textContent = shownList.length === 2
        ? tf('dyn.reader.pageCounterSpread', 'Trang {first}–{second} / {total}', {
            first: shownList[0] + 1,
            second: shownList[1] + 1,
            total: pages.length,
          })
        : pages.length
          ? tf('dyn.reader.pageCounterSingle', 'Trang {current} / {total}', {
              current: currentIndex + 1,
              total: pages.length,
            })
          : '';
    }
    const firstShown = shownList[0] ?? currentIndex;
    const lastShown = shownList.at(-1) ?? currentIndex;
    if (prevBtn) prevBtn.disabled = !pages.some(page => page.image && page.index < firstShown);
    if (nextBtn) nextBtn.disabled = !pages.some(page => page.image && page.index > lastShown);
    if (pages[currentIndex]?.image) picker.value = String(currentIndex);
    updateProgressBar();
    syncImageWindow();
    syncTranslationControls();
    scheduleFit();
  }

  function stepPage(delta: -1 | 1): void {
    if (!pages.length) return;
    const shownList = isHorizontal() ? visibleIndicesFor(currentIndex) : [viewportPage()];
    const firstShown = shownList[0] ?? currentIndex;
    const lastShown = shownList.at(-1) ?? currentIndex;
    // A stitched strip can contain many screens. Do not skip unread content
    // or announce the end until its bottom actually comes into view.
    if (!isHorizontal()) {
      const box = pages[firstShown]?.figure.getBoundingClientRect();
      const height = window.innerHeight;
      if (box && box.height > height && (delta > 0 ? box.bottom > height + 1 : box.top < -1)) {
        const remaining = delta > 0 ? box.bottom - height : -box.top;
        window.scrollBy?.(0, delta * Math.min(remaining, Math.round(height * .85)));
        return;
      }
    }
    let target: number | undefined;
    if (delta > 0) {
      if (lastShown === pages.length - 1 && pages[lastShown]?.image) {
        updateEndNotice(true, true);
        return;
      }
      target = pages.find(page => page.image && page.index > lastShown)?.index;
    } else if (isSpreadActive()) {
      const candidateStart = Math.max(0, firstShown - 2);
      if (candidateStart < firstShown && pages[candidateStart]?.image) {
        target = candidateStart;
      } else {
        for (let i = firstShown - 1; i >= 0; i--) {
          if (pages[i]?.image) {
            target = i - (i % 2);
            if (!pages[target]?.image) target = i;
            break;
          }
        }
      }
    } else {
      for (let i = firstShown - 1; i >= 0; i--) {
        if (pages[i]?.image) {
          target = i;
          break;
        }
      }
    }
    if (target === undefined || target === firstShown) return;
    resume = undefined;
    currentIndex = target;
    if (isHorizontal()) syncLayoutView();
    else {
      picker.value = String(target);
      pages[target].figure.scrollIntoView({ block: 'start' });
      syncImageWindow();
      updateEndNotice(false);
    }
    rememberPosition(currentIndex);
    pageTurnNotice();
    trackFeatureUse('raw_page_turn');
    if (isMobileViewport() || immersive) setChromeHidden(true);
  }

  if (typeof ResizeObserver === 'function') {
    let readerWidth: number | undefined;
    new ResizeObserver(([entry]) => {
      if (entry.contentRect.width === readerWidth) return;
      readerWidth = entry.contentRect.width;
      scheduleFit();
    }).observe(list);
  }
  window.addEventListener?.('resize', () => {
    refreshAutoLayout(true);
    syncLayoutView();
  });
  maybeById('reading-order')?.addEventListener('change', () => refreshAutoLayout(true));
  const zoomPageBy = (factor: number, point: { x: number; y: number }, target: EventTarget | null): boolean => {
    const figure = (target as HTMLElement | null)?.closest?.('.chapter-page');
    const page = figure ? pageByFigure.get(figure) : undefined;
    if (!page || !page.view.contains(target as Node)) return false;
    const image = visibleImage(page);
    if (!image?.naturalWidth || !image.getBoundingClientRect().width) return false;
    const width = image.getBoundingClientRect().width;
    const next = Math.max(30, Math.min(Math.max(width, image.naturalWidth * 4), width * factor));
    if (Math.round(next) === Math.round(width)) return false;
    zoomAround(
      page.view,
      image,
      point,
      () => {
        page.view.style.setProperty('--reader-zoom', `${Math.round(next)}px`);
        if (page.view.dataset) page.view.dataset.zoomed = 'true';
      },
      !immersive || !isHorizontal(),
    );
    viewportChanged();
    return true;
  };
  altWheelZoom(list, zoomPageBy, () => trackFeatureUse('raw_zoom'));
  const touchZoom = attachTouchZoom(list, {
    shouldHandle: () => !section.hidden,
    zoom: zoomPageBy,
    onDoubleTap: (point, target) => {
      const figure = (target as HTMLElement | null)?.closest?.('.chapter-page');
      const page = figure ? pageByFigure.get(figure) : undefined;
      if (!page || !page.view.contains(target as Node)) return false;
      if (openReaderDialogue(target as HTMLImageElement, point.x, point.y)) return true;
      if (page.view.dataset?.zoomed === 'true') {
        viewportChanged();
        page.view.style?.removeProperty?.('--reader-zoom');
        delete page.view.dataset.zoomed;
        scheduleFit();
        trackFeatureUse('raw_fit');
        return true;
      }
      // Two quick taps at the same edge turn two pages, not a zoom on the second page.
      if (pageSide(list, point.x)) return false;
      return zoomPageBy(2, point, target);
    },
    onGesture: () => trackFeatureUse('raw_zoom'),
  });
  function resetZoom(): void {
    pendingViewport = undefined;
    viewportChanged();
    for (const page of pages) {
      page.view.style?.removeProperty?.('--reader-zoom');
      if (page.view.dataset) delete page.view.dataset.zoomed;
    }
  }
  fit.addEventListener('click', () => {
    if (pages.some(page => page.view.style?.getPropertyValue?.('--reader-zoom'))) trackFeatureUse('raw_fit');
    resetZoom();
    if (immersive) setChromeHidden(true);
    scheduleFit();
  });

  function refreshAutoLayout(keepPage = false): void {
    const sample = pages.slice(0, 3);
    if (!sample.length || sample.some(page => !page.dimensions && !page.dimensionsFailed)) return;
    const ratios = sample.flatMap(page => page.dimensions ? [page.dimensions.height / page.dimensions.width] : []);
    const ltr = maybeById<HTMLSelectElement>('reading-order')?.value === 'ltr';
    const longStrip = ratios.filter(r => r >= 2.2).length > ratios.length / 2;
    const inferred = immersive && !longStrip
      ? (ltr ? 'horizontal-ltr' : 'horizontal-rtl')
      : inferReaderLayout(ratios, window.innerWidth || 0, window.innerHeight || 900, ltr);
    const wasVertical = !isHorizontal();
    if (seamlessStored === null) seamless = longStrip;
    if (layoutChoice === 'auto' && inferred !== layout) {
      if (keepPage && wasVertical && !section.hidden) rememberPosition(viewportPage());
      layout = inferred;
      syncLayoutView(!section.hidden);
    }
    syncSeamlessView();
  }

  function chooseLayout(next: ReaderLayoutChoice): void {
    if (next === layoutChoice) return;
    if (!section.hidden) rememberPosition(viewportPage());
    layoutChoice = next;
    if (layoutSelect) layoutSelect.value = next;
    try {
      globalThis.localStorage?.setItem(READER_LAYOUT_KEY, next);
    } catch {}
    if (next === 'auto') {
      layout = 'vertical';
      refreshAutoLayout();
    } else layout = next;
    syncLayoutView(true);
    syncSeamlessView();
    trackFeatureUse('raw_layout');
  }
  // Taps and keys follow page numbers. Swipes still follow the physical layout.
  const nextRight = maybeById<HTMLButtonElement>('reader-next-right');
  const nextLeft = maybeById<HTMLButtonElement>('reader-next-left');
  let nextSide = nextPageSide();
  function turnFrom(side: PageSide): void {
    stepPage(side === nextSide ? 1 : -1);
  }
  function syncNextKey(): void {
    nextRight?.setAttribute('aria-pressed', String(nextSide === 'right'));
    nextLeft?.setAttribute('aria-pressed', String(nextSide === 'left'));
  }
  function chooseNextKey(direction: PageSide): void {
    nextSide = direction;
    syncNextKey();
    saveNextPageSide(direction);
  }
  nextRight?.addEventListener('click', () => chooseNextKey('right'));
  nextLeft?.addEventListener('click', () => chooseNextKey('left'));
  syncNextKey();

  layoutSelect?.addEventListener('change', () => chooseLayout(parseReaderLayout(layoutSelect.value)));
  for (const pill of layoutPills) {
    pill.addEventListener('click', () => chooseLayout(parseReaderLayout(pill.dataset?.layout)));
  }
  for (const pill of widthPills) {
    pill.addEventListener('click', () => {
      const next = parseReaderWidth(pill.dataset?.readerWidth);
      if (pageWidth === next) return;
      pageWidth = next;
      try {
        globalThis.localStorage?.setItem(READER_WIDTH_KEY, pageWidth);
      } catch {}
      syncWidthView();
      scheduleFit();
      trackFeatureUse('reader_width_change');
    });
  }
  for (const pill of surfacePills) {
    pill.addEventListener('click', () => {
      const next = parseReaderSurface(pill.dataset?.readerSurface);
      if (surface === next) return;
      surface = next;
      try {
        globalThis.localStorage?.setItem(READER_SURFACE_KEY, surface);
      } catch {}
      syncSurfaceView();
      trackFeatureUse('reader_surface');
    });
  }
  prevBtn?.addEventListener('click', () => stepPage(-1));
  nextBtn?.addEventListener('click', () => stepPage(1));

  function setPeekOriginal(active: boolean): void {
    const shouldPeek = active && translatedCount() > 0 && showingTranslation && !section.hidden;
    if (peekingOriginal === shouldPeek) return;
    peekingOriginal = shouldPeek;
    if (peekBtn) peekBtn.setAttribute('aria-pressed', String(shouldPeek));
    if (peekBadge) peekBadge.hidden = !shouldPeek;
    const displayTranslated = shouldPeek ? false : showingTranslation;
    for (const page of pages) {
      showPageVersion(page, displayTranslated);
    }
  }

  peekBtn?.addEventListener('pointerdown', () => {
    if (translatedCount() === 0 || !showingTranslation) return;
    setPeekOriginal(true);
    trackFeatureUse('reader_peek_orig');
  });
  for (const evName of ['pointerup', 'pointerleave', 'pointercancel'] as const) {
    peekBtn?.addEventListener(evName, () => setPeekOriginal(false));
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('blur', () => setPeekOriginal(false));
  }

  scrubRange?.addEventListener('input', () => {
    if (!pages.length) return;
    const targetPage = Math.max(0, Math.min(pages.length - 1, Number(scrubRange.value) - 1));
    resume = undefined;
    currentIndex = targetPage;
    picker.value = String(targetPage);
    if (isHorizontal()) syncLayoutView();
    else {
      pages[targetPage]?.figure.scrollIntoView({ block: 'start' });
      syncImageWindow();
    }
    rememberPosition(targetPage);
    pageTurnNotice();
    trackFeatureUse('reader_scrub');
  });

  document.addEventListener('keydown', event => {
    if (
      section.hidden ||
      event.defaultPrevented ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      maybeById<HTMLDialogElement>('scan-rename-dialog')?.open ||
      maybeById<HTMLDialogElement>('shortcuts-dialog')?.open ||
      maybeById<HTMLDialogElement>('layer-dialog')?.open
    ) {
      return;
    }
    const target = event.target as HTMLElement | null;
    const tag = target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
    if ((immersive || scanDesktop()) && chromeHidden && event.key === 'Tab') {
      setChromeHidden(false);
      if (scanDesktop()) {
        event.preventDefault();
        maybeById('chapter-reader-back')?.focus?.({ preventScroll: true });
        return;
      }
    }
    const lower = event.key.toLowerCase();
    if (lower === 'v' && translatedCount() > 0 && showingTranslation) {
      event.preventDefault();
      if (!peekingOriginal) {
        setPeekOriginal(true);
        trackFeatureUse('reader_peek_orig');
      }
      return;
    }
    if (lower === 'o' && !version.hidden) {
      event.preventDefault();
      version.click();
      return;
    }
    if (lower === 't') {
      const order: ReaderSurface[] = ['auto', 'light', 'sepia', 'dark'];
      const next = order[(order.indexOf(surface) + 1) % order.length];
      event.preventDefault();
      surface = next;
      try {
        globalThis.localStorage?.setItem(READER_SURFACE_KEY, surface);
      } catch {}
      syncSurfaceView();
      trackFeatureUse('reader_surface');
      return;
    }
    if (lower === 'f') {
      event.preventDefault();
      toggleFullscreen();
      return;
    }
    if (!isHorizontal() && (event.key === '1' || event.key === '2' || event.key === '3')) {
      const nextWidth: ReaderWidth = event.key === '1' ? 'narrow' : event.key === '2' ? 'medium' : 'wide';
      event.preventDefault();
      if (pageWidth !== nextWidth) {
        pageWidth = nextWidth;
        try {
          globalThis.localStorage?.setItem(READER_WIDTH_KEY, pageWidth);
        } catch {}
        syncWidthView();
        scheduleFit();
        trackFeatureUse('reader_width_change');
      }
      return;
    }
    if (event.key === '[' || event.key === ']') {
      const chapBtn = maybeById<HTMLButtonElement>(
        event.key === '[' ? 'chapter-reader-prev-chap' : 'chapter-reader-next-chap',
      );
      if (chapBtn && !chapBtn.hidden && !chapBtn.disabled) {
        event.preventDefault();
        chapBtn.click();
        return;
      }
    }
    if (event.key === 'Escape') {
      if (mobileControlsOpen) {
        event.preventDefault();
        setMobileControlsOpen(false);
        return;
      }
      if (immersive) {
        event.preventDefault();
        toggleFullscreen();
      } else {
        const backBtn = maybeById<HTMLButtonElement>('chapter-reader-back');
        if (backBtn && !backBtn.disabled) {
          event.preventDefault();
          backBtn.click();
        }
      }
      return;
    }
    if (!isHorizontal()) return;
    if (event.key === 'ArrowLeft' || event.key === 'a' || event.key === 'A') {
      event.preventDefault();
      turnFrom('left');
    } else if (event.key === 'ArrowRight' || event.key === 'd' || event.key === 'D') {
      event.preventDefault();
      turnFrom('right');
    }
  });

  document.addEventListener('keyup', event => {
    if (event.key.toLowerCase() === 'v') {
      setPeekOriginal(false);
    }
  });

  list.addEventListener('click', event => {
    if (section.hidden || event.defaultPrevented || touchZoom.isRecentGesture() || longPressPeeking) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest?.('.split-compare-divider, .inline-bubble-editor') ||
        (target?.tagName === 'IMG' && dialogueAt(target as HTMLImageElement, event.clientX, event.clientY))) return;
    if (immersive && target?.closest?.('.chapter-page-view[data-zoomed="true"]')) {
      toggleReadingControls(event);
      return;
    }
    if (
      target?.closest?.(
        'button, a, summary, input, select, textarea, .dialogue-inspector, .page-output-menu, .lettering-frame.editing, .lettering-frame.painting, .chapter-page-view[data-zoomed="true"]',
      )
    ) {
      return;
    }
    // Keyboard/assistive activation supplies no screen position; it is not a left-edge tap.
    const side = event.detail === 0 && !event.clientX && !event.clientY ? undefined : pageSide(list, event.clientX);
    if (side && (isHorizontal() || isMobileViewport() || immersive || (event as PointerEvent).pointerType === 'touch')) {
      turnFrom(side);
    } else if (isMobileViewport() || immersive || scanDesktop()) {
      toggleReadingControls(event);
    }
  });

  const cancelLongPressPeek = (): void => {
    if (longPressTimer !== undefined) {
      clearTimeout(longPressTimer);
      longPressTimer = undefined;
    }
    longPressOrigin = undefined;
    if (longPressPeeking) {
      longPressPeeking = false;
      setPeekOriginal(false);
    }
  };

  list.addEventListener(
    'touchstart',
    event => {
      if (section.hidden || event.touches.length !== 1) {
        touchStart = undefined;
        cancelLongPressPeek();
        return;
      }
      const x = event.touches[0].clientX;
      const y = event.touches[0].clientY;
      touchStart = isHorizontal() ? { x, y } : undefined;
      const target = event.target as HTMLElement | null;
      if (
        translatedCount() > 0 &&
        showingTranslation &&
        !target?.closest?.('button, a, summary, input, select, textarea, .dialogue-inspector, .lettering-frame.editing, .lettering-frame.painting')
      ) {
        longPressOrigin = { x, y };
        if (longPressTimer !== undefined) clearTimeout(longPressTimer);
        longPressTimer = setTimeout(() => {
          longPressTimer = undefined;
          if (!section.hidden && translatedCount() > 0 && showingTranslation) {
            longPressPeeking = true;
            setPeekOriginal(true);
            trackFeatureUse('reader_peek_orig');
          }
        }, 380);
      }
    },
    { passive: true },
  );

  list.addEventListener(
    'touchmove',
    event => {
      if (!longPressOrigin || longPressTimer === undefined || event.touches.length !== 1) return;
      const dx = event.touches[0].clientX - longPressOrigin.x;
      const dy = event.touches[0].clientY - longPressOrigin.y;
      if (Math.hypot(dx, dy) > 10) {
        clearTimeout(longPressTimer);
        longPressTimer = undefined;
        longPressOrigin = undefined;
      }
    },
    { passive: true },
  );

  list.addEventListener(
    'touchend',
    event => {
      const wasPeeking = longPressPeeking;
      cancelLongPressPeek();
      const start = touchStart;
      touchStart = undefined;
      if (wasPeeking) {
        if (event.cancelable) event.preventDefault();
        return;
      }
      if (!start || section.hidden || !isHorizontal() || event.changedTouches.length !== 1) return;
      const dx = event.changedTouches[0].clientX - start.x;
      const dy = event.changedTouches[0].clientY - start.y;
      if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.3) {
        if (event.cancelable) event.preventDefault();
        stepPage(dx < 0 ? (isRtlLayout() ? -1 : 1) : (isRtlLayout() ? 1 : -1));
      }
    },
    { passive: false },
  );
  list.addEventListener('touchcancel', () => {
    touchStart = undefined;
    cancelLongPressPeek();
  }, { passive: true });

  function clearTranslation(preserveLookahead = false): void {
    runToken++;
    controller?.abort();
    controller = undefined;
    if (activeTranslating) {
      cancelJapaneseWorker();
      activeTranslating = false;
    }
    pauseRequested = false;
    paused = false;
    failedPageIndex = undefined;
    activeOnRecognized = undefined;
    restoring = false;
    cancelOcrPrefetch();
    typeset.reset();
    for (const page of pages) {
      page.lettering.replaceChildren();
      page.figure.setAttribute?.('data-translation-state', 'original');
    }
    if (!preserveLookahead) stopLookahead();
    translatedIndices.clear();
    translatedStates.clear();
    skippedIndices.clear();
    scannedVariant = undefined;
    processingPage = undefined;
    section.removeAttribute?.('data-partial-restore');
    section.setAttribute?.('data-translation-state', 'none');
    localProvider = undefined;
    activeVariant = undefined;
    cleanupOnly = false;
    retry.hidden = true;
    if (pauseBtn) {
      pauseBtn.hidden = true;
      pauseBtn.disabled = false;
      pauseBtn.textContent = t('dyn.reader.pause', 'Tạm dừng');
    }
    if (skipBtn) skipBtn.hidden = true;
    if (exportCbzBtn) {
      exportCbzBtn.hidden = true;
      exportCbzBtn.disabled = false;
    }
    if (exportPdfBtn) {
      exportPdfBtn.hidden = true;
      exportPdfBtn.disabled = false;
    }
    if (pages.length && !section.hidden) showVersion(false);
    syncTranslationControls();
  }

  function reset(): void {
    checkScrollEnd = false;
    updateEndNotice(false);
    flushHistory();
    pendingViewport = undefined;
    if (fitFrame !== undefined && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(fitFrame);
    }
    fitFrame = undefined;
    if (viewportFrame !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(viewportFrame);
    viewportFrame = undefined;
    runToken++;
    controller?.abort();
    controller = undefined;
    if (activeTranslating) {
      cancelJapaneseWorker();
      activeTranslating = false;
    }
    pauseRequested = false;
    paused = false;
    failedPageIndex = undefined;
    activeOnRecognized = undefined;
    restoring = false;
    cancelOcrPrefetch();
    typeset.reset();
    section.hidden = true;
    section.removeAttribute?.('data-scan-reader');
    maybeById('reader-view')?.classList.toggle('is-reading', false);
    immersive = false;
    nativeFullscreenActive = false;
    setMobileControlsOpen(false);
    setAdvanced(false);
    setChromeHidden(false);
    lastScrollY = 0;
    const doc = typeof document !== 'undefined'
      ? (document as Document & { fullscreenElement?: Element | null; exitFullscreen?: () => Promise<void> })
      : undefined;
    if (doc?.fullscreenElement) {
      void doc.exitFullscreen?.().catch(() => {});
    }
    syncFullscreenUi();
    peekingOriginal = false;
    cancelLongPressPeek();
    setLivePill();
    if (peekBadge) peekBadge.hidden = true;
    if (peekBtn) {
      peekBtn.hidden = true;
      peekBtn.setAttribute('aria-pressed', 'false');
    }
    retry.hidden = true;
    if (pauseBtn) {
      pauseBtn.hidden = true;
      pauseBtn.disabled = false;
      pauseBtn.textContent = t('dyn.reader.pause', 'Tạm dừng');
    }
    if (skipBtn) skipBtn.hidden = true;
    version.hidden = true;
    if (exportCbzBtn) {
      exportCbzBtn.hidden = true;
      exportCbzBtn.disabled = false;
    }
    if (exportPdfBtn) {
      exportPdfBtn.hidden = true;
      exportPdfBtn.disabled = false;
    }
    if (navBar) navBar.hidden = true;
    list.replaceChildren();
    printing = false;
    for (const page of pages) if (page.originalUrl) parkOriginal(page);
    visiblePages?.disconnect();
    pages = [];
    if (layoutChoice === 'auto') layout = 'vertical';
    seamless = seamlessStored === 'true';
    syncSeamlessView();
    stopLookahead();
    translatedIndices.clear();
    translatedStates.clear();
    skippedIndices.clear();
    scannedVariant = undefined;
    processingPage = undefined;
    section.removeAttribute?.('data-partial-restore');
    section.setAttribute?.('data-translation-state', 'none');
    showingTranslation = false;
    cleanupOnly = false;
    scope = 'chapter';
    legacyVariant = undefined;
    localProvider = undefined;
    history = undefined;
    activeVariant = undefined;
    resume = undefined;
    currentIndex = 0;
    touchStart = undefined;
    updateProgressBar();
    updateVersionButton();
    syncTranslationControls();
  }

  function open(
    total: number,
    record: Omit<ChapterHistoryRecord, 'position' | 'variant' | 'time'>,
    saved?: ChapterHistoryRecord,
    legacyCache = Boolean(saved),
  ): void {
    reset();
    pendingViewport = saved && saved.id === record.id ? savedViewport(saved, total) : undefined;
    activeVariant = readerCacheSignature(saved?.variant);
    legacyVariant = legacyCache && saved?.variant === activeVariant ? activeVariant : undefined;
    history = {
      ...record,
      ...(pendingViewport && { readerViewport: pendingViewport }),
      position: total ? Math.max(0, Math.min(total - 1, saved?.position ?? 0)) : 0,
      total,
      variant: activeVariant && (legacyVariant ?? verifiedReaderVariant(activeVariant)),
      time: Date.now(),
    };
    try {
      cleanupOnly = JSON.parse(activeVariant || '[]')[0] === 'cleanup';
    } catch {
      cleanupOnly = false;
    }
    resume = saved ? history.position : undefined;
    currentIndex = history.position;
    heading.textContent = formatChapterTitle(record.title, record.chapter);
    pages = Array.from({ length: total }, (_, i): ReaderPage => {
      const figure = document.createElement('figure');
      figure.className = 'chapter-page';
      figure.setAttribute?.('data-page-index', String(i));
      figure.setAttribute?.('data-translation-state', 'original');
      figure.hidden = true;
      const img = new Image();
      img.alt = tf('dyn.reader.pageAlt', 'Trang {num}', { num: i + 1 });
      // Reserve space even before the first decode. Keep the measured ratio after eviction.
      img.style?.setProperty?.('aspect-ratio', 'var(--reader-page-ratio, 2 / 3)');
      img.decoding = 'async';
      const caption = document.createElement('figcaption');
      caption.textContent = `${i + 1} / ${total}`;
      const lettering = document.createElement('div');
      lettering.className = 'local-typeset';
      lettering.hidden = true;
      const view = document.createElement('div');
      view.className = 'chapter-page-view';
      view.addEventListener?.('scroll', viewportChanged, { passive: true });
      view.append(img, lettering);
      figure.append(view, caption);
      const option = new Option(tf('dyn.reader.pageOption', 'Trang {num}', { num: i + 1 }), String(i));
      option.disabled = true;
      const page: ReaderPage = { figure, img, option, lettering, view, index: i };
      pageByFigure.set(figure, page);
      img.addEventListener('load', () => {
        if (!img.naturalWidth || !img.naturalHeight || pages[i] !== page) return;
        if (!page.dimensions) {
          page.dimensions = { width: img.naturalWidth, height: img.naturalHeight };
          img.setAttribute?.('width', String(img.naturalWidth));
          img.setAttribute?.('height', String(img.naturalHeight));
          if (i < 3) refreshAutoLayout(true);
        }
        if (!page.figure.hidden) scheduleFit();
        if (isHorizontal()) syncImageWindow();
        else scheduleViewportUpdate();
      });
      img.addEventListener('error', () => {
        if (page.originalUrl && pages[i] === page) {
          page.dimensionsFailed = true;
          if (i < 3) refreshAutoLayout(true);
          syncImageWindow();
        }
      });
      return page;
    });
    if (pendingViewport) {
      restoreZoom(pages, pendingViewport);
      pendingViewport = { ...pendingViewport, zoom: [...pendingViewport.zoom] };
    }
    list.replaceChildren(...pages.map(page => page.figure));
    picker.replaceChildren(...pages.map(page => page.option));
    syncLayoutView();
    saveHistory(true);
  }

  function setOriginal(entry: RawChapterPageEntry, index: number, batch = false): void {
    const page = pages[index];
    if (page.image) return;
    page.image = entry.image;
    page.filename = entry.filename;
    parkOriginal(page);
    page.option.disabled = false;
    if (!picker.value) picker.value = String(index);
    visiblePages?.observe(page.figure);
    if (!batch) syncLayoutView();
  }

  function showPageVersion(page: ReaderPage, translated: boolean): void {
    if (!page.image) return;
    const showLettering = translated && page.lettering.childElementCount > 0;
    page.lettering.hidden = !showLettering;
    page.img.hidden = showLettering;
    if (!page.figure.hidden) scheduleFit();
  }

  function comparisonEditor() {
    const preferred = pages[currentIndex];
    const page = isSpreadActive() && !translatedIndices.has(currentIndex)
      ? pages[currentIndex ^ 1] : preferred;
    return page && translatedIndices.has(page.index) ? getPageEditor(page.lettering.children[0] as HTMLElement) : undefined;
  }

  function syncCompare(): void {
    if (!compare) return;
    const editor = comparisonEditor();
    compare.hidden = !translatedCount();
    compare.disabled = !editor || Boolean(editor.tool);
    compare.setAttribute?.('aria-pressed', String(showingTranslation && editor?.viewMode === 'split'));
    compare.title = !editor ? readerText('Hãy dịch trang này trước.', 'Translate this page first.') : editor.tool
      ? readerText('Kết thúc chỉnh sửa trước khi so sánh.', 'Finish editing before comparing.')
      : readerText('Kéo vạch hoặc dùng phím ← → để so sánh.', 'Drag the divider or use ← → to compare.');
  }

  compare?.addEventListener('click', () => {
    if (section.hidden) return;
    rememberPosition(viewportPage());
    const editor = comparisonEditor();
    if (!editor || editor.tool) return;
    const enable = !showingTranslation || editor.viewMode !== 'split';
    if (!showingTranslation) showVersion(true);
    setMobileControlsOpen(false);
    // Use the editor's existing original-blob layer and draggable, keyboard
    // accessible slider. It shares the lettering frame's zoom and crop.
    void editor.setViewMode(enable ? 'split' : 'rendered').then(() => {
      if (comparisonEditor() !== editor) return;
      syncCompare();
      if (enable && editor.viewMode === 'split') {
        editor.image.parentElement?.querySelector<HTMLElement>('.split-compare-divider')?.focus?.({ preventScroll: true });
      }
    }).catch(() => {
      if (comparisonEditor() === editor) setStatus(readerText('Không thể so sánh trang.', 'Could not compare this page.'), true, statusId);
    });
  });
  list.addEventListener('lilyzono:page-view', syncCompare);
  list.addEventListener('lilyzono:page-tool', syncCompare);

  function updateVersionButton(): void {
    syncCompare();
    const done = translatedCount();
    section.setAttribute?.('data-translation-state', !done ? 'none' : done === pages.length ? 'complete' : 'partial');
    section.setAttribute?.('data-translated-count', String(done));
    if (done === pages.length) section.removeAttribute?.('data-partial-restore');
    version.hidden = done === 0;
    if (peekBtn) {
      peekBtn.hidden = done === 0 || !showingTranslation;
      if (peekBtn.hidden) setPeekOriginal(false);
    }
    if (exportCbzBtn) {
      exportCbzBtn.hidden = done === 0;
      exportCbzBtn.disabled = exportingCbz;
    }
    if (exportPdfBtn) {
      exportPdfBtn.hidden = done === 0;
      exportPdfBtn.disabled = exportingCbz;
    }
    version.textContent = showingTranslation
      ? t('dyn.reader.versionOriginal', 'Xem bản gốc')
      : cleanupOnly
        ? t('dyn.reader.versionClean', 'Xem bản đã xóa chữ')
        : t('dyn.reader.versionTranslated', 'Xem bản dịch');
  }

  function showVersion(translated: boolean): void {
    peekingOriginal = false;
    if (peekBadge) peekBadge.hidden = true;
    if (peekBtn) peekBtn.setAttribute('aria-pressed', 'false');
    showingTranslation = translated;
    for (const page of pages) showPageVersion(page, translated);
    updateVersionButton();
    const label =
      translated && translatedCount()
        ? (cleanupOnly ? t('dyn.reader.labelClean', 'Bản đã xóa chữ') : t('dyn.reader.labelTranslated', 'Bản dịch tự động'))
        : t('dyn.reader.labelOriginal', 'Bản gốc');
    setStatus(
      tf('dyn.reader.pagesSummary', '{count} trang · {label}', { count: pages.length, label }) +
        (translatedCount() && translatedCount() < pages.length
          ? readerText(` · ${translatedCount()}/${pages.length} trang đã xử lý`, ` · ${translatedCount()}/${pages.length} pages processed`)
          : ''),
      false,
      statusId,
    );
  }

  function show(translated: boolean, stay = false): void {
    if (stay && !section.hidden) {
      if (translated !== showingTranslation) showVersion(translated);
      return;
    }
    section.hidden = false;
    if (history?.scanned) section.setAttribute?.('data-scan-reader', 'true');
    if (scanDesktop()) setChromeHidden(true);
    maybeById('reader-view')?.classList?.toggle?.('is-reading', true);
    trackVisibleAppScreen();
    retry.hidden = true;
    currentIndex = resume !== undefined && pages[resume]?.image ? resume : nearestLoadedIndex(currentIndex);
    showVersion(translated);
    syncLayoutView();
    heading.focus({ preventScroll: true });
    section.scrollIntoView({ block: 'start' });
    const page = resume !== undefined ? pages[resume] : undefined;
    if (!page?.image) {
      resume = undefined;
      return;
    }
    const index = resume;
    const image = visibleImage(page);
    const place = (): void => {
      if (index === undefined || pages[index] !== page || resume !== index) return;
      currentIndex = index;
      syncLayoutView();
      picker.value = String(index);
      const anchor = history?.readerViewport?.anchor;
      if (anchor !== undefined && window.scrollBy) {
        // Fit the target before applying the fractional anchor, including its
        // restored zoom. Later decodes above it are handled by fitVisiblePages.
        if (fitFrame !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(fitFrame);
        fitVisiblePages();
        window.scrollBy(0, anchorDelta(page.view, anchor, readingLine()));
      } else if (!isHorizontal()) page.figure.scrollIntoView({ block: 'start' });
      resume = undefined;
      scheduleViewportUpdate();
    };
    if (!image || image.complete) place();
    else {
      image.loading = 'eager';
      image.addEventListener('load', place, { once: true });
      image.addEventListener('error', place, { once: true });
    }
  }

  function showEditing(page: ReaderPage): void {
    const button = document.createElement('button');
    button.dataset.gaButton = 'reader_edit_page';
    button.type = 'button';
    button.className = 'btn btn-secondary';
    button.textContent = t('dyn.reader.editPage', 'Chỉnh sửa trang');
    button.setAttribute('aria-expanded', 'false');
    const editorHandle = getPageEditor(page.lettering.children[0] as HTMLElement | undefined);
    if (!editorHandle) return;
    const { inspector, image, actions } = editorHandle;
    bindReaderEditor(editorHandle, page.img, page.view);
    image.addEventListener('load', () => {
      if (!page.figure.hidden) scheduleFit();
    });
    inspector.hidden = true;
    actions.prepend(button);
    button.addEventListener('click', () => {
      inspector.hidden = !inspector.hidden;
      button.setAttribute('aria-expanded', String(!inspector.hidden));
      if (!inspector.hidden) {
        trackFeatureUse('raw_edit_page');
        resume = undefined;
        inspector.scrollIntoView({ block: 'nearest' });
        rememberPosition(page.index);
      }
    });
  }

  const fileFor = (page: ReaderPage): File =>
    (page.input ??= new File([page.image!], page.filename!, { type: page.image!.type }));
  const fingerprintFor = (page: ReaderPage) => (page.fingerprint ??= sourceFingerprint(page.image!));

  function savePage(page: ReaderPage): (saved: SavedPageData) => Promise<void> {
    const chapter = history!;
    const variant = activeVariant!;
    return async saved => {
      const readerSource = await fingerprintFor(page);
      if (!readerSource) return;
      const cached: CachedReaderPage = { ...saved, readerSource };
      await saveLettering(chapter.id, variant, page.index, cached);
      const storedVariant = variant === legacyVariant ? variant : verifiedReaderVariant(variant);
      if (history === chapter && activeVariant === variant && chapter.variant !== storedVariant) {
        chapter.variant = storedVariant;
        await saveHistory(true);
      }
    };
  }

  function markTranslated(page: ReaderPage): void {
    translatedIndices.add(page.index);
    const state = typeset.lastPage();
    if (state) translatedStates.set(page.index, state);
    page.figure.setAttribute?.('data-translation-state', 'translated');
    showEditing(page);
    showPageVersion(page, showingTranslation && !peekingOriginal);
    updateVersionButton();
  }

  async function restorePage(
    page: ReaderPage, loadPage: ReaderTranslateOptions['loadPage'], token: number,
    prefetched?: Promise<CachedReaderPage | undefined>,
  ): Promise<boolean> {
    if (!activeVariant || !history) return false;
    const saved = await (prefetched ?? readLettering(history.id, activeVariant, page.index));
    if (!saved || token !== runToken) return false;
    if (!page.image) {
      const entry = await loadPage(page.index);
      if (token !== runToken) return false;
      setOriginal(entry, page.index);
    }
    if (!await isMatchingReaderPage(saved, () => fingerprintFor(page), activeVariant === legacyVariant) || token !== runToken) return false;
    await typeset.appendSaved(fileFor(page), savedSceneForReading(saved), page.lettering, () => {}, savePage(page), page.index);
    if (token !== runToken) return false;
    markTranslated(page);
    if (translatedCount() < pages.length) section.setAttribute?.('data-partial-restore', 'true');
    return true;
  }

  async function restore(loadPage: ReaderTranslateOptions['loadPage']): Promise<void> {
    const variant = activeVariant;
    if (!variant || !history || variant === scannedVariant || restoring) return;
    const token = runToken;
    restoring = true;
    syncTranslationControls();
    try {
      const saved = await savedPageIndices(history.id, variant, pages.length);
      if (token !== runToken) return;
      // Restore the page the reader actually sees first. Keep only one decoded
      // result in flight, and re-evaluate priority if they jump during restore.
      const waiting = pages.filter(page => !translatedIndices.has(page.index) && (!saved || saved.has(page.index)));
      let center = -1;
      while (waiting.length) {
        if (center !== (resume ?? currentIndex)) {
          center = resume ?? currentIndex;
          // Pop nearest first, breaking ties in favor of the following page.
          waiting.sort((a, b) => Math.abs(b.index - center) - Math.abs(a.index - center) || a.index - b.index);
        }
        await restorePage(waiting.pop()!, loadPage, token).catch(() => false);
        if (token !== runToken) return;
      }
      if (token !== runToken) return;
      scannedVariant = variant;
      if (!section.hidden) showVersion(showingTranslation);
    } finally {
      if (token === runToken) {
        restoring = false;
        syncTranslationControls();
      }
    }
  }

  function requestPause(): void {
    if (!activeTranslating || pauseRequested) return;
    clearTimeout(lookaheadTimer);
    pauseRequested = true;
    // Stop pending reads, but keep already dispatched OCR for a same-chapter resume.
    prefetchedOcr?.cancel();
    if (pauseBtn) {
      pauseBtn.disabled = true;
      pauseBtn.textContent = readerText('Đang tạm dừng…', 'Pausing…');
    }
    setStatus(readerText('Sẽ tạm dừng sau trang đang xử lý…', 'Pausing after the current page…'), false, statusId);
    trackFeatureUse('reader_pause');
  }

  function skipFailedPage(): boolean {
    if (activeTranslating || failedPageIndex === undefined || !pages[failedPageIndex]) return false;
    skippedIndices.add(failedPageIndex);
    failedPageIndex = undefined;
    paused = false;
    if (skipBtn) skipBtn.hidden = true;
    retry.hidden = true;
    trackFeatureUse('reader_skip_page');
    const remaining = nextPage() !== undefined;
    if (!remaining) showVersion(showingTranslation);
    return remaining;
  }

  pauseBtn?.addEventListener('click', () => requestPause());

  const yieldFrame = (): Promise<void> =>
    typeof requestAnimationFrame === 'function'
      ? new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      : Promise.resolve();

  function syncTranslationControls(): void {
    syncCompare();
    if (translatePage) {
      const number = currentIndex + 1;
      const label = readerText(`Dịch trang ${number}`, `Translate page ${number}`);
      translatePage.textContent = isMobileViewport() ? readerText('Dịch', 'Translate') : label;
      translatePage.setAttribute?.('aria-label', label);
      translatePage.title = label;
      translatePage.disabled = activeTranslating || restoring || !pages[currentIndex]?.image;
    }
    if (translateAll) translateAll.disabled = activeTranslating || restoring || !pages.length;
    if (lookahead) lookahead.disabled = restoring || (activeTranslating && scope !== 'follow');
    section.setAttribute?.('data-translation-busy', String(activeTranslating || restoring));
    if (processingPage !== undefined) section.setAttribute?.('data-processing-page', String(processingPage));
    else section.removeAttribute?.('data-processing-page');
  }

  async function translate(options: ReaderTranslateOptions): Promise<void> {
    if (activeTranslating || restoring || !history) return;
    const nextScope = options.scope ?? 'chapter';
    const series = options.seriesName || history.title;
    const displayTranslation = showingTranslation;
    if (activeVariant && activeVariant !== options.variant) clearTranslation(true);
    scope = nextScope;
    if (typeof scope === 'object') skippedIndices.delete(scope.page);
    if (scope === 'chapter') stopLookahead();
    const activeRun = runToken;
    const abort = typeof AbortController === 'function' ? new AbortController() : undefined;
    controller = abort;
    const reportFeature = createFeatureRun();
    cleanupOnly = Boolean(options.cleanupOnly);
    activeVariant = options.variant;
    pauseRequested = false;
    paused = false;
    failedPageIndex = undefined;
    if (skipBtn) skipBtn.hidden = true;
    retry.hidden = true;
    if (!showingTranslation && (scope !== 'follow' || displayTranslation)) showVersion(true);

    const cleanupStrategy = processingMode(options.cleanupStrategy) ?? defaultCleanupStrategy();
    const detector = cleanupLayoutDetector(cleanupStrategy);
    const cpuOnly = cleanupStrategy === 'medium';
    const sfxMode: SfxMode = options.sfxMode === 'remove' ? 'remove' : 'keep';
    const sourceLang: SourceLanguage = options.sourceLang ?? 'ja';
    const api = cleanupOnly ? undefined : options.apiKeyConfig;
    const visionCapable = Boolean(api && sourceLang !== 'ja' && isVisionCapableApiConfig(api));
    const isVisionApi = visionCapable && api?.sendImage !== false;

    // Reuse the next page lookup made by OCR. Keep only one entry for this run;
    // on pause, error or a variant change the next run will check storage again.
    let nextLookup: { index: number; result: Promise<CachedReaderPage | undefined> } | undefined;
    // Keep the original one-page OCR pipeline for an explicit whole-chapter run only.
    // Reading modes must never OCR or send an image outside their requested window.
    const startNextOcrPrefetch = (): void => {
      const eligible = () => runToken === activeRun && activeTranslating && !pauseRequested && !printing &&
        document.visibilityState !== 'hidden' && decodeBudget().prefetchOcr;
      // High and Extra High build a page scene before recognition. Feeding them
      // prefetched plain OCR would skip this stage on subsequent Google pages.
      if (scope !== 'chapter' || cleanupOnly || options.local || !detector || !eligible()) return;
      const nextIdx = nextPage(processingPage);
      if (nextIdx === undefined || prefetchedOcr?.index === nextIdx) return;
      cancelOcrPrefetch();
      const targetPage = pages[nextIdx];
      const load = typeof AbortController === 'function' ? new AbortController() : undefined;
      let cancelled = false;
      const promise = (async (): Promise<DetectedLayoutEntry[] | null> => {
        try {
          if (options.variant !== scannedVariant && history) {
            const result = readLettering(history.id, options.variant, nextIdx);
            nextLookup = { index: nextIdx, result };
            try {
              if (await result) return null;
            } catch {
              // Without storage, local OCR can still overlap the network request.
              // Drop the failed lookup so the main loop retries storage normally.
              if (nextLookup?.result === result) nextLookup = undefined;
            }
          }
          if (cancelled || !eligible()) return null;
          if (!targetPage.image) {
            const entry = await options.loadPage(nextIdx, load?.signal);
            if (cancelled || !eligible()) return null;
            setOriginal(entry, nextIdx);
          }
          return await detectLayout(fileFor(targetPage), options.readingOrder !== 'ltr', !isVisionApi, () => {},
            undefined, sfxMode, sourceLang, { detector });
        } catch {
          return null;
        }
      })();
      // Never terminate the shared OCR worker to cancel speculation. Abort pending
      // reads and detach any late worker result without interrupting the active page.
      prefetchedOcr = {
        variant: options.variant, index: nextIdx, promise,
        cancel() {
          cancelled = true;
          load?.abort();
        },
      };
    };
    const onRecognized = (regions: DetectedLayoutEntry[]): void => {
      if ((isVisionApi && regions.length > 0) || regions.some(region => region.ja?.trim())) startNextOcrPrefetch();
    };
    activeOnRecognized = onRecognized;
    if (!options.local && !api && !cleanupOnly) {
      localProvider ??= googleProvider({
        ...options, sfxMode,
        cleanupStrategy,
        surface: 'chapter_reader',
        onRecognized: regions => activeOnRecognized?.(regions),
      });
    }
    const canWork = (): boolean => !pauseRequested && runToken === activeRun && (scope !== 'follow' || canFollow());
    let didTranslate = false;
    activeTranslating = canWork() && nextPage() !== undefined;
    syncTranslationControls();
    if (pauseBtn && activeTranslating) {
      pauseBtn.hidden = false;
      pauseBtn.disabled = false;
      pauseBtn.textContent = t('dyn.reader.pause', 'Tạm dừng');
    }
    try {
      for (let index = nextPage(); canWork() && index !== undefined; index = nextPage()) {
        const page = pages[index];
        processingPage = index;
        syncTranslationControls();
        const lookup = nextLookup?.index === index ? nextLookup.result : undefined;
        nextLookup = undefined;
        if (scannedVariant !== options.variant && await restorePage(page, options.loadPage, activeRun, lookup).catch(() => false)) continue;
        if (!canWork()) break;
        if (scope === 'follow' && nextPage() !== index) continue;
        const progress = thinkingProgress((message: string): void => {
          if (runToken !== activeRun || pauseRequested) return;
          setLivePill(tf('dyn.reader.liveProgress', '{action} {current}/{total}…', {
            action: cleanupOnly ? t('dyn.reader.liveClean', 'Xóa chữ') : t('dyn.reader.liveTrans', 'Dịch'),
            current: page.index + 1,
            total: pages.length,
          }));
          setStatus(message, false, statusId);
        }, index, pages.length);
        if (!page.image) {
          progress(t('dyn.reader.loadingOriginal', 'Đang tải ảnh gốc…'));
          const entry = await options.loadPage(index);
          if (!canWork()) break;
          if (scope === 'follow' && nextPage() !== index) continue;
          setOriginal(entry, index);
        }
        let prefetchedRegions: DetectedLayoutEntry[] | undefined;
        if (prefetchedOcr?.variant === options.variant && prefetchedOcr.index === index) {
          const pending = prefetchedOcr;
          const regions = await pending.promise;
          if (prefetchedOcr === pending) {
            prefetchedRegions = regions ?? undefined;
            prefetchedOcr = undefined;
          }
          if (!canWork()) break;
        }

        // The shared session normally prefers direct vision for non-Japanese sources.
        // Use its text API through the provider hook when the user has disabled image uploads.
        const textOnlyProvider: TranslationProvider | undefined = api && visionCapable && api.sendImage === false
          ? async (input, onProgress, detected) => {
              const regions = detected?.some(entry => entry.ja.trim()) ? detected : await readJapaneseLayout(
                input, onProgress, options.readingOrder !== 'ltr', undefined, sfxMode, sourceLang,
                false, abort?.signal, cpuOnly, detector,
              );
              abort?.signal.throwIfAborted();
              onRecognized(regions);
              const { translateWithApiKey } = await import('../translation/api-key.js');
              const previousPages = Array.from(translatedStates.entries())
                .filter(([index]) => index < page.index)
                .sort(([a], [b]) => a - b)
                .map(([, state]) => state);
              abort?.signal.throwIfAborted();
              const output = await translateWithApiKey(regions, {
                language: options.target, sourceLang, instructions: options.guide, series, progress: onProgress,
                config: api, pageIndex: page.index, chapterMemory: typeset.getChapterMemory?.(),
                pages: previousPages,
              });
              return { ...output, ocr: true };
            }
          : undefined;
        const imageSettings = {
          language: options.target,
          sourceLang,
          keepScreentone: options.keepScreentone,
          cleanupStrategy,
          sfxMode,
          readingOrder: options.readingOrder,
          pageIndex: index,
          signal: abort?.signal,
          onSave: savePage(page),
          reportFeature,
        };
        if (cleanupOnly) {
          await typeset.appendCleanup(fileFor(page), imageSettings, page.lettering, progress);
        } else {
          await typeset.append(fileFor(page), {
            ...imageSettings,
            translationModel: options.local ? options.translationModel : undefined,
            apiKeyConfig: api,
            instructions: options.guide,
            series,
            prefetchedRegions,
            onRecognized,
            provider: textOnlyProvider ?? (options.local || api ? undefined : localProvider),
            translationFeature: api ? 'translate_api_key' : options.local
              ? localTranslationFeature(options.translationModel) : 'translate_google',
          }, page.lettering, progress);
        }
        if (runToken !== activeRun) return;
        reportFeature(cleanupOnly ? 'raw_cleanup' : 'raw_translate');
        didTranslate = true;
        markTranslated(page);
        await yieldFrame();
      }
    } catch (error) {
      if (runToken !== activeRun || error instanceof WorkerCancelledError) return;
      failedPageIndex = processingPage;
      if (scope !== 'follow' || canFollow()) throw error;
    } finally {
      if (runToken === activeRun) {
        if (!pauseRequested) cancelOcrPrefetch();
        activeTranslating = false;
        controller = undefined;
        activeOnRecognized = undefined;
        processingPage = undefined;
        setLivePill();
        syncTranslationControls();
        if (pauseBtn) {
          pauseBtn.hidden = true;
          pauseBtn.disabled = false;
          pauseBtn.textContent = t('dyn.reader.pause', 'Tạm dừng');
        }
      }
    }

    if (runToken !== activeRun) return;
    if (pauseRequested && (scope === 'follow' && canFollow() || nextPage() !== undefined)) {
      pauseRequested = false;
      paused = true;
      retry.hidden = false;
      updateVersionButton();
      setStatus(tf('dyn.reader.pausedStatus', 'Đã tạm dừng sau {done}/{total} trang. Bấm Dịch tiếp để chạy tiếp.', {
        done: translatedCount(), total: pages.length,
      }), false, statusId);
      return;
    }
    pauseRequested = false;
    if (didTranslate) {
      trackEvent(cleanupOnly ? 'lilyzono_raw_cleanup' : 'lilyzono_raw_translate', {
        provider: cleanupOnly ? undefined : api ? 'api_key' : options.local
          ? options.translationModel === 'hy-mt3' ? 'hy_mt3'
            : options.translationModel === 'hy-mt3-vi' ? 'hy_mt3_vi'
              : options.translationModel === 'jvr-9-quality' ? 'jvr_9_quality' : options.translationModel === 'jvr-lite' ? 'jvr_lite' : options.translationModel === 'jvr' ? 'jvr' : 'index_translate'
          : 'google_translate',
        target_language: options.target,
        page_count: typeof scope === 'object' ? 1 : pages.length,
      });
    }
    showVersion(showingTranslation);
  }

  function showTranslationError(message: string, attempted: ReaderScope = scope): void {
    scope = attempted;
    paused = false;
    showVersion(showingTranslation);
    setStatus(
      tf('dyn.reader.partialError', '{done}/{total} trang đã {action}. {message}', {
        done: translatedCount(),
        total: pages.length,
        action: cleanupOnly ? t('dyn.reader.actionCleaned', 'xóa chữ') : t('dyn.reader.actionTranslated', 'dịch'),
        message,
      }), true, statusId,
    );
    // Settings errors do not silently retry paid requests on the next scroll.
    const followSettingsError = failedPageIndex === undefined && scope === 'follow';
    if (followSettingsError) stopLookahead();
    retry.hidden = followSettingsError;
    if (skipBtn) skipBtn.hidden = failedPageIndex === undefined;
  }

  picker.addEventListener('change', () => {
    const index = Number(picker.value);
    if (!pages[index]?.image) return;
    trackFeatureUse('raw_jump');
    resume = undefined;
    currentIndex = index;
    if (isHorizontal()) syncLayoutView();
    else {
      pages[index]?.figure.scrollIntoView({ block: 'start' });
      syncImageWindow();
    }
    rememberPosition(index);
    pageTurnNotice();
  });
  version.addEventListener('click', () => {
    if (showingTranslation) trackFeatureUse('compare_original');
    showVersion(!showingTranslation);
  });
  const exportTranslatedPages = async (): Promise<PageState[]> =>
    (await typeset.exportPages()).sort((a, b) => (a.index ?? 0) - (b.index ?? 0));

  async function runReaderExport(kind: 'cbz' | 'pdf'): Promise<void> {
    if (exportingCbz || translatedCount() === 0) return;
    exportingCbz = true;
    if (exportCbzBtn) exportCbzBtn.disabled = true;
    if (exportPdfBtn) exportPdfBtn.disabled = true;
    try {
      const label = history ? formatChapterTitle(history.title, history.chapter) : 'lilyzono-chapter';
      const progress = (message: string): void => setStatus(message, false, statusId);
      const ordered = Array.from(translatedIndices).every((index, i, all) => !i || all[i - 1] < index);
      const count = ordered
        ? await (kind === 'pdf' ? typeset.downloadPdf(label, progress) : typeset.downloadCbz(label, progress))
        : await downloadReaderPages(await exportTranslatedPages(), label, kind, progress);
      setStatus(
        count
          ? tf('dyn.reader.exported', 'Đã xuất {count} trang sang tệp .{kind}.', { count, kind })
          : t('dyn.reader.exportEmpty', 'Chưa có trang đã dịch để xuất.'),
        !count,
        statusId,
      );
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), true, statusId);
    } finally {
      exportingCbz = false;
      if (exportCbzBtn) exportCbzBtn.disabled = false;
      if (exportPdfBtn) exportPdfBtn.disabled = false;
    }
  }
  function localizeSmartControls(): void {
    const labels = [
      ['chapter-reader-layout-auto', 'Tự động', 'Auto'],
      ['chapter-reader-auto-option', 'Tự động theo khổ ảnh', 'Auto by page shape'],
      ['chapter-reader-ahead-label', 'Tự dịch trước', 'Translate ahead'],
      ['chapter-reader-ahead-off', 'Tắt', 'Off'],
      ['chapter-reader-ahead-two', '2 trang tiếp theo', 'Next 2 pages'],
      ['chapter-reader-ahead-three', '3 trang tiếp theo', 'Next 3 pages'],
      ['chapter-reader-translate-all', 'Dịch cả chương', 'Translate chapter'],
      ['chapter-reader-crop', 'Tự cắt lề', 'Auto crop'],
      ['chapter-reader-compare', 'So sánh', 'Compare'],
      ['chapter-reader-advanced-toggle', 'Nâng cao', 'Advanced'],
      ['chapter-reader-edit-hint', 'Nhấp đúp vào lời thoại đã dịch để sửa ngay trên trang.', 'Double-click or double-tap translated dialogue to edit it on the page.'],
    ];
    for (const [id, vi, en] of labels) {
      const el = maybeById(id);
      if (el) el.textContent = readerText(vi, en);
    }
    picker.setAttribute?.('aria-label', readerText('Nhảy tới trang', 'Jump to page'));
    maybeById('chapter-reader-width-pills')?.setAttribute?.('aria-label', readerText('Độ rộng trang đọc', 'Page width'));
    maybeById('chapter-reader-surface-pills')?.setAttribute?.('aria-label', readerText('Nền trang đọc', 'Reader background'));
    maybeById('chapter-reader-smart')?.setAttribute?.('aria-label', readerText('Dịch khi đọc', 'Translate while reading'));
    maybeById('chapter-reader-layout-pills')?.setAttribute?.('aria-label', readerText('Kiểu đọc', 'Reading layout'));
    if (lookahead) lookahead.title = readerText('Dịch trang hiện tại và số trang tiếp theo đã chọn.', 'Translate the current page and the selected number of pages ahead.');
    syncTranslationControls();
  }
  localizeSmartControls();
  onUiLanguageChange(() => {
    localizeSmartControls();
    syncFullscreenUi();
    updateProgressBar();
    if (pages.length) {
      for (const page of pages) {
        page.img.alt = tf('dyn.reader.pageAlt', 'Trang {num}', { num: page.index + 1 });
        page.option.textContent = tf('dyn.reader.pageOption', 'Trang {num}', { num: page.index + 1 });
        const editBtn = page.lettering.querySelector<HTMLButtonElement>('[data-ga-button="reader_edit_page"]');
        if (editBtn) editBtn.textContent = t('dyn.reader.editPage', 'Chỉnh sửa trang');
      }
      if (paused && !activeTranslating) {
        updateVersionButton();
        setStatus(
          tf('dyn.reader.pausedStatus', 'Đã tạm dừng sau {done}/{total} trang. Bấm Dịch tiếp để chạy tiếp.', {
            done: translatedCount(),
            total: pages.length,
          }),
          false,
          statusId,
        );
      } else if (!activeTranslating && failedPageIndex === undefined) {
        showVersion(showingTranslation);
      } else {
        updateVersionButton();
      }
      syncLayoutView(false);
    }
    if (pauseBtn && !pauseBtn.hidden) {
      pauseBtn.textContent = pauseRequested
        ? t('dyn.reader.pausing', 'Đang tạm dừng…')
        : t('dyn.reader.pause', 'Tạm dừng');
    }
  });

  exportCbzBtn?.addEventListener('click', () => { void runReaderExport('cbz'); });
  exportPdfBtn?.addEventListener('click', () => { void runReaderExport('pdf'); });
  return {
    open,
    reset,
    setScanTitle(id, title) {
      if (!history?.scanned || history.id !== id) return;
      history.title = title;
      heading.textContent = title;
      stopLookahead();
    },
    clearTranslation,
    stopLookahead,
    show,
    translate,
    restore,
    showTranslationError,
    requestPause,
    skipFailedPage,
    exportTranslatedPages,
    async getGlossarySuggestions(existingGlossary = '') {
      const [exported] = await Promise.all([typeset.exportPages(), editorCore()]);
      return extractGlossarySuggestions(exported.flatMap(p => p.entries), existingGlossary);
    },
    setOriginals(entries) {
      entries.forEach((entry, index) => setOriginal(entry, index, true));
      syncLayoutView();
    },
    get currentPageIndex() {
      return resume ?? currentIndex;
    },
    get activeChapterId() {
      return history?.id;
    },
    get translationComplete() {
      return pages.length > 0 && translatedCount() === pages.length;
    },
    get hasPages() {
      return pages.length > 0;
    },
    get hasTranslation() {
      return translatedCount() > 0;
    },
    get isPaused() {
      return paused;
    },
    get retryScope() {
      return scope;
    },
  };
}
