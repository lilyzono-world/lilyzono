import { pictureBlob } from '../core/picture-blob.js';
import { thinkingProgress } from '../thinking-progress.js';
import { localize, onUiLanguageChange, setLabel, t, tf } from '../i18n.js';
import type { ChapterArchiveEntry } from '../project/archive.js';
import { saveFolder } from '../project/save-folder.js';
import {
  cleanJapanesePage,
  detectKoharuMask,
  detectLayout,
  inpaintKoharuMask,
  readJapaneseLayout,
  runSceneStage,
  recognizeImageScene,
  saveImageSceneMask,
} from '../page-worker/japanese-page.js';
import { readsPicture } from '../translation/api-providers.js';
import { refuseLanguage } from '../translation/japanese-only.js';
import { languageOfPage } from '../ocr/source-scripts.js';
import { type ChapterPronounMemory, createChapterMemory, previousChapterPages } from '../translation/pronoun-memory.js';
import { blobToJpegPage, buildPdfFromJpegs } from '../project/pdf-export.js';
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
  type SourceLanguage,
  type TargetLanguage,
  type TranslationOutput,
  type TypesetSettings,
} from '../types/domain.js';
import { pixelBox } from '../core/geometry.js';
import { maskBounds } from '../cleanup/cleanup-mask.js';
import { createDialogueInspector, type DialogueInspectorHandle } from './dialogue-inspector.js';
import { applyGaiBang, applyInk } from '../lettering/gai-bang.js';
import { type DialogueFontChange, withDialogueFont } from '../lettering/preset-fonts.js';
import { addPagePaint, computeRegionContrast, renderPage } from '../lettering/lettering.js';
import { readPageMask, restorePageMask, setupMaskEditor } from './mask-editor.js';
import { readPagePaint, restorePagePaint, setupPagePaint } from './page-paint.js';
import { writeProject } from '../project/project.js';
import { writePsd } from '../project/psd.js';
import { comparePicture, type CompareLayout } from './compare-picture.js';
import { setupCompareView } from './compare-view.js';
import { completedStages, editorIssuePositions, hasVisibleTranslation, matchesLayoutSettings, type LayoutSettings, type PageQualitySnapshot } from '../quality/quality-check.js';
import { captureSeriesStyle, type SeriesStylePreset } from '../quality/quality-presets.js';
import { setupRoomEditor } from './room-editor.js';
import { hasBlockGeometry, blockGeometry, commitScene, composeScene, emptyScene, identifyBlocks, replaceScene, sceneBlock, sceneRenderKey, travelScene, writableEntries } from '../project/image-scene.js';
import { cleanupLayoutDetector, defaultCleanupStrategy, FAST, LIGHT_CLEANUP, runsOnProcessor } from '../cleanup/cleanup-version.js';
import { paperPatches } from '../cleanup/paper-patches.js';
import { insertInReadingOrder, keepOwnBoxes } from '../cleanup/probes.js';
import { editorCore } from '../core/wasm.js';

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
    // The fast mode finds no letters by itself, only in an area the user has drawn.
    return (entry.polygon || (!entry.manual && page.cleanupStrategy !== FAST)) && (!block || (page.cleanKey === undefined && !hasBlockGeometry(block, entry)));
  });
  if (detect && missing.length) {
    const blocks = await runSceneStage('detect', { image: page.image, entries, scene, ids: missing.map(entry => entry.id!), cpuOnly: runsOnProcessor(page.cleanupStrategy) }, progress);
    scene = commitScene(scene, blocks, 'Tách mask');
  }
  page.scene = scene;
  return entries.map(({ layoutMask: _mask, layoutSource: _source, ...entry }) => entry);
}

const sameBox = (a: NormalizedBox, b: NormalizedBox): boolean =>
  a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom;

/**
 * The lines with the space their text was drawn in, such as the whole balloon. An edit and a redraw both make
 * new objects of a line, so it is found by its id. One whose box was moved has its own box until it is drawn.
 */
export function drawnRooms(entries: DialogueEntry[], { entries: drawn, expandedRooms }: Pick<PageState, 'entries' | 'expandedRooms'>): DialogueEntry[] {
  if (!expandedRooms) return entries;
  return entries.map(entry => {
    const same = drawn.includes(entry) ? entry : drawn.find(other => other.id !== undefined && other.id === entry.id && sameBox(other.room, entry.room));
    const room = same && expandedRooms.get(same);
    return room ? { ...entry, room } : entry;
  });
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
  /** The language the page is translated into. */
  readonly language: TargetLanguage;
  readonly dialogueEntries: ReadonlyArray<Readonly<DialogueEntry>>;
  /** Lines of a loaded translation that have no box yet. */
  readonly unplacedLines: ReadonlyArray<string>;
  readonly selectedDialogue: number;
  readonly hasPaintLayer: boolean;
  selectDialogue(index: number, focus?: boolean): void;
  selectDialogueText: DialogueInspectorHandle['selectText'];
  selectUnplacedLine(index: number): void;
  editLines: DialogueInspectorHandle['editLines'];
  /** Takes back what `editLines` did under this group, on every page that has nothing newer. */
  undoGroup(group: string): { changed: number; later: number };
  getQualitySnapshot(): PageQualitySnapshot;
  captureSeriesStyle(): SeriesStylePreset;
  applySeriesStyle(preset: SeriesStylePreset): void;
  readonly viewMode: PageViewMode;
  /** The steps this page has been through, with the settings it was made with. */
  readonly completedStages: NonNullable<PageState['completedStages']>;
  readonly hasCleanLayer: boolean;
  readonly boxesVisible: boolean;
  readonly hasMask: boolean;
  readonly canUndoMask: boolean;
  readonly canRedoMask: boolean;
  readonly canUndoClean: boolean;
  refresh(): Promise<void>;
  selectTool(next: PageTool, settings?: { size(): number; color(): number; setColor?: (hex: string) => void }): Promise<void>;
  setViewMode(next: PageViewMode): Promise<void>;
  setBoxesVisible(visible: boolean): void;
  /** Undoes or redoes a brush or mask stroke while its tool or view is open, and otherwise an edit of the lines. */
  travel(name: 'undo' | 'redo'): boolean;
  canTravel(name: 'undo' | 'redo'): boolean;
  /** Selects no line, leaves the box tool and hides the boxes. False when none of them was on screen. */
  deselect(): boolean;
  toggleCompare(): boolean;
  /** Show the original for as long as a key is held, without leaving the current view or tool. */
  peekOriginal(on: boolean): void;
  /** Move the divider of the comparison. False when the page is not being compared. */
  moveCompare(key: string, large: boolean): boolean;
  /** Back to the result. False when the page is not being compared. */
  endCompare(): boolean;
  saveComparison(layout: CompareLayout): Promise<void>;
  autoDetectMask(): Promise<void>;
  fillMaskFromBoxes(): boolean;
  setMaskOpacity(opacity: number): void;
  dilateMask(radius?: number): Promise<boolean>;
  erodeMask(radius?: number): Promise<boolean>;
  undoMask(): boolean;
  redoMask(): boolean;
  undoCleanLayer(): Promise<boolean>;
  clearMask(): void;
  applyMaskInpaint(): Promise<void>;
}

