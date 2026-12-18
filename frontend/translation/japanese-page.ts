import {
  CLEANUP_TIMEOUT_MESSAGE,
  CLEANUP_WORKER_IDLE_LIMIT,
  WORKER_DEFAULT_IDLE_LIMIT,
  WORKER_TIMEOUT_MESSAGE,
} from '../local-typeset/cleanup-limit.js';
import {
  type CleanupRegionInput,
  type CleanupResult,
  type CleanupStrategy,
  type DetectedLayoutEntry,
  type NormalizedBox,
  type PixelBox,
  type ProgressCallback,
  type SourceLanguage,
} from '../types/domain.js';
import {
  type JapaneseWorkerInputMap,
  type JapaneseWorkerResponse,
  type JapaneseWorkerResultMap,
} from '../types/worker.js';
import { editorCore, pageJson } from '../local-typeset/wasm.js';
import { TranslationJsonOp } from '../types/wasm-translation.js';
import { assignMultilangNativeText, assignNativeText, nativeText } from './native-ocr.js';
import { engineRequested, engineStatus, withEngineFlag } from './native-engine.js';

// Inside Lilyzono Desktop, start loading the app's engine with Studio.
if (engineRequested()) void engineStatus();

export const WORKER_CANCELLED_MESSAGE = 'Đã hủy xử lý trang hiện tại.';

export class WorkerCancelledError extends Error {
  constructor() {
    super(WORKER_CANCELLED_MESSAGE);
    this.name = 'WorkerCancelledError';
  }
}

let worker: Worker | undefined;
let workerCpu = false;
let queue: Promise<unknown> = Promise.resolve();
let workerGeneration = 0;
let activeStopTimer: (() => void) | undefined;
let activeReject: ((error: Error) => void) | undefined;

/** Terminate any active or queued Japanese layout/cleanup worker immediately. */
export function cancelJapaneseWorker(): void {
  workerGeneration++;
  activeStopTimer?.();
  activeStopTimer = undefined;
  if (worker) {
    worker.terminate();
    worker = undefined;
  }
  const rejectPending = activeReject;
  activeReject = undefined;
  queue = Promise.resolve();
  rejectPending?.(new WorkerCancelledError());
}

function runWorker<K extends keyof JapaneseWorkerResultMap>(
  type: K,
  input: JapaneseWorkerInputMap[K],
  onProgress: ProgressCallback,
  cpu = false,
): Promise<JapaneseWorkerResultMap[K]> {
  const reviewStartedAt =
    typeof input === 'object' && input !== null && 'reviewStartedAt' in input
      ? input.reviewStartedAt
      : undefined;
  const myGen = workerGeneration;
  const operation = queue.then(
    () =>
      new Promise<JapaneseWorkerResultMap[K]>((resolve, reject) => {
        if (myGen !== workerGeneration) {
          reject(new WorkerCancelledError());
          return;
        }
        if (typeof Worker !== 'function') {
          reject(new Error('Trình duyệt này chưa hỗ trợ dịch trên thiết bị.'));
          return;
        }
        const hasCleanupBudget = Number.isFinite(reviewStartedAt);
        const idleLimit = hasCleanupBudget ? CLEANUP_WORKER_IDLE_LIMIT : WORKER_DEFAULT_IDLE_LIMIT;
        const timeoutMessage = hasCleanupBudget ? CLEANUP_TIMEOUT_MESSAGE : WORKER_TIMEOUT_MESSAGE;
        if (worker && workerCpu !== cpu) {
          worker.terminate();
          worker = undefined;
        }
        workerCpu = cpu;
        const workerVersion = typeof __HASH_JA_EN_WORKER__ === 'string' ? __HASH_JA_EN_WORKER__ : 'dev';
        worker ??= new Worker(withEngineFlag(`/assets/ja-en-worker.js?v=${workerVersion}` + (cpu ? '&cpu=1' : '')), {
          type: 'module',
        });
        const activeWorker = worker;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const stopTimer = (): void => {
          if (timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
          }
        };
        const clearActive = (): void => {
          if (activeStopTimer === stopTimer) activeStopTimer = undefined;
          if (activeReject === reject) activeReject = undefined;
        };
        const fail = (message: string): void => {
          stopTimer();
          clearActive();
          activeWorker.terminate();
          if (worker === activeWorker) worker = undefined;
          reject(myGen !== workerGeneration ? new WorkerCancelledError() : new Error(message));
        };
        const watchProgress = (): void => {
          stopTimer();
          timer = setTimeout(() => fail(timeoutMessage), idleLimit);
        };
        activeStopTimer = stopTimer;
        activeReject = reject;
        activeWorker.onmessage = ({ data }: MessageEvent<JapaneseWorkerResponse<JapaneseWorkerResultMap[K]>>) => {
          if (myGen !== workerGeneration) {
            stopTimer();
            clearActive();
            reject(new WorkerCancelledError());
            return;
          }
          if (data.progress) {
            watchProgress();
            onProgress(data.progress);
          } else if (data.error) {
            fail(data.error);
          } else {
            stopTimer();
            clearActive();
            resolve(data.result as JapaneseWorkerResultMap[K]);
          }
        };
        activeWorker.onerror = () =>
          fail('Không mở được bộ dịch trên thiết bị. Hãy tải lại trang rồi thử lại.');
        activeWorker.onmessageerror = () =>
          fail('Trình duyệt không đọc được kết quả dịch. Hãy thử lại trang này.');
        watchProgress();
        try {
          activeWorker.postMessage({ type, input });
        } catch (error) {
          fail(error instanceof Error ? error.message : String(error));
        }
      }),
  );
  queue = operation.catch(() => {});
  return operation.catch(error => {
    if (error instanceof WorkerCancelledError || myGen !== workerGeneration) {
      throw error instanceof WorkerCancelledError ? error : new WorkerCancelledError();
    }
    if (
      !cpu &&
      error instanceof Error &&
      (error.message === CLEANUP_TIMEOUT_MESSAGE || error.message === WORKER_TIMEOUT_MESSAGE)
    ) {
      onProgress('Bộ xử lý bị treo; đang thử lại trang trên CPU…');
      return runWorker(type, input, onProgress, true);
    }
    throw error;
  });
}

