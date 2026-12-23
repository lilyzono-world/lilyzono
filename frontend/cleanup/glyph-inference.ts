import { InferenceSession, Tensor } from 'onnxruntime-web';
import type { ProgressCallback } from '../types/domain.js';
import type { GlyphGpuWorkerResponse } from '../types/worker.js';
import { inferenceWeights, saveWeights } from '../models/inference-weights.js';

const MODEL = 'https://huggingface.co/mayocream/comic-text-detector-onnx/resolve/a5d67ec772adef819ef5b0e7aa701fcf4c8bf74a/comic-text-detector.onnx';
let detector: InferenceSession | undefined;
let gpuWorker: Worker | undefined;
let allowGpu = !/[?&]cpu=1(?:&|$)/.test(globalThis.location?.search || '');
let glyphTime: number | undefined;

interface GlyphPrediction {
  data: Float32Array;
  dims: readonly number[];
  blocks?: Float32Array;
  dispose(): void;
}

export function estimateGlyphTime(): number | undefined {
  return glyphTime;
}

function runOnGpu(
  rgb: Float32Array,
  side: number,
  includeBlocks: boolean,
): Promise<GlyphPrediction & { warm: boolean; duration: number }> {
  const glyphVersion = typeof __HASH_GLYPH_GPU_WORKER__ === 'string' ? __HASH_GLYPH_GPU_WORKER__ : 'dev';
  gpuWorker ??= new Worker(`/assets/glyph-gpu-worker.js?v=${glyphVersion}`, { type: 'module' });
  const active = gpuWorker;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WebGPU glyph detector timed out')), 30_000);
    const finish = <T>(callback: (value: T) => void, value: T): void => {
      clearTimeout(timer);
      callback(value);
    };
    active.onmessage = ({ data }: MessageEvent<GlyphGpuWorkerResponse>) => {
      if (data.error !== undefined) finish(reject, new Error(data.error));
      else finish(resolve, { ...data, dispose() {} });
    };
    active.onerror = ({ message }) => finish(reject, new Error(message));
    active.onmessageerror = () => finish(reject, new Error('Invalid WebGPU glyph response'));
    active.postMessage({ url: MODEL, rgb, side, includeBlocks });
  });
}

function recordTime(duration: number, warm: boolean): void {
  // The first execution can include shader compilation even with weights
  // loaded. A one-off delay must not prevent future pages from running.
  if (!Number.isFinite(duration) || (!warm && duration > 12_000)) return;
  glyphTime = glyphTime === undefined ? duration : 0.35 * duration + 0.65 * glyphTime;
}

export async function predictGlyphs(
  rgb: Float32Array,
  side: number,
  progress: ProgressCallback,
  includeBlocks = false,
): Promise<GlyphPrediction> {
  if (!detector && !gpuWorker) {
    progress('Đang nạp model tách nét chữ (~95 MB lần đầu)…');
    await saveWeights(MODEL);
  }
  if (allowGpu && navigator.gpu) {
    try {
      const adapter = gpuWorker || (await navigator.gpu.requestAdapter());
      if (adapter && !('info' in adapter && adapter.info?.isFallbackAdapter)) {
        progress('Đang tách nét chữ, chữ cảnh và SFX trên GPU…');
        const result = await runOnGpu(rgb, side, includeBlocks);
        recordTime(result.duration, result.warm);
        return result;
      }
    } catch (error) {
      gpuWorker?.terminate();
      gpuWorker = undefined;
      glyphTime = undefined;
      console.warn('Lilyzono WebGPU glyph detector:', error);
    }
  }
  allowGpu = false;
  const warm = Boolean(detector);
  detector ??= await InferenceSession.create(await inferenceWeights(MODEL), {
    executionProviders: ['wasm'],
  });
  progress('Đang tách nét chữ, chữ cảnh và SFX…');
  const started = performance.now();
  const input = new Tensor('float32', rgb, [1, 3, side, side]);
  let seg: Tensor | undefined;
  let blk: Tensor | undefined;
  try {
    ({ seg, blk } = await detector.run({ images: input }, includeBlocks ? ['seg', 'blk'] : ['seg']));
  } finally {
    input.dispose();
  }
  recordTime(performance.now() - started, warm);
  const segTensor = seg;
  const blkTensor = blk;
  return {
    data: segTensor.data as Float32Array,
    dims: segTensor.dims,
    blocks: blkTensor ? (blkTensor.data as Float32Array) : undefined,
    dispose() {
      segTensor.dispose();
      blkTensor?.dispose();
    },
  };
}