const pageEditors = new WeakMap<HTMLElement, PageEditorHandle>();
const pageInspectors = new WeakMap<PageState, DialogueInspectorHandle>();
const cleanedPages = new WeakMap<Blob, LayoutSettings & Pick<PageState, 'entries' | 'clean' | 'cleanupSkipped' | 'scene'>>();

function rememberCleanedPage(page: PageState): void {
  if (page.cleanupMode !== 'all') return;
  const { entries, clean, cleanupSkipped, scene, readingOrder, sfxMode, sourceLang } = page;
  cleanedPages.set(page.image, { entries, clean, cleanupSkipped, scene, readingOrder, sfxMode, sourceLang });
}
export const getPageEditor = (entry?: HTMLElement | null): PageEditorHandle | undefined =>
  entry ? pageEditors.get(entry) : undefined;

/** What undo or redo did to a step made on several pages at once. */
export function groupMessage(name: 'undo' | 'redo', changed: number, later: number): string {
  const done = name === 'undo'
    ? tf('dyn.session.groupUndone', 'Đã hoàn tác trên {count} trang.', { count: changed })
    : tf('dyn.session.groupRedone', 'Đã làm lại trên {count} trang.', { count: changed });
  return later
    ? `${done} ${tf('dyn.session.groupLater', '{count} trang đã sửa thêm nên giữ nguyên, hãy hoàn tác riêng trên trang đó.', { count: later })}`
    : done;
}

function status(element: HTMLElement, message: string, error = false): void {
  element.textContent = localize(message);
  element.dataset.error = String(error);
  element.hidden = !message;
}

/** Release backing memory for temporary offscreen canvases immediately after PNG encoding. */
function releaseCanvas(target: HTMLCanvasElement): void {
  target.width = 0;
  target.height = 0;
}

export function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.download = filename;
  anchor.href = url;
  anchor.hidden = true;
  document.body?.append?.(anchor);
  anchor.click();
  anchor.remove?.();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Whether the search for faint Japanese lettering is worth it. */
const mayBeJapanese = (sourceLang: SourceLanguage | undefined): boolean => !sourceLang || sourceLang === 'ja' || sourceLang === 'auto';

