import { editorCore } from '../local-typeset/wasm.js';
import { createFeatureRun, trackEvent, trackFeatureUse, trackUsage } from '../analytics.js';
import { t, tf } from '../i18n.js';
import { cleanupLayoutDetector } from '../local-typeset/cleanup-version.js';
import { googleProvider, readScript, scriptProvider, translateGoogleText } from '../local-typeset/providers.js';
import { writeProject } from '../local-typeset/project.js';
import { download, type TypesetSession } from '../local-typeset/session.js';
import { setStatus, setStatusProgress } from '../status.js';
import { thinkingProgress } from '../thinking-progress.js';
import { abortBrowserModelDownload } from '../translation/browser-llm.js';
import { detectLayout, readJapaneseLayout } from '../translation/japanese-page.js';
import { getActiveSeries, seriesGuide } from '../translation/series-memory.js';
import {
  analyzeChapterPronounsWithApiKey,
  encodeBlobForVision,
  isVisionCapableApiConfig,
  translatePageWithVisionApi,
  translateWithApiKey,
  VisionUnsupportedError,
} from '../translation/api-key.js';
import { byId, maybeById } from '../types/dom.js';
import {
  type ApiKeyConfig,
  type CleanupStrategy,
  type DetectedLayoutEntry,
  type DialogueEntry,
  type LocalTranslationMode,
  type PageState,
  type ProgressCallback,
  type ReadingOrder,
  type SourceLanguage,
  type TargetLanguage,
  type TranslationOutput,
  type TranslationProvider,
  type TypesetSettings,
} from '../types/domain.js';
import type { BatchPlan, BatchStage } from './batch-queue.js';
import { manualTypeset, setProcessing, updateTranslateButton, uploadTypeset } from './form.js';
import {
  lockedTargetForModel,
  parseLocalModel,
  readApiKeyConfigFromDom,
  readCleanupStrategyFromDom,
  readSelectedJvrModel,
  readSfxModeFromDom,
  readSourceLangFromDom,
} from './shared-settings.js';
import { editorState as state, type TranslationMode } from './state.js';
import { getWorkbenchSelection, setWorkbenchActivePage, showWorkbenchResults } from './workbench.js';

export function handleProcessSubmit(e: SubmitEvent | Event): Promise<void> {
  e.preventDefault();
  const action = (e as SubmitEvent).submitter?.id;
  const selection = getWorkbenchSelection();
  const allPages = maybeById('process-all-pages')?.getAttribute('aria-pressed') === 'true';
  return runEditorProcess({
    pageIndices: allPages ? undefined : [selection?.index ?? 0],
    chapterFiles: selection?.files.length && selection.files !== state.files ? selection.files : undefined,
    manual: action === 'manual-submit-btn',
    stage:
      action === 'clean-submit-btn'
        ? 'cleanup'
        : action === 'submit-btn'
          ? 'typeset'
          : action === 'detect-submit-btn'
            ? 'detect'
            : 'full',
  });
}

interface DeviceJob {
  source: unknown;
  files: File[];
  signature: string;
  done: Set<number>;
  scriptFile?: File;
  provider?: TranslationProvider;
  settings: {
    translationModel?: LocalTranslationMode;
    apiKeyConfig?: ApiKeyConfig;
    readingOrder: ReadingOrder;
    keepScreentone: boolean;
    cleanupStrategy: CleanupStrategy;
    sfxMode: 'keep' | 'remove';
    sourceLang: SourceLanguage;
    target: TargetLanguage;
    guide: string;
    series?: string;
    pageCount: number;
    surface: string;
    onDetection: (surface: string) => void;
  };
  drafts?: Map<File, TranslationOutput>;
}

let deviceJob: DeviceJob | undefined;
let manualSource: unknown;
let stopRequested = false;

/** Pause batch processing cleanly after the current page finishes and abort active downloads. */
export function requestStopProcessing(): void {
  if (!state.processing) return;
  stopRequested = true;
  abortBrowserModelDownload();
  const stopBtn = maybeById<HTMLButtonElement>('stop-process-btn');
  if (stopBtn) {
    stopBtn.disabled = true;
    stopBtn.textContent = t('dyn.process.stopping', 'Đang dừng…');
  }
  setStatus(t('dyn.process.stopAfterPage', 'Đang dừng sau khi hoàn tất trang hiện tại…'));
  trackFeatureUse('stop_process');
}

