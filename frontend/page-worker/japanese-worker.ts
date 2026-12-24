import { env } from '@huggingface/transformers';
import { env as visionEnv } from 'onnxruntime-web';
import { type DetectedLayoutEntry, type SourceLanguage } from '../types/domain.js';
import { type JapaneseWorkerRequest, type JapaneseWorkerResponse, type WorkerScope } from '../types/worker.js';
import { reportModelDownloads } from '../models/model-fetch.js';
import { recognizeCjkRegions } from '../ocr/cjk-ocr.js';
import { comicLayout } from '../detection/comic-layout.js';
import { expectLayout, koharuLayout } from '../detection/koharu-layout.js';
import { JAPANESE, recognizeRegions } from '../ocr/manga-ocr.js';
import { pageCanvas } from '../ocr/ocr-image.js';
import { hasSourceScript } from '../ocr/source-scripts.js';
import { visionThreads } from '../models/vision-runtime.js';

const workerSelf = self as unknown as WorkerScope<JapaneseWorkerRequest, JapaneseWorkerResponse>;

env.allowLocalModels = false;
env.useWasmCache = false;
const onnxWasm = env.backends.onnx.wasm!;
onnxWasm.numThreads = visionThreads;
visionEnv.wasm.numThreads = visionThreads;
const ortVersion = env.backends.onnx.versions!.web;
// Keep both CPU runtimes on the matching binary shipped with this web build.
onnxWasm.wasmPaths = {
  mjs: new URL(`/assets/ort-wasm-simd-threaded.mjs?v=${ortVersion}`, workerSelf.location.origin).href,
  wasm: new URL(`/assets/ort-wasm-simd-threaded.wasm?v=${ortVersion}`, workerSelf.location.origin).href,
};
visionEnv.wasm.wasmPaths = onnxWasm.wasmPaths;

const progress = (message: string): void => workerSelf.postMessage({ progress: message });
// LaMa can go on downloading after the work that asked for it; that says nothing on the page.
let working = 0;
reportModelDownloads(message => { if (working) progress(message); });

async function readPage(
  blob: Blob,
  recognize = true,
  rtl = true,
  reviewStartedAt?: number,
  sfxMode: 'keep' | 'remove' = 'remove',
  sourceLang: SourceLanguage = 'ja',
  detector: 'highres' | 'legacy' = 'highres',
  cpuOnly = false,
): Promise<DetectedLayoutEntry[]> {
  const layout = detector === 'legacy'
    ? await comicLayout(await pageCanvas(blob), rtl, progress, reviewStartedAt, sfxMode)
    : (await koharuLayout(blob, rtl, progress, cpuOnly)).filter(entry => sfxMode !== 'keep' || entry.label !== 1);
  if (!recognize) return layout;
  const image = await pageCanvas(blob);
  if (sourceLang !== 'ja') {
    const texts = await recognizeCjkRegions(image, layout, sourceLang, progress, recognizeRegions);
    return layout.map((entry, i) => ({
      ...entry,
      ja: hasSourceScript(texts[i], sourceLang) ? texts[i] : '',
    }));
  }
  const texts = await recognizeRegions(image, layout, progress);
  return layout.map((entry, i) => ({
    ...entry,
    ja: JAPANESE.test(texts[i]) ? texts[i] : '',
  }));
}

workerSelf.onmessage = async ({ data }) => {
  working++;
  try {
    let result: unknown;
    if (data.type === 'scene-mask') {
      const { paintSceneMask } = await import('./scene-worker.js');
      result = await paintSceneMask(data.input);
    } else if (data.type === 'scene-ocr') {
      const { recognizeSceneBlocks } = await import('./scene-worker.js');
      result = await recognizeSceneBlocks(data.input, progress);
    } else if (data.type === 'scene-detect' || data.type === 'scene-inpaint') {
      const { detectSceneBlocks, inpaintSceneBlocks } = await import('./scene-worker.js');
      result = await (data.type === 'scene-detect' ? detectSceneBlocks : inpaintSceneBlocks)(data.input, progress, onnxWasm.wasmPaths);
    } else if (data.type === 'clean') {
      const { cleanPage } = await import('../cleanup/cleanup.js');
      result = await cleanPage(data.input, progress, onnxWasm.wasmPaths);
    } else if (data.type === 'detect-mask') {
      const { detectMask } = await import('../cleanup/cleanup.js');
      result = await detectMask(data.input, progress, onnxWasm.wasmPaths);
    } else if (data.type === 'inpaint-mask') {
      const { inpaintMask } = await import('../cleanup/cleanup.js');
      result = await inpaintMask(data.input, progress, onnxWasm.wasmPaths);
    } else if (data.type === 'expect-layout') {
      expectLayout(data.input);
    } else if (data.type === 'ocr-layout') {
      result = await readPage(data.input);
    } else if (data.type === 'layout') {
      if (data.input.prepareCleanup) {
        const { cpuOnly } = data.input;
        void import('../cleanup/cleanup.js').then(({ prepareLaMaForCleanup }) => prepareLaMaForCleanup(cpuOnly)).catch(() => {});
      }
      result = await readPage(
        data.input.image,
        data.input.recognize,
        data.input.rtl,
        data.input.reviewStartedAt,
        data.input.sfxMode,
        data.input.sourceLang,
        data.input.detector,
        data.input.cpuOnly,
      );
    } else if (data.type === 'ocr-regions') {
      const pageImg = await pageCanvas(data.input.image);
      const sourceLang = data.input.sourceLang ?? 'ja';
      if (sourceLang !== 'ja') {
        const texts = await recognizeCjkRegions(pageImg, data.input.regions, sourceLang, progress, recognizeRegions);
        result = texts.map(text => (hasSourceScript(text, sourceLang) ? text : ''));
      } else {
        const texts = await recognizeRegions(pageImg, data.input.regions, progress);
        result = texts.map(text => (JAPANESE.test(text) ? text : ''));
      }
    } else {
      throw new Error('Chế độ xử lý ảnh không hợp lệ.');
    }
    workerSelf.postMessage({ result });
  } catch (error) {
    console.warn('Lilyzono image processing:', error);
    const message = error instanceof Error ? error.message : '';
    workerSelf.postMessage({
      error: /expected magic word|no available backend found/i.test(message)
        ? `Lỗi khởi tạo bộ xử lý ảnh/OCR của Lilyzono. Hãy tải lại trang. ${message}`
        : message || 'Không xử lý được ảnh. Hãy thử lại trang này.',
    });
  } finally {
    working--;
  }
};
