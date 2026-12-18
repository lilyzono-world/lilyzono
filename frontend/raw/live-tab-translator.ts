import { thinkingProgress } from '../thinking-progress.js';
import { trackFeatureUse } from '../analytics.js';
import { onUiLanguageChange, t, tf } from '../i18n.js';
import { DEFAULT_CLEANUP_STRATEGY } from '../local-typeset/cleanup-version.js';
import { blobToJpegPage, buildPdfFromJpegs, type PdfJpegPage } from '../local-typeset/pdf-export.js';
import { createTypesetSession, download } from '../local-typeset/session.js';
import { createRawChapterArchive } from './archive.js';
import { createLiveTabCache, liveTabFrameForStudio, type LiveTabCachedFrame } from './live-tab-cache.js';
import { loadedReaderCore, readerCore, readerCoreReady } from './reader-wasm.js';
import { cancelJapaneseWorker, readJapaneseLayout, WorkerCancelledError } from '../translation/japanese-page.js';
import { maybeById } from '../types/dom.js';
import { wasmF64 } from '../types/wasm.js';
import {
  type LocalTranslationMode,
  type PageState,
  type ReadingOrder,
  type SavedPageData,
  type SfxMode,
  type SourceLanguage,
  type TargetLanguage,
} from '../types/domain.js';
import {
  bindLiveTabKeys,
  computeCaptureCropRect,
  computeDHash64FromLumaGrid,
  computeFrameDiffScore,
  computeLumaGridFromRgba,
  createFrameStabilityTracker,
  createLivePageChangeTracker,
  detectAutoComicCropRect,
  encodeLiveTabImage,
  findLiveStripOverlap,
  findMatchingCachedFrameIndex,
  type FrameStabilityDecision,
  type FrameStabilityOptions,
  hammingDistanceHex64,
  isBlankSampleGrid,
  liveTabSettingsSignature,
  LIVE_STRIP_HEIGHT,
  LIVE_STRIP_WIDTH,
  type LiveTabCropRegion,
  type LiveTabZoom,
  type LiveTabShortcut,
  readSavedLiveCrop,
  saveLiveCrop,
  shouldShowLivePreview,
  stepLiveTabZoom,
  syncDocumentPipStyles,
} from './live-tab-helpers.js';

export {
  computeCaptureCropRect,
  computeDHash64FromLumaGrid,
  computeFrameDiffScore,
  computeLumaGridFromRgba,
  createFrameStabilityTracker,
  detectAutoComicCropRect,
  findMatchingCachedFrameIndex,
  hammingDistanceHex64,
  isBlankSampleGrid,
  syncDocumentPipStyles,
  type FrameStabilityDecision,
  type FrameStabilityOptions,
  type LiveTabCropRegion,
};

export interface LiveTabSettingsSnapshot {
  translationModel: LocalTranslationMode | 'bergamot';
  sourceLang: SourceLanguage;
  target: TargetLanguage;
  readingOrder: ReadingOrder;
  keepScreentone: boolean;
  guide: string;
}

export interface LiveTabTranslatorDeps {
  readSettings: () => LiveTabSettingsSnapshot;
  setSourceLang: (next: SourceLanguage) => void;
  syncSeriesGlossary: (seriesTitle: string) => void;
  openFrameInStudio: (
    page: PageState,
    apply: (saved: SavedPageData, rendered: Blob, output: Blob) => Promise<void>,
  ) => Promise<void>;
  showToast: (message: string, isError?: boolean) => void;
  isBusyExternal: () => boolean;
}

export interface LiveTabTranslatorHandle {
  start: (seriesTitle?: string) => Promise<void>;
  stop: () => void;
  isActive: () => boolean;
  setSeriesHint: (seriesTitle: string) => void;
  syncControls: () => void;
}

const SAMPLE_W = 32;
const SAMPLE_H = 24;
const AUTO_CROP_W = 48;
const AUTO_CROP_H = 36;
const MAX_HISTORY_FRAMES = 48;
const LIVE_TAB_CACHE_VERSION = 1;
const TYPESET_SESSION_RESET_INTERVAL = 12;
const POLL_INTERVAL_MS = 220;

type LiveSample = {
  grid: Uint8Array;
  dHash: string;
  rect: ReturnType<typeof computeCaptureCropRect>;
};

function imageExtension(blob: Blob): string {
  if (blob.type === 'image/png') return 'png';
  return blob.type === 'image/webp' ? 'webp' : 'jpg';
}

async function trimLiveFrame(blob: Blob, rows: number): Promise<HTMLCanvasElement> {
  const core = await readerCore();
  const bitmap = await createImageBitmap(blob);
  try {
    if (!core.scan_live_trim_rect(bitmap.width, bitmap.height, rows)) {
      throw new Error('Invalid live frame trim bounds.');
    }
    const out = wasmF64(core, core.reader_f64_output(), 3);
    const crop = out[0], width = out[1], height = out[2];
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D unavailable.');
    ctx.drawImage(bitmap, 0, crop, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    bitmap.close();
  }
}

export function supportsDisplayCapture(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getDisplayMedia === 'function';
}

export function supportsDocumentPip(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as unknown as { documentPictureInPicture?: { requestWindow?: unknown } })
      .documentPictureInPicture?.requestWindow === 'function'
  );
}

interface LiveHistoryFrame extends LiveTabCachedFrame {
  label: string;
  renderedUrl: string;
  originalUrl: string;
  overlapRows: number;
}

