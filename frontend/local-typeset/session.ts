import { trackFeatureUse, trackUsage } from '../analytics.js';
import { thinkingProgress } from '../thinking-progress.js';
import { onUiLanguageChange, t, tf } from '../i18n.js';
import { encodeLiveTabImage, filterLiveTabRegions } from '../raw/live-tab-helpers.js';
import { createRawChapterArchive } from '../raw/archive.js';
import {
  cleanJapanesePage,
  detectKoharuMask,
  detectLayout,
  inpaintKoharuMask,
  readJapaneseLayout,
  runSceneStage,
  recognizeImageScene,
  saveImageSceneMask,
} from '../translation/japanese-page.js';
import { type ChapterPronounMemory, createChapterMemory, previousChapterPages } from '../translation/pronoun-memory.js';
import { blobToJpegPage, buildPdfFromJpegs } from './pdf-export.js';
import {
  type CleanupMode,
  type CleanupRegionInput,
  type CleanupResult,
  type DetectedLayoutEntry,
  type DialogueEntry,
  type EntryStyle,
  type NormalizedBox,
  type PageState,
  type ProgressCallback,
  type SavedPageData,
  type SourceLanguage,
  type TranslationOutput,
  type TypesetSettings,
} from '../types/domain.js';
import { pixelBox } from './geometry.js';
import { maskBounds } from './cleanup-mask.js';
import { createDialogueInspector, type DialogueInspectorHandle } from './dialogue-inspector.js';
import { applyGaiBang } from './gai-bang.js';
import { addPagePaint, computeRegionContrast, renderPage } from './lettering.js';
import { readPageMask, restorePageMask, setupMaskEditor } from './mask-editor.js';
import { readPagePaint, restorePagePaint, setupPagePaint } from './page-paint.js';
import { writeProject } from './project.js';
import { writePsd } from './psd.js';
import { editorIssuePositions, hasVisibleTranslation, type PageQualitySnapshot } from './quality-check.js';
import { captureSeriesStyle, type SeriesStylePreset } from './quality-presets.js';
import { setupRoomEditor } from './room-editor.js';
import { hasBlockGeometry, blockGeometry, commitScene, composeScene, emptyScene, identifyBlocks, replaceScene, sceneBlock, sceneRenderKey, travelScene, writableEntries } from './image-scene.js';
import { cleanupLayoutDetector, defaultCleanupStrategy, LIGHT_CLEANUP } from './cleanup-version.js';
import { editorCore } from './wasm.js';

async function prepareImageScene(page: PageState, input: DialogueEntry[], progress: ProgressCallback, detect = true): Promise<DialogueEntry[]> {
  const entries = identifyBlocks(input.map(entry => entry.id ? entry : {
    ...entry, id: page.scene?.blocks.find(block => hasBlockGeometry(block, entry))?.id,
  }));
  let scene = page.scene;
  if (!scene) {
    const bitmap = await createImageBitmap(page.image);
    scene = emptyScene(bitmap.width, bitmap.height, page.baseClean ?? page.clean);
    bitmap.close();
  }
  const native = writableEntries(scene, entries).filter(entry => entry.layoutMask?.blob instanceof Blob &&
    entry.layoutSource && ['left', 'top', 'right', 'bottom'].every(key =>
      entry.source[key as keyof NormalizedBox] === entry.layoutSource![key as keyof NormalizedBox]));
  if (native.length) scene = commitScene(scene, native.map(entry => ({ id: entry.id!, geometry: blockGeometry(entry),
    mask: entry.layoutMask, status: 'detected' as const })), 'Mask Koharu Layout HighRes');
  const missing = writableEntries(scene, entries).filter(entry => {
    const block = sceneBlock(scene, entry);
    return (!entry.manual || entry.polygon) && (!block || (page.cleanKey === undefined && !hasBlockGeometry(block, entry)));
  });
  if (detect && missing.length) {
    const blocks = await runSceneStage('detect', { image: page.image, entries, scene, ids: missing.map(entry => entry.id!), cpuOnly: page.cleanupStrategy === 'medium' }, progress);
    scene = commitScene(scene, blocks, 'Tách mask');
  }
  page.scene = scene;
  return entries.map(({ layoutMask: _mask, layoutSource: _source, ...entry }) => entry);
}

export type PageTool = 'room' | 'brush' | 'erase' | 'clone' | 'mask-add' | 'mask-erase' | 'mask-rect' | undefined;
export type PageViewMode = 'rendered' | 'clean' | 'original' | 'split' | 'mask';

export interface PageEditorHandle {
  readonly index: number;
  readonly file: File;
  readonly image: HTMLImageElement;
  readonly inspector: HTMLDivElement;
  readonly styleBar: HTMLDivElement;
  readonly actions: HTMLDivElement;
  readonly tool: PageTool;
  readonly entryCount: number;
  readonly dialogueEntries: ReadonlyArray<Readonly<DialogueEntry>>;
  readonly selectedDialogue: number;
  readonly hasPaintLayer: boolean;
  selectDialogue(index: number): void;
  selectUnplacedLine(index: number): void;
  getQualitySnapshot(): PageQualitySnapshot;
  captureSeriesStyle(): SeriesStylePreset;
  applySeriesStyle(preset: SeriesStylePreset): void;
  readonly viewMode: PageViewMode;
  readonly hasCleanLayer: boolean;
  readonly boxesVisible: boolean;
  readonly hasMask: boolean;
  readonly canUndoMask: boolean;
  readonly canRedoMask: boolean;
  readonly canUndoPaint: boolean;
  readonly canRedoPaint: boolean;
  readonly canUndoClean: boolean;
  refresh(): Promise<void>;
  selectTool(next: PageTool, settings?: { size(): number; color(): number; setColor?: (hex: string) => void }): Promise<void>;
  setViewMode(next: PageViewMode): Promise<void>;
  setBoxesVisible(visible: boolean): void;
  action(name: 'undo' | 'redo' | 'remove'): boolean;
  toggleCompare(): boolean;
  autoDetectMask(): Promise<void>;
  fillMaskFromBoxes(): boolean;
  setMaskOpacity(opacity: number): void;
  dilateMask(radius?: number): Promise<boolean>;
  erodeMask(radius?: number): Promise<boolean>;
  undoMask(): boolean;
  redoMask(): boolean;
  undoPaint(): boolean;
  redoPaint(): boolean;
  undoCleanLayer(): Promise<boolean>;
  clearMask(): void;
  applyMaskInpaint(): Promise<void>;
}

const pageEditors = new WeakMap<HTMLElement, PageEditorHandle>();
const pageInspectors = new WeakMap<PageState, DialogueInspectorHandle>();
const cleanedPages = new WeakMap<
  Blob,
  { entries: DialogueEntry[]; clean: Blob | null; cleanupSkipped: number[]; scene?: PageState['scene'] }
>();
export const getPageEditor = (entry?: HTMLElement | null): PageEditorHandle | undefined =>
  entry ? pageEditors.get(entry) : undefined;

export function status(element: HTMLElement, message: string, error = false): void {
  element.textContent = message;
  element.dataset.error = String(error);
  element.hidden = !message;
}

/** Release backing memory for temporary offscreen canvases immediately after PNG encoding. */
function releaseCanvas(target: HTMLCanvasElement): void {
  target.width = 0;
  target.height = 0;
}

function png(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob(blob => {
      if (blob) resolve(blob);
      else reject(new Error('Không tạo được ảnh PNG.'));
    }, 'image/png'),
  );
}

export function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.download = filename;
  anchor.href = url;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function trackLettering(page: PageState, feature: string, reportFeature: (name: string) => void): void {
  if (!page.entries.some(entry => entry.translation.trim() && entry.translation.trim() !== entry.ja.trim())) {
    return;
  }
  reportFeature(feature);
  reportFeature('typeset');
  reportFeature(page.language === 'en' ? 'typeset_english' : 'typeset_vietnamese');
}

function surfaceOf(results?: HTMLElement | null): 'reader' | 'studio' {
  return (results as { closest?: (s: string) => Element | null } | null | undefined)?.closest?.('#chapter-reader')
    ? 'reader'
    : 'studio';
}

function trackCleanup(
  page: PageState,
  feature: 'cleanup_page' | 'cleanup_auto',
  reportFeature: (name: string) => void,
): void {
  reportFeature(feature);
  reportFeature(page.sfxMode === 'keep' ? 'cleanup_keep_sfx' : 'cleanup_remove_sfx');
}

function isNonJapanesePage(
  sourceLang: SourceLanguage | undefined,
  entries: ReadonlyArray<{ ja: string }>,
): boolean {
  if (sourceLang === 'ko' || sourceLang === 'zh') return true;
  if (sourceLang === 'auto') {
    return !entries.some(entry => /[\u3041-\u3096\u30a1-\u30fa]/u.test(entry.ja));
  }
  return false;
}

function redrawPlan(
  entries: ReadonlyArray<DialogueEntry>,
  mode?: CleanupMode,
  cleanEffects = false,
  keepEffects = false,
): { key: string; regions: CleanupRegionInput[]; indices: number[] } {
  const regions: CleanupRegionInput[] = [];
  const indices: number[] = [];
  for (const [
    index,
    { manual, ja, translation, source, polygon, kind, outlinedEffect, corroboratedSmall, balloon },
  ] of entries.entries()) {
    if (keepEffects && kind === 'free_text' && !manual && !polygon) continue;
    if (polygon) {
      const bounds = maskBounds(polygon);
      if (bounds) regions.push({ source: bounds, polygon });
      else continue;
    } else if (
      !manual &&
      mode !== 'typeset' &&
      (mode === 'all' || (cleanEffects && kind === 'free_text') || (translation.trim() && ja.trim() !== translation.trim()))
    ) {
      regions.push({
        source,
        kind,
        ...(outlinedEffect ? { outlinedEffect } : {}),
        ...(corroboratedSmall ? { corroboratedSmall } : {}),
        ...(balloon ? { balloon } : {}),
        ...(cleanEffects && kind === 'dialogue' && balloon && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(ja)
          ? { recognizedDialogue: true } : {}),
      });
    } else {
      continue;
    }
    indices.push(index);
  }
  const version = mode === 'typeset' ? 2 : keepEffects ? 11 : cleanEffects ? 10 : 8;
  // OCR provenance changes verification, not the selected geometry. Keep it
  // out of the cache key so editing fonts still reuses a completed cleanup.
  const cachedRegions = regions.map(({ recognizedDialogue: _, ...region }) => region);
  return { key: JSON.stringify({ version, mode, regions: cachedRegions, indices }), regions, indices };
}

function mergeCleanupEntries(
  entries: ReadonlyArray<DialogueEntry>,
  added: ReadonlyArray<DialogueEntry>,
  rtl: boolean,
): DialogueEntry[] {
  const ordered = [...entries];
  for (const entry of added) {
    const box = entry.source;
    const next = ordered.findIndex(({ source }) => {
      const overlap = Math.min(box.bottom, source.bottom) - Math.max(box.top, source.top);
      if (overlap > Math.min(box.bottom - box.top, source.bottom - source.top) * 0.5) {
        return rtl ? box.right > source.right : box.left < source.left;
      }
      return box.top < source.top;
    });
    ordered.splice(next < 0 ? ordered.length : next, 0, entry);
  }
  return ordered;
}