function isNonJapanesePage(
  sourceLang: SourceLanguage | undefined,
  entries: ReadonlyArray<{ ja: string }>,
): boolean {
  // A page nobody has read yet is treated as Japanese, as it would be with that chosen.
  const language = languageOfPage(sourceLang, entries);
  return language !== 'ja' && language !== 'auto';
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

async function updatePage(
  page: PageState,
  entries: DialogueEntry[],
  font: string,
  progress: ProgressCallback,
  reviewStartedAt?: number,
): Promise<void> {
  await editorCore();
  if (page.scene || page.cleanupStrategy === 'koharu' || page.cleanupStrategy === 'medium' || page.cleanupStrategy === FAST) {
    const keepEffects = page.sfxMode === 'keep' && page.cleanupMode !== 'typeset';
    if (keepEffects) entries = entries.filter(entry => entry.kind !== 'free_text' || entry.manual || entry.polygon);
    const automatic = page.cleanKey === undefined && page.cleanupMode !== 'typeset';
    const highres = entries.some(entry => entry.layoutModel === 'koharu-highres');
    const fast = automatic && page.cleanupStrategy === FAST;
    entries = await prepareImageScene(page, entries, progress, !automatic || (highres && !fast));
    let scene = page.scene!;
    // Native HighRes masks are already fitted. Older projects still use the
    // safe pipeline; typography edits only compose the resulting saved patches.
    if (fast && !scene.base) {
      const plan = redrawPlan(entries, page.cleanupMode, false, keepEffects);
      const chosen = plan.indices.flatMap((index, at) => sceneBlock(scene, entries[index])?.locked ? [] : [{ entry: entries[index], region: plan.regions[at] }]);
      const patches = await paperPatches(page.image, chosen.map(({ region }) => region));
      scene = commitScene(scene, chosen.map(({ entry }, index) => ({
        id: entry.id!, geometry: blockGeometry(entry), ...patches[index], status: patches[index] ? 'cleaned' as const : 'needs-mask' as const,
      })), 'Phủ nền siêu tốc');
    } else if (automatic && !scene.base && highres) {
      const plan = redrawPlan(entries, page.cleanupMode, !keepEffects && page.ocr === true && !page.cleanupMode, keepEffects);
      const ids = plan.indices.flatMap(index => {
        const entry = entries[index], block = sceneBlock(scene, entry);
        return block?.mask && !block.locked && hasBlockGeometry(block, entry) ? [entry.id!] : [];
      });
      if (ids.length) {
        const blocks = await runSceneStage('inpaint', { image: page.image, entries, scene, ids, keepScreentone: page.keepScreentone, cpuOnly: runsOnProcessor(page.cleanupStrategy) }, progress);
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
        const result = await cleanJapanesePage(page.image, regions, progress, page.keepScreentone, reviewAt, 'safe', false, true, protectedBoxes);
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
        entries = insertInReadingOrder(entries.filter(entry => !rejected.has(entry.id)), added, page.readingOrder !== 'ltr');
      }
    }
    const cleanKey = sceneRenderKey(scene, entries);
    const clean = page.cleanKey === cleanKey && page.clean ? page.clean : await composeScene(scene, entries);
    const cleanupSkipped = entries.flatMap((entry, index) => {
      const block = sceneBlock(scene, entry);
      return !scene.base && (!block?.cleanup || block.status === 'needs-mask' || !hasBlockGeometry(block, entry)) && !entry.manual ? [index + 1] : [];
    });
    const { preview, overflow, expandedRooms, fonts } = await renderPage({ image: page.image, clean, entries, language: page.language,
      uniform: page.keepScreentone, cleanupSkipped, cleanupMode: page.cleanupMode, cleanupStrategy: page.cleanupStrategy, scene }, font);
    let output: Blob;
    try { output = await pictureBlob(preview); } finally { releaseCanvas(preview); }
    Object.assign(page, { entries, scene, font, clean, cleanKey, cleanupSkipped, output, overflow, expandedRooms, drawnFonts: fonts });
    rememberCleanedPage(page);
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
  let cleanupKey = key;
  const legacyKeys = [
    indices.join(','),
    JSON.stringify(regions.map(region => (region.polygon ? region : region.source))),
  ];
  let clean = page.clean;
  let cleanupSkipped = page.cleanupSkipped ?? [];
  if (
    page.cleanKey !== key &&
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
        ? await cleanJapanesePage(page.image, regions, progress, page.keepScreentone, reviewStartedAt)
        : null;
    clean = result?.overlay ?? null;
    if (result?.added?.length || result?.rejected?.length) {
      const workerEntries = [...indices.map(index => entries[index]), ...result.added];
      const skipped = new Set(result.skipped.map(index => workerEntries[index]));
      const keptOriginals = new Set((result.rejected ?? []).map(index => workerEntries[index]));
      entries = entries.filter(entry => !keptOriginals.has(entry));
      entries = insertInReadingOrder(entries, result.added, page.readingOrder !== 'ltr');
      cleanupSkipped = entries.flatMap((entry, index) => (skipped.has(entry) ? [index + 1] : []));
      cleanupKey = redrawPlan(entries, page.cleanupMode, cleanEffects, keepEffects).key;
    } else {
      cleanupSkipped = result?.skipped.map(index => indices[index] + 1) ?? [];
    }
    if (page.baseClean) {
      if (clean) {
        const painted = await addPagePaint(page.baseClean, clean);
        try {
          clean = await pictureBlob(painted);
        } finally {
          releaseCanvas(painted);
        }
      } else clean = page.baseClean;
      cleanupSkipped = [...new Set([...(page.baseSkipped ?? []), ...cleanupSkipped])];
    }
  }
  const { preview, overflow, expandedRooms, fonts } = await renderPage(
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
    output = await pictureBlob(preview);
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
    drawnFonts: fonts,
  });
  rememberCleanedPage(page);
}

function button(text: string, action: string): HTMLButtonElement {
  const control = document.createElement('button');
  control.dataset.action = action;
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

/** The picture of a page that was never opened. A PNG stays the file it is. */
async function originalPng(image: File): Promise<Blob> {
  if (image.type === 'image/png') return image;
  const bitmap = await createImageBitmap(image);
  const canvas = document.createElement('canvas');
  try {
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
    return await pictureBlob(canvas);
  } finally {
    bitmap.close();
    releaseCanvas(canvas);
  }
}

async function pngFor(page: PageState, paint?: Blob | null): Promise<Blob> {
  const layer = paint === undefined ? await readPagePaint(page.image) : paint;
  const output = page.output ?? await originalPng(page.image);
  if (!layer) return output;
  const painted = await addPagePaint(output, layer);
  try {
    return await pictureBlob(painted);
  } finally {
    releaseCanvas(painted);
  }
}

type RetranslateHandler = (
  entries: ReadonlyArray<DialogueEntry>,
  pages: ReadonlyArray<PageState>,
  progress: ProgressCallback,
  extraInstruction?: string,
  pageImage?: Blob,
) => Promise<string[]>;

export interface TypesetSession {
  readonly completed: number;
  /** Some dialogue has its translation. */
  readonly translated: boolean;
  setRetranslate?(handler: RetranslateHandler): void;
  getChapterMemory?(): ChapterPronounMemory;
  removePage(files: ReadonlyArray<File>, index: number): void;
  /** Saves the pages as files in a new folder and returns where it is. */
  savePages(format: 'png' | 'psd', progress: ProgressCallback): Promise<string>;
  downloadPdf(filename: string, progress: ProgressCallback): Promise<number>;
  downloadProject(progress: ProgressCallback): Promise<void>;
  snapshotProject(): Promise<{ blob: Blob; pageCount: number; firstPageName: string; size: number } | null>;
  restore(imported: PageState[], results: HTMLElement, progress: ProgressCallback): Promise<void>;
  downloadText(): Promise<boolean>;
  reset(): void;
  clearPending(): void;
  exportPages(): Promise<PageState[]>;
  prepareLettering(settings?: LayoutSettings): Promise<Map<File, TranslationOutput>>;
  prepareScans(settings: LayoutSettings): Promise<Map<File, TranslationOutput>>;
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
    index: number,
    language: TargetLanguage,
  ): Promise<void>;
  appendDetect(
    image: File,
    settings: TypesetSettings,
    results: HTMLElement,
    progress: ProgressCallback,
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

interface TypesetSessionOptions {
  onMutate?: () => void;
  /** All pages of the set, for exports. */
  files?: () => ReadonlyArray<File>;
  /** Names and terms to save with the project. */
  glossary?: () => string;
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
  document.addEventListener('lilyzono:dialogue-font', event => {
    const { from, to } = (event as CustomEvent<DialogueFontChange>).detail;
    fontRevision++;
    for (const page of pages) {
      const panel = pageInspectors.get(page);
      if (panel?.replaceFont(from, to)) continue;
      if (!panel) page.entries = withDialogueFont(page.entries, from, to) ?? page.entries;
      // A line without a font of its own is only drawn anew.
      page.refreshFonts?.();
    }
  });

  let drawing: Promise<void> = Promise.resolve();
  /** Pages out of sight are drawn one at a time. A change to a whole chapter would keep the pictures of all of them in memory. */
  function drawInTurn(draw: () => Promise<void>): Promise<void> {
    const drawn = drawing.then(draw);
    drawing = drawn.catch(() => {});
    return drawn;
  }

  /** Undoes or redoes a step that was made on several pages at once, wherever nothing was edited after it. */
  function travelGroup(name: 'undo' | 'redo', group: string): { changed: number; later: number } {
    const results = pages.map(page => pageInspectors.get(page)?.travelGroup(name, group));
    return {
      changed: results.filter(result => result === 'moved').length,
      later: results.filter(result => result === 'later').length,
    };
  }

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
    exportLabel.className = 'btn btn-secondary';
    exportLabel.textContent = t('dyn.session.exportMenu', 'Xuất và lớp ảnh');
    const outputActions = document.createElement('div');
    outputActions.className = 'page-output-actions';
    outputActions.append(savePng, savePsd);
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
        blob = await pictureBlob(composited);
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
    const closing = new AbortController();
    const panel = createDialogueInspector(page, {
      closed: closing.signal,
      notify,
      onChange() {
        entry.dispatchEvent?.(new Event('lilyzono:page-dialogue', { bubbles: true }));
        if (viewMode === 'split') applySyncView('rendered');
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
      onGroupTravel(name, group) {
        const before = panel.entries;
        const { changed, later } = travelGroup(name, group);
        if (panel.entries !== before && changed === 1 && !later) return;
        void page.flush?.().then(() => notify(groupMessage(name, changed, later)));
      },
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
      const label = setLabel(document.createElement('summary'), 'Xử lý từng khối');
      const scope = document.createElement('select');
      scope.dataset.i18nAria = '';
      scope.dataset.i18nAriaVi = 'Phạm vi xử lý ảnh';
      scope.setAttribute('aria-label', localize(scope.dataset.i18nAriaVi));
      for (const [value, text] of [['selected', 'Vùng đang chọn'], ['page', 'Cả trang']]) {
        const option = setLabel(document.createElement('option'), text); option.value = value; scope.append(option);
      }
      const controls = document.createElement('div');
      controls.className = 'workspace-actions';
      const info = setLabel(document.createElement('p'), 'Tách mask → kiểm tra / chỉnh mask → xóa chữ. Đọc lại và dịch lại dùng cùng khối. Khóa vùng để giữ kết quả khi chạy lại.');
      sceneTools.append(label, info, scope, controls); actions.append(sceneTools);
      const stateLine = document.createElement('p');
      stateLine.setAttribute('role', 'status'); sceneTools.append(stateLine);
      updateSceneTools = () => {
        const selected = panel.entries[panel.selected], block = selected && sceneBlock(page.scene, selected);
        const state = !block ? 'Chưa có mask' : !hasBlockGeometry(block, selected) ? 'Khung nguồn đã đổi · cần tách lại mask'
          : block.status === 'needs-mask' ? 'Cần kiểm tra / chỉnh mask' : block.cleanup ? 'Đã xóa chữ' : block.mask ? 'Có mask · chưa xóa chữ' : 'Cần chỉnh mask';
        stateLine.textContent = localize(!selected ? 'Chọn vùng chữ trên ảnh.'
          : block?.locked ? `Vùng ${panel.selected + 1} · ${state} · Đã khóa` : `Vùng ${panel.selected + 1} · ${state}`);
      };
      updateSceneTools();
      let busy = false;
      const invoke = (text: string, name: string, run: (ids: string[], scene: NonNullable<PageState['scene']>) => Promise<void>) => {
        const control = setLabel(button(text, name), text); controls.append(control);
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
        notify(`${next.label} · đã lưu theo từng khối.`);
      };
      for (const [stage, text] of [['detect', 'Tách lại mask'], ['inpaint', 'Xóa chữ']] as const) {
        invoke(text, `scene_${stage}`, async (ids, scene) => {
          if (!writableEntries(scene, panel.entries, ids).length) throw new Error('Các vùng đã chọn đang khóa.');
          const before = panel.entries;
          const blocks = await runSceneStage(stage, { image: page.image, entries: before, scene, ids, keepScreentone: page.keepScreentone, cpuOnly: runsOnProcessor(page.cleanupStrategy) }, thinkingProgress(notify));
          if (panel.entries !== before) throw new Error('Vùng chữ đã thay đổi. Hãy chạy lại thao tác.');
          await publish(scene, commitScene(scene, blocks, text));
        });
      }
      invoke('Đọc lại chữ gốc', 'scene_recognize', async (ids, scene) => {
        const before = panel.entries;
        const sources = await recognizeImageScene({ image: page.image, entries: before, scene, ids, sourceLang: languageOfPage(page.sourceLang, before) }, thinkingProgress(notify));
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
        const blocks = await runSceneStage('inpaint', { image: page.image, entries: before, scene, ids, keepScreentone: page.keepScreentone, cpuOnly: runsOnProcessor(page.cleanupStrategy) }, thinkingProgress(notify));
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
      if (page.overflow?.length) warnings.push(`Chữ chưa vừa khung ở vùng ${page.overflow.join(', ')}.`);
      if (page.cleanupSkipped.length) {
        const regions = page.cleanupSkipped.join(', ');
        warnings.push(page.scene ? `Vùng chưa có nền sạch để dàn bản dịch: ${regions}.` : `Chưa tách được nét chữ ở vùng ${regions}.`);
      }
      notify(warnings.map(localize).join(' '), warnings.length > 0);
    }
    function useTool(next: PageTool): void {
      tool = next;
      entry.dispatchEvent?.(new Event('lilyzono:page-tool', { bubbles: true }));
    }
    const editor = setupRoomEditor(image, {
      closed: closing.signal,
      rooms: () => drawnRooms(panel.entries, page),
      selected: () => panel.selected,
      choose: (idx, focus) => panel.choose(idx, focus, false),
      change: panel.changeRoom,
      add: panel.add,
      action: name => void (name === 'remove' ? panel.action(name) : travel(name)),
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
    editor.setBoxesVisible(Boolean(page.manual) || Boolean(page.ocr) || page.entries.length > 0);
    const compare = setupCompareView(editor.frame, rawUrl);
    let peeking = false;
    const paint = setupPagePaint(image, editor.frame, page.image, notify, saveChanges, () => emitViewChange());
    const mask = setupMaskEditor(image, editor.frame, page.image, notify, () => emitViewChange(), saveChanges);
    /** The strokes that undo or redo would take next, if it is their turn. */
    function strokes(name: 'undo' | 'redo'): Pick<typeof paint, 'undo' | 'redo'> | undefined {
      const painting = tool === 'brush' || tool === 'erase' || tool === 'clone';
      return [viewMode === 'mask' && mask, painting && paint].find(layer =>
        layer && (name === 'undo' ? layer.canUndo : layer.canRedo)) || undefined;
    }
    function travel(name: 'undo' | 'redo'): boolean {
      return strokes(name)?.[name]() ?? panel.action(name);
    }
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
      get language() { return page.language; },
      get dialogueEntries() { return panel.entries; },
      get unplacedLines() { return panel.unplaced; },
      get selectedDialogue() { return panel.selected; },
      get hasPaintLayer() { return paint.hasLayer; },
      selectDialogue(i, focus = true) {
        if (panel.entries[i]) panel.choose(i, focus);
      },
      selectDialogueText: panel.selectText,
      editLines: panel.editLines,
      undoGroup: group => travelGroup('undo', group),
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
        return captureSeriesStyle(panel.font, (panel.entries[panel.selected] ?? panel.entries[0])?.style);
      },
      applySeriesStyle(preset) {
        // The normal inspector commit retains undo history and schedules preview/draft updates.
        panel.applyBatchStyle(preset.style, preset.font);
      },
      get viewMode() {
        return viewMode;
      },
      get completedStages() {
        return completedStages(page, page);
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
      get canUndoClean() {
        return cleanHistory.length > 0;
      },
      refresh: () => paint.refresh().catch(error => notify(error instanceof Error ? error.message : String(error), true)),
      travel,
      canTravel: name => Boolean(strokes(name)) || (name === 'undo' ? panel.canUndo : panel.canRedo),
      deselect() {
        if (tool && tool !== 'room') return false;
        const shown = tool === 'room' || editor.boxesVisible;
        editor.closeInlineEditor();
        editor.deactivate();
        panel.choose(-1, false, false);
        editor.setBoxesVisible(false);
        if (tool) useTool(undefined);
        return shown;
      },
      toggleCompare() {
        const nextRaw = viewMode !== 'original';
        if (nextRaw) {
          editor.deactivate();
          paint.mode(undefined);
          mask.mode(undefined);
          useTool(undefined);
        }
        applySyncView(nextRaw ? 'original' : 'rendered');
        return nextRaw;
      },
      peekOriginal(on) {
        peeking = on;
        // A page that changed to the original meanwhile stays covered until it can be drawn.
        const drawn = !on && viewMode === 'original' ? image.decode?.() : undefined;
        void Promise.resolve(drawn).catch(() => {}).then(() => compare.peek(peeking));
      },
      moveCompare: (key, large) => compare.move(key, large),
      endCompare() {
        if (viewMode !== 'split') return false;
        applySyncView('rendered');
        return true;
      },
      async saveComparison(layout) {
        const { percent } = compare;
        await page.flush?.();
        const picture = await comparePicture(page.image, await pngFor(page), layout, percent);
        try {
          download(await pictureBlob(picture), `${stem}-${page.language}-compare.png`);
        } finally {
          releaseCanvas(picture);
        }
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
          // With no line selected and the boxes hidden the tool would show nothing to edit.
          if (panel.selected < 0) editor.setBoxesVisible(true);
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
        notify(t('dyn.session.maskReady', 'Đã tạo Mask chữ. Dùng Cọ / Tẩy Mask để chỉnh rồi bấm Xóa vùng Mask.'));
      },
      fillMaskFromBoxes() {
        const boxes = panel.entries.map(item => item.source);
        const ok = mask.fillBoxes(boxes);
        if (ok) {
          void setViewMode('mask');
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
        return ok;
      },
      async erodeMask(radius = 2) {
        const ok = await mask.erode(radius);
        return ok;
      },
      undoMask() {
        const ok = mask.undo();
        return ok;
      },
      redoMask() {
        const ok = mask.redo();
        return ok;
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
        notify(t('dyn.session.maskCleanUndone', 'Đã khôi phục lớp nền trước khi xóa Mask.'));
        return true;
      },
      clearMask() {
        mask.clear();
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
          cpuOnly: runsOnProcessor(page.cleanupStrategy),
        });
        cleanHistory.push({ clean: page.clean, baseClean: page.baseClean, scene: page.scene });
        if (cleanHistory.length > 10) cleanHistory.shift();
        if (page.scene) {
          let retouch = result.overlay;
          if (page.scene.retouch) {
            const merged = await addPagePaint(page.scene.retouch, retouch);
            try { retouch = await pictureBlob(merged); } finally { releaseCanvas(merged); }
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
    function setSplitCompare(enabled: boolean): void {
      splitBtn.setAttribute('aria-pressed', String(enabled));
      splitBtn.textContent = enabled
        ? t('dyn.session.compareOff', 'Tắt so sánh')
        : t('dyn.session.compare', 'So sánh');
      compare.show(enabled);
    }

    splitBtn.addEventListener('click', () => {
      const next = viewMode !== 'split';
      if (next) {
        editor.deactivate();
        paint.mode(undefined);
        useTool(undefined);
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
        return;
      }
      if (next === 'mask') {
        editor.deactivate();
        await paint.mode(undefined);
        applySyncView('mask');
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
      updateSceneTools();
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
      compare.relabel();
      exportLabel.textContent = t('dyn.session.exportMenu', 'Xuất và lớp ảnh');
      savePng.textContent = t('dyn.session.savePng', 'Tải PNG');
      savePsd.textContent = t('dyn.session.savePsd', 'Tải PSD');
      if (editLayers) editLayers.textContent = t('dyn.session.editLayers', 'Chỉnh lớp ảnh');
      image.alt = tf('dyn.reader.pageAlt', 'Trang {num}', { num: index + 1 });
    }, closing.signal);
    original.addEventListener('click', () => {
      handle.toggleCompare();
    });
    savePng.addEventListener('click', async () => {
      savePng.disabled = savePsd.disabled = true;
      try {
        await page.flush?.();
        download(await pngFor(page), `${stem}-${page.language}.png`);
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
      } catch (error) {
        notify(error instanceof Error ? error.message : String(error), true);
      } finally {
        savePsd.disabled = savePng.disabled = false;
      }
    });
    async function renderInspectorPage(entries: DialogueEntry[], font: string): Promise<void> {
      const revision = fontRevision;
      await updatePage(page, entries, font, notify);
      panel.showAutomaticFont();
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
    function saveChanges(): void {
      sessionOptions?.onMutate?.();
    }
    page.flush = () => {
      clearTimeout(previewTimer);
      rendering = rendering.catch(() => {}).then(() => entry.hidden ? drawInTurn(commitPreview) : commitPreview());
      void rendering.then(() => image.decode?.()).catch(() => {}).then(() => {
        if (page.entries === panel.entries || previewEntries === panel.entries) editor.settle();
      });
      return rendering;
    };
    page.renumber = next => {
      index = next;
      if (page.index !== undefined) page.index = next;
      panel.renumber();
      title.textContent = `Trang ${next + 1} · ${page.image.name}`;
      image.alt = `Trang ${next + 1}`;
    };
    page.close = () => {
      closing.abort();
      clearTimeout(previewTimer);
      entry.remove();
      releaseUrl(rawUrl);
      releaseUrl(previewUrl);
      if (cleanUrl) releaseUrl(cleanUrl);
    };
  }

  // Publish a stage only after rendering succeeds. Until then the previous
  // editor, including any manual edits, remains available for another try.
  function commitStage(page: PageState, stage: NonNullable<PageState['completedStages']>[number] | undefined, results: HTMLElement | null): void {
    const index = page.index ?? pages.length;
    const old = pages.findIndex((other, i) => other.image === page.image && (other.index ?? i) === index);
    const previous = pages[old];
    // A translated line protects a page against automatic translation, but
    // does not prove the full pipeline ran (e.g. a hand-lettered scan).
    // A fresh scan replaces the old text. Only carry over a background
    // actually reused by the new scan, not a stale translation marker.
    const prior = previous ? completedStages(previous, page).filter(step => {
      if (stage === 'detect') return step === 'cleanup' && (!!page.scene?.base || !!page.scene?.blocks.some(block => block.cleanup));
      return step !== 'full' || previous.completedStages?.includes('full');
    }) : [];
    if (stage) page.completedStages = [...new Set([...prior, stage])];
    if (results) showPage(page, index, results);
    if (previous) {
      previous.close?.();
      pages.splice(old, 1);
    }
    const next = pages.findIndex(other => other.index !== undefined && other.index > index);
    if (next < 0) pages.push(page);
    else {
      pages.splice(next, 0, page);
      if (results) results.insertBefore(results.lastElementChild!, results.children[next]);
    }
    sessionOptions?.onMutate?.();
  }

  /** Reads the regions of a page that have no source text yet. */
  async function readUnread(page: PageState, regions: DialogueEntry[], progress: ProgressCallback): Promise<DialogueEntry[]> {
    const unread = regions.filter(region => !region.ja?.trim());
    if (!unread.length) return regions;
    // All regions go along: the letters of the others are blanked before one is read.
    const sources = await recognizeImageScene({
      image: page.image, entries: regions, ids: unread.map(region => region.id!), scene: page.scene!, sourceLang: languageOfPage(page.sourceLang, regions),
    }, progress);
    const texts = new Map(sources.map(source => [source.id, source.text]));
    return regions.map(region => ({ ...region, ja: texts.get(region.id!) ?? region.ja }));
  }

  /** The boxes the user put on a page. Scanning it again must not lose them. */
  async function ownBoxes(image: File, index: number | undefined): Promise<DialogueEntry[]> {
    const page = pages.find((other, i) => other.image === image && (other.index ?? i) === (index ?? i));
    await page?.flush?.();
    return page?.entries.filter(entry => entry.manual) ?? [];
  }

  function reset(): void {
    sessionGeneration++;
    for (const page of pages) page.close?.();
    for (const url of objectUrls) releaseUrl(url);
    pending = undefined;
    pages.length = 0;
    chapterMemory = createChapterMemory?.() ?? { characters: [], relations: [], recentTurns: [] };
  }

  const openedPage = (image: File, index: number, language: TargetLanguage): PageState => ({
    image,
    clean: null,
    entries: [],
    cleanupSkipped: [],
    keepScreentone: true,
    index,
    manual: true,
    cleanupStrategy: defaultCleanupStrategy(),
    language,
    font: 'Arial',
  });

  /** Every page of the set in its order. One that no step was used on, such as a page without dialogue, goes along as it is. */
  function requireExportPages(): PageState[] {
    if (!pages.length) throw new Error(t('dyn.form.noExportPages', 'Chưa có trang nào sẵn sàng để xuất.'));
    const placed = new Map(pages.map((page, i) => [page.index ?? i, page]));
    for (const [index, image] of (sessionOptions?.files?.() ?? []).entries()) {
      if (!placed.has(index)) placed.set(index, openedPage(image, index, pages[0].language));
    }
    return [...placed].sort(([a], [b]) => a - b).map(([, page]) => page);
  }

  return {
    get completed() {
      return pages.length;
    },
    get translated() {
      return pages.some(page => page.entries.some(entry => entry.translation.trim()));
    },
    setRetranslate(handler) {
      retranslateHandler = handler;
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
    async savePages(format, progress) {
      const pages = requireExportPages();
      async function* files(): AsyncGenerator<ChapterArchiveEntry> {
        for (const [index, page] of pages.entries()) {
          progress(tf('dyn.export.savePage', 'Đang lưu trang {page}/{total}…', { page: index + 1, total: pages.length }));
          if (format === 'png') await page.flush?.();
          const name = page.image.name.replace(/\.[^.]+$/, '').replace(/[\\/]/g, '_');
          yield {
            filename: `${String((page.index ?? index) + 1).padStart(3, '0')}-${name}.${format}`,
            image: format === 'psd' ? await psdFor(page) : await pngFor(page),
          };
        }
      }
      return (await saveFolder(files(), { name: `lilyzono-${format}` }))!;
    },
    async downloadPdf(filename, progress) {
      const pages = requireExportPages();
      const pdfPages = [];
      for (const [index, page] of pages.entries()) {
        progress(tf('dyn.export.renderPage', 'Đang chuẩn bị trang {page}/{total}…', { page: index + 1, total: pages.length }));
        await page.flush?.();
        pdfPages.push(await blobToJpegPage(await pngFor(page)));
      }
      progress(t('dyn.export.packPdf', 'Đang tạo PDF…'));
      const cleanBase = filename
        .trim()
        .replace(/[\\/:*?"<>|]+/g, '_')
        .replace(/\.(?:cbz|zip|pdf)$/i, '')
        .slice(0, 120) || 'lilyzono-chapter';
      download(buildPdfFromJpegs(pdfPages), `${cleanBase}.pdf`);
      return pdfPages.length;
    },
    async downloadProject(progress) {
      const pages = requireExportPages();
      for (const [index, page] of pages.entries()) {
        progress(tf('dyn.export.renderPage', 'Đang chuẩn bị trang {page}/{total}…', { page: index + 1, total: pages.length }));
        await page.flush?.();
      }
      progress(t('dyn.export.packLzp', 'Đang đóng gói dự án LZP…'));
      download(await writeProject(pages, sessionOptions?.glossary?.()), 'lilyzono.lzp');
    },
    async snapshotProject() {
      if (!pages.length) return null;
      // Pages may be finished or closed while these are packed.
      const saved = [...pages];
      for (const page of saved) await page.flush?.();
      const blob = await writeProject(saved, sessionOptions?.glossary?.());
      return { blob, pageCount: saved.length, firstPageName: saved[0].image.name, size: blob.size };
    },
    async restore(imported, results, progress) {
      const gen = sessionGeneration;
      for (const [index, page] of imported.entries()) {
        progress(`Đang mở trang ${index + 1}/${imported.length}…`);
        if (!page.output) await updatePage(page, page.entries, page.font, progress);
        if (gen !== sessionGeneration) return;
      }
      reset();
      results.replaceChildren();
      for (const page of imported) {
        page.index ??= pages.length;
        restorePagePaint(page.image, page.paint);
        restorePageMask?.(page.image, page.mask);
        showPage(page, page.index, results);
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
      const sections = pages.flatMap(page => {
        const lines = page.entries.filter(item => item.ja.trim() || item.translation.trim());
        return lines.length ? [{ page, text: [page.image.name, ...lines.map(item => `${item.ja}\n${item.translation}`)].join('\n\n') }] : [];
      });
      if (!sections.length) return false;
      const { sourceLang, language, entries } = sections[0].page;
      download(
        new Blob([sections.map(section => section.text).join('\n\n')], { type: 'text/plain;charset=utf-8' }),
        `lilyzono-${languageOfPage(sourceLang, entries)}-${language}.txt`,
      );
      return true;
    },
    reset,
    clearPending() { pending = undefined; },
    async prepareLettering(settings) {
      const drafts = new Map<File, TranslationOutput>();
      for (const page of pages) {
        await page.flush?.();
        if (page.entries.some(entry => entry.ja.trim() || entry.translation.trim())) {
          const reuse = !settings || page.manual || matchesLayoutSettings(page, settings);
          drafts.set(page.image, {
            entries: page.entries,
            unplaced: page.unplaced,
            font: page.font,
            language: page.language,
            ...(reuse ? {
              sourceLang: page.sourceLang,
              clean: page.clean,
              scene: page.scene,
              cleanupSkipped: page.cleanupSkipped,
              script: page.script,
              ocr: page.ocr,
            } : {}),
          });
        }
      }
      return drafts;
    },
    // Later steps work on the regions a page was scanned with, so the text that was
    // read, translated or corrected stays with the page, and so does each region's
    // background. Pages scanned with other settings, or without HighRes masks, are
    // detected again.
    async prepareScans(settings) {
      const drafts = new Map<File, TranslationOutput>();
      for (const page of pages) {
        await page.flush?.();
        const found = page.entries.filter(entry => !entry.manual);
        // A page whose detected boxes were all removed, or that has no text, was scanned all the same.
        const scanned = found.length ? page.cleanupStrategy === FAST || found.some(entry => entry.layoutModel === 'koharu-highres')
          : page.cleanupStrategy !== LIGHT_CLEANUP.strategy && page.completedStages?.some(stage => stage !== 'typeset');
        if (page.scene && !page.scene.base && scanned && matchesLayoutSettings(page, settings)) {
          drafts.set(page.image, {
            entries: page.entries,
            unplaced: page.unplaced,
            font: page.font,
            language: page.language,
            scene: page.scene,
            script: page.script,
            ocr: page.ocr,
            blank: page.blank,
            ...(page.completedStages?.includes('cleanup') ? { clean: page.clean, cleanKey: page.cleanKey } : {}),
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
      },
      results,
      progress,
    ) {
      const gen = sessionGeneration;
      const layoutDetector = cleanupLayoutDetector(cleanupStrategy);
      const draft = cleanupStrategy === LIGHT_CLEANUP.strategy ? undefined : scanned;
      const fast = cleanupStrategy === FAST;
      const reviewStartedAt =
        fast || sfxMode === 'keep' || !mayBeJapanese(sourceLang) ? undefined : Date.now();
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
        ocr: draft ? draft.ocr : fast || undefined,
        ...(pageIndex !== undefined ? { index: pageIndex } : {}),
        font: draft?.font || 'Arial',
      };
      const detected: DetectedLayoutEntry[] = draft?.entries ?? await detectLayout(
        image,
        readingOrder !== 'ltr',
        // Reading tells speech from sound effects there, and the next step has the text already.
        fast,
        progress,
        reviewStartedAt,
        sfxMode,
        sourceLang,
        { prepareCleanup: !layoutDetector, cpuOnly: runsOnProcessor(cleanupStrategy), detector: layoutDetector },
      );
      if (gen !== sessionGeneration) return;
      page.blank = draft ? draft.blank : !detected.length;
      const own = await ownBoxes(image, pageIndex);
      await editorCore();
      if (gen !== sessionGeneration) return;
      let entries: DialogueEntry[] = keepOwnBoxes(detected.map(region => ({
        ...region,
        ja: region.ja ?? '',
        translation: region.translation ?? '',
      })), own, readingOrder !== 'ltr');
      entries = await applyInk(image, entries);
      if (gen !== sessionGeneration) return;
      if (layoutDetector) {
        entries = await prepareImageScene(page, entries, progress, false);
        if (gen !== sessionGeneration) return;
      }
      await updatePage(page, entries, page.font, progress, reviewStartedAt);
      if (gen !== sessionGeneration) return;
      commitStage(page, 'cleanup', results);
    },
    async appendLettering(
      image,
      { language, keepScreentone = true, provider, draft, pageIndex, readingOrder = 'rtl', sfxMode = 'remove', sourceLang = 'ja' },
      results,
      progress,
    ) {
      const gen = sessionGeneration;
      await editorCore();
      const remembered = cleanedPages.get(image);
      const cached = remembered && matchesLayoutSettings(remembered, { readingOrder, sfxMode, sourceLang }) ? remembered : undefined;
      const known = cached?.entries;
      const result = provider ? await provider(image, progress, known) : draft;
      if (gen !== sessionGeneration) return;
      let entries = result?.entries ?? known ?? [];
      entries = await (provider ? applyGaiBang : applyInk)(image, entries);
      if (gen !== sessionGeneration) return;
      const background = provider ? cached ?? draft : draft ?? cached;
      const page: PageState = {
        image,
        index: pageIndex ?? pages.length,
        language: result?.language ?? language,
        keepScreentone,
        readingOrder,
        sfxMode,
        ...(sourceLang !== 'ja' ? { sourceLang } : {}),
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
      commitStage(page, 'typeset', results);
    },
    async appendManual(image, results, index, language) {
      if (pages.some(page => page.index === index && page.image === image)) return;
      const gen = sessionGeneration;
      const page = openedPage(image, index, language);
      await updatePage(page, [], page.font, () => {});
      if (gen !== sessionGeneration) return;
      commitStage(page, undefined, results);
    },
    async appendDetect(image, { language, cleaned, draft: scanned, sourceLang, keepScreentone = true, cleanupStrategy = defaultCleanupStrategy(), readingOrder = 'rtl', sfxMode = 'remove', pageIndex }, results, progress) {
      const gen = sessionGeneration;
      const effectiveSourceLang: SourceLanguage = sourceLang ?? 'ja';
      const layoutDetector = cleanupLayoutDetector(cleanupStrategy);
      progress(t('dyn.process.prepDetect', 'Đang quét bóng thoại & đọc chữ…'));
      // After Clean text only the reading is missing: text that was typed or read box by box stays.
      // The user's own boxes join below.
      const known = cleanupStrategy === LIGHT_CLEANUP.strategy ? undefined : scanned;
      const regions = known?.entries.filter(entry => !entry.manual) ?? await detectLayout(image, readingOrder !== 'ltr', Boolean(layoutDetector), progress,
        undefined, sfxMode, effectiveSourceLang, { cpuOnly: runsOnProcessor(cleanupStrategy), detector: layoutDetector });
      if (gen !== sessionGeneration) return;
      const page: PageState = {
        image,
        clean: known ? known.clean ?? null : cleaned ?? null,
        scene: known?.scene,
        entries: regions.map(region => ({ ...region, translation: region.translation ?? '' })),
        cleanupSkipped: [],
        ...(effectiveSourceLang !== 'ja' ? { sourceLang: effectiveSourceLang } : {}),
        language,
        keepScreentone,
        readingOrder,
        sfxMode,
        ocr: true,
        blank: known ? known.blank : !regions.length,
        cleanupStrategy,
        ...(pageIndex !== undefined ? { index: pageIndex } : {}),
        font: 'Arial',
      };
      page.entries = await prepareImageScene(page, page.entries, progress, !layoutDetector);
      if (gen !== sessionGeneration) return;
      if (!layoutDetector || (known && !known.ocr)) {
        page.entries = await readUnread(page, page.entries, progress);
        if (gen !== sessionGeneration) return;
      }
      const own = await ownBoxes(image, pageIndex);
      await editorCore();
      if (gen !== sessionGeneration) return;
      page.entries = await applyInk(image, keepOwnBoxes(page.entries, own, readingOrder !== 'ltr'));
      if (gen !== sessionGeneration) return;
      // Scan/OCR leaves the background intact.
      page.cleanKey = sceneRenderKey(page.scene!, page.entries);
      await updatePage(page, page.entries, page.font, progress);
      if (gen !== sessionGeneration) return;
      commitStage(page, 'detect', results);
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
        scanFirst = false,
        cleaned,
        draft: scanned,
        keepScreentone = true,
        cleanupStrategy = defaultCleanupStrategy(),
        readingOrder = 'rtl',
        sfxMode = 'remove',
        pageIndex,
      },
      results,
      progress,
    ) {
      const gen = sessionGeneration;
      const effectiveSourceLang: SourceLanguage = sourceLang ?? 'ja';
      const layoutDetector = cleanupLayoutDetector(cleanupStrategy);
      if (!provider && !apiKeyConfig) refuseLanguage(translationModel, effectiveSourceLang);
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
        clean: cleaned ?? null,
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
      const own = await ownBoxes(image, pageIndex);
      await editorCore();
      if (gen !== sessionGeneration) return;
      // The user's boxes with source text are translated with the page. The others keep what was typed.
      const withOwnText = (found: DetectedLayoutEntry[]) =>
        keepOwnBoxes(found, own.filter(entry => entry.ja.trim()), readingOrder !== 'ltr');
      const goesOn = Boolean(scanned?.scene) && !page.translated;
      if (scanned?.scene && goesOn) {
        // The page goes on from its scan: corrected text, removed boxes, locks and the finished background stay.
        page.scene = scanned.scene;
        page.clean = scanned.clean ?? null;
        page.cleanKey = scanned.clean ? scanned.cleanKey : undefined;
        const regions = scanned.entries.filter(entry => !entry.manual || entry.ja.trim()).map(entry => ({ ...entry, translation: '' }));
        // After Clean text only the reading is missing. A script and a model that reads the picture itself do without.
        const unneeded = provider ? !scanFirst : apiKeyConfig && readsPicture(effectiveSourceLang, apiKeyConfig);
        page.recognized = scanned.ocr || unneeded ? regions : await readUnread(page, regions, progress);
        if (gen !== sessionGeneration) return;
      } else if (cleanupStrategy !== 'safe' && (!provider || scanFirst) && !apiKeyConfig && !page.recognized) {
        const layout = await detectLayout(image, readingOrder !== 'ltr', Boolean(layoutDetector), progress, undefined, sfxMode, effectiveSourceLang,
          { cpuOnly: runsOnProcessor(cleanupStrategy), detector: layoutDetector });
        if (gen !== sessionGeneration) return;
        page.recognized = await prepareImageScene(page, layout.map(region => ({ ...region, translation: '' })), progress, false);
        const found = layoutDetector ? page.recognized : await readUnread(page, page.recognized as DialogueEntry[], progress);
        if (gen !== sessionGeneration) return;
        page.recognized = withOwnText(found);
      }
      const readRegions = async () => {
        progress('Đang chuẩn bị nhận diện và OCR…');
        const reviewAt =
          cleanupStrategy === FAST || sfxMode === 'keep' || !mayBeJapanese(effectiveSourceLang) ? undefined : Date.now();
        return withOwnText(await readJapaneseLayout(
          image,
          progress,
          readingOrder !== 'ltr',
          reviewAt,
          sfxMode,
          effectiveSourceLang,
          runsOnProcessor(cleanupStrategy),
          layoutDetector,
        ));
      };
      if (!provider && effectiveSourceLang === 'auto' && !page.recognized) {
        page.recognized = await readRegions();
        if (gen !== sessionGeneration) return;
      }
      // What the translator is told. Auto is settled by what was read.
      const textLang = languageOfPage(effectiveSourceLang, page.recognized ?? []);
      const contextPages = provider ? pages : previousChapterPages(pages, pageIndex);
      if (provider) {
        page.translated ??= await provider(image, progress, page.recognized);
      } else if (apiKeyConfig && (textLang === 'ko' || textLang === 'zh')) {
        const {
          encodeBlobForVision,
          translatePageWithVisionApi,
          translateWithApiKey,
          VisionUnsupportedError,
        } = await import('../translation/api-key.js');
        let triedVision = false;
        // Text that was read before may have been corrected, so it is translated as it stands, and the picture goes along.
        // The model reads the regions without text, and a page on which nothing was found.
        const known = goesOn && page.recognized && (page.recognized.length ? page.recognized.every(region => region.ja.trim()) : !scanned?.blank);
        if (!page.translated && readsPicture(textLang, apiKeyConfig) && !known) {
          if (!page.recognized) {
            progress('Đang nhận diện bóng thoại…');
            page.recognized = await detectLayout(
              image,
              readingOrder !== 'ltr',
              false,
              progress,
              undefined,
              sfxMode,
              textLang,
              { cpuOnly: runsOnProcessor(cleanupStrategy), detector: layoutDetector },
            );
          }
          if (gen !== sessionGeneration) return;
          const visionImage = await encodeBlobForVision(image);
          if (visionImage) {
            try {
              const visionRes = await translatePageWithVisionApi({
                image,
                visionImage,
                detectedRegions: page.recognized,
                language,
                sourceLang: textLang,
                // Text outside the boxes of a scan may belong to one that the user removed.
                sfxMode: goesOn && page.recognized.length ? 'keep' : sfxMode,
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
          // Text-only engines may already have OCR from an earlier run. A vision-only
          // layout has no text and must still fall back to real recognition.
          if (goesOn && page.recognized) {
            if (!scanned?.ocr) page.recognized = await readUnread(page, page.recognized as DialogueEntry[], progress);
          } else if (!page.recognized || !page.recognized.some(region => region.ja.trim())) {
            progress('Đang chuẩn bị nhận diện và OCR…');
            page.recognized = await readJapaneseLayout(
              image,
              progress,
              readingOrder !== 'ltr',
              undefined,
              sfxMode,
              textLang,
              runsOnProcessor(cleanupStrategy),
              layoutDetector,
            );
          }
          if (gen !== sessionGeneration) return;
          page.recognized = withOwnText(page.recognized);
          page.translated = await translateWithApiKey(page.recognized, {
            language,
            sourceLang: textLang,
            instructions,
            progress,
            pages: contextPages,
            config: apiKeyConfig,
            image,
            chapterMemory,
            pageIndex: pageIndex ?? pages.length,
          });
        }
      } else {
        page.recognized ??= await readRegions();
      }
      if (gen !== sessionGeneration) return;
      if (!page.translated) {
        if (cleanupStrategy !== 'safe' && page.recognized) {
          page.recognized = await prepareImageScene(page, page.recognized.map(region => ({ ...region, translation: '' })), progress, false);
          if (gen !== sessionGeneration) return;
        }
        if (apiKeyConfig) {
          const { translateWithApiKey } = await import('../translation/api-key.js');
          page.translated = await translateWithApiKey(page.recognized!, {
            language,
            sourceLang: textLang,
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
            sourceLang: textLang,
            instructions,
            progress,
            pages: contextPages,
            translationModel,
          });
        }
      }
      if (gen !== sessionGeneration) return;
      page.unplaced = page.translated.unplaced;
      page.script = page.translated.script === true;
      page.ocr = !provider || page.translated.ocr === true;
      progress('Đang dựng trang đã dàn chữ…');
      page.styled ??= await applyGaiBang(image, keepOwnBoxes(sfxMode === 'keep'
        ? page.translated.entries.filter(entry => entry.kind !== 'free_text' || entry.manual || entry.polygon)
        : page.translated.entries, own, readingOrder !== 'ltr'));
      if (gen !== sessionGeneration) return;
      if (layoutDetector && !page.scene) {
        page.styled = await prepareImageScene(page, page.styled, progress, false);
        if (gen !== sessionGeneration) return;
      }
      await updatePage(page, page.styled, page.font, progress);
      if (gen !== sessionGeneration) return;
      commitStage(page, 'full', results);
      pending = undefined;
    },
  };
}
