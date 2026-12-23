import { CacheManager, ModelManager, Wllama, type ChatCompletionParams, type ChatCompletionResponse } from '@wllama/wllama';
import type { LocalTranslationMode, ProgressCallback } from '../types/domain.js';
import { jvr9Shards, jvr9Cache, fetchJvr9, freeStorageBytes, importJvr9, transferMeter } from './jvr9-storage.js';
import { BERGAMOT_CACHE_NAME } from './bergamot-models.js';
import { engineJvr, engineJvrChat, engineJvrDo } from './native-engine.js';

export type JvrModel = 'jvr' | 'jvr-lite' | 'jvr-9-quality';
export type BrowserTranslationModel = 'hy-mt3' | JvrModel | 'index-translate-9b';
export const isJvr = (model: string): model is JvrModel =>
  model === 'jvr' || model === 'jvr-lite' || model === 'jvr-9-quality';
/** JVR 7 Lite translates no better after thinking, and it would think even when told not to. */
export const jvrThinks = (model: JvrModel): boolean => model !== 'jvr-lite';
/** Whether the reply names the scene and who speaks to whom; JVR 9 Quality gives the lines alone. */
export const jvrNamesSpeakers = (model: JvrModel): boolean => model !== 'jvr-9-quality';
const jvrReasoning = (model: JvrModel) => ({
  reasoning_format: 'deepseek' as const,
  ...(jvrThinks(model)
    ? {
        reasoning_budget_tokens: 768,
        reasoning_budget_message: jvrNamesSpeakers(model)
          ? '\nDone thinking. Output ONLY the numbered lines now, in the form asked for.'
          : '\nDone thinking. Output ONLY the numbered Vietnamese lines now.',
      }
    : { reasoning_budget_tokens: 0 }),
});
// Pin weights as well as the WASM version: a cached model must not change underneath a chapter.
export const BROWSER_MODELS = {
  'hy-mt3': {
    label: 'Hy-MT3 1.8B',
    sizeLabel: '~1,35 GB',
    minBytes: 1.5e9,
    nCtx: 4096,
    url: 'https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF/resolve/02969629feae5b30a9c084179517a5de188f8862/Hy-MT3-1.8B-Q4_K_M.gguf',
  },
  'jvr': {
    label: 'JVR 7',
    sizeLabel: '~12,7 GB',
    minBytes: 13.3e9,
    nCtx: 6144,
    url: 'https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF/resolve/c099eb48e663fd284577b04978a94ffccb261841/gemma-4-26B-A4B-it-UD-Q3_K_M.gguf',
  },
  'jvr-lite': {
    label: 'JVR 7 Lite',
    sizeLabel: '~4,2 GB',
    minBytes: 4.5e9,
    nCtx: 4096,
    url: 'https://huggingface.co/surinatheworld/JVR/resolve/92f7a49bcf7a7faa40a236ff6437900aad655590/gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf',
  },
  'jvr-9-quality': {
    label: 'JVR 9 Quality',
    sizeLabel: '~6,7 GB',
    minBytes: 7.2e9,
    nCtx: 4096,
    url: jvr9Shards[0].url,
  },
  'index-translate-9b': {
    label: 'Index-Translate 9B',
    sizeLabel: '~5,8 GB',
    minBytes: 6.2e9,
    nCtx: 8192,
    url: 'https://huggingface.co/IndexTeam/Index-Translate-9B-GGUF/resolve/645939fbab839a656f1bc39975a872bc8ad749f8/Index-Translate-9B.Q4_K_M.gguf',
  },
} as const;
// The same model in the larger file JVR 7 came with before. Whoever has it saved goes on
// with it instead of downloading the smaller one.
const LARGER_JVR7 = {
  url: 'https://huggingface.co/surinatheworld/JVR/resolve/e5167e5aec341e13883a89b2c84c8891be22680c/gemma-4-26B-A4B-it-UD-Q4_K_M.gguf',
  size: 16_947_541_728,
};