export function closeEditorPage(files: File[], index: number): boolean {
  if (state.processing || !files[index]) return false;
  const filename = files[index].name;
  for (const [session, id] of [
    [manualTypeset, 'manual-typeset'],
    [uploadTypeset, 'local-typeset'],
  ] as const) {
    session.removePage(files, index);
    const results = byId(`${id}-results`);
    if (!results.children.length) {
      results.hidden = true;
      byId(`${id}-exports`).hidden = true;
    }
  }
  if (deviceJob?.files === files) deviceJob.settings.pageCount = files.length - 1;
  files.splice(index, 1);
  if (files === state.files && !files.length) {
    state.translationJob = null;
    state.resultMode = null;
  }
  setStatus(tf('dyn.process.closedPage', 'Đã đóng {name}.', { name: filename }));
  trackFeatureUse('close_page');
  updateTranslateButton();
  return true;
}

/** Reorder pages before cleanup or lettering has started. */
export function moveEditorPage(files: File[], from: number, to: number): boolean {
  if (
    state.processing ||
    uploadTypeset.completed > 0 ||
    manualTypeset.completed > 0 ||
    from === to ||
    from < 0 ||
    to < 0 ||
    from >= files.length ||
    to >= files.length
  ) {
    return false;
  }
  const [moved] = files.splice(from, 1);
  files.splice(to, 0, moved);
  if (files === state.files) {
    state.translationJob = null;
    updateTranslateButton();
  }
  trackFeatureUse('reorder_page');
  return true;
}

function prepareManual(source: unknown, results: HTMLElement): void {
  if (manualSource !== source) {
    manualTypeset.reset();
    results.replaceChildren();
    results.hidden = true;
    manualSource = source;
  }
}

export async function openManualPage(files: File[], index: number): Promise<boolean> {
  if (state.processing || !files[index]) return false;
  if (files.length > (files === state.files ? 50 : 120)) {
    throw new Error(t('dyn.process.tooManyPages', 'Bộ ảnh vượt giới hạn số trang của Lilyzono.'));
  }
  const results = byId('manual-typeset-results');
  setProcessing(true);
  try {
    prepareManual(files, results);
    await manualTypeset.appendManual(files[index], results, index);
    showWorkbenchResults(results, files);
    byId('manual-typeset-exports').hidden = false;
    return true;
  } finally {
    setProcessing(false);
  }
}

export async function exportOcrProject(): Promise<void> {
  if (state.processing || !state.files.length) return;
  const rtl = byId<HTMLSelectElement>('reading-order').value !== 'ltr';
  const keepScreentone = byId<HTMLInputElement>('keep-screentone').checked;
  const sfxMode = readSfxModeFromDom();
  const sourceLang = readSourceLangFromDom();
  const pages: PageState[] = [];
  const reportFeature = createFeatureRun();
  setProcessing(true);
  try {
    const label =
      sourceLang === 'ko'
        ? t('dyn.process.ocrKo', 'Đang đọc chữ Hàn…')
        : sourceLang === 'zh'
          ? t('dyn.process.ocrZh', 'Đang đọc chữ Trung…')
          : sourceLang === 'auto'
            ? t('dyn.process.ocrAuto', 'Đang đọc chữ trên trang…')
            : t('dyn.process.ocrJa', 'Đang đọc chữ Nhật…');
    for (const [index, image] of state.files.entries()) {
      const progress = thinkingProgress(setStatus, index, state.files.length);
      progress(label);
      const regions = await readJapaneseLayout(image, progress, rtl, undefined, sfxMode, sourceLang);
      reportFeature('ocr');
      pages.push({
        image,
        clean: null,
        entries: regions.map(region => ({ ...region, translation: '' })),
        font: 'Arial',
        ...(sourceLang !== 'ja' ? { sourceLang } : {}),
        language: 'vi',
        readingOrder: rtl ? 'rtl' : 'ltr',
        keepScreentone,
        sfxMode,
        cleanupSkipped: [],
        ocr: true,
      });
    }
    download(await writeProject(pages), 'lilyzono-ocr.lzp');
    setStatus(tf('dyn.process.exportedOcr', 'Đã xuất OCR cho {count} trang.', { count: pages.length }));
    trackFeatureUse('export_ocr_project');
    trackUsage('export', { surface: 'studio', format: 'ocr_lzp', page_count: pages.length });
  } catch (error) {
    setStatus(error instanceof Error ? error.message : String(error), true);
  } finally {
    setProcessing(false);
  }
}