export function setupLiveTabTranslator(deps: LiveTabTranslatorDeps): LiveTabTranslatorHandle {
  const livePanel = maybeById('live-tab-panel');
  const dockSlot = maybeById('live-tab-dock-slot');
  const stage = maybeById('live-tab-stage');
  const seriesLabelEl = maybeById('live-tab-series-label');
  const stateDotEl = maybeById('live-tab-state-dot');
  const statusEl = maybeById('live-tab-status');
  const lowResEl = maybeById('live-tab-low-res');
  const pipPrompt = maybeById('live-tab-pip-prompt');
  const pipPromptBtn = maybeById<HTMLButtonElement>('live-tab-pip-prompt-btn');
  const zoomBtn = maybeById<HTMLButtonElement>('live-tab-zoom');
  const moreBtn = maybeById<HTMLButtonElement>('live-tab-more-btn');
  const morePanel = maybeById('live-tab-more-panel');
  const sourceSelect = maybeById<HTMLSelectElement>('live-tab-source-select');
  const sfxSelect = maybeById<HTMLSelectElement>('live-tab-sfx-select');
  const nowBtn = maybeById<HTMLButtonElement>('live-tab-now');
  const autoBtn = maybeById<HTMLButtonElement>('live-tab-auto');
  const expandBtn = maybeById<HTMLButtonElement>('live-tab-expand');
  const viewBtn = maybeById<HTMLButtonElement>('live-tab-view');
  const origBtn = maybeById<HTMLButtonElement>('live-tab-orig');
  const cropBtn = maybeById<HTMLButtonElement>('live-tab-crop');
  const regionBtn = maybeById<HTMLButtonElement>('live-tab-region-btn');
  const regionReuseBtn = maybeById<HTMLButtonElement>('live-tab-region-reuse');
  const regionClearBtn = maybeById<HTMLButtonElement>('live-tab-region-clear');
  const chapterBtn = maybeById<HTMLButtonElement>('live-tab-chapter-btn');
  const exportBar = maybeById('live-tab-export');
  const cbzBtn = maybeById<HTMLButtonElement>('live-tab-cbz');
  const pdfBtn = maybeById<HTMLButtonElement>('live-tab-pdf');
  const clearCacheBtn = maybeById<HTMLButtonElement>('live-tab-clear-cache');
  const pipBtn = maybeById<HTMLButtonElement>('live-tab-pip');
  const studioBtn = maybeById<HTMLButtonElement>('live-tab-studio');
  const stopBtn = maybeById<HTMLButtonElement>('live-tab-stop');
  const canvasWrap = maybeById('live-tab-canvas-wrap');
  const videoCanvasEl = maybeById<HTMLCanvasElement>('live-tab-video-canvas');
  const imgEl = maybeById<HTMLImageElement>('live-tab-img');
  const cropOverlayEl = maybeById('live-tab-crop-overlay');
  const cropBoxEl = maybeById<HTMLCanvasElement>('live-tab-crop-box');
  const busyPillEl = maybeById('live-tab-busy-pill');
  const emptyEl = maybeById('live-tab-empty');
  const scriptListEl = maybeById('live-tab-script-list');
  const chapterStripEl = maybeById('live-tab-chapter-strip');
  const historyBarEl = maybeById('live-tab-history-bar');

  const typeset = createTypesetSession();
  const tracker = createFrameStabilityTracker();
  const pageChange = createLivePageChangeTracker();
  const cache = createLiveTabCache();
  let sampleCtx: CanvasRenderingContext2D | null;
  let autoCropCtx: CanvasRenderingContext2D | null;

  function readbackContext(width: number, height: number): CanvasRenderingContext2D | null {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas.getContext('2d', { willReadFrequently: true });
  }

  let savedCropRegion: LiveTabCropRegion | null = null;
  if (loadedReaderCore()) {
    try { savedCropRegion = readSavedLiveCrop(window.localStorage); } catch {}
  } else {
    void readerCoreReady().then(ready => {
      if (ready && !savedCropRegion) {
        try { savedCropRegion = readSavedLiveCrop(window.localStorage); } catch {}
      }
    });
  }

  let activeStream: MediaStream | null = null;
  let videoEl: HTMLVideoElement | null = null;
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let previewTimer: ReturnType<typeof setInterval> | undefined;
  let shareRequestSeq = 0;
  let removeMainKeys: (() => void) | undefined;
  let removePipKeys: (() => void) | undefined;
  let pipWindow: (Window & { document: Document; close: () => void }) | null = null;

  let activeJob: { grid: Uint8Array; controller: AbortController } | undefined;
  let exporting = false;
  let clearingCache = false;
  let pipOpening = false;
  let autoWatch = true;
  let sfxMode: SfxMode = 'keep';
  let openingStudio = false;
  let trimMargins = true;
  let customCropRegion: LiveTabCropRegion | null = null;
  let autoCropRegion: LiveTabCropRegion | null = null;
  let videoSize = '';
  let zoom: LiveTabZoom = 'fit';
  let moreExpanded = true;
  let expandedView = false;
  let scriptViewMode = false;
  let chapterStripMode = false;
  let keyPeek = false;
  let pointerPeek = false;
  const showingOriginal = (): boolean => keyPeek || pointerPeek;
  let stripFrames: LiveHistoryFrame[] = [];
  let stripOriginal = false;
  let livePreviewMode = false;
  let pinnedHistory = false;
  let cropSelecting = false;

  let activeRunSeq = 0;
  let frameSeq = 0;
  let currentSignature = '';
  let currentSeriesHint = '';
  let frames: LiveHistoryFrame[] = [];
  let selectedFrameIndex = -1;
  let liveFrameIndex = -1;

  function setStatus(msg: string, error = false): void {
    if (!statusEl) return;
    statusEl.textContent = msg;
    statusEl.classList?.toggle?.('error', error);
  }

  function setBusyPill(msg: string): void {
    if (!busyPillEl) return;
    busyPillEl.textContent = msg;
    busyPillEl.hidden = !msg;
  }

  function setExpandedView(next: boolean): void {
    expandedView = next && Boolean(livePanel && !livePanel.hidden) && !pipWindow;
    livePanel?.classList?.toggle?.('is-expanded', expandedView);
    syncButtonLabels();
  }

  function revokeFrameUrls(frame: LiveHistoryFrame): void {
    if (typeof URL?.revokeObjectURL !== 'function') return;
    try {
      URL.revokeObjectURL(frame.renderedUrl);
    } catch {}
    if (frame.originalUrl !== frame.renderedUrl) {
      try {
        URL.revokeObjectURL(frame.originalUrl);
      } catch {}
    }
  }

  function clearHistoryFrames(): void {
    for (const f of frames) revokeFrameUrls(f);
    frames = [];
    selectedFrameIndex = -1;
    liveFrameIndex = -1;
    stripFrames = [];
    chapterStripMode = false;
    keyPeek = pointerPeek = false;
    pinnedHistory = false;
    tracker.reset();
    typeset.reset();
    livePreviewMode = false;
    if (imgEl) {
      imgEl.removeAttribute('src');
      imgEl.hidden = true;
    }
    if (chapterStripEl) {
      chapterStripEl.hidden = true;
      chapterStripEl.replaceChildren?.();
    }
    if (scriptListEl) {
      scriptListEl.hidden = true;
      scriptListEl.replaceChildren?.();
    }
    if (historyBarEl) {
      historyBarEl.hidden = true;
      historyBarEl.replaceChildren?.();
    }
    if (emptyEl) emptyEl.hidden = Boolean(activeStream);
    if (studioBtn) studioBtn.disabled = true;
    syncButtonLabels();
  }

  function renderChapterStripView(): void {
    if (!chapterStripEl) return;
    const original = showingOriginal();
    if (stripOriginal === original && stripFrames.length === frames.length &&
        stripFrames.every((frame, index) => frame === frames[index])) return;
    stripOriginal = original;
    stripFrames = frames.slice();
    if (!frames.length) {
      chapterStripEl.replaceChildren?.();
      return;
    }
    chapterStripEl.replaceChildren?.(
      ...frames.map((item, idx) => {
        const card = document.createElement('article');
        card.className = 'live-tab-strip-card';
        card.classList.toggle('has-overlap', item.overlapRows > 0);
        const head = document.createElement('div');
        head.className = 'live-tab-strip-head';
        const title = document.createElement('strong');
        title.textContent = item.label;
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.dataset.gaButton = 'live_tab_studio';
        openBtn.className = 'btn btn-ghost btn-sm';
        openBtn.textContent = t('liveTab.openStudio', 'Chỉnh trong Studio');
        openBtn.addEventListener('click', () => { void editFrameInStudio(item); });
        head.append(title, openBtn);

        const vp = document.createElement('div');
        vp.className = 'live-tab-viewport';
        const img = document.createElement('img');
        img.className = 'live-tab-media live-tab-img';
        img.alt = item.label;
        img.loading = 'lazy';
        img.src = original ? item.originalUrl : item.renderedUrl;
        if (item.overlapRows) {
          void trimLiveFrame(original ? item.original : item.rendered, item.overlapRows).then(canvas => {
            if (!card.isConnected) return;
            canvas.className = img.className;
            canvas.setAttribute('role', 'img');
            canvas.setAttribute('aria-label', item.label);
            vp.appendChild(canvas);
          }).catch(() => vp.appendChild(img));
        } else vp.appendChild(img);

        vp.addEventListener('click', () => {
          selectedFrameIndex = idx;
          if (studioBtn) studioBtn.disabled = false;
        });

        card.append(head, vp);
        return card;
      }),
    );
  }

  function renderSelectedFrame(): void {
    const active = frames[selectedFrameIndex];
    const original = showingOriginal();
    canvasWrap?.classList.toggle('is-cropping', cropSelecting);

    if (chapterStripMode && frames.length) {
      if (canvasWrap) canvasWrap.hidden = true;
      if (scriptListEl) scriptListEl.hidden = true;
      if (chapterStripEl) {
        chapterStripEl.hidden = false;
        renderChapterStripView();
      }
      if (studioBtn) studioBtn.disabled = !active;
      return;
    }

    if (chapterStripEl) chapterStripEl.hidden = true;

    if (cropSelecting || (livePreviewMode && activeStream && !original && !pinnedHistory)) {
      if (scriptListEl) scriptListEl.hidden = true;
      if (canvasWrap) canvasWrap.hidden = false;
      if (emptyEl) emptyEl.hidden = true;
      if (imgEl) imgEl.hidden = true;
      if (videoCanvasEl) videoCanvasEl.hidden = false;
      if (cropOverlayEl) cropOverlayEl.hidden = !cropSelecting;
      if (studioBtn) studioBtn.disabled = !active;
      return;
    }

    if (cropOverlayEl) cropOverlayEl.hidden = true;
    if (videoCanvasEl) videoCanvasEl.hidden = true;

    if (!active) {
      if (imgEl) imgEl.hidden = true;
      if (emptyEl) emptyEl.hidden = false;
      if (canvasWrap) canvasWrap.hidden = false;
      if (scriptListEl) scriptListEl.hidden = true;
      if (studioBtn) studioBtn.disabled = true;
      return;
    }

    if (emptyEl) emptyEl.hidden = true;
    if (studioBtn) studioBtn.disabled = false;

    if (scriptViewMode && !original) {
      if (canvasWrap) canvasWrap.hidden = true;
      if (imgEl) imgEl.hidden = true;
      if (scriptListEl) {
        scriptListEl.hidden = false;
        const rows = active.entries.filter(e => e.translation.trim() || e.ja.trim());
        if (!rows.length) {
          const p = document.createElement('p');
          p.className = 'live-tab-script-empty';
          p.textContent = t(
            'dyn.liveTab.noText',
            'Không tìm thấy thoại trong khung này — hãy lật trang hoặc bấm Chọn khung.',
          );
          scriptListEl.replaceChildren?.(p);
        } else {
          scriptListEl.replaceChildren?.(
            ...rows.map((entry, idx) => {
              const card = document.createElement('article');
              card.className = 'live-tab-script-card';
              const head = document.createElement('span');
              head.className = 'live-tab-script-idx';
              head.textContent = `#${idx + 1}`;
              const trans = document.createElement('strong');
              trans.textContent = entry.translation || entry.ja;
              card.append(head, trans);
              if (entry.ja && entry.ja !== entry.translation) {
                const orig = document.createElement('small');
                orig.textContent = entry.ja;
                card.append(orig);
              }
              return card;
            }),
          );
        }
      }
    } else {
      if (scriptListEl) scriptListEl.hidden = true;
      if (canvasWrap) canvasWrap.hidden = false;
      if (imgEl) {
        const src = original ? active.originalUrl : active.renderedUrl;
        if (imgEl.src !== src) imgEl.src = src;
        imgEl.alt = active.label;
        imgEl.hidden = false;
      }
    }

    if (historyBarEl) {
      historyBarEl.hidden = frames.length <= 1 && !pinnedHistory;
      const chips: HTMLElement[] = frames.map((item, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'official-chip live-tab-hist-chip';
        btn.textContent = item.label;
        btn.setAttribute('aria-pressed', String(!livePreviewMode && idx === selectedFrameIndex));
        if (btn.dataset) btn.dataset.gaButton = 'live_tab_hist';
        btn.addEventListener('click', () => {
          pinnedHistory = true;
          livePreviewMode = false;
          chapterStripMode = false;
          selectedFrameIndex = idx;
          syncButtonLabels();
          renderSelectedFrame();
        });
        return btn;
      });
      if (activeStream && pinnedHistory) {
        const liveBtn = document.createElement('button');
        liveBtn.type = 'button';
        liveBtn.className = 'official-chip live-tab-hist-chip';
        liveBtn.textContent = t('liveTab.backToLive', 'Trực tiếp');
        liveBtn.dataset.gaButton = 'live_tab_back_to_live';
        liveBtn.addEventListener('click', () => {
          pinnedHistory = false;
          selectedFrameIndex = liveFrameIndex;
          syncButtonLabels();
          renderSelectedFrame();
        });
        chips.unshift(liveBtn);
      }
      historyBarEl.replaceChildren?.(...chips);
    }
  }

  function syncButtonLabels(): void {
    const cfg = deps.readSettings();
    if (sourceSelect) sourceSelect.value = cfg.sourceLang;
    if (sfxSelect) sfxSelect.value = sfxMode;
    if (seriesLabelEl) {
      seriesLabelEl.textContent =
        currentSeriesHint || t('dyn.liveTab.defaultTitle', 'Dịch Tab trực tiếp');
    }
    if (stateDotEl) {
      stateDotEl.classList?.toggle?.('is-live', Boolean(activeStream));
      stateDotEl.classList?.toggle?.('is-busy', Boolean(activeJob));
    }
    if (autoBtn) {
      autoBtn.setAttribute('aria-pressed', String(autoWatch));
      autoBtn.textContent = autoWatch
        ? t('liveTab.autoOn', 'Tự dịch: Bật')
        : t('dyn.liveTab.autoOff', 'Tự dịch: Tắt');
    }
    if (expandBtn) {
      expandBtn.hidden = Boolean(pipWindow);
      expandBtn.classList.toggle('live-tab-expand-primary', !supportsDocumentPip());
      expandBtn.setAttribute('aria-pressed', String(expandedView));
      expandBtn.textContent = expandedView
        ? t('dyn.liveTab.expandClose', 'Thu gọn')
        : t('liveTab.expandOpen', 'Mở rộng');
    }
    if (viewBtn) {
      viewBtn.setAttribute('aria-pressed', String(scriptViewMode));
      viewBtn.textContent = scriptViewMode
        ? t('dyn.liveTab.viewImage', 'Xem ảnh dịch')
        : t('liveTab.viewScript', 'Dạng thoại');
    }
    if (origBtn) {
      origBtn.setAttribute('aria-pressed', String(showingOriginal()));
      origBtn.disabled = selectedFrameIndex < 0;
    }
    if (cropBtn) {
      cropBtn.setAttribute('aria-pressed', String(trimMargins && !customCropRegion));
      cropBtn.textContent = trimMargins
        ? t('liveTab.cropOn', 'Tự cắt lề: Bật')
        : t('dyn.liveTab.cropOff', 'Tự cắt lề: Tắt');
    }
    if (regionBtn) {
      regionBtn.setAttribute('aria-pressed', String(cropSelecting || Boolean(customCropRegion)));
      regionBtn.textContent = cropSelecting
        ? t('liveTab.regionSelecting', 'Đang chọn khung…')
        : customCropRegion
          ? t('dyn.liveTab.regionCustom', 'Khung tùy chọn ✓')
          : t('liveTab.regionBtn', 'Chọn khung');
      regionBtn.disabled = !activeStream;
    }
    if (regionReuseBtn) regionReuseBtn.hidden = !activeStream || !savedCropRegion || Boolean(customCropRegion);
    if (regionClearBtn) regionClearBtn.hidden = !savedCropRegion && !customCropRegion;
    if (chapterBtn) {
      chapterBtn.setAttribute('aria-pressed', String(chapterStripMode));
      chapterBtn.disabled = frames.length === 0;
      chapterBtn.textContent = tf('dyn.liveTab.chapterCount', 'Cả chap ({count})', {
        count: frames.length,
      });
    }
    if (clearCacheBtn) clearCacheBtn.disabled = clearingCache;
    if (exportBar) exportBar.hidden = !chapterStripMode || !frames.length;
    if (cbzBtn) cbzBtn.disabled = exporting;
    if (pdfBtn) pdfBtn.disabled = exporting;
    if (pipPrompt) pipPrompt.hidden = !activeStream || !supportsDocumentPip() || Boolean(pipWindow);
    if (pipPromptBtn) pipPromptBtn.disabled = pipOpening;
    if (lowResEl) {
      lowResEl.hidden = !videoEl?.videoWidth || videoEl.videoWidth >= 800;
      lowResEl.textContent = t('liveTab.lowRes', 'Hãy phóng to cửa sổ tab nguồn để nhận diện chữ rõ hơn.');
    }
    if (zoomBtn) {
      zoomBtn.disabled = chapterStripMode || (scriptViewMode && !showingOriginal()) || cropSelecting;
      zoomBtn.textContent = zoom === 'fit' ? t('liveTab.fitFrame', 'Vừa khung')
        : zoom === 'width' ? t('liveTab.fitWidth', 'Vừa chiều ngang') : `${zoom}%`;
      zoomBtn.setAttribute('aria-label', tf('liveTab.zoomLabel', 'Thu phóng: {mode}', { mode: zoomBtn.textContent }));
    }
    canvasWrap?.setAttribute('data-zoom', zoom);
    if (pipBtn) {
      pipBtn.hidden = !supportsDocumentPip();
      pipBtn.textContent = pipWindow
        ? t('dyn.liveTab.pipClose', 'Gắn lại web')
        : t('liveTab.pipOpen', 'Ghim PiP');
    }
    if (morePanel) {
      morePanel.hidden = !moreExpanded;
    }
    if (moreBtn) {
      moreBtn.setAttribute('aria-expanded', String(moreExpanded));
    }
    if (nowBtn) nowBtn.disabled = !activeStream;
    if (emptyEl) {
      emptyEl.textContent = t(
        'dyn.liveTab.emptyHint',
        'Đang chờ khung hình từ tab chia sẻ… Bấm "Dịch ngay" nếu bạn vừa chuyển tab.',
      );
    }
  }

  function refreshAutoCropRegion(): void {
    if (!videoEl?.videoWidth || !videoEl.videoHeight || !trimMargins || customCropRegion) {
      autoCropRegion = null;
      return;
    }
    autoCropCtx ??= readbackContext(AUTO_CROP_W, AUTO_CROP_H);
    if (!autoCropCtx) return;
    autoCropCtx.drawImage(videoEl, 0, 0, AUTO_CROP_W, AUTO_CROP_H);
    const rgba = autoCropCtx.getImageData(0, 0, AUTO_CROP_W, AUTO_CROP_H).data;
    autoCropRegion = isBlankSampleGrid(computeLumaGridFromRgba(rgba, AUTO_CROP_W, AUTO_CROP_H))
      ? null
      : detectAutoComicCropRect(rgba, AUTO_CROP_W, AUTO_CROP_H);
  }

  function grabVideoSample(): LiveSample | null {
    if (!videoEl?.videoWidth || !videoEl.videoHeight || videoEl.readyState < 2) return null;
    sampleCtx ??= readbackContext(SAMPLE_W, SAMPLE_H);
    if (!sampleCtx) return null;
    const size = `${videoEl.videoWidth}x${videoEl.videoHeight}`;
    if (videoSize !== size) {
      videoSize = size;
      autoCropRegion = null;
      syncButtonLabels();
    }
    if (trimMargins && !customCropRegion && !autoCropRegion) refreshAutoCropRegion();
    const rect = computeCaptureCropRect(videoEl.videoWidth, videoEl.videoHeight, trimMargins, customCropRegion, autoCropRegion);
    sampleCtx.drawImage(videoEl, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, SAMPLE_W, SAMPLE_H);
    let grid = computeLumaGridFromRgba(sampleCtx.getImageData(0, 0, SAMPLE_W, SAMPLE_H).data, SAMPLE_W, SAMPLE_H);
    if (isBlankSampleGrid(grid) && autoCropRegion) {
      // The old crop can point at a blank sidebar when the source changes layout.
      autoCropRegion = null;
      refreshAutoCropRegion();
      const updated = computeCaptureCropRect(videoEl.videoWidth, videoEl.videoHeight, trimMargins, customCropRegion, autoCropRegion);
      if (updated.sx !== rect.sx || updated.sy !== rect.sy || updated.sw !== rect.sw || updated.sh !== rect.sh) {
        Object.assign(rect, updated);
        sampleCtx.drawImage(videoEl, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, SAMPLE_W, SAMPLE_H);
        grid = computeLumaGridFromRgba(sampleCtx.getImageData(0, 0, SAMPLE_W, SAMPLE_H).data, SAMPLE_W, SAMPLE_H);
      }
    }
    return { grid, dHash: computeDHash64FromLumaGrid(grid, SAMPLE_W, SAMPLE_H), rect };
  }

  function drawLiveVideoPreview(): void {
    if (!videoEl || !videoEl.videoWidth || !videoEl.videoHeight || !videoCanvasEl) return;
    if (!cropSelecting && !livePreviewMode) return;
    const vw = videoEl.videoWidth;
    const vh = videoEl.videoHeight;
    const rect = cropSelecting
      ? {
          sx: 0,
          sy: 0,
          sw: vw,
          sh: vh,
          outW: Math.min(1280, vw),
          outH: Math.round(vh * Math.min(1, 1280 / vw)),
        }
      : computeCaptureCropRect(vw, vh, trimMargins, customCropRegion, autoCropRegion);
    const targetW = Math.min(1280, rect.outW);
    const targetH = Math.max(1, Math.round((rect.outH / Math.max(1, rect.outW)) * targetW));
    if (videoCanvasEl.width !== targetW || videoCanvasEl.height !== targetH) {
      videoCanvasEl.width = targetW;
      videoCanvasEl.height = targetH;
    }
    const ctx = videoCanvasEl.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(videoEl, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, targetW, targetH);
  }

  async function captureFrame(rect: LiveSample['rect'], id: number): Promise<{ file: File; strip: Uint8Array }> {
    if (!videoEl) throw new Error('Video capture unavailable.');
    const canvas = document.createElement('canvas');
    canvas.width = rect.outW;
    canvas.height = rect.outH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D unavailable.');
    try {
      ctx.drawImage(videoEl, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, rect.outW, rect.outH);
      const stripCtx = readbackContext(LIVE_STRIP_WIDTH, LIVE_STRIP_HEIGHT);
      if (!stripCtx) throw new Error('Canvas 2D unavailable.');
      stripCtx.drawImage(canvas, 0, 0, LIVE_STRIP_WIDTH, LIVE_STRIP_HEIGHT);
      const strip = computeLumaGridFromRgba(
        stripCtx.getImageData(0, 0, LIVE_STRIP_WIDTH, LIVE_STRIP_HEIGHT).data,
        LIVE_STRIP_WIDTH,
        LIVE_STRIP_HEIGHT,
      );
      const blob = await encodeLiveTabImage(canvas);
      return { file: new File([blob], `live-frame-${id}.${imageExtension(blob)}`, { type: blob.type }), strip };
    } finally {
      canvas.width = canvas.height = 0;
    }
  }

  function addFrame(frame: LiveTabCachedFrame, id: number, replaceIndex = -1): number {
    const previous = frames[(replaceIndex < 0 ? frames.length : replaceIndex) - 1];
    const overlapRows = previous && previous.width === frame.width && previous.height === frame.height
      ? findLiveStripOverlap(previous.strip, frame.strip)
      : 0;
    const item = {
      ...frame,
      label: frames[replaceIndex]?.label ?? tf('dyn.liveTab.frameLabel', 'Khung {num}', { num: id }),
      renderedUrl: URL.createObjectURL(frame.rendered),
      originalUrl: URL.createObjectURL(frame.original),
      overlapRows,
    };
    if (replaceIndex >= 0) {
      revokeFrameUrls(frames[replaceIndex]);
      frames[replaceIndex] = item;
      return replaceIndex;
    }
    frames.push(item);
    if (frames.length > MAX_HISTORY_FRAMES) {
      revokeFrameUrls(frames.shift()!);
      frames[0].overlapRows = 0;
      if (selectedFrameIndex > 0) selectedFrameIndex--;
    }
    return frames.length - 1;
  }

  function showFrame(index: number, sample: LiveSample, cacheHit: boolean): void {
    liveFrameIndex = index;
    if (!pinnedHistory || selectedFrameIndex < 0) {
      if (selectedFrameIndex !== index && !chapterStripMode) canvasWrap?.scrollTo(0, 0);
      selectedFrameIndex = index;
    }
    livePreviewMode = false;
    tracker.markTranslated(sample.grid);
    renderSelectedFrame();
    if (cacheHit) setStatus(tf('dyn.liveTab.cacheHit', 'Đã mở khung {label} từ bộ nhớ đệm.', { label: frames[index].label }));
  }

  function cancelCurrentRun(): void {
    if (!activeJob) return;
    activeRunSeq++;
    activeJob.controller.abort();
    activeJob = undefined;
    typeset.cancelPending();
    cancelJapaneseWorker();
    pageChange.reset();
    tracker.reset();
    setBusyPill('');
    syncButtonLabels();
  }

  async function captureAndTranslate(
    { immediate = false, force = false, sample }: { immediate?: boolean; force?: boolean; sample?: LiveSample } = {},
  ): Promise<void> {
    if (!activeStream || clearingCache || (!immediate && activeJob)) return;
    if (deps.isBusyExternal()) {
      if (immediate) deps.showToast(t('dyn.liveTab.busyExternal', 'Đang chạy một phiên dịch khác — hãy đợi hoàn tất.'), true);
      return;
    }
    if (immediate) {
      cancelCurrentRun();
      pinnedHistory = false;
      if (force) refreshAutoCropRegion();
    }
    const grabbed = sample ?? grabVideoSample();
    if (!grabbed || isBlankSampleGrid(grabbed.grid)) return;
    const snapshot = deps.readSettings();
    const effects = sfxMode;
    const signatureParts = [
      LIVE_TAB_CACHE_VERSION, currentSeriesHint, snapshot.translationModel, snapshot.sourceLang, snapshot.target,
      snapshot.readingOrder, snapshot.keepScreentone, snapshot.guide.trim(),
      trimMargins, customCropRegion, Math.round(100 * grabbed.rect.sw / grabbed.rect.sh),
    ];
    const sig = liveTabSettingsSignature(signatureParts, effects);
    const cachedIdx = findMatchingCachedFrameIndex(frames, grabbed.grid, sig, 0.038, grabbed.dHash);
    const alternate = liveTabSettingsSignature(signatureParts, effects === 'keep' ? 'remove' : 'keep');
    const replaceIndex = cachedIdx >= 0 ? cachedIdx :
      findMatchingCachedFrameIndex(frames, grabbed.grid, alternate, 0.038, grabbed.dHash);
    if (cachedIdx >= 0 && !force) {
      showFrame(cachedIdx, grabbed, true);
      syncButtonLabels();
      return;
    }

    const runId = ++activeRunSeq;
    const controller = new AbortController();
    activeJob = { grid: grabbed.grid, controller };
    pageChange.reset();
    const isCurrent = (): boolean => runId === activeRunSeq && Boolean(activeStream);
    const progress = thinkingProgress(msg => { if (isCurrent()) setBusyPill(msg); });
    syncButtonLabels();

    try {
      if (!force) {
        const cached = await cache.get(grabbed.dHash, sig, grabbed.grid);
        if (!isCurrent()) return;
        // The source can advance while IndexedDB opens or waits for another transaction.
        const fresh = grabVideoSample();
        if (!fresh || isBlankSampleGrid(fresh.grid) ||
            computeFrameDiffScore(fresh.grid, grabbed.grid) > 0.025 ||
            fresh.rect.sx !== grabbed.rect.sx || fresh.rect.sy !== grabbed.rect.sy ||
            fresh.rect.sw !== grabbed.rect.sw || fresh.rect.sh !== grabbed.rect.sh) return;
        if (cached) {
          showFrame(addFrame(cached, ++frameSeq, replaceIndex), grabbed, true);
          return;
        }
      }

      const previous = frames[liveFrameIndex];
      livePreviewMode = !pinnedHistory && !chapterStripMode &&
        shouldShowLivePreview(grabbed.grid, previous?.sampleGrid, !immediate, cachedIdx >= 0);
      if (livePreviewMode) {
        drawLiveVideoPreview();
        renderSelectedFrame();
      }

      tracker.markTranslated(grabbed.grid);
      setStatus(effects === 'keep'
        ? t('dyn.liveTab.translating', 'Đang nhận diện thoại, xóa bóng & dàn chữ…')
        : t('liveTab.translatingSfx', 'Đang dịch lời thoại và SFX…'));
      const frameId = ++frameSeq;
      const { file, strip } = await captureFrame(grabbed.rect, frameId);
      if (!isCurrent()) return;

      if (sig !== currentSignature || typeset.completed >= TYPESET_SESSION_RESET_INTERVAL) {
        const memory = sig === currentSignature ? typeset.getChapterMemory?.() : undefined;
        typeset.reset();
        if (memory) typeset.seedChapterMemory?.(memory);
        currentSignature = sig;
      }

      const model = snapshot.translationModel;
      let editorPage: SavedPageData | undefined;
      await typeset.append(file, {
        language: snapshot.target,
        sourceLang: snapshot.sourceLang,
        instructions: snapshot.guide,
        ...(model === 'bergamot'
          ? {
              translationFeature: 'translate_bergamot',
              provider: async (image, report, detected) => {
                const regions = detected ?? await readJapaneseLayout(
                  image, report, snapshot.readingOrder !== 'ltr', effects === 'remove' ? Date.now() : undefined,
                  effects, 'ja', true, controller.signal,
                );
                controller.signal.throwIfAborted();
                const { translatePage } = await import('../translation/bergamot.js');
                return {
                  ...await translatePage(regions, {
                    language: snapshot.target,
                    instructions: snapshot.guide,
                    progress: report,
                    signal: controller.signal,
                  }),
                  ocr: true,
                };
              },
            }
          : { translationModel: model }),
        keepScreentone: snapshot.keepScreentone,
        cleanupStrategy: DEFAULT_CLEANUP_STRATEGY,
        sfxMode: effects,
        liveTab: true,
        onSave: async saved => { editorPage = saved; },
        signal: controller.signal,
        readingOrder: snapshot.readingOrder,
      }, null, progress);
      if (!isCurrent()) return;

      const latest = typeset.lastPage();
      const frame = {
        dHash: grabbed.dHash, sampleGrid: grabbed.grid, settingsSig: sig,
        original: file, rendered: latest?.output ?? file, entries: latest?.entries ?? [], strip, editorPage,
        width: grabbed.rect.outW, height: grabbed.rect.outH,
      };
      showFrame(addFrame(frame, frameId, replaceIndex), grabbed, false);
      void cache.put(frame);
      const translatedCount = frame.entries.filter(e => e.translation.trim()).length;
      setStatus(translatedCount > 0
        ? tf(
          effects === 'keep' ? 'dyn.liveTab.translatedCount' : 'liveTab.translatedSfxCount',
          effects === 'keep' ? 'Đã dịch {count} bóng thoại · {mode}' : 'Đã dịch {count} vùng chữ · {mode}',
          {
            count: translatedCount,
            mode: autoWatch
              ? t('dyn.liveTab.watching', 'Đang tự theo dõi khi bạn lật trang…')
              : t('dyn.liveTab.manualWait', 'Chế độ bấm tay — nhấn Dịch ngay khi lật trang.'),
          },
        )
        : t('dyn.liveTab.noText', 'Không tìm thấy thoại trong khung này — hãy lật trang hoặc bấm Chọn khung.'));
      trackFeatureUse('live_tab_frame');
    } catch (error) {
      if (!isCurrent() || error instanceof WorkerCancelledError) return;
      if (frames.length) {
        livePreviewMode = false;
        renderSelectedFrame();
      }
      setStatus(error instanceof Error ? error.message : String(error), true);
    } finally {
      if (isCurrent()) {
        activeJob = undefined;
        pageChange.reset();
        setBusyPill('');
        syncButtonLabels();
      }
    }
  }

  function dockStageBack(): void {
    removePipKeys?.();
    removePipKeys = undefined;
    setPointerPeek(false);
    if (stage) stage.classList?.remove?.('is-in-pip');
    if (dockSlot && stage && stage.parentElement !== dockSlot) {
      dockSlot.append?.(stage);
    }
    pipWindow = null;
    moreExpanded = true;
    syncButtonLabels();
  }

  async function togglePip(): Promise<void> {
    if (pipWindow) {
      try {
        pipWindow.close();
      } catch {
        dockStageBack();
      }
      return;
    }
    const pipApi = (
      window as unknown as {
        documentPictureInPicture?: {
          requestWindow: (opts: { width: number; height: number }) => Promise<Window>;
        };
      }
    ).documentPictureInPicture;
    if (!pipApi?.requestWindow || !stage) {
      deps.showToast(
        t(
          'dyn.liveTab.pipUnavailable',
          'Trình duyệt này chưa hỗ trợ cửa sổ nổi PiP — hãy xem trực tiếp ở khung bên dưới.',
        ),
        true,
      );
      return;
    }

    if (pipOpening) return;
    pipOpening = true;
    const stream = activeStream;
    setExpandedView(false);
    const availW = typeof screen !== 'undefined' && screen.availWidth ? screen.availWidth : 1600;
    const availH = typeof screen !== 'undefined' && screen.availHeight ? screen.availHeight : 960;
    const pipW = Math.max(640, Math.min(900, Math.round(availW * 0.52)));
    const pipH = Math.max(720, Math.min(960, Math.round(availH * 0.88)));

    try {
      const win = (await pipApi.requestWindow({ width: pipW, height: pipH })) as Window & {
        document: Document;
        close: () => void;
      };
      if (!stream || stream !== activeStream) {
        win.close();
        return;
      }
      pipWindow = win;
      syncDocumentPipStyles(document, win.document);
      stage.classList?.add?.('is-in-pip');
      win.document.body.append(stage);
      removePipKeys = bindLiveTabKeys(win.document, handleShortcut, releaseKeyPeek);
      moreExpanded = false;
      syncButtonLabels();
      win.addEventListener('pagehide', () => {
        if (pipWindow === win) dockStageBack();
      }, { once: true });
      trackFeatureUse('live_tab_pip');
    } catch {
      dockStageBack();
      deps.showToast(
        t(
          'dyn.liveTab.pipUnavailable',
          'Không mở được cửa sổ nổi PiP — bạn vẫn có thể đọc ở khung trên trang.',
        ),
        true,
      );
    } finally {
      pipOpening = false;
      syncButtonLabels();
    }
  }

  function stop(): void {
    shareRequestSeq++;
    cancelCurrentRun();
    removeMainKeys?.();
    removeMainKeys = undefined;
    clearInterval(pollTimer);
    clearInterval(previewTimer);
    pollTimer = undefined;
    previewTimer = undefined;

    setBusyPill('');

    if (activeStream) {
      for (const track of activeStream.getTracks()) {
        try {
          track.stop();
        } catch {}
      }
      activeStream = null;
    }
    if (videoEl) {
      videoEl.srcObject = null;
      videoEl = null;
    }
    if (pipWindow) {
      try {
        pipWindow.close();
      } catch {
        dockStageBack();
      }
      if (pipWindow) dockStageBack();
    }

    setExpandedView(false);
    finishCropSelection();
    videoSize = '';
    customCropRegion = null;
    autoCropRegion = null;
    livePreviewMode = false;
    clearHistoryFrames();
    currentSignature = '';
    if (livePanel) livePanel.hidden = true;
    setStatus(t('dyn.liveTab.stopped', 'Đã dừng chia sẻ Tab.'));
    syncButtonLabels();
  }

  async function start(seriesTitle?: string): Promise<void> {
    if (!supportsDisplayCapture()) {
      deps.showToast(
        t(
          'dyn.liveTab.unsupported',
          'Trình duyệt này chưa hỗ trợ chia sẻ Tab trực tiếp. Hãy dùng Chrome/Edge/Firefox trên máy tính.',
        ),
        true,
      );
      return;
    }
    if (seriesTitle?.trim()) {
      currentSeriesHint = seriesTitle.trim();
      deps.syncSeriesGlossary(currentSeriesHint);
    }

    stop();
    const requestId = shareRequestSeq;
    if (livePanel) {
      livePanel.hidden = false;
      livePanel.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    }
    moreExpanded = true;
    setStatus(t('dyn.liveTab.connecting', 'Hãy chọn tab/cửa sổ truyện muốn dịch…'));
    syncButtonLabels();

    const ready = readerCoreReady();
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: 'browser', frameRate: { ideal: 6, max: 12 } } as MediaTrackConstraints,
        audio: false,
      });
    } catch {
      if (requestId === shareRequestSeq && livePanel) livePanel.hidden = true;
      return;
    }
    if (requestId !== shareRequestSeq) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    const loaded = await ready;
    if (requestId !== shareRequestSeq || !loaded) {
      stream.getTracks().forEach(track => track.stop());
      if (requestId !== shareRequestSeq) return;
      if (livePanel) livePanel.hidden = true;
      deps.showToast(t('dyn.liveTab.coreFailed', 'Chưa tải được bộ xử lý ảnh. Kiểm tra mạng rồi thử lại.'), true);
      return;
    }

    activeStream = stream;
    removeMainKeys = bindLiveTabKeys(document, handleShortcut, releaseKeyPeek);
    for (const track of stream.getTracks()) {
      track.addEventListener('ended', () => {
        if (activeStream === stream) stop();
      }, { once: true });
    }

    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    videoEl = video;

    tracker.reset();
    autoCropRegion = null;
    syncButtonLabels();
    setStatus(t('dyn.liveTab.watching', 'Đang kết nối · Chuẩn bị quét khung đầu tiên…'));
    trackFeatureUse('live_tab_start');

    const poll = (): void => {
      if (activeStream !== stream || cropSelecting || deps.isBusyExternal()) return;
      const grabbed = grabVideoSample();
      if (!grabbed || !autoWatch || clearingCache) return;
      if (activeJob) {
        if (pageChange.observe(grabbed.grid, activeJob.grid)) {
          cancelCurrentRun();
          livePreviewMode = false;
          renderSelectedFrame();
          void captureAndTranslate({ sample: grabbed });
        }
        return;
      }
      if (!isBlankSampleGrid(grabbed.grid) && tracker.observe(grabbed.grid).shouldTranslate) {
        void captureAndTranslate({ sample: grabbed });
      }
    };
    video.addEventListener('loadeddata', poll, { once: true });
    void video.play().catch(() => {});
    previewTimer = setInterval(drawLiveVideoPreview, 90);
    pollTimer = setInterval(poll, POLL_INTERVAL_MS);
  }

  let cropDragStart: { x: number; y: number; pointerId: number } | null = null;

  function finishCropSelection(): void {
    cropSelecting = false;
    if (cropDragStart && cropOverlayEl?.hasPointerCapture(cropDragStart.pointerId)) {
      cropOverlayEl.releasePointerCapture(cropDragStart.pointerId);
    }
    cropDragStart = null;
    if (cropBoxEl) cropBoxEl.hidden = true;
  }

  function useCrop(region: LiveTabCropRegion | null): void {
    finishCropSelection();
    customCropRegion = savedCropRegion = region;
    try { saveLiveCrop(window.localStorage, region); } catch {}
    autoCropRegion = null;
    livePreviewMode = false;
    tracker.reset();
    syncButtonLabels();
    renderSelectedFrame();
    void captureAndTranslate({ immediate: true });
  }

  function moveHistory(step: number): void {
    if (!frames.length) return;
    const index = Math.max(0, Math.min(frames.length - 1, selectedFrameIndex + step));
    pinnedHistory = index !== liveFrameIndex;
    if (selectedFrameIndex !== index) canvasWrap?.scrollTo(0, 0);
    selectedFrameIndex = index;
    chapterStripMode = false;
    syncButtonLabels();
    renderSelectedFrame();
  }

  function setZoom(next: LiveTabZoom): void {
    zoom = next;
    syncButtonLabels();
    if (canvasWrap && next === 'fit') canvasWrap.scrollTo(0, 0);
  }

  function releaseKeyPeek(): void {
    if (!keyPeek) return;
    keyPeek = false;
    syncButtonLabels();
    renderSelectedFrame();
  }

  function setPointerPeek(peek: boolean): void {
    if (pointerPeek === peek) return;
    pointerPeek = peek;
    syncButtonLabels();
    renderSelectedFrame();
  }

  function translateNow(): void {
    finishCropSelection();
    chapterStripMode = false;
    renderSelectedFrame();
    void captureAndTranslate({ immediate: true, force: true });
  }

  function handleShortcut(action: LiveTabShortcut): boolean {
    if (!activeStream || deps.isBusyExternal()) return false;
    if (action === 'escape') {
      if (cropSelecting) {
        finishCropSelection();
        syncButtonLabels();
        renderSelectedFrame();
        return true;
      }
      if (expandedView) {
        setExpandedView(false);
        return true;
      }
      return false;
    }
    if (action === 'translate') translateNow();
    else if (action === 'prev' || action === 'next') {
      if (cropSelecting || !frames.length) return false;
      moveHistory(action === 'prev' ? -1 : 1);
    } else if (action === 'peek') {
      if (cropSelecting || selectedFrameIndex < 0) return false;
      if (!keyPeek) {
        keyPeek = true;
        syncButtonLabels();
        renderSelectedFrame();
      }
    } else if (action === 'expand') {
      if (pipWindow) return false;
      setExpandedView(!expandedView);
    } else {
      if (zoomBtn?.disabled) return false;
      setZoom(action === 'zoomReset' ? 'fit' : stepLiveTabZoom(zoom, action === 'zoomIn' ? 1 : -1));
    }
    return true;
  }

  async function exportChapter(format: 'cbz' | 'pdf'): Promise<void> {
    if (!frames.length || exporting) return;
    exporting = true;
    syncButtonLabels();
    const snapshot = frames.map(({ rendered, overlapRows }) => ({ rendered, overlapRows }));
    const title = (currentSeriesHint || 'Lilyzono').replace(/[<>:"/\\|?*]/g, '_');
    const stream = activeStream;
    try {
      const pages = [];
      const pdfPages: PdfJpegPage[] = [];
      for (const [index, frame] of snapshot.entries()) {
        if (stream === activeStream) {
          setStatus(tf('liveTab.exportProgress', 'Đang xuất khung {page}/{total}…', {
            page: index + 1, total: snapshot.length,
          }));
        }
        let image = frame.rendered;
        if (frame.overlapRows) {
          const canvas = await trimLiveFrame(image, frame.overlapRows);
          try {
            image = await encodeLiveTabImage(canvas);
          } finally {
            canvas.width = canvas.height = 0;
          }
        }
        if (format === 'pdf') pdfPages.push(await blobToJpegPage(image));
        else pages.push({ filename: `${String(index + 1).padStart(3, '0')}.${imageExtension(image)}`, image });
      }
      const blob = format === 'cbz' ? await createRawChapterArchive(pages) : buildPdfFromJpegs(pdfPages);
      download(blob, `${title}.${format}`);
      if (stream === activeStream) setStatus(t('liveTab.exportDone', 'Đã tải cả chap.'));
    } catch (error) {
      deps.showToast(error instanceof Error ? error.message : String(error), true);
    } finally {
      exporting = false;
      syncButtonLabels();
    }
  }
  cropOverlayEl?.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !cropOverlayEl || cropDragStart) return;
    const bounds = cropOverlayEl.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    cropDragStart = {
      x: Math.max(0, Math.min(bounds.width, event.clientX - bounds.left)),
      y: Math.max(0, Math.min(bounds.height, event.clientY - bounds.top)),
      pointerId: event.pointerId,
    };
    cropOverlayEl.setPointerCapture(event.pointerId);
    if (cropBoxEl) {
      cropBoxEl.width = Math.ceil(bounds.width);
      cropBoxEl.height = Math.ceil(bounds.height);
      cropBoxEl.hidden = false;
    }
  });
  cropOverlayEl?.addEventListener('pointermove', event => {
    if (cropDragStart?.pointerId !== event.pointerId || !cropOverlayEl || !cropBoxEl) return;
    const bounds = cropOverlayEl.getBoundingClientRect();
    const curX = Math.max(0, Math.min(bounds.width, event.clientX - bounds.left));
    const curY = Math.max(0, Math.min(bounds.height, event.clientY - bounds.top));
    const ctx = cropBoxEl.getContext('2d');
    if (!ctx) return;
    const x = Math.min(cropDragStart.x, curX);
    const y = Math.min(cropDragStart.y, curY);
    const w = Math.abs(curX - cropDragStart.x);
    const h = Math.abs(curY - cropDragStart.y);
    ctx.clearRect(0, 0, cropBoxEl.width, cropBoxEl.height);
    ctx.fillStyle = 'rgba(59, 130, 246, 0.16)';
    ctx.strokeStyle = '#3b82f6';
    ctx.lineWidth = 2;
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
  });
  cropOverlayEl?.addEventListener('pointerup', event => {
    if (cropDragStart?.pointerId !== event.pointerId || !cropOverlayEl) return;
    const bounds = cropOverlayEl.getBoundingClientRect();
    const curX = Math.max(0, Math.min(bounds.width, event.clientX - bounds.left));
    const curY = Math.max(0, Math.min(bounds.height, event.clientY - bounds.top));
    const left = Math.min(cropDragStart.x, curX);
    const top = Math.min(cropDragStart.y, curY);
    const width = Math.abs(curX - cropDragStart.x);
    const height = Math.abs(curY - cropDragStart.y);
    const pointerId = cropDragStart.pointerId;
    cropDragStart = null;
    if (cropOverlayEl.hasPointerCapture(pointerId)) cropOverlayEl.releasePointerCapture(pointerId);
    if (cropBoxEl) cropBoxEl.hidden = true;

    const normW = width / Math.max(1, bounds.width);
    const normH = height / Math.max(1, bounds.height);
    if (normW < 0.12 || normH < 0.12) {
      setStatus(t('liveTab.cropSmall', 'Vùng chọn quá nhỏ. Hãy kéo rộng hơn để bao trọn khung truyện.'), true);
      return;
    }
    useCrop({
      x: Math.round((left / Math.max(1, bounds.width)) * 1000) / 1000,
      y: Math.round((top / Math.max(1, bounds.height)) * 1000) / 1000,
      w: Math.round(normW * 1000) / 1000,
      h: Math.round(normH * 1000) / 1000,
    });
    trackFeatureUse('live_tab_custom_crop');
  });
  cropOverlayEl?.addEventListener('lostpointercapture', () => {
    cropDragStart = null;
    if (cropBoxEl) cropBoxEl.hidden = true;
  });

  nowBtn?.addEventListener('click', translateNow);
  zoomBtn?.addEventListener('click', () => setZoom(stepLiveTabZoom(zoom, 1, true)));
  cbzBtn?.addEventListener('click', () => { void exportChapter('cbz'); });
  pdfBtn?.addEventListener('click', () => { void exportChapter('pdf'); });
  autoBtn?.addEventListener('click', () => {
    autoWatch = !autoWatch;
    pageChange.reset();
    syncButtonLabels();
    if (activeStream && !activeJob) {
      setStatus(
        autoWatch
          ? t('dyn.liveTab.watching', 'Đang tự theo dõi khi bạn lật trang…')
          : t('dyn.liveTab.manualWait', 'Chế độ bấm tay — nhấn Dịch ngay khi lật trang.'),
      );
    }
  });
  expandBtn?.addEventListener('click', () => {
    setExpandedView(!expandedView);
  });
  moreBtn?.addEventListener('click', () => {
    moreExpanded = !moreExpanded;
    syncButtonLabels();
  });
  viewBtn?.addEventListener('click', () => {
    scriptViewMode = !scriptViewMode;
    chapterStripMode = false;
    syncButtonLabels();
    renderSelectedFrame();
  });
  chapterBtn?.addEventListener('click', () => {
    chapterStripMode = !chapterStripMode;
    if (chapterStripMode) {
      finishCropSelection();
      scriptViewMode = false;
    }
    syncButtonLabels();
    renderSelectedFrame();
  });
  clearCacheBtn?.addEventListener('click', async () => {
    clearingCache = true;
    cancelCurrentRun();
    clearHistoryFrames();
    livePreviewMode = Boolean(activeStream);
    const sample = grabVideoSample();
    if (sample && !isBlankSampleGrid(sample.grid)) tracker.markTranslated(sample.grid);
    renderSelectedFrame();
    syncButtonLabels();
    const cleared = await cache.clear();
    clearingCache = false;
    if (activeStream) setStatus(cleared
      ? t('dyn.liveTab.cacheCleared', 'Đã xóa bộ nhớ đệm Dịch Tab.')
      : t('liveTab.cacheError', 'Trình duyệt chưa xóa được cache. Hãy thử lại.'), !cleared);
    syncButtonLabels();
  });

  origBtn?.addEventListener('pointerdown', event => {
    if (event.button !== 0 || selectedFrameIndex < 0) return;
    origBtn.setPointerCapture(event.pointerId);
    setPointerPeek(true);
  });
  origBtn?.addEventListener('lostpointercapture', () => setPointerPeek(false));
  cropBtn?.addEventListener('click', () => {
    trimMargins = !trimMargins;
    autoCropRegion = null;
    if (trimMargins) refreshAutoCropRegion();
    tracker.reset();
    syncButtonLabels();
    void captureAndTranslate({ immediate: true });
  });
  regionBtn?.addEventListener('click', () => {
    if (!activeStream) return;
    if (cropSelecting) finishCropSelection();
    else {
      cancelCurrentRun();
      cropSelecting = true;
      chapterStripMode = false;
      scriptViewMode = false;
      drawLiveVideoPreview();
    }
    syncButtonLabels();
    renderSelectedFrame();
  });
  regionReuseBtn?.addEventListener('click', () => { if (savedCropRegion) useCrop(savedCropRegion); });
  regionClearBtn?.addEventListener('click', () => useCrop(null));
  pipBtn?.addEventListener('click', () => { void togglePip(); });
  pipPromptBtn?.addEventListener('click', () => { void togglePip(); });
  async function editFrameInStudio(frame: LiveHistoryFrame): Promise<void> {
    if (openingStudio) return;
    if (deps.isBusyExternal()) {
      deps.showToast(t('dyn.liveTab.busyExternal', 'Hãy đợi phiên dịch đang chạy hoàn tất.'), true);
      return;
    }
    openingStudio = true;
    cancelCurrentRun();
    setExpandedView(false);
    if (pipWindow) {
      try {
        pipWindow.close();
      } catch {
        dockStageBack();
      }
    }
    try {
      await deps.openFrameInStudio(liveTabFrameForStudio(frame), async (saved, rendered, output) => {
        const { label: _, overlapRows, originalUrl, renderedUrl, ...cached } = frame;
        const editorPage = structuredClone(saved);
        const edited = {
          ...cached,
          rendered,
          entries: editorPage.entries,
          editorPage,
          editorOutput: output === rendered ? undefined : output,
        };
        const index = frames.indexOf(frame);
        if (index >= 0) {
          Object.assign(frame, edited, { renderedUrl: URL.createObjectURL(rendered) });
          URL.revokeObjectURL(renderedUrl);
          selectedFrameIndex = index;
          pinnedHistory = index !== liveFrameIndex;
          livePreviewMode = false;
          stripFrames = [];
          renderSelectedFrame();
          syncButtonLabels();
          setStatus(t('liveTab.appliedStudio', 'Đã cập nhật khung từ Studio.'));
        }
        await cache.put(edited);
      });
      trackFeatureUse('live_tab_studio');
    } catch (error) {
      deps.showToast(error instanceof Error ? error.message : String(error), true);
    } finally {
      openingStudio = false;
    }
  }

  studioBtn?.addEventListener('click', () => {
    const active = frames[selectedFrameIndex];
    if (active) void editFrameInStudio(active);
  });
  stopBtn?.addEventListener('click', () => stop());
  sourceSelect?.addEventListener('change', () => {
    deps.setSourceLang(sourceSelect.value as SourceLanguage);
    void captureAndTranslate({ immediate: true });
  });
  sfxSelect?.addEventListener('change', () => {
    const next = sfxSelect.value === 'remove' ? 'remove' : 'keep';
    if (next === sfxMode) return;
    sfxMode = next;
    tracker.reset();
    void captureAndTranslate({ immediate: true });
  });

  onUiLanguageChange(() => {
    syncButtonLabels();
    renderSelectedFrame();
  });

  syncButtonLabels();

  return {
    start,
    stop,
    isActive: () => Boolean(activeStream),
    setSeriesHint(seriesTitle: string) {
      currentSeriesHint = seriesTitle.trim();
      syncButtonLabels();
    },
    syncControls: syncButtonLabels,
  };
}