async function updatePage(
  page: PageState,
  entries: DialogueEntry[],
  font: string,
  progress: ProgressCallback,
  reviewStartedAt?: number,
  liveTab = false,
): Promise<void> {
  await editorCore();
  if (page.scene || page.cleanupStrategy === 'koharu' || page.cleanupStrategy === 'medium') {
    const keepEffects = page.sfxMode === 'keep' && page.cleanupMode !== 'typeset';
    if (keepEffects) entries = entries.filter(entry => entry.kind !== 'free_text' || entry.manual || entry.polygon);
    const automatic = page.cleanKey === undefined && page.cleanupMode !== 'typeset';
    const highres = entries.some(entry => entry.layoutModel === 'koharu-highres');
    entries = await prepareImageScene(page, entries, progress, !automatic || highres);
    let scene = page.scene!;
    // Native HighRes masks are already fitted. Older projects still use the
    // safe pipeline; typography edits only compose the resulting saved patches.
    if (automatic && !scene.base && highres) {
      const plan = redrawPlan(entries, page.cleanupMode, !keepEffects && page.ocr === true && !page.cleanupMode, keepEffects);
      const ids = plan.indices.flatMap(index => {
        const entry = entries[index], block = sceneBlock(scene, entry);
        return block?.mask && !block.locked && hasBlockGeometry(block, entry) ? [entry.id!] : [];
      });
      if (ids.length) {
        const blocks = await runSceneStage('inpaint', { image: page.image, entries, scene, ids, keepScreentone: page.keepScreentone, cpuOnly: page.cleanupStrategy === 'medium' }, progress);
        scene = commitScene(scene, blocks, 'Làm sạch mask HighRes');
      }
    } else if (automatic && !scene.base && (entries.length || page.cleanupStrategy === LIGHT_CLEANUP.strategy)) {
      const cleanEffects = !keepEffects && page.ocr === true && !page.cleanupMode;
      const plan = redrawPlan(entries, page.cleanupMode, cleanEffects, keepEffects);
      const indices = plan.indices.filter(index => !sceneBlock(scene, entries[index])?.locked);
      const selected = new Set(indices);
      const protectedBoxes = entries.flatMap((entry, index) => selected.has(index) ? [] : [
        pixelBox(entry.source, scene.width, scene.height),
        ...(sceneBlock(scene, entry)?.mask ? [sceneBlock(scene, entry)!.mask!.box] : []),
      ]);
      const reviewAt = !keepEffects && !isNonJapanesePage(page.sourceLang, entries) && (cleanEffects || page.cleanupMode === 'all') ? Date.now() : undefined;
      const regions = indices.map(index => plan.regions[plan.indices.indexOf(index)]);
      if (regions.length || reviewAt !== undefined) {
        const result = await cleanJapanesePage(page.image, regions, progress, page.keepScreentone, reviewAt, 'safe', false, liveTab, true, protectedBoxes);
        const added = identifyBlocks(result.added);
        const targets = [...indices.map(index => entries[index]), ...added];
        const captured = new Map(result.blocks?.map(block => [block.index, block]));
        const rejected = new Set(result.rejected.map(index => targets[index]?.id));
        const blocks = targets.map((entry, index) => {
          const raster = captured.get(index);
          return { id: entry.id!, geometry: blockGeometry(entry), mask: raster?.mask, cleanup: raster?.cleanup,
            status: raster && !result.skipped.includes(index) ? 'cleaned' as const : 'needs-mask' as const };
        });
        scene = commitScene(scene, blocks, 'Làm sạch nâng cao');
        entries = mergeCleanupEntries(entries.filter(entry => !rejected.has(entry.id)), added, page.readingOrder !== 'ltr');
      }
    }
    const cleanKey = sceneRenderKey(scene, entries);
    const clean = page.cleanKey === cleanKey && page.clean ? page.clean : await composeScene(scene, entries);
    const cleanupSkipped = entries.flatMap((entry, index) => {
      const block = sceneBlock(scene, entry);
      return !scene.base && (!block?.cleanup || block.status === 'needs-mask' || !hasBlockGeometry(block, entry)) && !entry.manual ? [index + 1] : [];
    });
    const { preview, overflow, expandedRooms } = await renderPage({ image: page.image, clean, entries, language: page.language,
      uniform: page.keepScreentone, cleanupSkipped, cleanupMode: page.cleanupMode, cleanupStrategy: page.cleanupStrategy, scene }, font);
    let output: Blob;
    try { output = liveTab ? await encodeLiveTabImage(preview) : await png(preview); } finally { releaseCanvas(preview); }
    Object.assign(page, { entries, scene, font, clean, cleanKey, cleanupSkipped, output, overflow, expandedRooms });
    if (page.cleanupMode === 'all') cleanedPages.set(page.image, { entries, clean, cleanupSkipped, scene });
    return;
  }
  // Automatic translation must also clean verified effects whose stylized
  // glyphs OCR cannot transcribe. Script/manual lettering retains its scope.
  const keepEffects = page.sfxMode === 'keep' && page.cleanupMode !== 'typeset';
  if (keepEffects) {
    entries = entries.filter(entry => entry.kind !== 'free_text' || entry.manual || entry.polygon);
    reviewStartedAt = undefined;
  }
  const cleanEffects = !keepEffects && page.ocr === true && !page.cleanupMode;
  const { key, regions, indices } = redrawPlan(entries, page.cleanupMode, cleanEffects, keepEffects);
  const effectiveKey = liveTab ? key + ':live' : key;
  let cleanupKey = effectiveKey;
  const legacyKeys = [
    indices.join(','),
    JSON.stringify(regions.map(region => (region.polygon ? region : region.source))),
  ];
  let clean = page.clean;
  let cleanupSkipped = page.cleanupSkipped ?? [];
  if (
    page.cleanKey !== effectiveKey &&
    !(entries === page.entries && !page.cleanupMode && !cleanEffects && !keepEffects && legacyKeys.includes(page.cleanKey ?? ''))
  ) {
    // Use the same independent scene/SFX recovery as automatic cleanup for Japanese pages.
    // For Korean/Chinese pages, clean planned dialogue + SFX regions without Japanese-only OCR rejection.
    const nonJa = isNonJapanesePage(page.sourceLang, entries);
    if (nonJa) {
      reviewStartedAt = undefined;
    } else if (cleanEffects) {
      reviewStartedAt ??= Date.now();
    }
    const result: CleanupResult | null =
      regions.length || reviewStartedAt !== undefined
        ? await cleanJapanesePage(page.image, regions, progress, page.keepScreentone, reviewStartedAt, undefined, false, liveTab)
        : null;
    clean = result?.overlay ?? null;
    if (result?.added?.length || result?.rejected?.length) {
      const workerEntries = [...indices.map(index => entries[index]), ...result.added];
      const skipped = new Set(result.skipped.map(index => workerEntries[index]));
      const keptOriginals = new Set((result.rejected ?? []).map(index => workerEntries[index]));
      entries = entries.filter(entry => !keptOriginals.has(entry));
      entries = mergeCleanupEntries(entries, result.added, page.readingOrder !== 'ltr');
      cleanupSkipped = entries.flatMap((entry, index) => (skipped.has(entry) ? [index + 1] : []));
      cleanupKey = redrawPlan(entries, page.cleanupMode, cleanEffects, keepEffects).key + (liveTab ? ':live' : '');
    } else {
      cleanupSkipped = result?.skipped.map(index => indices[index] + 1) ?? [];
    }
    if (page.baseClean) {
      if (clean) {
        const painted = await addPagePaint(page.baseClean, clean);
        try {
          clean = await png(painted);
        } finally {
          releaseCanvas(painted);
        }
      } else clean = page.baseClean;
      cleanupSkipped = [...new Set([...(page.baseSkipped ?? []), ...cleanupSkipped])];
    }
  }
  const { preview, overflow, expandedRooms } = await renderPage(
    {
      image: page.image,
      clean,
      entries,
      language: page.language,
      uniform: page.keepScreentone,
      cleanupSkipped,
      cleanupMode: page.cleanupMode,
    },
    font,
  );
  let output: Blob;
  try {
    output = liveTab ? await encodeLiveTabImage(preview) : await png(preview);
  } finally {
    releaseCanvas(preview);
  }
  Object.assign(page, {
    entries,
    font,
    clean,
    cleanKey: cleanupKey,
    cleanupSkipped,
    output,
    overflow,
    expandedRooms,
  });
  if (page.cleanupMode === 'all') cleanedPages.set(page.image, { entries, clean, cleanupSkipped });
}

function button(text: string, analyticsName: string): HTMLButtonElement {
  const control = document.createElement('button');
  control.dataset.gaButton = analyticsName;
  control.type = 'button';
  control.className = 'btn btn-secondary';
  control.textContent = text;
  return control;
}

async function psdFor(page: PageState): Promise<Blob> {
  await page.flush?.();
  const paintLayer = await readPagePaint(page.image);
  const { preview, children } = await renderPage({ ...page, paintLayer }, page.font, true);
  return writePsd(preview, children ?? []);
}

async function pngFor(page: PageState, paint?: Blob | null): Promise<Blob> {
  const layer = paint === undefined ? await readPagePaint(page.image) : paint;
  if (!layer) return page.output!;
  const painted = await addPagePaint(page.output!, layer);
  try {
    return await png(painted);
  } finally {
    releaseCanvas(painted);
  }
}

export type RetranslateHandler = (
  entries: ReadonlyArray<DialogueEntry>,
  pages: ReadonlyArray<PageState>,
  progress: ProgressCallback,
  extraInstruction?: string,
  pageImage?: Blob,
) => Promise<string[]>;

export interface TypesetPageAction {
  label(): string;
  analyticsName: string;
  run(saved: SavedPageData, rendered: Blob, output: Blob): Promise<void>;
}

export interface TypesetSession {
  readonly completed: number;
  setRetranslate?(handler: RetranslateHandler): void;
  seedChapterMemory?(memory: ChapterPronounMemory): void;
  getChapterMemory?(): ChapterPronounMemory;
  removePage(files: ReadonlyArray<File>, index: number): void;
  downloadPages(format: 'png' | 'psd', progress: ProgressCallback): Promise<void>;
  downloadCbz(filename: string, progress: ProgressCallback): Promise<number>;
  downloadPdf(filename: string, progress: ProgressCallback): Promise<number>;
  downloadProject(progress: ProgressCallback): Promise<void>;
  snapshotProject(): Promise<{ blob: Blob; pageCount: number; firstPageName: string; size: number } | null>;
  restore(imported: PageState[], results: HTMLElement, progress: ProgressCallback, pageAction?: TypesetPageAction): Promise<void>;
  downloadText(): Promise<void>;
  reset(): void;
  cancelPending(): void;
  lastPage(): PageState | undefined;
  exportPages(): Promise<PageState[]>;
  prepareLettering(): Promise<Map<File, TranslationOutput>>;
  prepareCleanup(
    settings: Pick<TypesetSettings, 'readingOrder' | 'sfxMode' | 'sourceLang'>,
  ): Promise<Map<File, TranslationOutput>>;
  appendCleanup(
    image: File,
    settings: TypesetSettings,
    results: HTMLElement | null,
    progress: ProgressCallback,
  ): Promise<void>;
  appendLettering(
    image: File,
    settings: TypesetSettings,
    results: HTMLElement,
    progress: ProgressCallback,
  ): Promise<void>;
  appendManual(
    image: File,
    results: HTMLElement,
    index?: number,
    reportFeature?: (name: string) => void,
  ): Promise<void>;
  appendDetect(
    image: File,
    settings: TypesetSettings,
    results: HTMLElement,
    progress: ProgressCallback,
  ): Promise<void>;
  appendSaved(
    image: File,
    saved: SavedPageData,
    results: HTMLElement,
    progress: ProgressCallback,
    onSave?: (saved: SavedPageData) => Promise<void>,
    pageIndex?: number,
  ): Promise<void>;
  append(
    image: File,
    settings: TypesetSettings,
    results: HTMLElement | null,
    progress: ProgressCallback,
  ): Promise<void>;
  /** Shows these pages with their text removed and nothing lettered over it. */
  showClean(images: ReadonlyArray<File>): Promise<void>;
}

export interface TypesetSessionOptions {
  onMutate?: () => void;
  onRetranslate?: RetranslateHandler;
}