type ProcessStage = BatchStage | 'typeset' | 'detect';

/** Read the same Studio settings for an interactive job or a detached batch chapter. */
function processSettings(
  mode: TranslationMode,
  stage: ProcessStage,
  pageCount: number,
  series?: string,
): DeviceJob['settings'] {
  // Standalone image and lettering jobs must not consult the selected translator.
  const localModel = stage !== 'full' ? undefined : mode === 'jvr' ? readSelectedJvrModel() : mode === 'local'
    ? parseLocalModel(byId<HTMLSelectElement>('local-model').value) : undefined;
  const lockedTarget = localModel ? lockedTargetForModel(localModel) : null;
  const guide = stage === 'full' ? maybeById<HTMLInputElement | HTMLTextAreaElement>(`${mode}-guide`)?.value.trim() ?? '' : '';
  const targetMode = stage === 'full' ? mode : 'file';
  const target = lockedTarget ?? ((maybeById<HTMLSelectElement>(`${targetMode}-target`)?.value || 'vi') as TargetLanguage);
  const contextSeries = stage === 'full' && mode !== 'file' ? series ?? getActiveSeries() : '';
  return {
    translationModel: localModel,
    apiKeyConfig: stage === 'full' && mode === 'api' ? readApiKeyConfigFromDom() : undefined,
    readingOrder: (byId<HTMLSelectElement>('reading-order').value || 'rtl') as ReadingOrder,
    keepScreentone: byId<HTMLInputElement>('keep-screentone').checked,
    cleanupStrategy: readCleanupStrategyFromDom(),
    sfxMode: readSfxModeFromDom(),
    sourceLang: readSourceLangFromDom(),
    target,
    guide: contextSeries ? seriesGuide(guide, contextSeries, target) : guide,
    series: contextSeries,
    pageCount,
    surface: 'editor',
    onDetection: surface => trackEvent('lilyzono_text_detection', { surface, page_count: 1 }),
  };
}

function processSignature(
  settings: DeviceJob['settings'], mode: TranslationMode, stage: ProcessStage, targets: number[], script: string | null = '',
): string {
  const { apiKeyConfig: api, readingOrder, keepScreentone, cleanupStrategy, sfxMode, sourceLang } = settings;
  const common = [stage, readingOrder, keepScreentone, cleanupStrategy, sfxMode, sourceLang];
  return JSON.stringify([
    targets,
    stage === 'cleanup' || stage === 'detect' ? common : [
      ...common, stage === 'full' ? mode : stage, settings.target, settings.guide, settings.series, settings.translationModel,
      api ? [api.provider, api.model, api.baseUrl ?? null, api.sendImage !== false, Boolean(api.chapterPrepass)] : null,
      settings.translationModel ? 'browser-llm-v1' : null,
      script,
    ],
  ]);
}

async function prefetchChapter(
  session: TypesetSession, settings: DeviceJob['settings'], files: File[], targets: number[],
  stopping: () => boolean, progress: ProgressCallback,
): Promise<Map<number, DetectedLayoutEntry[]>> {
  const prefetched = new Map<number, DetectedLayoutEntry[]>();
  const config = settings.apiKeyConfig;
  if (!config?.chapterPrepass || settings.target !== 'vi' || targets.length < 2) return prefetched;
  const scanCount = Math.min(targets.length, 20);
  const ocrPages: Array<{ page: number; lines: string[] }> = [];
  for (let k = 0; k < scanCount; k++) {
    if (stopping()) break;
    progress(tf('dyn.process.prepassScanning', 'Đang đọc OCR {current}/{total} trang để lập bảng nhân vật…', {
      current: k + 1, total: scanCount,
    }));
    const regions = await readJapaneseLayout(
      files[targets[k]], () => {}, settings.readingOrder !== 'ltr', undefined, settings.sfxMode,
      settings.sourceLang, false, undefined, settings.cleanupStrategy === 'medium',
      cleanupLayoutDetector(settings.cleanupStrategy),
    );
    prefetched.set(targets[k], regions);
    const lines = regions.map(r => r.ja.trim()).filter(Boolean);
    if (lines.length) ocrPages.push({ page: targets[k], lines });
  }
  if (!stopping() && ocrPages.length) {
    try {
      const mem = await analyzeChapterPronounsWithApiKey(ocrPages, {
        config, sourceLang: settings.sourceLang, language: settings.target, instructions: settings.guide,
        progress, series: settings.series,
      });
      session.seedChapterMemory?.(mem);
      progress(tf('dyn.process.prepassDone', 'Đã khóa {chars} nhân vật & {rels} cặp xưng hô cho cả chương.', {
        chars: mem.characters.length, rels: mem.relations.length,
      }));
    } catch { /* Pronoun analysis is optional. Continue with the recognized regions. */ }
  }
  return prefetched;
}