export function readJapaneseLayout(
  image: Blob,
  onProgress: ProgressCallback,
  rtl = true,
  reviewStartedAt?: number,
  sfxMode: 'keep' | 'remove' = 'remove',
  sourceLang: SourceLanguage = 'ja',
  liveTab = false,
  signal?: AbortSignal,
  cpuOnly = false,
  detector?: JapaneseWorkerInputMap['layout']['detector'],
): Promise<DetectedLayoutEntry[]> {
  return recognizeLayout(image, rtl, true, onProgress, reviewStartedAt, sfxMode, sourceLang, liveTab, signal, cpuOnly, detector);
}

export function detectLayout(
  image: Blob,
  rtl: boolean,
  recognize: boolean,
  onProgress: ProgressCallback,
  reviewStartedAt?: number,
  sfxMode: 'keep' | 'remove' = 'remove',
  sourceLang: SourceLanguage = 'ja',
  { prepareCleanup = false, cpuOnly = false, detector }: Pick<JapaneseWorkerInputMap['layout'], 'prepareCleanup' | 'cpuOnly' | 'detector'> = {},
): Promise<DetectedLayoutEntry[]> {
  return recognize
    ? recognizeLayout(image, rtl, recognize, onProgress, reviewStartedAt, sfxMode, sourceLang, false, undefined, cpuOnly, detector)
    : runWorker(
        'layout',
        {
          image, rtl, recognize, reviewStartedAt, sfxMode,
          ...(sourceLang !== 'ja' ? { sourceLang } : {}),
          ...(prepareCleanup ? { prepareCleanup: true } : {}),
          ...(cpuOnly ? { cpuOnly: true } : {}),
          ...(detector ? { detector } : {}),
        },
        onProgress,
      );
}