export function createTypesetSession(sessionOptions?: TypesetSessionOptions): TypesetSession {
  const objectUrls = new Set<string>();
  let pending: PageState | undefined;
  const pages: PageState[] = [];
  let chapterMemory = createChapterMemory?.() ?? { characters: [], relations: [], recentTurns: [] };
  let sessionGeneration = 0;
  let retranslateHandler = sessionOptions?.onRetranslate;
  let fontRevision = 0;
  document.addEventListener('lilyzono:preset-fonts', () => {
    fontRevision++;
    for (const page of pages) page.refreshFonts?.();
  });

  function useUrl(blob: Blob): string {
    const url = URL.createObjectURL(blob);
    objectUrls.add(url);
    return url;
  }

  function releaseUrl(url: string): void {
    if (objectUrls.delete(url)) URL.revokeObjectURL(url);
  }

  function showPage(
    page: PageState,
    index: number,
    results: HTMLElement,
    onSave?: (saved: SavedPageData) => Promise<void>,
    pageAction?: TypesetPageAction,
  ): void {
    const entry = document.createElement('article');
    entry.className = 'qwen-page';
    const header = document.createElement('div');
    header.className = 'file-selection-head';
    const title = document.createElement('h2');
    title.textContent = tf('dyn.session.pageTitle', 'Trang {num} · {name}', {
      num: index + 1,
      name: page.image.name,
    });
    const actions = document.createElement('div');
    actions.className = 'workspace-actions';
    const retranslatePage = retranslateHandler
      ? button(t('dyn.inspector.retranslate', 'Dịch lại'), 'page_retranslate')
      : null;
    if (retranslatePage) {
      retranslatePage.title = t(
        'dyn.session.retranslatePageTitle',
        'Dịch lại thoại trang này (giữ nguyên nền đã xóa chữ)',
      );
    }
    const original = button(t('dyn.session.viewOriginal', 'Xem ảnh gốc'), 'page_compare');
    original.setAttribute('aria-pressed', 'false');
    const splitBtn = button(t('dyn.session.compare', 'So sánh'), 'page_split_compare');
    splitBtn.setAttribute('aria-pressed', 'false');
    splitBtn.title = t('dyn.session.compareTitle', 'Kéo thanh trượt so sánh ảnh gốc và ảnh đã dịch');
    const savePng = button(t('dyn.session.savePng', 'Tải PNG'), 'page_export_png');
    const savePsd = button(t('dyn.session.savePsd', 'Tải PSD'), 'page_export_psd');
    const exportMenu = document.createElement('details');
    exportMenu.className = 'page-output-menu';
    const exportLabel = document.createElement('summary');
    exportLabel.dataset.gaButton = 'page_export_menu';
    exportLabel.className = 'btn btn-secondary';
    exportLabel.textContent = t('dyn.session.exportMenu', 'Xuất và lớp ảnh');
    const outputActions = document.createElement('div');
    outputActions.className = 'page-output-actions';
    outputActions.append(savePng, savePsd);
    const apply = pageAction ? button(pageAction.label(), pageAction.analyticsName) : null;
    if (apply && pageAction) {
      apply.className = 'btn btn-primary';
      actions.append(apply);
      apply.addEventListener('click', async () => {
        if (apply.disabled) return;
        apply.disabled = true;
        try {
          await page.flush?.();
          const saved = {
            ...await savedPage(page),
            baseClean: page.baseClean,
            baseSkipped: page.baseSkipped,
          };
          const output = page.output!;
          await pageAction.run(saved, await pngFor(page, saved.paint ?? null), output);
        } catch (error) {
          notify(error instanceof Error ? error.message : String(error), true);
        } finally {
          apply.disabled = false;
        }
      });
    }
    actions.append(...(retranslatePage ? [retranslatePage] : []), splitBtn, original, exportMenu);
    const editLayers = document.getElementById('layer-dialog')
      ? button(t('dyn.session.editLayers', 'Chỉnh lớp ảnh'), 'page_edit_layers')
      : null;
    if (editLayers) outputActions.append(editLayers);
    exportMenu.append(exportLabel, outputActions);
    outputActions.addEventListener('click', () => {
      exportMenu.open = false;
    });
    exportMenu.addEventListener('keydown', event => {
      if (event.key === 'Escape' && exportMenu.open) {
        exportMenu.open = false;
        exportLabel.focus();
      }
    });
    header.append(title, actions);
    const layout = document.createElement('div');
    layout.className = 'qwen-page-layout';
    const image = document.createElement('img');
    image.loading = 'lazy';
    image.decoding = 'async';
    image.alt = tf('dyn.reader.pageAlt', 'Trang {num}', { num: index + 1 });
    const rawUrl = useUrl(page.image);
    let previewUrl = useUrl(page.output!);
    let cleanUrl: string | undefined;
    let cleanUrlKey: string | undefined;
    let viewMode: PageViewMode = 'rendered';
    image.src = previewUrl;
    let tool: PageTool;
    let previewTimer: ReturnType<typeof setTimeout> | undefined;
    let rendering = Promise.resolve();
    let previewFonts = fontRevision;
    let previewEntries = page.entries;
    let previewFont = page.font;
    page.refreshFonts = () => {
      if (entry.isConnected && panel.entries.length) {
        page.flush?.().catch(error => notify(error instanceof Error ? error.message : String(error), true));
      }
    };
    page.showClean = async () => {
      if (page.clean && entry.isConnected) await setViewMode('clean');
    };
    const notify = (message: string, error = false): void => status(panel.statusLine, message, error);
    const activeRetranslate = retranslateHandler;
    function emitViewChange(): void {
      entry.dispatchEvent?.(new Event('lilyzono:page-view', { bubbles: true }));
    }
    async function ensureCleanUrl(): Promise<string | undefined> {
      if (!page.clean) return undefined;
      if (cleanUrl && cleanUrlKey === page.cleanKey) return cleanUrl;
      const composited = await addPagePaint(page.image, page.clean);
      let blob: Blob;
      try {
        blob = await png(composited);
      } finally {
        releaseCanvas(composited);
      }
      if (cleanUrl) releaseUrl(cleanUrl);
      cleanUrl = useUrl(blob);
      cleanUrlKey = page.cleanKey;
      return cleanUrl;
    }
    const applyChapterStyle = (style: EntryStyle, targetFont: string): number => {
      let updated = 0;
      const keys: Array<keyof EntryStyle> = [
        'font',
        'fill',
        'align',
        'stroke',
        'strokeFill',
        'bold',
        'italic',
        'rotate',
        'shadow',
      ];
      for (const p of pages) {
        if (!p.entries.length && p !== page) continue;
        const insp = pageInspectors.get(p);
        if (insp) {
          insp.applyBatchStyle(style, targetFont);
          updated++;
        } else {
          p.font = targetFont || p.font;
          p.entries = p.entries.map(item => {
            const nextStyle: EntryStyle = { ...item.style };
            for (const key of keys) {
              const v = style[key];
              if (v === undefined) delete nextStyle[key];
              else (nextStyle as Record<string, unknown>)[key] = v;
            }
            return { ...item, style: nextStyle };
          });
          void p.flush?.();
          updated++;
        }
      }
      return updated;
    };
    const findReplaceChapter = (find: string, replaceWith: string, caseSensitive: boolean) => {
      let updatedPages = 0;
      let total = 0;
      const escaped = find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(escaped, caseSensitive ? 'g' : 'gi');
      for (const p of pages) {
        const insp = pageInspectors.get(p);
        if (insp) {
          const n = insp.replaceText(find, replaceWith, caseSensitive);
          if (n > 0) {
            updatedPages++;
            total += n;
          }
        } else {
          let pageCount = 0;
          p.entries = p.entries.map(item => {
            if (!item.translation) return item;
            const m = item.translation.match(re);
            if (!m?.length) return item;
            pageCount += m.length;
            return { ...item, translation: item.translation.replace(re, replaceWith) };
          });
          if (pageCount > 0) {
            updatedPages++;
            total += pageCount;
            void p.flush?.();
          }
        }
      }
      return { pages: updatedPages, replacements: total };
    };
    const sampleBoxesContrast = async (boxes: ReadonlyArray<NormalizedBox>): Promise<Array<{ dark: boolean; luma: number }> | null> => {
      if (!boxes.length) return [];
      const source = page.clean ?? page.image;
      const bmp = await createImageBitmap(source);
      const scale = Math.min(1, 512 / Math.max(1, bmp.width, bmp.height));
      const w = Math.max(1, Math.round(bmp.width * scale));
      const h = Math.max(1, Math.round(bmp.height * scale));
      const sampleCvs = document.createElement('canvas');
      sampleCvs.width = w;
      sampleCvs.height = h;
      try {
        const ctx = sampleCvs.getContext('2d', { willReadFrequently: true });
        if (!ctx) return null;
        ctx.drawImage(bmp, 0, 0, w, h);
        const rgba = ctx.getImageData(0, 0, w, h).data;
        return boxes.map(box => computeRegionContrast(rgba, w, h, box));
      } finally {
        bmp.close();
        sampleCvs.width = sampleCvs.height = 0;
      }
    };
    let updateSceneTools = () => {};
    const panel = createDialogueInspector(page, {
      notify,
      onChange() {
        entry.dispatchEvent?.(new Event('lilyzono:page-dialogue', { bubbles: true }));
        editor.draw();
        clearTimeout(previewTimer);
        previewTimer = setTimeout(() => {
          if (entry.isConnected) {
            page.flush?.().catch(error => notify(error instanceof Error ? error.message : String(error), true));
          }
        }, 180);
      },
      onSelect(open) {
        entry.dispatchEvent?.(new Event('lilyzono:page-dialogue', { bubbles: true }));
        updateSceneTools();
        if (open && tool !== 'room') {
          void setViewMode('rendered');
          editor.activate();
        } else {
          editor.draw();
        }
      },
      onHover(i) {
        editor.setHovered(i);
      },
      onRetranslateEntry: activeRetranslate
        ? async (current, extraInstruction) =>
            (await activeRetranslate([current], pages, message => notify(message), extraInstruction, page.image))[0] ?? ''
        : undefined,
      onApplyChapterStyle: applyChapterStyle,
      onFindReplaceChapter: findReplaceChapter,
      async onAutoContrast(entryItem) {
        const results = await sampleBoxesContrast([entryItem.room || entryItem.source]);
        return results?.[0] ?? null;
      },
      async onAutoContrastPage() {
        return sampleBoxesContrast(panel.entries.map(item => item.room || item.source));
      },
    });
    pageInspectors.set(page, panel);
    if (page.scene) {
      const sceneTools = document.createElement('details');
      sceneTools.className = 'page-output-menu';
      const label = document.createElement('summary');
      label.textContent = 'Xử lý từng khối';
      const scope = document.createElement('select');
      scope.setAttribute('aria-label', 'Phạm vi xử lý ảnh');
      for (const [value, text] of [['selected', 'Vùng đang chọn'], ['page', 'Cả trang']]) {
        const option = document.createElement('option'); option.value = value; option.textContent = text; scope.append(option);
      }
      const controls = document.createElement('div');
      controls.className = 'workspace-actions';
      const info = document.createElement('p');
      info.textContent = 'Tách mask → kiểm tra / chỉnh mask → xóa chữ. Đọc lại và dịch lại dùng cùng khối. Khóa vùng để giữ kết quả khi chạy lại.';
      sceneTools.append(label, info, scope, controls); actions.append(sceneTools);
      const stateLine = document.createElement('p');
      stateLine.setAttribute('role', 'status'); sceneTools.append(stateLine);
      updateSceneTools = () => {
        const selected = panel.entries[panel.selected], block = selected && sceneBlock(page.scene, selected);
        const state = !block ? 'Chưa có mask' : !hasBlockGeometry(block, selected) ? 'Khung nguồn đã đổi · cần tách lại mask'
          : block.status === 'needs-mask' ? 'Cần kiểm tra / chỉnh mask' : block.cleanup ? 'Đã xóa chữ' : block.mask ? 'Có mask · chưa xóa chữ' : 'Cần chỉnh mask';
        stateLine.textContent = selected ? `Vùng ${panel.selected + 1} · ${state}${block?.locked ? ' · Đã khóa' : ''}` : 'Chọn vùng chữ trên ảnh.';
      };
      updateSceneTools();
      let busy = false;
      const invoke = (text: string, name: string, run: (ids: string[], scene: NonNullable<PageState['scene']>) => Promise<void>) => {
        const control = button(text, name); controls.append(control);
        control.addEventListener('click', () => {
          if (busy) return;
          busy = true;
          for (const node of Array.from(controls.children)) (node as HTMLButtonElement).disabled = true;
          void (async () => {
            await page.flush?.();
            const scene = page.scene!;
            const selected = panel.entries[panel.selected];
            const ids = scope.value === 'page' ? panel.entries.map(item => item.id!) : selected?.id ? [selected.id] : [];
            if (!ids.length) throw new Error('Chọn vùng chữ trước khi xử lý.');
            await run(ids, scene);
          })().catch(error => notify(error instanceof Error ? error.message : String(error), true)).finally(() => {
            busy = false;
            for (const node of Array.from(controls.children)) (node as HTMLButtonElement).disabled = false;
          });
        });
      };
      const publish = async (previous: NonNullable<PageState['scene']>, next: NonNullable<PageState['scene']>) => {
        if (!entry.isConnected || page.scene !== previous) throw new Error('Trang đã thay đổi. Kết quả cũ chưa được áp dụng.');
        page.scene = next;
        previewFonts = -1;
        await page.flush?.();
        updateSceneTools();
        notify(next.label + ' · đã lưu theo từng khối.');
      };
      for (const [stage, text] of [['detect', 'Tách lại mask'], ['inpaint', 'Xóa chữ']] as const) {
        invoke(text, `scene_${stage}`, async (ids, scene) => {
          if (!writableEntries(scene, panel.entries, ids).length) throw new Error('Các vùng đã chọn đang khóa.');
          const before = panel.entries;
          const blocks = await runSceneStage(stage, { image: page.image, entries: before, scene, ids, keepScreentone: page.keepScreentone, cpuOnly: page.cleanupStrategy === 'medium' }, thinkingProgress(notify));
          if (panel.entries !== before) throw new Error('Vùng chữ đã thay đổi. Hãy chạy lại thao tác.');
          await publish(scene, commitScene(scene, blocks, text));
        });
      }
      invoke('Đọc lại chữ gốc', 'scene_recognize', async (ids, scene) => {
        const before = panel.entries;
        const sources = await recognizeImageScene({ image: page.image, entries: before, scene, ids, sourceLang: page.sourceLang }, thinkingProgress(notify));
        if (page.scene !== scene || panel.entries !== before || !entry.isConnected) throw new Error('Trang đã thay đổi. Hãy đọc lại vùng.');
        panel.applySources(sources); await page.flush?.();
      });
      invoke('Xem / chỉnh mask', 'scene_view_mask', async (ids, scene) => {
        await mask.setMaskBlob(await composeScene(scene, panel.entries.filter(item => ids.includes(item.id!)), true));
        await setViewMode('mask');
        notify('Dùng Cọ / Tẩy Mask, sau đó bấm Lưu mask vùng.');
      });
      invoke('Lưu mask vùng', 'scene_save_mask', async (ids, scene) => {
        if (ids.length !== 1) throw new Error('Chọn một vùng để lưu mask.');
        const maskBlob = await mask.exportMaskBlob();
        if (!maskBlob) throw new Error('Mask đang trống. Hãy tô vùng chữ trước.');
        const blocks = await saveImageSceneMask({ image: page.image, entries: panel.entries, scene, ids, mask: maskBlob }, notify);
        await publish(scene, commitScene(scene, blocks, 'Sửa mask vùng'));
      });
      invoke('Khôi phục chữ gốc', 'scene_restore', async (ids, scene) => {
        if (scene.base) throw new Error('Nền cũ đang gộp. Bấm Tạo lại nền theo khối trước khi khôi phục riêng từng vùng.');
        const blocks = writableEntries(scene, panel.entries, ids).flatMap(item => {
          const block = sceneBlock(scene, item); return block ? [{ ...block, cleanup: undefined, status: 'original' as const }] : [];
        });
        await publish(scene, commitScene(scene, blocks, 'Khôi phục chữ gốc'));
      });
      invoke('Khóa / mở khóa vùng', 'scene_lock', async (ids, scene) => {
        const current = [...scene.blocks];
        for (const item of panel.entries.filter(item => ids.includes(item.id!))) {
          if (!current.some(block => block.id === item.id)) current.push({ id: item.id!, geometry: blockGeometry(item), status: 'needs-mask' });
        }
        const locked = !current.filter(block => ids.includes(block.id)).every(block => block.locked);
        await publish(scene, replaceScene(scene, current.map(block => ids.includes(block.id) ? { ...block, locked } : block), locked ? 'Khóa vùng' : 'Mở khóa vùng'));
      });
      invoke('Hoàn tác xử lý ảnh', 'scene_undo', async (_, scene) => publish(scene, travelScene(scene, 'undo')));
      invoke('Làm lại xử lý ảnh', 'scene_redo', async (_, scene) => publish(scene, travelScene(scene, 'redo')));
      if (page.scene.base) invoke('Tạo lại nền theo khối', 'scene_migrate', async (_, scene) => {
        if (scene.blocks.some(block => block.locked)) throw new Error('Mở khóa các vùng trước khi thay nền gộp cũ.');
        const before = panel.entries;
        const ids = before.filter(item => sceneBlock(scene, item)?.mask).map(item => item.id!);
        const blocks = await runSceneStage('inpaint', { image: page.image, entries: before, scene, ids, keepScreentone: page.keepScreentone, cpuOnly: page.cleanupStrategy === 'medium' }, thinkingProgress(notify));
        if (panel.entries !== before) throw new Error('Trang đã thay đổi. Hãy chạy lại thao tác.');
        await publish(scene, { ...commitScene(scene, blocks, 'Tạo lại nền theo khối'), base: undefined });
      });
    }
    retranslatePage?.addEventListener('click', () => {
      if (!activeRetranslate) return;
      retranslatePage.disabled = true;
      notify('Đang dịch lại thoại trên trang…');
      void activeRetranslate(panel.entries, pages, message => notify(message))
        .then(translations => {
          panel.applyTranslations(translations, 'Dịch lại trang');
          return page.flush?.().then(() => notify(`Đã dịch lại ${panel.entries.length} vùng thoại.`));
        })
        .catch(error => notify(error instanceof Error ? error.message : String(error), true))
        .finally(() => {
          retranslatePage.disabled = false;
        });
    });
    function note(): void {
      const warnings: string[] = [];
      if (page.overflow?.length) warnings.push('Chữ chưa vừa khung ở vùng ' + page.overflow.join(', ') + '.');
      if (page.cleanupSkipped.length) {
        warnings.push((page.scene ? 'Vùng chưa có nền sạch để dàn bản dịch: ' : 'Chưa tách được nét chữ ở vùng ') + page.cleanupSkipped.join(', ') + '.');
      }
      notify(warnings.join(' '), warnings.length > 0);
    }
    function useTool(next: PageTool): void {
      tool = next;
      entry.dispatchEvent?.(new Event('lilyzono:page-tool', { bubbles: true }));
    }
    const editor = setupRoomEditor(image, {
      rooms: () =>
        page.expandedRooms
          ? panel.entries.map(item => {
              const room = page.expandedRooms!.get(item);
              return room ? { ...item, room } : item;
            })
          : panel.entries,
      selected: () => panel.selected,
      choose: (idx, focus) => panel.choose(idx, focus, false),
      change: panel.changeRoom,
      add: panel.add,
      action: panel.action,
      onMode(enabled) {
        if (enabled) {
          paint.mode(undefined);
          if (viewMode === 'original' || viewMode === 'split') {
            applySyncView('rendered');
          }
        }
        useTool(enabled ? 'room' : undefined);
      },
      onHover(i) {
        panel.setExternalHover(i);
      },
      onTextChange(i, text) {
        panel.setEntryTranslation(i, text);
      },
      onNudgeSize(delta) {
        panel.nudgeSize(delta);
      },
      onResetAutoSize() {
        panel.resetAutoSize();
      },
      onApplyPreset(presetId) {
        panel.applyPreset(presetId);
      },
      onToggleVisible(i) {
        panel.toggleVisibility(i);
      },
      onRetranslate: activeRetranslate
        ? i => {
            panel.choose(i, false, false);
            panel.retranslateSelected();
          }
        : undefined,
      onBoxesChange() {
        emitViewChange();
      },
      async lift(i) {
        const item = panel.entries[i];
        if (viewMode !== 'rendered' || !item?.translation.trim() || item.visible === false) return undefined;
        const { preview, lifted } = await renderPage({ ...page, entries: panel.entries,
          uniform: page.keepScreentone, cleanupStrategy: page.scene ? page.cleanupStrategy : undefined, lift: i }, panel.font);
        if (lifted) return { backdrop: preview, text: lifted };
        releaseCanvas(preview);
        return undefined;
      },
      notify,
    });
    const inReader = Boolean((results as { closest?: (s: string) => Element | null }).closest?.('#chapter-reader'));
    editor.setBoxesVisible(!inReader && (Boolean(page.manual) || Boolean(page.ocr) || page.entries.length > 0));
    const paint = setupPagePaint(image, editor.frame, page.image, notify, saveChanges, () => emitViewChange());
    const mask = setupMaskEditor(image, editor.frame, page.image, notify, () => emitViewChange(), saveChanges);
    const cleanHistory: Array<{ clean: Blob | null; baseClean?: Blob | null; scene?: PageState['scene'] }> = [];
    if (!page.entries.length) {
      notify(
        page.cleanupMode === 'all'
          ? 'Chưa tìm thấy vùng chữ để xóa.'
          : 'Thêm vùng chữ để bắt đầu dàn chữ trên trang.',
      );
    } else {
      note();
    }
    layout.append(editor.frame, panel.wrapper);
    entry.append(header, layout);
    const handle: PageEditorHandle = {
      get index() {
        return index;
      },
      file: page.image,
      image,
      inspector: panel.wrapper,
      styleBar: panel.styleBar,
      actions,
      get tool() {
        return tool;
      },
      get entryCount() {
        return panel.entries.length;
      },
      get dialogueEntries() { return panel.entries; },
      get selectedDialogue() { return panel.selected; },
      get hasPaintLayer() { return paint.hasLayer; },
      selectDialogue(i) {
        if (panel.entries[i]) panel.choose(i, true);
      },
      selectUnplacedLine(i) {
        const remaining = panel.wrapper.querySelector?.<HTMLDetailsElement>('.dialogue-unplaced');
        const control = remaining?.querySelectorAll?.('button')?.[i];
        if (remaining && control) {
          remaining.open = true;
          control.focus?.();
        }
      },
      getQualitySnapshot() {
        const { entries, unplaced, font } = panel;
        const current = entries === previewEntries && font === previewFont && previewFonts === fontRevision;
        return {
          entries,
          unplaced,
          overflow: current ? editorIssuePositions(entries, page.entries, page.overflow) : [],
          cleanupSkipped: current ? editorIssuePositions(entries, page.entries, page.cleanupSkipped) : [],
          layoutPending: (!current || page.overflow === undefined) && hasVisibleTranslation(entries),
        };
      },
      captureSeriesStyle() {
        return captureSeriesStyle(panel.font, panel.entries[panel.selected]?.style);
      },
      applySeriesStyle(preset) {
        // The normal inspector commit retains undo history and schedules preview/draft updates.
        panel.applyBatchStyle(preset.style, preset.font);
      },
      get viewMode() {
        return viewMode;
      },
      get hasCleanLayer() {
        return Boolean(page.clean);
      },
      get boxesVisible() {
        return editor.boxesVisible;
      },
      get hasMask() {
        return mask.hasMask;
      },
      get canUndoMask() {
        return mask.canUndo;
      },
      get canRedoMask() {
        return mask.canRedo;
      },
      get canUndoPaint() {
        return paint.canUndo;
      },
      get canRedoPaint() {
        return paint.canRedo;
      },
      get canUndoClean() {
        return cleanHistory.length > 0;
      },
      refresh: () => paint.refresh().catch(error => notify(error instanceof Error ? error.message : String(error), true)),
      action: name => panel.action(name),
      toggleCompare() {
        const nextRaw = viewMode !== 'original';
        if (nextRaw) {
          editor.deactivate();
          paint.mode(undefined);
          mask.mode(undefined);
          useTool(undefined);
        }
        applySyncView(nextRaw ? 'original' : 'rendered');
        if (nextRaw) trackFeatureUse('compare_original');
        return nextRaw;
      },
      setViewMode,
      setBoxesVisible(visible: boolean) {
        editor.setBoxesVisible(visible);
        emitViewChange();
      },
      async selectTool(next, settings) {
        if (next === 'room') {
          mask.mode(undefined);
          if (viewMode === 'original' || viewMode === 'split' || viewMode === 'mask') applySyncView('rendered');
          await editor.activate();
          if (!panel.entries.length) notify('Kéo trên ảnh để tạo vùng chữ.');
        } else if (next === 'mask-add' || next === 'mask-erase' || next === 'mask-rect') {
          editor.deactivate();
          await paint.mode(undefined);
          if (viewMode !== 'mask') await setViewMode('mask');
          mask.mode(next, settings?.size);
          useTool(next);
        } else {
          editor.deactivate();
          mask.mode(undefined);
          if (next) {
            if (viewMode === 'original' || viewMode === 'split' || viewMode === 'mask') applySyncView('rendered');
            await paint.refresh();
          }
          await paint.mode(
            next && settings
              ? { ...settings, erase: next === 'erase', clone: next === 'clone' }
              : undefined,
          );
          useTool(next);
        }
      },
      async autoDetectMask() {
        notify(t('dyn.session.maskDetecting', 'Đang quét chữ để tạo Mask…'));
        const { mask: detectedBlob } = await detectKoharuMask(page.image, message => notify(message));
        await mask.setMaskBlob(detectedBlob);
        await setViewMode('mask');
        trackFeatureUse('mask_auto_detect');
        notify(t('dyn.session.maskReady', 'Đã tạo Mask chữ. Dùng Cọ / Tẩy Mask để chỉnh rồi bấm Xóa vùng Mask.'));
      },
      fillMaskFromBoxes() {
        const boxes = panel.entries.map(item => item.source);
        const ok = mask.fillBoxes(boxes);
        if (ok) {
          void setViewMode('mask');
          trackFeatureUse('mask_from_boxes');
          notify(t('dyn.session.maskReady', 'Đã tạo Mask chữ. Dùng Cọ / Tẩy Mask để chỉnh rồi bấm Xóa vùng Mask.'));
        } else {
          notify(t('dyn.session.maskNoBoxes', 'Chưa có khung thoại nào để tô Mask.'), true);
        }
        return ok;
      },
      setMaskOpacity(opacity) {
        mask.setOpacity(opacity);
      },
      async dilateMask(radius = 2) {
        const ok = await mask.dilate(radius);
        if (ok) trackFeatureUse('mask_dilate');
        return ok;
      },
      async erodeMask(radius = 2) {
        const ok = await mask.erode(radius);
        if (ok) trackFeatureUse('mask_erode');
        return ok;
      },
      undoMask() {
        const ok = mask.undo();
        if (ok) trackFeatureUse('mask_undo');
        return ok;
      },
      redoMask() {
        const ok = mask.redo();
        if (ok) trackFeatureUse('mask_redo');
        return ok;
      },
      undoPaint() {
        return paint.undo();
      },
      redoPaint() {
        return paint.redo();
      },
      async undoCleanLayer() {
        const prev = cleanHistory.pop();
        if (!prev) return false;
        page.clean = prev.clean;
        page.baseClean = prev.baseClean;
        page.scene = prev.scene;
        const keepEffects = page.sfxMode === 'keep' && page.cleanupMode !== 'typeset';
        const cleanEffects = !keepEffects && page.ocr === true && !page.cleanupMode;
        page.cleanKey = redrawPlan(panel.entries, page.cleanupMode, cleanEffects, keepEffects).key;
        if (cleanUrl) {
          releaseUrl(cleanUrl);
          cleanUrl = undefined;
          cleanUrlKey = undefined;
        }
        await renderInspectorPage(panel.entries, panel.font);
        await saveChanges();
        if (entry.isConnected && page.output) {
          const nextUrl = useUrl(page.output);
          const nextImage = new Image();
          nextImage.src = nextUrl;
          if (nextImage.decode) await nextImage.decode().catch(() => {});
          if (entry.isConnected) {
            const previous = previewUrl;
            previewUrl = nextUrl;
            releaseUrl(previous);
          } else {
            releaseUrl(nextUrl);
          }
        }
        if (viewMode === 'clean') {
          if (page.clean) await setViewMode('clean');
          else await setViewMode('rendered');
        } else {
          emitViewChange();
        }
        trackFeatureUse('mask_undo_clean');
        notify(t('dyn.session.maskCleanUndone', 'Đã khôi phục lớp nền trước khi xóa Mask.'));
        return true;
      },
      clearMask() {
        mask.clear();
        trackFeatureUse('mask_clear');
      },
      async applyMaskInpaint() {
        const maskBlob = await mask.exportMaskBlob();
        if (!maskBlob) {
          notify(t('dyn.session.maskNeedBrush', 'Hãy Tự động quét hoặc tô Mask vùng chữ cần xóa trước.'), true);
          return;
        }
        notify(t('dyn.session.maskInpainting', 'Đang xóa vùng Mask bằng LaMa…'));
        const result = await inpaintKoharuMask(page.image, maskBlob, message => notify(message), {
          baseClean: page.clean,
          keepScreentone: page.keepScreentone,
          patchOnly: !!page.scene,
          cpuOnly: page.cleanupStrategy === 'medium',
        });
        cleanHistory.push({ clean: page.clean, baseClean: page.baseClean, scene: page.scene });
        if (cleanHistory.length > 10) cleanHistory.shift();
        if (page.scene) {
          let retouch = result.overlay;
          if (page.scene.retouch) {
            const merged = await addPagePaint(page.scene.retouch, retouch);
            try { retouch = await png(merged); } finally { releaseCanvas(merged); }
          }
          page.scene = { ...replaceScene(page.scene, page.scene.blocks, 'Xóa mask bằng cọ'), retouch };
        } else {
          page.clean = result.overlay;
          page.baseClean = result.overlay;
        }
        const keepEffects = page.sfxMode === 'keep' && page.cleanupMode !== 'typeset';
        const cleanEffects = !keepEffects && page.ocr === true && !page.cleanupMode;
        page.cleanKey = redrawPlan(panel.entries, page.cleanupMode, cleanEffects, keepEffects).key;
        if (cleanUrl) {
          releaseUrl(cleanUrl);
          cleanUrl = undefined;
          cleanUrlKey = undefined;
        }
        await renderInspectorPage(panel.entries, panel.font);
        await saveChanges();
        if (entry.isConnected && page.output) {
          const nextUrl = useUrl(page.output);
          const nextImage = new Image();
          nextImage.src = nextUrl;
          if (nextImage.decode) await nextImage.decode().catch(() => {});
          if (entry.isConnected) {
            const previous = previewUrl;
            previewUrl = nextUrl;
            releaseUrl(previous);
          } else {
            releaseUrl(nextUrl);
          }
        }
        mask.mode(undefined);
        if (tool === 'mask-add' || tool === 'mask-erase' || tool === 'mask-rect') useTool(undefined);
        await setViewMode(panel.entries.some(item => item.translation.trim()) ? 'rendered' : 'clean');
        trackFeatureUse('mask_inpaint_lama');
        const instantCount = (result.fastFilled ?? 0) + (result.screentoneFilled ?? 0) + (result.teleaFilled ?? 0);
        notify(
          instantCount && !result.lamaInpainted
            ? result.teleaFilled
              ? tf(
                  'dyn.session.maskGradientCleaned',
                  'Đã xóa nhanh {count} vùng Mask bằng WASM & Telea FMM (không cần tải LaMa).',
                  { count: instantCount },
                )
              : result.screentoneFilled
                ? tf('dyn.session.maskToneCleaned', 'Đã xóa nhanh {count} vùng Mask bằng WASM (nền phẳng + lưới chấm).', {
                    count: instantCount,
                  })
                : tf('dyn.session.maskFastCleaned', 'Đã xóa nhanh {count} vùng Mask trên nền phẳng (WASM).', {
                    count: instantCount,
                  })
            : tf('dyn.session.maskInpainted', 'Đã xóa {count} vùng Mask bằng LaMa.', {
                count: Math.max(1, result.regionsInpainted),
              }),
        );
      },
    };
    pageEditors.set(entry, handle);
    handle.refresh();
    results.append(entry);
    results.hidden = false;
    const stem = page.image.name.replace(/\.[^.]+$/, '');
    editLayers?.addEventListener('click', async () => {
      if (editLayers) editLayers.disabled = true;
      savePng.disabled = savePsd.disabled = true;
      try {
        const { openLayerEditor } = await import('../layer-editor/editor.js');
        await openLayerEditor(await psdFor(page), `${stem}-${page.language}.psd`);
      } catch (error) {
        notify(error instanceof Error ? error.message : String(error), true);
      } finally {
        if (editLayers) editLayers.disabled = false;
        savePng.disabled = savePsd.disabled = false;
      }
    });
    const splitLayer = document.createElement('div');
    splitLayer.className = 'split-compare-layer';
    splitLayer.hidden = true;
    const splitBeforeImg = document.createElement('img');
    splitBeforeImg.className = 'split-compare-before';
    splitBeforeImg.alt = '';
    splitBeforeImg.src = rawUrl;
    const splitBeforeBadge = document.createElement('span');
    splitBeforeBadge.className = 'split-compare-badge is-before';
    splitBeforeBadge.textContent = t('dyn.session.badgeBefore', 'Gốc');
    const splitAfterBadge = document.createElement('span');
    splitAfterBadge.className = 'split-compare-badge is-after';
    splitAfterBadge.textContent = t('dyn.session.badgeAfter', 'Dịch');
    const splitDivider = document.createElement('div');
    splitDivider.className = 'split-compare-divider';
    splitDivider.setAttribute?.('role', 'slider');
    splitDivider.tabIndex = 0;
    splitDivider.setAttribute?.('aria-label', t('dyn.session.compareAria', 'Thanh so sánh trước và sau'));
    splitDivider.setAttribute?.('aria-valuemin', '0');
    splitDivider.setAttribute?.('aria-valuemax', '100');
    splitDivider.setAttribute?.('aria-valuenow', '50');
    const splitKnob = document.createElement('span');
    splitKnob.className = 'split-compare-knob';
    splitKnob.textContent = '⇆';
    splitDivider.appendChild?.(splitKnob);
    splitLayer.append(splitBeforeImg, splitBeforeBadge, splitAfterBadge, splitDivider);
    editor.frame.append(splitLayer);

    let splitPct = 50;
    function setSplitPercent(pct: number): void {
      splitPct = Math.max(2, Math.min(98, Math.round(pct * 10) / 10));
      splitLayer.style?.setProperty?.('--split-pct', `${splitPct}%`);
      splitDivider.setAttribute?.('aria-valuenow', String(Math.round(splitPct)));
    }
    function setSplitCompare(enabled: boolean): void {
      splitBtn.setAttribute('aria-pressed', String(enabled));
      splitBtn.textContent = enabled
        ? t('dyn.session.compareOff', 'Tắt so sánh')
        : t('dyn.session.compare', 'So sánh');
      splitLayer.hidden = !enabled;
      if (enabled) {
        if (splitBeforeImg.src !== rawUrl) splitBeforeImg.src = rawUrl;
        setSplitPercent(splitPct);
      }
    }
    let splitDragging = false;
    const updateSplitFromClientX = (clientX: number): void => {
      const rect = editor.frame.getBoundingClientRect?.();
      if (!rect || rect.width <= 0) return;
      setSplitPercent(((clientX - rect.left) / rect.width) * 100);
    };
    splitDivider.addEventListener('pointerdown', event => {
      event.preventDefault();
      event.stopPropagation();
      splitDragging = true;
      splitDivider.setPointerCapture?.(event.pointerId);
      updateSplitFromClientX(event.clientX);
    });
    splitDivider.addEventListener('pointermove', event => {
      if (!splitDragging) return;
      updateSplitFromClientX(event.clientX);
    });
    const endSplitDrag = (): void => {
      splitDragging = false;
    };
    splitDivider.addEventListener('pointerup', endSplitDrag);
    splitDivider.addEventListener('pointercancel', endSplitDrag);
    splitDivider.addEventListener('keydown', event => {
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setSplitPercent(splitPct - 5);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        setSplitPercent(splitPct + 5);
      }
    });

    splitBtn.addEventListener('click', () => {
      const next = viewMode !== 'split';
      if (next) {
        editor.deactivate();
        paint.mode(undefined);
        useTool(undefined);
        trackFeatureUse('page_split_compare');
      }
      applySyncView(next ? 'split' : 'rendered');
    });

    function applySyncView(next: 'rendered' | 'original' | 'split' | 'mask', nextCleanSrc?: string): void {
      viewMode = next;
      const isRaw = next === 'original' || next === 'mask';
      const isSplit = next === 'split';
      const isMask = next === 'mask';
      setSplitCompare(isSplit);
      mask.setVisible(isMask);
      if (!isMask && (tool === 'mask-add' || tool === 'mask-erase' || tool === 'mask-rect')) {
        mask.mode(undefined);
        useTool(undefined);
      }
      original.setAttribute('aria-pressed', String(next === 'original'));
      original.textContent = next === 'original'
        ? t('dyn.session.viewTypeset', 'Xem ảnh đã dàn chữ')
        : t('dyn.session.viewOriginal', 'Xem ảnh gốc');
      const source = isRaw ? rawUrl : nextCleanSrc ?? previewUrl;
      if (image.src !== source) image.src = source;
      editor.block(isRaw || isSplit);
      paint.showOriginal(isRaw);
      emitViewChange();
    }

    async function setViewMode(next: PageViewMode): Promise<void> {
      if (next === 'clean') {
        const cleanSrc = await ensureCleanUrl();
        if (!cleanSrc) {
          notify(t('dyn.session.viewCleanUnavailable', 'Trang này chưa có lớp ảnh đã xóa chữ.'), true);
          return;
        }
        setSplitCompare(false);
        mask.setVisible(false);
        if (tool === 'mask-add' || tool === 'mask-erase' || tool === 'mask-rect') {
          mask.mode(undefined);
          useTool(undefined);
        }
        viewMode = 'clean';
        original.setAttribute('aria-pressed', 'false');
        original.textContent = t('dyn.session.viewOriginal', 'Xem ảnh gốc');
        if (image.src !== cleanSrc) image.src = cleanSrc;
        editor.block(false);
        paint.showOriginal(false);
        emitViewChange();
        trackFeatureUse('view_mode_clean');
        return;
      }
      if (next === 'mask') {
        editor.deactivate();
        await paint.mode(undefined);
        applySyncView('mask');
        trackFeatureUse('view_mode_mask');
        return;
      }
      if (next === 'original' || next === 'split') {
        editor.deactivate();
        paint.mode(undefined);
        mask.mode(undefined);
        useTool(undefined);
      }
      applySyncView(next);
    }
    onUiLanguageChange(() => {
      if (!entry.isConnected) return;
      if (apply && pageAction) apply.textContent = pageAction.label();
      title.textContent = tf('dyn.session.pageTitle', 'Trang {num} · {name}', {
        num: index + 1,
        name: page.image.name,
      });
      if (retranslatePage) {
        retranslatePage.textContent = t('dyn.inspector.retranslate', 'Dịch lại');
        retranslatePage.title = t(
          'dyn.session.retranslatePageTitle',
          'Dịch lại thoại trang này (giữ nguyên nền đã xóa chữ)',
        );
      }
      original.textContent =
        original.getAttribute('aria-pressed') === 'true'
          ? t('dyn.session.viewTypeset', 'Xem ảnh đã dàn chữ')
          : t('dyn.session.viewOriginal', 'Xem ảnh gốc');
      splitBtn.textContent =
        splitBtn.getAttribute('aria-pressed') === 'true'
          ? t('dyn.session.compareOff', 'Tắt so sánh')
          : t('dyn.session.compare', 'So sánh');
      splitBtn.title = t('dyn.session.compareTitle', 'Kéo thanh trượt so sánh ảnh gốc và ảnh đã dịch');
      splitBeforeBadge.textContent = t('dyn.session.badgeBefore', 'Gốc');
      splitAfterBadge.textContent = t('dyn.session.badgeAfter', 'Dịch');
      splitDivider.setAttribute?.('aria-label', t('dyn.session.compareAria', 'Thanh so sánh trước và sau'));
      exportLabel.textContent = t('dyn.session.exportMenu', 'Xuất và lớp ảnh');
      savePng.textContent = t('dyn.session.savePng', 'Tải PNG');
      savePsd.textContent = t('dyn.session.savePsd', 'Tải PSD');
      if (editLayers) editLayers.textContent = t('dyn.session.editLayers', 'Chỉnh lớp ảnh');
      image.alt = tf('dyn.reader.pageAlt', 'Trang {num}', { num: index + 1 });
    });
    original.addEventListener('click', () => {
      handle.toggleCompare();
    });
    savePng.addEventListener('click', async () => {
      savePng.disabled = savePsd.disabled = true;
      try {
        await page.flush?.();
        download(await pngFor(page), `${stem}-${page.language}.png`);
        trackFeatureUse('export_png');
        trackUsage('export', { surface: surfaceOf(results), format: 'png', page_count: 1 });
      } catch (error) {
        notify(error instanceof Error ? error.message : String(error), true);
      } finally {
        savePng.disabled = savePsd.disabled = false;
      }
    });
    savePsd.addEventListener('click', async () => {
      savePsd.disabled = savePng.disabled = true;
      try {
        download(await psdFor(page), `${stem}-${page.language}.psd`);
        trackFeatureUse('export_psd');
        trackUsage('export', { surface: surfaceOf(results), format: 'psd', page_count: 1 });
      } catch (error) {
        notify(error instanceof Error ? error.message : String(error), true);
      } finally {
        savePsd.disabled = savePng.disabled = false;
      }
    });
    async function renderInspectorPage(entries: DialogueEntry[], font: string): Promise<void> {
      const revision = fontRevision;
      await updatePage(page, entries, font, notify);
      previewEntries = entries;
      previewFont = font;
      previewFonts = revision;
    }
    async function commitPreview(): Promise<void> {
      const { entries, font, unplaced } = panel;
      page.unplaced = unplaced;
      page.history = panel.history;
      const revision = fontRevision;
      if (
        previewFonts === revision &&
        font === page.font &&
        JSON.stringify(entries) === JSON.stringify(page.entries)
        && (!page.scene || page.cleanKey === sceneRenderKey(page.scene, entries))
      ) {
        previewEntries = entries;
        previewFont = font;
        return;
      }
      await renderInspectorPage(entries, font);
      await saveChanges();
      if (!entry.isConnected) return;
      const nextUrl = useUrl(page.output!);
      const nextImage = new Image();
      nextImage.src = nextUrl;
      if (nextImage.decode) await nextImage.decode().catch(() => {});
      if (!entry.isConnected) {
        releaseUrl(nextUrl);
        return;
      }
      const previous = previewUrl;
      previewUrl = nextUrl;
      if (cleanUrl && cleanUrlKey !== page.cleanKey) {
        releaseUrl(cleanUrl);
        cleanUrl = undefined;
        cleanUrlKey = undefined;
      }
      if (viewMode === 'clean') {
        const cleanSrc = await ensureCleanUrl();
        if (viewMode === 'clean' && cleanSrc && image.src !== cleanSrc) image.src = cleanSrc;
      } else if (viewMode === 'rendered' || viewMode === 'split') {
        // A pending lettering render can finish after the user opens Mask.
        // Only refresh views that actually display the rendered preview.
        applySyncView(viewMode);
      }
      releaseUrl(previous);
      editor.draw();
      emitViewChange();
      note();
    }
    async function saveChanges(): Promise<void> {
      if (!onSave) {
        sessionOptions?.onMutate?.();
        return;
      }
      try {
        await onSave(await savedPage(page));
      } catch {
        notify('Trình duyệt chưa lưu được chỉnh sửa.', true);
      }
    }
    page.flush = () => {
      clearTimeout(previewTimer);
      rendering = rendering.catch(() => {}).then(commitPreview);
      void rendering.then(() => image.decode?.()).catch(() => {}).then(() => {
        if (page.entries === panel.entries || previewEntries === panel.entries) editor.settle();
      });
      return rendering;
    };
    if (onSave) page.flushOnClose = page.flush;
    page.renumber = next => {
      index = next;
      if (page.index !== undefined) page.index = next;
      panel.renumber();
      title.textContent = `Trang ${next + 1} · ${page.image.name}`;
      image.alt = `Trang ${next + 1}`;
    };
    page.close = () => {
      clearTimeout(previewTimer);
      page.flushOnClose?.().catch(() => {});
      entry.remove();
      releaseUrl(rawUrl);
      releaseUrl(previewUrl);
      if (cleanUrl) releaseUrl(cleanUrl);
    };
  }

  async function savedPage({
    entries,
    font,
    unplaced,
    clean,
    cleanKey,
    cleanupSkipped,
    sourceLang,
    language,
    keepScreentone,
    cleanupMode,
    cleanupStrategy,
    readingOrder,
    sfxMode,
    script,
    ocr,
    history,
    image,
    mask,
    scene,
  }: PageState): Promise<SavedPageData> {
    return {
      scene,
      entries,
      font,
      unplaced,
      clean,
      cleanKey,
      cleanupSkipped,
      ...(sourceLang && sourceLang !== 'ja' ? { sourceLang } : {}),
      language,
      keepScreentone,
      cleanupMode,
      ...(cleanupStrategy ? { cleanupStrategy } : {}),
      readingOrder,
      sfxMode,
      script,
      ocr,
      history,
      paint: await readPagePaint(image),
      mask: (await readPageMask?.(image)) ?? mask ?? undefined,
    };
  }

  function reset(): void {
    sessionGeneration++;
    for (const page of pages) page.flushOnClose?.().catch(() => {});
    for (const url of objectUrls) releaseUrl(url);
    pending = undefined;
    pages.length = 0;
    chapterMemory = createChapterMemory?.() ?? { characters: [], relations: [], recentTurns: [] };
  }

  return {
    cancelPending() {
      sessionGeneration++;
      pending = undefined;
    },
    lastPage() {
      return pages.at(-1);
    },
    get completed() {
      return pages.length;
    },
    setRetranslate(handler) {
      retranslateHandler = handler;
    },
    seedChapterMemory(memory) {
      chapterMemory = memory;
    },
    getChapterMemory() {
      return chapterMemory;
    },
    removePage(files, index) {
      if (!pages.every((page, position) => files[page.index ?? position] === page.image)) return;
      if (pending?.image === files[index]) pending = undefined;
      const position = pages.findIndex((page, i) => (page.index ?? i) === index);
      if (position >= 0) pages.splice(position, 1)[0].close?.();
      for (const [i, page] of pages.entries()) {
        if (page.index !== undefined && page.index > index) page.renumber?.(page.index - 1);
        else if (page.index === undefined && i >= position && position >= 0) page.renumber?.(i);
      }
    },
    async downloadPages(format, progress) {
      const files: Array<{ filename: string; image: Blob }> = [];
      for (const [index, page] of pages.entries()) {
        progress(`Đang đóng gói ${index + 1}/${pages.length}…`);
        if (format === 'png') await page.flush?.();
        const name = page.image.name.replace(/\.[^.]+$/, '').replace(/[\\/]/g, '_');
        files.push({
          filename: `${String((page.index ?? index) + 1).padStart(3, '0')}-${name}.${format}`,
          image: format === 'psd' ? await psdFor(page) : await pngFor(page),
        });
      }
      if (files.length) {
        download(await createRawChapterArchive(files), `lilyzono-${format}.zip`);
        trackFeatureUse(format === 'psd' ? 'export_psd_zip' : 'export_png_zip');
        trackUsage('export', { surface: 'studio', format: `${format}_zip`, page_count: files.length });
      }
    },
    async downloadCbz(filename, progress) {
      const files: Array<{ filename: string; image: Blob }> = [];
      for (const [index, page] of pages.entries()) {
        progress(`Đang đóng gói CBZ ${index + 1}/${pages.length}…`);
        await page.flush?.();
        files.push({
          filename: `${String((page.index ?? index) + 1).padStart(3, '0')}.png`,
          image: await pngFor(page),
        });
      }
      if (!files.length) return 0;
      const cleanBase = filename
        .trim()
        .replace(/[\\/:*?"<>|]+/g, '_')
        .replace(/\.(?:cbz|zip)$/i, '')
        .slice(0, 120) || 'lilyzono-chapter';
      download(await createRawChapterArchive(files), `${cleanBase}.cbz`);
      trackFeatureUse('reader_export_cbz');
      trackUsage('export', { surface: 'reader', format: 'cbz', page_count: files.length });
      return files.length;
    },
    async downloadPdf(filename, progress) {
      const pdfPages = [];
      for (const [index, page] of pages.entries()) {
        progress(`Đang chuyển trang sang PDF ${index + 1}/${pages.length}…`);
        await page.flush?.();
        pdfPages.push(await blobToJpegPage(await pngFor(page)));
      }
      if (!pdfPages.length) return 0;
      const cleanBase = filename
        .trim()
        .replace(/[\\/:*?"<>|]+/g, '_')
        .replace(/\.(?:cbz|zip|pdf)$/i, '')
        .slice(0, 120) || 'lilyzono-chapter';
      download(buildPdfFromJpegs(pdfPages), `${cleanBase}.pdf`);
      trackFeatureUse('export_pdf');
      trackUsage('export', { surface: 'reader', format: 'pdf', page_count: pdfPages.length });
      return pdfPages.length;
    },
    async downloadProject(progress) {
      for (const [index, page] of pages.entries()) {
        progress(`Đang lưu dự án ${index + 1}/${pages.length}…`);
        await page.flush?.();
      }
      if (pages.length) {
        download(await writeProject(pages), 'lilyzono.lzp');
        trackFeatureUse('save_project');
        trackUsage('export', { surface: 'studio', format: 'lzp', page_count: pages.length });
      }
    },
    async snapshotProject() {
      if (!pages.length) return null;
      for (const page of pages) await page.flush?.();
      const blob = await writeProject(pages);
      return { blob, pageCount: pages.length, firstPageName: pages[0].image.name, size: blob.size };
    },
    async restore(imported, results, progress, pageAction) {
      const gen = sessionGeneration;
      for (const [index, page] of imported.entries()) {
        progress(`Đang mở trang ${index + 1}/${imported.length}…`);
        if (!page.output) await updatePage(page, page.entries, page.font, progress);
        if (gen !== sessionGeneration) return;
      }
      reset();
      results.replaceChildren();
      for (const page of imported) {
        restorePagePaint(page.image, page.paint);
        restorePageMask?.(page.image, page.mask);
        showPage(page, page.index ?? pages.length, results, undefined, pageAction);
        pages.push(page);
      }
    },
    async showClean(images) {
      for (const page of pages) if (images.includes(page.image)) await page.showClean?.();
    },
    async exportPages() {
      const exported: PageState[] = [];
      for (const [i, page] of pages.entries()) {
        await page.flush?.();
        const paint = await readPagePaint(page.image);
        const mask = (await readPageMask?.(page.image)) ?? page.mask ?? null;
        exported.push({
          ...page,
          index: page.index ?? i,
          entries: page.entries.map(entry => ({
            ...entry,
            source: { ...entry.source },
            room: { ...entry.room },
            ...(entry.balloon ? { balloon: { ...entry.balloon } } : {}),
            ...(entry.panel ? { panel: { ...entry.panel } } : {}),
            ...(entry.polygon ? { polygon: entry.polygon.map(pt => [pt[0], pt[1]] as [number, number]) } : {}),
          })),
          cleanupSkipped: [...(page.cleanupSkipped ?? [])],
          ...(page.unplaced ? { unplaced: [...page.unplaced] } : {}),
          paint: paint ?? page.paint ?? null,
          mask,
          flush: undefined,
          flushOnClose: undefined,
          refreshFonts: undefined,
          showClean: undefined,
          renumber: undefined,
          close: undefined,
        });
      }
      return exported;
    },
    async downloadText() {
      for (const page of pages) await page.flush?.();
      const text = pages
        .filter(page => page.entries.length)
        .map(page =>
          [page.image.name, ...page.entries.map(item => `${item.ja}\n${item.translation}`)].join('\n\n'),
        )
        .join('\n\n');
      if (text) {
        const srcCode = pages[0].sourceLang && pages[0].sourceLang !== 'ja' ? pages[0].sourceLang : 'ja';
        download(
          new Blob([text], { type: 'text/plain;charset=utf-8' }),
          `lilyzono-${srcCode}-${pages[0].language}.txt`,
        );
        trackFeatureUse('export_text');
        trackUsage('export', { surface: 'studio', format: 'txt', page_count: pages.length });
      }
    },
    reset,
    async prepareLettering() {
      const drafts = new Map<File, TranslationOutput>();
      for (const page of pages) {
        await page.flush?.();
        if (page.entries.some(entry => entry.ja.trim() || entry.translation.trim())) {
          drafts.set(page.image, {
            entries: page.entries,
            unplaced: page.unplaced,
            font: page.font,
            language: page.language,
            ...(page.sourceLang && page.sourceLang !== 'ja' ? { sourceLang: page.sourceLang } : {}),
            clean: page.clean,
            scene: page.scene,
            cleanupSkipped: page.cleanupSkipped,
            script: page.script,
            ocr: page.ocr,
          });
        }
      }
      return drafts;
    },
    // Text removal after a scan works on the scanned regions, so the text that
    // was read, translated or corrected stays with the page. Pages scanned with
    // other settings, or without HighRes masks, are detected again.
    async prepareCleanup({ readingOrder = 'rtl', sfxMode = 'remove', sourceLang = 'ja' }) {
      const drafts = new Map<File, TranslationOutput>();
      for (const page of pages) {
        await page.flush?.();
        if (
          page.scene && !page.scene.base &&
          (page.readingOrder ?? 'rtl') === readingOrder &&
          (page.sfxMode ?? 'remove') === sfxMode &&
          (page.sourceLang ?? 'ja') === sourceLang &&
          page.entries.some(entry => entry.layoutModel === 'koharu-highres') &&
          page.entries.some(entry => entry.ja.trim() || entry.translation.trim())
        ) {
          drafts.set(page.image, {
            entries: page.entries,
            unplaced: page.unplaced,
            font: page.font,
            language: page.language,
            scene: page.scene,
            script: page.script,
            ocr: page.ocr,
          });
        }
      }
      return drafts;
    },
    async appendCleanup(
      image,
      {
        language,
        sourceLang,
        readingOrder = 'rtl',
        keepScreentone = true,
        cleanupStrategy = defaultCleanupStrategy(),
        sfxMode = 'remove',
        draft: scanned,
        pageIndex,
        reportFeature = trackFeatureUse,
      },
      results,
      progress,
    ) {
      const gen = sessionGeneration;
      const layoutDetector = cleanupLayoutDetector(cleanupStrategy);
      const draft = layoutDetector ? undefined : scanned;
      const reviewStartedAt =
        sfxMode === 'keep' || (sourceLang && sourceLang !== 'ja') ? undefined : Date.now();
      const page: PageState = {
        image,
        clean: null,
        entries: [],
        cleanupSkipped: [],
        ...(sourceLang && sourceLang !== 'ja' ? { sourceLang } : {}),
        language: draft?.language ?? language,
        keepScreentone,
        cleanupStrategy,
        readingOrder,
        cleanupMode: 'all',
        sfxMode,
        scene: draft?.scene,
        unplaced: draft?.unplaced,
        script: draft?.script,
        ocr: draft?.ocr,
        ...(pageIndex !== undefined ? { index: pageIndex } : {}),
        font: draft?.font || 'Arial',
      };
      const detected: DetectedLayoutEntry[] = draft?.entries ?? await detectLayout(
        image,
        readingOrder !== 'ltr',
        false,
        progress,
        reviewStartedAt,
        sfxMode,
        sourceLang,
        { prepareCleanup: !layoutDetector, cpuOnly: cleanupStrategy === 'medium', detector: layoutDetector },
      );
      if (gen !== sessionGeneration) return;
      let entries: DialogueEntry[] = detected.map(region => ({
        ...region,
        ja: region.ja ?? '',
        translation: region.translation ?? '',
      }));
      if (layoutDetector) {
        entries = await prepareImageScene(page, entries, progress, false);
        if (gen !== sessionGeneration) return;
      }
      await updatePage(page, entries, page.font, progress, reviewStartedAt);
      if (gen !== sessionGeneration) return;
      if (results) showPage(page, pageIndex ?? pages.length, results);
      pages.push(page);
      trackCleanup(page, 'cleanup_page', reportFeature);
      trackUsage('cleanup', {
        surface: surfaceOf(results),
        source_language: sourceLang ?? 'ja',
        page_count: 1,
      });
      sessionOptions?.onMutate?.();
    },
    async appendLettering(
      image,
      { language, keepScreentone = true, provider, draft, pageIndex, reportFeature = trackFeatureUse },
      results,
      progress,
    ) {
      const gen = sessionGeneration;
      await editorCore();
      const cached = cleanedPages.get(image);
      const known = cached?.entries;
      const result = provider ? await provider(image, progress, known) : draft;
      if (gen !== sessionGeneration) return;
      let entries = result?.entries ?? known ?? [];
      if (provider) entries = await applyGaiBang(image, entries);
      if (gen !== sessionGeneration) return;
      const background = provider ? cached ?? draft : draft ?? cached;
      const page: PageState = {
        image,
        index: pageIndex ?? pages.length,
        language: result?.language ?? language,
        keepScreentone,
        cleanupMode: 'typeset',
        scene: background?.scene,
        baseClean: background?.clean ?? null,
        baseSkipped: background?.cleanupSkipped,
        clean: background?.clean ?? null,
        cleanupSkipped: background?.cleanupSkipped ?? [],
        cleanKey: redrawPlan(entries, 'typeset').key,
        entries: [],
        font: result?.font || 'Arial',
        unplaced: result?.unplaced,
        script: result?.script,
        ocr: result?.ocr,
      };
      await updatePage(page, entries, page.font, progress);
      if (gen !== sessionGeneration) return;
      showPage(page, page.index!, results);
      pages.push(page);
      trackLettering(page, page.script ? 'typeset_script' : 'typeset_page', reportFeature);
      trackUsage('typeset', {
        surface: surfaceOf(results),
        target_language: page.language,
        page_count: 1,
      });
      sessionOptions?.onMutate?.();
    },
    async appendManual(image, results, index = pages.length, reportFeature = trackFeatureUse) {
      if (pages.some(page => page.index === index && page.image === image)) return;
      const gen = sessionGeneration;
      const page: PageState = {
        image,
        clean: null,
        entries: [],
        cleanupSkipped: [],
        keepScreentone: true,
        index,
        manual: true,
        cleanupStrategy: defaultCleanupStrategy(),
        language: 'vi',
        font: 'Arial',
      };
      await updatePage(page, [], page.font, () => {});
      if (gen !== sessionGeneration) return;
      showPage(page, index, results);
      pages.push(page);
      pages.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
      reportFeature('manual_workspace');
      sessionOptions?.onMutate?.();
    },
    async appendDetect(image, { language, sourceLang, keepScreentone = true, cleanupStrategy = defaultCleanupStrategy(), readingOrder = 'rtl', sfxMode = 'remove', pageIndex, reportFeature = trackFeatureUse }, results, progress) {
      const gen = sessionGeneration;
      const effectiveSourceLang: SourceLanguage = sourceLang ?? 'ja';
      const layoutDetector = cleanupLayoutDetector(cleanupStrategy);
      progress(t('dyn.process.prepDetect', 'Đang quét bóng thoại & đọc chữ…'));
      const regions = await detectLayout(image, readingOrder !== 'ltr', Boolean(layoutDetector), progress,
        undefined, sfxMode, effectiveSourceLang, { cpuOnly: cleanupStrategy === 'medium', detector: layoutDetector });
      if (gen !== sessionGeneration) return;
      const page: PageState = {
        image,
        clean: null,
        entries: regions.map(region => ({ ...region, translation: '' })),
        cleanupSkipped: [],
        ...(effectiveSourceLang !== 'ja' ? { sourceLang: effectiveSourceLang } : {}),
        language,
        keepScreentone,
        readingOrder,
        sfxMode,
        ocr: true,
        cleanupStrategy,
        ...(pageIndex !== undefined ? { index: pageIndex } : {}),
        font: 'Arial',
      };
      page.entries = await prepareImageScene(page, page.entries, progress, !layoutDetector);
      if (gen !== sessionGeneration) return;
      if (!layoutDetector) {
        const sources = await recognizeImageScene({ image, entries: page.entries, scene: page.scene!, sourceLang: effectiveSourceLang }, progress);
        const texts = new Map(sources.map(source => [source.id, source.text]));
        page.entries = page.entries.map(entry => ({ ...entry, ja: texts.get(entry.id!) ?? entry.ja }));
        if (gen !== sessionGeneration) return;
      }
      // Scan/OCR leaves the background intact.
      page.cleanKey = sceneRenderKey(page.scene!, page.entries);
      await updatePage(page, page.entries, page.font, progress);
      if (gen !== sessionGeneration) return;
      showPage(page, pageIndex ?? pages.length, results);
      pages.push(page);
      reportFeature('detect_ocr');
      trackUsage('detect_ocr', {
        surface: surfaceOf(results),
        source_language: effectiveSourceLang,
        target_language: language,
        page_count: 1,
      });
      sessionOptions?.onMutate?.();
    },
    async appendSaved(image, saved, results, progress, onSave, pageIndex) {
      const gen = sessionGeneration;
      const page: PageState = {
        ...saved,
        image,
        ...(pageIndex !== undefined ? { index: pageIndex } : {}),
      };
      await updatePage(page, page.entries, page.font, progress);
      if (gen !== sessionGeneration) return;
      restorePagePaint(image, page.paint);
      restorePageMask?.(image, page.mask);
      showPage(page, pageIndex ?? pages.length, results, onSave);
      pages.push(page);
    },
    async append(
      image,
      {
        language,
        sourceLang,
        instructions,
        provider,
        translationModel = 'index-translate-9b',
        apiKeyConfig,
        translationFeature = apiKeyConfig
          ? 'translate_api_key'
          : translationModel === 'hy-mt3'
            ? 'translate_hymt3'
            : translationModel === 'hy-mt3-vi'
              ? 'translate_hymt3_vi'
              : translationModel === 'jvr' || translationModel === 'jvr-lite' || translationModel === 'jvr-9-quality'
                ? 'translate_jvr'
                : 'translate_index',
        keepScreentone = true,
        cleanupStrategy = defaultCleanupStrategy(),
        readingOrder = 'rtl',
        sfxMode = 'remove',
        liveTab = false,
        signal,
        pageIndex,
        prefetchedRegions,
        onRecognized,
        onSave,
        reportFeature = trackFeatureUse,
      },
      results,
      progress,
    ) {
      const gen = sessionGeneration;
      const effectiveSourceLang: SourceLanguage = sourceLang ?? 'ja';
      const layoutDetector = cleanupLayoutDetector(cleanupStrategy);
      if (
        !provider &&
        !apiKeyConfig &&
        (effectiveSourceLang === 'ko' || effectiveSourceLang === 'zh') &&
        (translationModel === 'jvr' || translationModel === 'jvr-lite' || translationModel === 'jvr-9-quality' || translationModel === 'hy-mt3' || translationModel === 'hy-mt3-vi')
      ) {
        throw new Error(
          translationModel === 'jvr-9-quality'
            ? 'JVR 9 Quality chỉ hỗ trợ truyện tiếng Nhật (Manga). Với truyện Hàn (Manhwa) hoặc Trung (Manhua), hãy chọn Google Dịch, API Key hoặc Index-Translate 9B.'
            : translationModel === 'jvr-lite'
            ? 'JVR 7 Lite chỉ hỗ trợ truyện tiếng Nhật (Manga). Với truyện Hàn (Manhwa) hoặc Trung (Manhua), hãy chọn Google Dịch, API Key hoặc Index-Translate 9B.'
            : translationModel === 'jvr'
              ? 'JVR 7 chỉ hỗ trợ truyện tiếng Nhật (Manga). Với truyện Hàn (Manhwa) hoặc Trung (Manhua), hãy chọn Google Dịch, API Key hoặc Index-Translate 9B.'
              : 'Hy-MT3 chỉ hỗ trợ truyện tiếng Nhật (Manga). Với truyện Hàn (Manhwa) hoặc Trung (Manhua), hãy chọn Google Dịch, API Key hoặc Index-Translate 9B.',
        );
      }
      if (
        pending &&
        (pending.image !== image ||
          pending.language !== language ||
          (pending.sourceLang ?? 'ja') !== effectiveSourceLang ||
          pending.sfxMode !== sfxMode ||
          pending.readingOrder !== readingOrder ||
          pending.keepScreentone !== keepScreentone ||
          (pending.cleanupStrategy ?? 'safe') !== cleanupStrategy)
      ) {
        pending = undefined;
      }
      const page = (pending ??= {
        image,
        clean: null,
        entries: [],
        cleanupSkipped: [],
        ...(effectiveSourceLang !== 'ja' ? { sourceLang: effectiveSourceLang } : {}),
        language,
        keepScreentone,
        cleanupStrategy,
        readingOrder,
        sfxMode,
        ...(pageIndex !== undefined ? { index: pageIndex } : {}),
        font: 'Arial',
      });
      if (cleanupStrategy !== 'safe' && (!provider || ['translate_google', 'translate_bergamot'].includes(translationFeature)) && !apiKeyConfig && !page.recognized && !prefetchedRegions) {
        const detected = await detectLayout(image, readingOrder !== 'ltr', false, progress, undefined, sfxMode, effectiveSourceLang, { cpuOnly: cleanupStrategy === 'medium' });
        const layout = liveTab ? filterLiveTabRegions(detected, sfxMode) : detected;
        signal?.throwIfAborted();
        if (gen !== sessionGeneration) return;
        page.recognized = await prepareImageScene(page, layout.map(region => ({ ...region, translation: '' })), progress, false);
        const sources = await recognizeImageScene({ image, entries: page.recognized as DialogueEntry[], scene: page.scene!, sourceLang: effectiveSourceLang }, progress);
        signal?.throwIfAborted();
        if (gen !== sessionGeneration) return;
        const texts = new Map(sources.map(source => [source.id, source.text]));
        page.recognized = page.recognized.map(region => ({ ...region, ja: texts.get(region.id!) ?? region.ja }));
      }
      if (!provider && pageIndex !== undefined) {
        await editorCore();
        signal?.throwIfAborted();
        if (gen !== sessionGeneration) return;
      }
      const contextPages = provider ? pages : previousChapterPages(pages, pageIndex);
      if (provider) {
        page.translated ??= await provider(image, progress, page.recognized ?? prefetchedRegions);
      } else if (apiKeyConfig && effectiveSourceLang !== 'ja') {
        const {
          encodeBlobForVision,
          isVisionCapableApiConfig,
          translatePageWithVisionApi,
          translateWithApiKey,
          VisionUnsupportedError,
        } = await import('../translation/api-key.js');
        let triedVision = false;
        if (!page.translated && apiKeyConfig.sendImage !== false && isVisionCapableApiConfig(apiKeyConfig)) {
          if (!page.recognized) {
            if (prefetchedRegions) {
              page.recognized = prefetchedRegions;
            } else {
              progress('Đang nhận diện bóng thoại…');
              page.recognized = await detectLayout(
                image,
                readingOrder !== 'ltr',
                false,
                progress,
                undefined,
                sfxMode,
                effectiveSourceLang,
                { cpuOnly: cleanupStrategy === 'medium', detector: layoutDetector },
              );
            }
          }
          if (gen !== sessionGeneration) return;
          const visionImage = await encodeBlobForVision(image);
          if (visionImage) {
            onRecognized?.(page.recognized);
            try {
              const visionRes = await translatePageWithVisionApi({
                image,
                visionImage,
                detectedRegions: page.recognized,
                language,
                sourceLang: effectiveSourceLang,
                sfxMode,
                instructions,
                progress,
                pages: contextPages,
                config: apiKeyConfig,
                chapterMemory,
                pageIndex: pageIndex ?? pages.length,
              });
              if (gen !== sessionGeneration) return;
              page.recognized = visionRes.entries;
              page.translated = { entries: visionRes.entries, ocr: true };
              triedVision = true;
            } catch (error) {
              if (!(error instanceof VisionUnsupportedError)) throw error;
            }
          }
        }
        if (!page.translated && !triedVision) {
          // Text-only engines may already have OCR from the reader. A vision-only
          // layout has no text and must still fall back to real recognition.
          page.recognized ??= prefetchedRegions;
          if (!page.recognized || !page.recognized.some(region => region.ja.trim())) {
            progress('Đang chuẩn bị nhận diện và OCR…');
            page.recognized = await readJapaneseLayout(
              image,
              progress,
              readingOrder !== 'ltr',
              undefined,
              sfxMode,
              effectiveSourceLang,
              false,
              undefined,
              cleanupStrategy === 'medium',
              layoutDetector,
            );
          }
          if (gen !== sessionGeneration) return;
          onRecognized?.(page.recognized);
          page.translated = await translateWithApiKey(page.recognized, {
            language,
            sourceLang: effectiveSourceLang,
            instructions,
            progress,
            pages: contextPages,
            config: apiKeyConfig,
            image,
            chapterMemory,
            pageIndex: pageIndex ?? pages.length,
          });
        }
      } else if (!page.recognized) {
        if (prefetchedRegions) {
          page.recognized = prefetchedRegions;
        } else {
          progress('Đang chuẩn bị nhận diện và OCR…');
          const reviewAt =
            sfxMode === 'keep' || effectiveSourceLang !== 'ja' ? undefined : Date.now();
          page.recognized = await readJapaneseLayout(
            image,
            progress,
            readingOrder !== 'ltr',
            reviewAt,
            sfxMode,
            effectiveSourceLang,
            liveTab,
            signal,
            cleanupStrategy === 'medium',
            layoutDetector,
          );
        }
      }
      if (gen !== sessionGeneration) return;
      if (!page.translated) {
        if (cleanupStrategy !== 'safe' && page.recognized) {
          page.recognized = await prepareImageScene(page, page.recognized.map(region => ({ ...region, translation: '' })), progress, false);
          if (gen !== sessionGeneration) return;
        }
        if (apiKeyConfig) {
          onRecognized?.(page.recognized!);
          const { translateWithApiKey } = await import('../translation/api-key.js');
          page.translated = await translateWithApiKey(page.recognized!, {
            language,
            sourceLang: effectiveSourceLang,
            instructions,
            progress,
            pages: contextPages,
            config: apiKeyConfig,
            image,
            chapterMemory,
            pageIndex: pageIndex ?? pages.length,
          });
        } else {
          const { translateIndexPage } = await import('../translation/index-page.js');
          page.translated = await translateIndexPage(page.recognized!, {
            language,
            sourceLang: effectiveSourceLang,
            instructions,
            progress,
            pages: contextPages,
            translationModel,
            signal,
          });
        }
      }
      if (gen !== sessionGeneration) return;
      page.unplaced = page.translated.unplaced;
      page.script = page.translated.script === true;
      page.ocr = !provider || page.translated.ocr === true;
      progress('Đang dựng trang đã dàn chữ…');
      page.styled ??= await applyGaiBang(image, sfxMode === 'keep'
        ? page.translated.entries.filter(entry => entry.kind !== 'free_text' || entry.manual || entry.polygon)
        : page.translated.entries);
      if (gen !== sessionGeneration) return;
      if (layoutDetector && !page.scene) {
        page.styled = await prepareImageScene(page, page.styled, progress, false);
        if (gen !== sessionGeneration) return;
      }
      await updatePage(page, page.styled, page.font, progress, undefined, liveTab);
      if (gen !== sessionGeneration) return;
      if (results) showPage(page, pageIndex ?? pages.length, results, onSave);
      pending = undefined;
      pages.push(page);
      if (page.ocr) reportFeature('ocr');
      if (page.clean) trackCleanup(page, 'cleanup_auto', reportFeature);
      trackLettering(page, page.script ? 'typeset_script' : translationFeature, reportFeature);
      trackUsage(page.script ? 'typeset' : 'translate', {
        surface: liveTab ? 'live_tab' : surfaceOf(results),
        provider: page.script ? 'script' : translationFeature.replace(/^translate_/, ''),
        source_language: page.sourceLang ?? 'ja',
        target_language: page.language,
        page_count: 1,
      });
      if (onSave) {
        try {
          await onSave(await savedPage(page));
        } catch {
          progress('Đã dàn chữ, nhưng trình duyệt chưa lưu được vào lịch sử.');
        }
      } else {
        sessionOptions?.onMutate?.();
      }
    },
  };
}