function pageSettings(
  settings: DeviceJob['settings'], mode: TranslationMode | undefined, pageIndex: number, provider: TranslationProvider | undefined,
  prefetchedRegions: DetectedLayoutEntry[] | undefined, reportFeature: (name: string) => void,
): TypesetSettings {
  return {
    ...(mode ? {
      translationModel: settings.translationModel,
      apiKeyConfig: settings.apiKeyConfig,
      instructions: settings.guide,
      series: settings.series,
      translationFeature: mode === 'free' ? 'translate_google' : mode === 'api' ? 'translate_api_key' : undefined,
      prefetchedRegions,
    } : {}),
    language: settings.target,
    sourceLang: settings.sourceLang,
    ...(provider ? { provider } : {}),
    keepScreentone: settings.keepScreentone,
    cleanupStrategy: settings.cleanupStrategy,
    sfxMode: settings.sfxMode,
    readingOrder: settings.readingOrder,
    pageIndex,
    reportFeature,
  };
}

// Scope API calls to the batch series, even if that series has no saved guide. The interactive
// session's default API path otherwise falls back to the unrelated active Studio series.
function batchApiProvider(settings: DeviceJob['settings'], session: TypesetSession, index: number): TranslationProvider | undefined {
  const config = settings.apiKeyConfig;
  if (!config) return undefined;
  return async (image, progress, known) => {
    const { sourceLang, sfxMode, cleanupStrategy } = settings;
    const rtl = settings.readingOrder !== 'ltr';
    const cpuOnly = cleanupStrategy === 'medium';
    const detector = cleanupLayoutDetector(cleanupStrategy);
    const options = {
      config, language: settings.target, sourceLang, instructions: settings.guide, progress,
      pages: await session.exportPages(), chapterMemory: session.getChapterMemory?.(), pageIndex: index,
      series: settings.series,
    };
    if (config.sendImage !== false && sourceLang !== 'ja' && isVisionCapableApiConfig(config)) {
      const visionImage = await encodeBlobForVision(image);
      if (visionImage) {
        const detectedRegions = known ?? await detectLayout(image, rtl, false, progress, undefined, sfxMode,
          sourceLang, { cpuOnly, detector });
        try {
          return { ...await translatePageWithVisionApi({ ...options, image, visionImage, detectedRegions, sfxMode }), ocr: true };
        } catch (error) {
          if (!(error instanceof VisionUnsupportedError)) throw error;
          known = detectedRegions;
        }
      }
    }
    const regions = known?.some(region => region.ja.trim()) ? known : await readJapaneseLayout(
      image, progress, rtl, undefined, sfxMode, sourceLang, false, undefined, cpuOnly, detector,
    );
    return {
      ...await translateWithApiKey(regions, { ...options, ...(config.sendImage !== false ? { image } : {}) }), ocr: true,
    };
  };
}

/** The short-lived plan owns the provider, never the queue, the autosave sessions or deviceJob. */
export async function prepareStudioBatch(files: File[], series: string, stage: BatchStage): Promise<BatchPlan> {
  if (series && stage === 'full') await editorCore();
  const mode = state.translationMode;
  if (stage === 'full' && mode === 'file') {
    throw new Error('Batch requires a translation provider');
  }
  const targets = files.map((_, i) => i);
  const settings = processSettings(mode, stage, files.length, series);
  const provider = stage === 'full' && mode === 'free' ? googleProvider(settings) : undefined;
  const reportFeature = createFeatureRun();
  return {
    signature: processSignature(settings, mode, stage, targets),
    async run(session, stopping, onPage, progress) {
      const prefetched = !session.completed && settings.apiKeyConfig?.chapterPrepass ? await prefetchChapter(
        session, settings, files, targets, stopping, thinkingProgress(progress, 0, files.length),
      ) : undefined;
      for (let i = session.completed; i < files.length && !stopping(); i++) {
        const pageProvider = provider ?? batchApiProvider(settings, session, i);
        const options = pageSettings(settings, stage === 'full' ? mode : undefined, i, pageProvider, prefetched?.get(i), reportFeature);
        if (pageProvider && mode === 'api') options.apiKeyConfig = undefined;
        const pageProgress = thinkingProgress(progress, i, files.length);
        if (stage === 'cleanup') await session.appendCleanup(files[i], options, null, pageProgress);
        else await session.append(files[i], options, null, pageProgress);
        if (session.completed !== i + 1) throw new Error('Incomplete page');
        onPage(session.completed);
      }
    },
  };
}