export interface BrowserModelStorageInfo {
  deviceMemoryGb: number | null;
  hasWebGpu: boolean;
  crossOriginIsolated: boolean;
  freeBytes: number | null;
  totalBytes: number;
  cachedModels: BrowserTranslationModel[];
  /** Sizes of the JVR models the Windows app runs with llama.cpp instead of WebView2. */
  engineBytes: Partial<Record<BrowserTranslationModel, number>>;
  /** Set when JVR 7 is saved in its larger file. */
  jvr7Url?: string;
  jvr9Url?: string;
  jvr9SavedBytes: number;
  recommended: LocalTranslationMode;
}

let engine: Wllama | undefined;
let loadedModel: BrowserTranslationModel | undefined;
let loadedUrl: string | undefined;
let queue: Promise<unknown> = Promise.resolve();
let activeDownload: AbortController | undefined;
const downloadListeners = new Set<(downloading: boolean) => void>();
const cpuModels = new Set<BrowserTranslationModel>();

function notifyDownloadState(): void {
  const downloading = Boolean(activeDownload);
  for (const listener of downloadListeners) listener(downloading);
}

export function onBrowserModelDownloadState(listener: (downloading: boolean) => void): () => void {
  downloadListeners.add(listener);
  listener(Boolean(activeDownload));
  return () => downloadListeners.delete(listener);
}

export function abortBrowserModelDownload(): boolean {
  if (!activeDownload) return false;
  activeDownload.abort();
  return true;
}

async function listWllamaCacheEntries() {
  if (typeof CacheManager !== 'function') return [];
  try {
    return await new CacheManager().list();
  } catch {
    return [];
  }
}

async function prepareJvr9(url: string, signal: AbortSignal, progress: ProgressCallback) {
  if (url !== jvr9Shards[0].url || typeof CacheManager !== 'function') return;
  const cache = new CacheManager();
  await fetchJvr9(cache, signal, progress);
}

/** The size to show for a model: JVR 7 is a smaller file in the Windows app than in WebView2. */
export const modelSize = (model: BrowserTranslationModel, engineBytes?: number): string =>
  engineBytes ? `~${(engineBytes / 1e9).toFixed(1).replace('.', ',')} GB` : BROWSER_MODELS[model].sizeLabel;

const engineModelsNow = async () => (await engineJvr().catch(() => undefined)) ?? {};