async function recognizeLayout(
  image: Blob,
  rtl: boolean,
  recognize: boolean,
  onProgress: ProgressCallback,
  reviewStartedAt?: number,
  sfxMode: 'keep' | 'remove' = 'remove',
  sourceLang: SourceLanguage = 'ja',
  liveTab = false,
  signal?: AbortSignal,
  cpuOnly = false,
  detector?: JapaneseWorkerInputMap['layout']['detector'],
): Promise<DetectedLayoutEntry[]> {
  const layoutOptions = {
    ...(liveTab ? { liveTab: true } : {}),
    ...(cpuOnly ? { cpuOnly: true } : {}),
    ...(detector ? { detector } : {}),
  };
  signal?.throwIfAborted();
  const core = await editorCore();
  const extraLang = sourceLang !== 'ja' ? { sourceLang } : {};
  const useSimple = pageJson(core, TranslationJsonOp.OCR_HELPERS, {
    kind: 'japanese_page_simple',
    detector: detector ?? null,
    cpuOnly,
    liveTab,
    sourceLang,
    rtl,
    recognize,
    reviewStartedAt: reviewStartedAt ?? null,
    sfxMode,
  }).simple;
  const fallback = (): Promise<DetectedLayoutEntry[]> =>
    useSimple
      ? runWorker('ocr-layout', image, onProgress)
      : runWorker('layout', { image, rtl, recognize, reviewStartedAt, sfxMode, ...extraLang, ...layoutOptions }, onProgress);
  const detected = await nativeText(image);
  signal?.throwIfAborted();
  if (!detected?.length) return fallback();
  const { native } =
    sourceLang !== 'ja'
      ? assignMultilangNativeText(detected, [], rtl, sourceLang)
      : await assignNativeText(detected, [], rtl);
  signal?.throwIfAborted();
  if (!native?.length) return fallback();
  onProgress(
    sourceLang === 'ko'
      ? 'Đang ghép chữ Hàn đọc từ trình duyệt với vùng thoại…'
      : sourceLang === 'zh'
        ? 'Đang ghép chữ Trung đọc từ trình duyệt với vùng thoại…'
        : sourceLang === 'auto'
          ? 'Đang ghép chữ đọc từ trình duyệt với vùng thoại…'
          : 'Đang ghép chữ Nhật đọc từ trình duyệt với vùng thoại…',
  );
  // OCR boxes do not carry instance masks. Do not silently substitute them if
  // HighRes fails, otherwise Extra High would fall back to the old cleanup path.
  const regions = await runWorker('layout', { image, rtl, recognize: false, reviewStartedAt, sfxMode, ...layoutOptions }, onProgress);
  if (!regions.length) return [];
  const { texts = [] } =
    sourceLang !== 'ja'
      ? assignMultilangNativeText(detected, regions, rtl, sourceLang)
      : await assignNativeText(detected, regions, rtl);
  const needsOCR = (region: DetectedLayoutEntry, index: number): boolean =>
    !texts[index] || region.kind === 'free_text';
  signal?.throwIfAborted();
  const missing = regions.filter(needsOCR);
  const extra = missing.length
    ? await runWorker('ocr-regions', { image, regions: missing, ...extraLang }, onProgress)
    : [];
  const merged =
    pageJson(core, TranslationJsonOp.OCR_HELPERS, {
      kind: 'japanese_page_merge',
      texts: regions.map((_, i) => texts[i] ?? ''),
      isFreeText: regions.map(r => r.kind === 'free_text'),
      extra,
    }).merged ?? [];
  return regions.map((region, i) => ({ ...region, ja: merged[i] || '' }));
}

export function cleanJapanesePage(
  image: Blob,
  entries: CleanupRegionInput[],
  onProgress: ProgressCallback,
  keepScreentone = true,
  reviewStartedAt?: number,
  strategy?: CleanupStrategy,
  unclippedExtra = false,
  liveTab = false,
  captureBlocks = false,
  protectedBoxes?: PixelBox[],
): Promise<CleanupResult> {
  return runWorker(
    'clean',
    {
      image, entries, keepScreentone, reviewStartedAt,
      ...(captureBlocks ? { captureBlocks: true, protectedBoxes } : {}),
      ...(strategy ? { strategy, ...(unclippedExtra ? { unclippedExtra } : {}) } : {}),
      ...(liveTab ? { liveTab: true } : {}),
    },
    onProgress,
  );
}

export function detectKoharuMask(
  image: Blob,
  onProgress: ProgressCallback,
  { dilationPx = 3, boxes }: { dilationPx?: number; boxes?: NormalizedBox[] } = {},
): Promise<{ mask: Blob }> {
  return runWorker('detect-mask', { image, dilationPx, boxes }, onProgress);
}

export function runSceneStage(
  stage: 'detect' | 'inpaint',
  input: JapaneseWorkerInputMap['scene-detect'],
  onProgress: ProgressCallback,
): Promise<JapaneseWorkerResultMap['scene-detect']> {
  return runWorker(stage === 'detect' ? 'scene-detect' : 'scene-inpaint', input, onProgress);
}

export function recognizeImageScene(input: JapaneseWorkerInputMap['scene-ocr'], progress: ProgressCallback): Promise<JapaneseWorkerResultMap['scene-ocr']> {
  return runWorker('scene-ocr', input, progress);
}

export function saveImageSceneMask(input: JapaneseWorkerInputMap['scene-mask'], progress: ProgressCallback): Promise<JapaneseWorkerResultMap['scene-mask']> {
  return runWorker('scene-mask', input, progress);
}

export function inpaintKoharuMask(
  image: Blob,
  mask: Blob,
  onProgress: ProgressCallback,
  { baseClean, keepScreentone = true, patchOnly, cpuOnly }: { baseClean?: Blob | null; keepScreentone?: boolean; patchOnly?: boolean; cpuOnly?: boolean } = {},
): Promise<{
  overlay: Blob;
  regionsInpainted: number;
  fastFilled?: number;
  screentoneFilled?: number;
  teleaFilled?: number;
  lamaInpainted?: number;
}> {
  return runWorker('inpaint-mask', { image, mask, baseClean, keepScreentone, patchOnly, cpuOnly }, onProgress);
}