export async function runEditorProcess({
  manual = false,
  stage = 'full',
  chapterFiles,
  chapterKey,
  pageIndices,
}: {
  manual?: boolean;
  stage?: ProcessStage;
  chapterFiles?: File[];
  chapterKey?: string;
  pageIndices?: number[];
} = {}): Promise<void> {
  if (state.processing) return;
  const field = <T extends HTMLElement = HTMLElement>(id: string): T => byId<T>(id);
  const source = chapterKey ?? chapterFiles ?? state.files;
  const files =
    chapterFiles && state.translationJob && deviceJob?.source === source
      ? deviceJob.files
      : chapterFiles ?? state.files;
  if (!files.length) {
    setStatus(t('dyn.process.needOneImage', 'Chọn, kéo thả hoặc dán ít nhất 1 ảnh.'), true);
    return;
  }
  if (files.length > (chapterFiles ? 120 : 50)) {
    setStatus(t('dyn.process.tooManyPages', 'Bộ ảnh vượt giới hạn số trang của Lilyzono.'), true);
    return;
  }
  const targets = pageIndices ? [...new Set(pageIndices)].filter(i => Number.isInteger(i) && i >= 0 && i < files.length) : files.map((_, i) => i);
  if (!targets.length) return;
  let completed = 0;
  let currentIndex = targets[0];
  let session: TypesetSession | undefined;
  let results: HTMLElement;
  let toolbar: HTMLElement | undefined;
  const mode = state.translationMode;
  stopRequested = false;
  const stopBtn = maybeById<HTMLButtonElement>('stop-process-btn');
  setProcessing(true);
  if (stopBtn && !manual) {
    stopBtn.hidden = false;
    stopBtn.disabled = false;
    stopBtn.textContent = t('dyn.process.stop', 'Dừng');
  }
  const reportFeature = createFeatureRun();
  try {
    if (manual) {
      session = manualTypeset;
      results = field('manual-typeset-results');
      toolbar = field('manual-typeset-exports');
      prepareManual(source, results);
      showWorkbenchResults(results, files);
      for (const index of targets) {
        await session.appendManual(files[index], results, index, reportFeature);
      }
    } else {
      setStatus('Thinking 0%');
      setStatusProgress(0, targets.length, true);
      session = uploadTypeset;
      results = field('local-typeset-results');
      toolbar = field('local-typeset-exports');
      const usesScript = stage === 'typeset' || (stage === 'full' && mode === 'file');
      const scriptFile = usesScript ? field<HTMLInputElement>('translation-file').files?.[0] : undefined;
      const scriptText = usesScript ? field<HTMLTextAreaElement>('translation-text').value : '';
      if (getActiveSeries()) await editorCore();
      const settings = processSettings(mode, stage, targets.length);
      const resultMode = stage === 'full' ? mode : stage;
      const signature = processSignature(settings, mode, stage, targets, scriptFile ? null : scriptText);
      const scriptSizeChanged =
        usesScript &&
        Boolean(scriptFile || scriptText.trim()) &&
        targets.length !== deviceJob?.settings.pageCount;
      const restart = !state.translationJob;
      if (
        deviceJob?.source !== source ||
        deviceJob?.signature !== signature ||
        deviceJob.scriptFile !== scriptFile ||
        scriptSizeChanged ||
        restart
      ) {
        const drafts = stage === 'typeset' ? new Map([
          ...await manualTypeset.prepareLettering(), ...await session.prepareLettering(),
        ]) : stage === 'cleanup' ? new Map([
          ...await manualTypeset.prepareCleanup(settings), ...await session.prepareCleanup(settings),
        ]) : undefined;
        const existing = pageIndices ? new Map([
          ...(await manualTypeset.exportPages()).map(page => [page.image, page] as const),
          ...(await session.exportPages()).map(page => [page.image, page] as const),
        ]) : new Map<File, PageState>();
        const retained = [...existing.values()].filter(page => files[page.index!] === page.image && !targets.includes(page.index!));
        let provider: TranslationProvider | undefined;
        if (usesScript && (scriptFile || scriptText.trim())) {
          provider = scriptProvider(await readScript(scriptFile, scriptText), { ...settings, pageOffset: targets[0] });
          reportFeature('import_script');
          if (scriptFile) {
            trackEvent('lilyzono_script_upload', {
              file_extension: scriptFile.name.split('.').at(-1)!.toLowerCase(),
            });
          }
        } else if (stage === 'full' && mode === 'file') {
          setStatus(t('dyn.process.needScript', 'Chọn tệp bản dịch hoặc dán lời thoại trong tab “Chọn Model xử lý ảnh”.'), true);
          return;
        } else if (stage === 'full' && mode === 'free') {
          provider = googleProvider(settings);
        }
        results.replaceChildren();
        results.hidden = true;
        toolbar.hidden = true;
        await session.restore(retained, results, setStatus);
        deviceJob = { source, files, signature, scriptFile, provider, settings, drafts, done: new Set() };
      } else if (deviceJob && settings.apiKeyConfig) {
        deviceJob.settings.apiKeyConfig = settings.apiKeyConfig;
      }
      state.resultMode = resultMode;
      state.translationJob = { provider: resultMode };
      showWorkbenchResults(results, files);
      completed = deviceJob.done.size;
      setStatusProgress(completed, targets.length, true);
      const prefetchedByPage = completed === 0 && settings.apiKeyConfig?.chapterPrepass
        ? await prefetchChapter(session, settings, files, targets, () => stopRequested, msg => setStatus(msg))
        : undefined;
      for (const i of targets) {
        if (stopRequested) break;
        if (deviceJob.done.has(i)) continue;
        currentIndex = i;
        setWorkbenchActivePage(i);
        setStatusProgress(completed, targets.length, true);
        const options = pageSettings(settings, stage === 'full' ? mode : undefined, i, deviceJob.provider, prefetchedByPage?.get(i), reportFeature);
        options.draft = deviceJob.drafts?.get(files[i]);
        const progress = thinkingProgress(setStatus, completed, targets.length);
        if (stage === 'cleanup') await session.appendCleanup(files[i], options, results, progress);
        else if (stage === 'detect') await session.appendDetect(files[i], options, results, progress);
        else if (stage === 'typeset') await session.appendLettering(files[i], options, results, progress);
        else await session.append(files[i], options, results, progress);
        deviceJob.done.add(i);
        completed = deviceJob.done.size;
        setStatusProgress(completed, targets.length, true);
        if (stopRequested) break;
      }
      if (pageIndices && session.completed > 1) {
        const ordered = (await session.exportPages()).sort((a, b) => a.index! - b.index!);
        await session.restore(ordered, results, setStatus);
      }
      if (stopRequested && completed < targets.length) {
        toolbar.hidden = !session.completed;
        setStatus(
          tf(
            'dyn.process.paused',
            'Đã tạm dừng sau {done}/{total} trang. Có thể tải kết quả hiện có hoặc bấm Dịch tiếp.',
            { done: completed, total: targets.length },
          ),
        );
        return;
      }
      state.translationJob = null;
    }
    toolbar.hidden = false;
    setStatus(
      stage === 'cleanup'
        ? tf('dyn.process.doneCleanup', 'Đã xử lý xóa chữ và phục hồi nền cho {count} trang.', { count: targets.length })
        : stage === 'detect'
          ? tf(
              'dyn.process.doneDetect',
              'Đã quét bóng thoại & OCR cho {count} trang. Bấm đúp vào vùng thoại hoặc sửa ở bảng Thoại bên phải.',
              { count: targets.length },
            )
          : tf('dyn.process.doneTypeset', 'Đã mở {count} trang trong trình dàn chữ.', { count: targets.length }),
    );
    trackEvent('lilyzono_editor_process', {
      mode: manual ? 'manual' : stage === 'full' ? mode : stage,
      page_count: targets.length,
    });
  } catch (error) {
    if (toolbar) toolbar.hidden = !session?.completed;
    const message = error instanceof Error ? error.message : String(error);
    setStatus(
      tf('dyn.reader.pageProgress', 'Trang {current}/{total} · {message}', {
        current: currentIndex + 1,
        total: files.length,
        message,
      }),
      true,
    );
  } finally {
    stopRequested = false;
    if (stopBtn) stopBtn.hidden = true;
    setWorkbenchActivePage(null);
    setStatusProgress();
    setProcessing(false);
  }
}

