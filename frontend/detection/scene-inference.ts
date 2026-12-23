import { InferenceSession, Tensor } from 'onnxruntime-web';
import type { ProgressCallback } from '../types/domain.js';
import type { SceneGpuWorkerResponse } from '../types/worker.js';
import { inferenceWeights, saveWeights } from '../models/inference-weights.js';

const MODEL = 'https://huggingface.co/JustANormalTinkerer/hayai-yolo26l-segmentation/resolve/b9e00a9d1f95c408f6f42f2d10949f1c524d2345/model.onnx';
let cpu: Promise<InferenceSession> | undefined;
let gpuWorker: Worker | undefined;
let allowGpu = !/[?&](?:cpu|sceneCpu)=1(?:&|$)/.test(globalThis.location?.search || '');

export interface SceneTensor {
  data: Float32Array;
  dims: readonly number[];
}

export interface ScenePrediction {
  output0: SceneTensor;
  output1: SceneTensor;
  dispose(): void;
}

function onGpu(input: Tensor): Promise<ScenePrediction> {
  const sceneVersion = typeof __HASH_SCENE_GPU_WORKER__ === 'string' ? __HASH_SCENE_GPU_WORKER__ : 'dev';
  gpuWorker ??= new Worker(`/assets/scene-gpu-worker.js?v=${sceneVersion}`, { type: 'module' });
  const active = gpuWorker;
  // Retain the original input for a lossless CPU retry after GPU failure.
  const rgb = (input.data as Float32Array).slice();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(reject, new Error('WebGPU scene detector timed out')), 45_000);
    const finish = <T>(callback: (value: T) => void, value: T): void => {
      clearTimeout(timer);
      active.onmessage = active.onerror = active.onmessageerror = null;
      callback(value);
    };
    active.onmessage = ({ data }: MessageEvent<SceneGpuWorkerResponse>) => {
      if (data.error !== undefined) finish(reject, new Error(data.error));
      else finish(resolve, { output0: data.output0, output1: data.output1, dispose() {} });
    };
    active.onerror = ({ message }) => finish(reject, new Error(message || 'WebGPU scene worker error'));
    active.onmessageerror = () => finish(reject, new Error('Invalid WebGPU scene response'));
    try {
      active.postMessage({ url: MODEL, rgb, side: input.dims[2] }, [rgb.buffer]);
    } catch (error) {
      finish(reject, error);
    }
  });
}

export async function predictScene(input: Tensor, progress: ProgressCallback): Promise<ScenePrediction> {
  if (!cpu && !gpuWorker) {
    progress('Đang tải bộ tách nét SFX và chữ cảnh (~113 MB lần đầu)…');
    await saveWeights(MODEL);
  }
  if (allowGpu && typeof Worker === 'function' && globalThis.navigator?.gpu) {
    try {
      const adapter = gpuWorker || await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (adapter && !('info' in adapter && adapter.info?.isFallbackAdapter)) return await onGpu(input);
    } catch (error) {
      gpuWorker?.terminate();
      gpuWorker = undefined;
      console.warn('Lilyzono WebGPU scene detector:', error);
    }
  }
  allowGpu = false;
  cpu ??= inferenceWeights(MODEL)
    .then(bytes => InferenceSession.create(bytes, { executionProviders: ['wasm'] }))
    .catch(error => { cpu = undefined; throw error; });
  const result = await (await cpu).run({ images: input });
  return {
    output0: { data: result.output0.data as Float32Array, dims: result.output0.dims },
    output1: { data: result.output1.data as Float32Array, dims: result.output1.dims },
    dispose: () => Object.values(result).forEach(tensor => tensor.dispose()),
  };
}