/** Downloads a JVR model into the Windows app's own folder and waits for it. */
async function installInEngine(model: BrowserTranslationModel, signal: AbortSignal, progress: ProgressCallback) {
  const { label } = BROWSER_MODELS[model];
  const meter = transferMeter(amount => `Đang tải ${label}: ${amount}`, progress);
  const stop = () => { engineJvrDo('stop').catch(() => {}); };
  await engineJvrDo('install', model);
  signal.addEventListener('abort', stop, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      const now = (await engineModelsNow())[model];
      if (now?.state === 'ready') return;
      if (now?.state !== 'downloading') throw new Error(now?.error ?? '');
      meter({ loaded: now.done ?? 0, total: now.bytes });
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

export async function inspectBrowserModels(): Promise<BrowserModelStorageInfo> {
  const rawMem = (navigator as { deviceMemory?: unknown }).deviceMemory;
  const deviceMemoryGb = typeof rawMem === 'number' && Number.isFinite(rawMem) ? rawMem : null;
  const hasWebGpu = Boolean('gpu' in navigator && (navigator as { gpu?: unknown }).gpu);
  const crossOriginIsolated = Boolean(globalThis.crossOriginIsolated);

  const freeBytes = await freeStorageBytes();

  const entries = await listWllamaCacheEntries();
  const { url: jvr9Url, savedBytes: jvr9SavedBytes } = jvr9Cache(entries);
  let jvr7Url: string | undefined;
  let totalBytes = 0;
  const cachedModels: BrowserTranslationModel[] = [];
  for (const entry of entries) {
    totalBytes += typeof entry.size === 'number' ? entry.size : 0;
  }
  for (const model of Object.keys(BROWSER_MODELS) as BrowserTranslationModel[]) {
    if (model === 'jvr-9-quality') {
      if (jvr9Url) cachedModels.push(model);
      continue;
    }
    const spec = BROWSER_MODELS[model];
    const fileName = spec.url.split('/').pop() ?? '';
    const hit = entries.some(
      entry => entry.metadata?.originalURL === spec.url || (fileName && entry.name.includes(fileName)),
    );
    if (hit) cachedModels.push(model);
    else if (model === 'jvr' && entries.some(
      entry => entry.metadata?.originalURL === LARGER_JVR7.url && entry.size === LARGER_JVR7.size,
    )) {
      cachedModels.push(model);
      jvr7Url = LARGER_JVR7.url;
    }
  }

  const engineBytes: BrowserModelStorageInfo['engineBytes'] = {};
  for (const [model, { state, bytes }] of Object.entries(await engineModelsNow())) {
    if (!isJvr(model)) continue;
    engineBytes[model] = bytes;
    if (state !== 'ready') continue;
    totalBytes += bytes;
    if (!cachedModels.includes(model)) cachedModels.push(model);
  }

  const recommended: LocalTranslationMode =
    (deviceMemoryGb !== null && deviceMemoryGb <= 8) || (freeBytes !== null && freeBytes < 6.5e9)
      ? 'hy-mt3-vi'
      : 'index-translate-9b';

  return {
    deviceMemoryGb,
    hasWebGpu,
    crossOriginIsolated,
    freeBytes,
    totalBytes,
    cachedModels,
    engineBytes,
    jvr7Url,
    jvr9Url,
    jvr9SavedBytes,
    recommended,
  };
}

export async function clearBrowserModelCache(): Promise<void> {
  abortBrowserModelDownload();
  const cleanup = queue.then(async () => {
    await leaveBrowserModel();
    cpuModels.clear();
    if (await engineJvr().catch(() => undefined)) await engineJvrDo('remove');
    if (typeof CacheManager === 'function') {
      await new CacheManager().clear().catch(() => {});
    }
    await globalThis.caches?.delete?.(BERGAMOT_CACHE_NAME).catch(() => {});
  });
  queue = cleanup.catch(() => {});
  return cleanup;
}

async function ensureBrowserStorageReady(model: BrowserTranslationModel, requireIsolation: boolean) {
  if (!globalThis.isSecureContext || !navigator.storage?.getDirectory) {
    throw new Error('Dịch trong trình duyệt cần HTTPS và trình duyệt hỗ trợ lưu model trên thiết bị.');
  }
  if (requireIsolation && !globalThis.crossOriginIsolated) {
    throw new Error('Trình duyệt chưa bật bộ nhớ đa luồng. Hãy tải lại Lilyzono trong một tab riêng.');
  }
  const spec = BROWSER_MODELS[model];
  if (typeof CacheManager === 'function' && navigator.storage) {
    const info = await inspectBrowserModels();
    if (model === 'jvr-9-quality' && info.jvr9Url) return { ...spec, url: info.jvr9Url };
    if (model === 'jvr' && info.jvr7Url) return { ...spec, url: info.jvr7Url };
    const required = spec.minBytes - (model === 'jvr-9-quality' ? info.jvr9SavedBytes : 0);
    if (!info.cachedModels.includes(model) && info.freeBytes !== null && info.freeBytes < required) {
      throw new Error(
        `Không đủ bộ nhớ trống trên trình duyệt cho ${spec.label} (cần khoảng ${(required / 1e9).toFixed(1)} GB, còn ${(info.freeBytes / 1e9).toFixed(1)} GB). Hãy xóa model đã lưu hoặc chuyển sang Hy-MT3 1.8B.`,
      );
    }
  }
  return spec;
}

async function leaveBrowserModel(): Promise<void> {
  await engine?.exit().catch(() => {});
  engine = undefined;
  loadedModel = undefined;
  loadedUrl = undefined;
}

async function load(model: BrowserTranslationModel, progress: ProgressCallback): Promise<Wllama> {
  const spec = await ensureBrowserStorageReady(model, true);
  if (engine && (loadedModel === model || (loadedUrl === spec.url && !cpuModels.has(model) && loadedModel !== 'jvr-9-quality' && model !== 'jvr-9-quality'))) {
    loadedModel = model;
    return engine;
  }
  await leaveBrowserModel();
  // Both would want the graphics card.
  if (await engineJvr().catch(() => undefined)) await engineJvrDo('close').catch(() => {});
  progress(`Đang chuẩn bị ${spec.label} trên thiết bị này…`);
  const instance = new Wllama({ default: '/assets/wllama/4.0.0/wllama.wasm' }, {
    allowOffline: true,
    suppressNativeLog: true,
    logger: { debug() {}, log() {}, warn() {}, error() {} },
  });
  instance.setCompat({ wasm: '/assets/wllama/4.0.0/compat.wasm' });
  const controller = new AbortController();
  activeDownload = controller;
  notifyDownloadState();
  try {
    await prepareJvr9(spec.url, controller.signal, progress);
    const meter = transferMeter(amount => `Đang tải ${spec.label}: ${amount}`, progress);
    await instance.loadModelFromUrl(spec.url, {
      signal: controller.signal,
      n_ctx: spec.nCtx,
      ...(isJvr(model) ? jvrReasoning(model) : {}),
      ...(model === 'jvr-9-quality'
        ? {
            flash_attn: true,
            cache_type_k: 'q8_0' as const,
            cache_type_v: 'q8_0' as const,
          }
        : {}),
      n_threads: Math.max(2, Math.min(8, (navigator.hardwareConcurrency || 4) - 1)),
      n_batch: 128,
      n_ubatch: 64,
      ...(cpuModels.has(model) ? { n_gpu_layers: 0 } : {}),
      cache_idle_slots: false,
      jinja: true,
      progressCallback: ({ loaded, total }) => total > 0 && loaded < total
        ? meter({ loaded, total })
        : progress(cpuModels.has(model) ? `Đang nạp ${spec.label} trên CPU vào bộ nhớ thiết bị…` : `Đang nạp ${spec.label} vào bộ nhớ thiết bị…`),
    });
    engine = instance;
    loadedModel = model;
    loadedUrl = spec.url;
    return instance;
  } catch (error) {
    await instance.exit().catch(() => {});
    if (controller.signal.aborted) {
      throw new Error(`Đã hủy tải ${spec.label}.`);
    }
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Không nạp được ${spec.label} trong trình duyệt. Kiểm tra mạng, dung lượng trống và bộ nhớ thiết bị. ${detail}`);
  } finally {
    if (activeDownload === controller) {
      activeDownload = undefined;
      notifyDownloadState();
    }
  }
}

// Download weights directly into OPFS without spinning up WASM/WebGPU RAM during installation.
// The Windows app downloads the JVR models it can run itself into its own folder.
export function installBrowserModel(model: BrowserTranslationModel, progress: ProgressCallback): Promise<void> {
  const task = queue.then(() => install(model, progress));
  queue = task.catch(() => {});
  return task;
}

async function install(model: BrowserTranslationModel, progress: ProgressCallback): Promise<void> {
  const native = (await engineModelsNow())[model];
  if (!native && typeof ModelManager !== 'function') {
    await load(model, progress);
    return;
  }
  const spec = native ? BROWSER_MODELS[model] : await ensureBrowserStorageReady(model, false);
  progress(`Đang chuẩn bị tải ${spec.label} (${modelSize(model, native?.bytes)}) về thiết bị…`);
  const manager = new ModelManager({
    allowOffline: true,
    logger: { debug() {}, log() {}, warn() {}, error() {} },
  });
  const controller = new AbortController();
  activeDownload = controller;
  notifyDownloadState();
  try {
    if (native) {
      await installInEngine(model, controller.signal, progress);
      return;
    }
    await prepareJvr9(spec.url, controller.signal, progress);
    const meter = transferMeter(amount => `Đang tải ${spec.label}: ${amount}`, progress);
    await manager.getModelOrDownload(
      { url: spec.url },
      {
        signal: controller.signal,
        progressCallback: ({ loaded, total }) => total > 0 && loaded < total
          ? meter({ loaded, total })
          : progress(`Đang hoàn tất lưu ${spec.label} trên thiết bị…`),
      },
    );
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(`Đã hủy tải ${spec.label}.`);
    }
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Không tải được ${spec.label}. Kiểm tra mạng và dung lượng trống trên thiết bị. ${detail}`);
  } finally {
    if (activeDownload === controller) {
      activeDownload = undefined;
      notifyDownloadState();
    }
  }
}

export function importJvr9Model(files: File[], progress: ProgressCallback): Promise<void> {
  const task = queue.then(async () => {
    if (!globalThis.isSecureContext || !navigator.storage?.getDirectory) {
      throw new Error('Cần HTTPS và trình duyệt hỗ trợ lưu model trên thiết bị.');
    }
    const controller = new AbortController();
    activeDownload = controller;
    notifyDownloadState();
    try {
      await importJvr9(new CacheManager(), files, controller.signal, progress);
    } catch (error) {
      if (controller.signal.aborted) throw new Error('Đã hủy nhập JVR 9 Quality.');
      throw error;
    } finally {
      activeDownload = undefined;
      notifyDownloadState();
    }
  });
  queue = task.catch(() => {});
  return task;
}

/** Several replies to one request, each as a choice of its own. Only llama.cpp in the app can write them. */
interface Drafts {
  count: number;
  temperature: number;
}

/** Translates with llama.cpp in the Windows app; nothing where the model is WebView2's to run. */
async function engineChat(
  model: JvrModel,
  { abortSignal, ...params }: ChatCompletionParams,
  progress: ProgressCallback,
  drafts?: Drafts,
): Promise<ChatCompletionResponse | undefined> {
  const native = (await engineModelsNow())[model];
  if (!native) return undefined;
  if (native.state !== 'ready') {
    // Saved in WebView2 by an earlier version: it goes on there.
    if ((await inspectBrowserModels()).cachedModels.includes(model)) return undefined;
    await install(model, progress);
  }
  await leaveBrowserModel();
  abortSignal?.throwIfAborted();
  const { label } = BROWSER_MODELS[model];
  progress(`${label} đang dịch trên thiết bị này…`);
  try {
    return await engineJvrChat(model, {
      ...params,
      ...jvrReasoning(model),
      ...(drafts ? { n: drafts.count, temperature: drafts.temperature } : {}),
      cache_prompt: false,
    }, abortSignal) as ChatCompletionResponse;
  } catch (error) {
    abortSignal?.throwIfAborted();
    throw new Error(`Không chạy được ${label} trên máy này. ${error instanceof Error ? error.message : String(error)}`);
  }
}

// One resident model and one generation at a time, including raw chapter jobs.
// A rejected job must not poison subsequent requests.
export function browserChat(
  model: BrowserTranslationModel,
  params: ChatCompletionParams,
  progress: ProgressCallback,
  drafts?: Drafts,
) {
  const task = queue.then(async () => {
    // Reject multimodal requests before allocating memory or downloading JVR weights.
    if (isJvr(model) && params.messages.some(message => typeof message.content !== 'string')) {
      throw new Error('JVR chỉ dịch văn bản. Hãy nhận diện chữ bằng OCR của Lilyzono trước.');
    }
    if (isJvr(model)) {
      const reply = await engineChat(model, params, progress, drafts);
      if (reply) return reply;
    }
    for (;;) {
      params.abortSignal?.throwIfAborted();
      const instance = await load(model, progress);
      params.abortSignal?.throwIfAborted();
      const { label } = BROWSER_MODELS[model];
      progress(cpuModels.has(model) ? `${label} đang dịch trên CPU của thiết bị…` : `${label} đang dịch trên thiết bị này…`);
      try {
        return await instance.createChatCompletion({ ...params, cache_prompt: false, stream: false });
      } catch (error) {
        params.abortSignal?.throwIfAborted();
        // Some WebGPU drivers abort during KV readback on long pages. Keep the same
        // weights and retry once on CPU, rather than returning an opaque '(ABORT)'.
        await leaveBrowserModel();
        const runtimeCrash = typeof error === 'object' && error !== null && 'name' in error && error.name === 'RuntimeError';
        if (!cpuModels.has(model) && runtimeCrash) {
          cpuModels.add(model);
          progress('GPU không hoàn tất được bản dịch. Đang thử lại cùng model trên CPU…');
          continue;
        }
        throw error;
      }
    }
  });
  queue = task.catch(() => {});
  return task;
}