/** Retranslate existing detected entries (page or single bubble) using the active translation settings. */
export async function retranslateEntries(
  entries: ReadonlyArray<DialogueEntry>,
  pages: ReadonlyArray<PageState>,
  progress: ProgressCallback,
  extraInstruction?: string,
  pageImage?: Blob,
): Promise<string[]> {
  if (!entries.length || !entries.some(entry => entry.ja?.trim())) {
    throw new Error(t('dyn.process.noSourceRetranslate', 'Trang hoặc vùng này chưa có chữ gốc để dịch lại.'));
  }
  const sourceLang = pages[0]?.sourceLang ?? readSourceLangFromDom();
  const mode = state.translationMode;
  if (mode === 'file') {
    throw new Error(
      t('dyn.process.needTranslateTab', 'Chọn tab Google Dịch, API Key hoặc Index / Hy-MT3 / JVR để dịch lại.'),
    );
  }
  const localModel: LocalTranslationMode =
    mode === 'jvr'
      ? readSelectedJvrModel()
      : mode === 'local'
        ? parseLocalModel(maybeById<HTMLSelectElement>('local-model')?.value ?? '')
        : 'index-translate-9b';
  const lockedTarget = mode === 'local' || mode === 'jvr' ? lockedTargetForModel(localModel) : null;
  const target =
    lockedTarget ?? ((maybeById<HTMLSelectElement>(`${mode}-target`)?.value || 'vi') as TargetLanguage);
  const baseGuide = maybeById<HTMLInputElement | HTMLTextAreaElement>(`${mode}-guide`)?.value.trim() ?? '';
  await editorCore();
  const guide = seriesGuide([baseGuide, extraInstruction?.trim()].filter(Boolean).join('\n'), undefined, target);

  if (mode === 'free') {
    const out: string[] = entries.map(entry => entry.translation);
    const pending = entries.flatMap((entry, index) => (entry.ja?.trim() ? [{ entry, index }] : []));
    const concurrency = Math.min(4, pending.length);
    let cursor = 0;
    let finished = 0;
    if (pending.length) {
      progress(tf('dyn.process.retranslating', 'Đang dịch lại {done}/{total} vùng…', { done: 0, total: pending.length }));
    }
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (cursor < pending.length) {
          const { entry, index } = pending[cursor++];
          out[index] = await translateGoogleText(entry.ja, target, guide, 2, sourceLang);
          finished++;
          progress(
            tf('dyn.process.retranslating', 'Đang dịch lại {done}/{total} vùng…', {
              done: finished,
              total: pending.length,
            }),
          );
        }
      }),
    );
    if (pending.length) {
      trackUsage('translate', {
        surface: 'studio',
        provider: 'google_translate',
        source_language: sourceLang,
        target_language: target,
        format: 'retranslate',
        page_count: 1,
      });
    }
    return out;
  }

  const recognized: DetectedLayoutEntry[] = entries.map(entry => ({ ...entry }));
  if (mode === 'api') {
    const result = await translateWithApiKey(recognized, {
      language: target,
      sourceLang,
      instructions: guide,
      progress,
      pages,
      config: readApiKeyConfigFromDom(),
      ...(pageImage ? { image: pageImage } : {}),
    });
    trackUsage('translate', {
      surface: 'studio',
      provider: 'api_key',
      source_language: sourceLang,
      target_language: target,
      format: 'retranslate',
      page_count: 1,
    });
    return entries.map((entry, idx) =>
      entry.ja?.trim() ? result.entries[idx]?.translation || entry.translation : entry.translation,
    );
  }

  const { translateWithSeriesAi } = await import('../translation/memory-translation.js');
  const result = await translateWithSeriesAi(recognized, {
    language: target,
    sourceLang,
    instructions: guide,
    progress,
    pages,
    translationModel: localModel,
  });
  trackUsage('translate', {
    surface: 'studio',
    provider: localModel,
    source_language: sourceLang,
    target_language: target,
    format: 'retranslate',
    page_count: 1,
  });
  return entries.map((entry, idx) =>
    entry.ja?.trim() ? result.entries[idx]?.translation || entry.translation : entry.translation,
  );
}
