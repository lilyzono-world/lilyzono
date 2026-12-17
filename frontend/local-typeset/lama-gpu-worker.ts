import { env, InferenceSession, Tensor } from 'onnxruntime-web/webgpu';
import { visionThreads } from '../translation/vision-runtime.js';
import { inferenceGpuDevice } from '../translation/gpu-device.js';
import type { LamaGpuWorkerRequest, LamaGpuWorkerResponse, WorkerScope } from '../types/worker.js';
import { inferenceWeights } from './inference-weights.js';
import { allowLamaWindows, MODEL_URL } from './lama-shape.js';

const workerSelf = self as unknown as WorkerScope<LamaGpuWorkerRequest, LamaGpuWorkerResponse>;

const file = 'ort-wasm-simd-threaded.asyncify';
const version = env.versions.web;
env.wasm.numThreads = visionThreads;
env.webgpu.powerPreference = 'high-performance';
env.wasm.wasmPaths = {
  mjs: new URL(`/assets/${file}.mjs?v=${version}`, workerSelf.location.origin).href,
  wasm: `https://cdn.jsdelivr.net/npm/onnxruntime-web@${version}/dist/${file}.wasm`,
};

let session: InferenceSession | undefined;
let sessionFixed = false;
let device: GPUDevice | undefined;
let prepared: Promise<void> | undefined;
let hasRun = false;

async function getSession(fixedWindows: boolean): Promise<InferenceSession> {
  if (session && sessionFixed === fixedWindows) {
    return session;
  }
  await session?.release().catch(() => {});
  session = undefined;
  hasRun = false;
  const bytes = await inferenceWeights(MODEL_URL);
  device ??= await inferenceGpuDevice();
  session = await InferenceSession.create(fixedWindows ? bytes : allowLamaWindows(bytes), {
    executionProviders: [{ name: 'webgpu', device, preferredLayout: 'NHWC' }, 'wasm'],
    freeDimensionOverrides: { batch: 1 },
  });
  sessionFixed = fixedWindows;
  return session;
}

workerSelf.onmessage = async ({ data }) => {
  // Ignore data.url: only the pinned graph may be downloaded and executed.
  const { fixedWindows } = data;
  if (data.prepare) {
    // A speculative failure is retried by the first real redraw.
    prepared ??= getSession(fixedWindows).then(() => {}, () => {}).finally(() => {
      prepared = undefined;
    });
    return;
  }
  const { rgb, mask, width, height } = data;
  try {
    workerSelf.postMessage({ phase: 'loading' });
    if (prepared) await prepared;
    const model = await getSession(fixedWindows);
    const warm = hasRun;
    workerSelf.postMessage({ phase: 'running', warm });
    const started = performance.now();
    const imageTensor = new Tensor('float32', rgb, [1, 3, height, width]);
    const maskTensor = new Tensor('float32', mask, [1, 1, height, width]);
    let output: Tensor | undefined;
    try {
      ({ output } = await model.run({ image: imageTensor, mask: maskTensor }));
      const data = output.data as Float32Array;
      const expected = width * height * 3;
      if (data.length !== expected) {
        throw new Error('Kích thước đầu ra LaMa GPU không khớp.');
      }
      // Every painted pixel must be valid before returning the GPU patch.
      // Sparse sampling can miss a corrupted value between sample points.
      for (let i = 0; i < data.length; i++) {
        if (!Number.isFinite(data[i])) {
          throw new Error('WebGPU LaMa trả về giá trị không hợp lệ.');
        }
      }
      const copied = data.slice();
      hasRun = true;
      workerSelf.postMessage(
        { output: copied, warm, duration: performance.now() - started },
        [copied.buffer],
      );
    } finally {
      imageTensor.dispose();
      maskTensor.dispose();
      output?.dispose();
    }
  } catch (error) {
    workerSelf.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
