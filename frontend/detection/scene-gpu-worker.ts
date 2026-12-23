import { env, InferenceSession, Tensor } from 'onnxruntime-web/webgpu';
import { visionThreads } from '../models/vision-runtime.js';
import type { SceneGpuWorkerRequest, SceneGpuWorkerResponse, WorkerScope } from '../types/worker.js';
import { inferenceWeights } from '../models/inference-weights.js';

const workerSelf = self as unknown as WorkerScope<SceneGpuWorkerRequest, SceneGpuWorkerResponse>;
const file = 'ort-wasm-simd-threaded.asyncify';
const version = env.versions.web;
env.wasm.numThreads = visionThreads;
env.wasm.wasmPaths = {
  mjs: new URL(`/assets/${file}.mjs?v=${version}`, workerSelf.location.origin).href,
  wasm: `https://cdn.jsdelivr.net/npm/onnxruntime-web@${version}/dist/${file}.wasm`,
};
// Keep the original FP32 weights and all input/output resolutions. No FP16
// conversion, quantization, or reduced-resolution detection is used here.
env.webgpu.powerPreference = 'high-performance';
let detector: InferenceSession | undefined;

workerSelf.onmessage = async ({ data: { url, rgb, side } }) => {
  let input: Tensor | undefined;
  let result: InferenceSession.OnnxValueMapType | undefined;
  try {
    detector ??= await InferenceSession.create(await inferenceWeights(url), { executionProviders: ['webgpu'] });
    input = new Tensor('float32', rgb, [1, 3, side, side]);
    result = await detector.run({ images: input });
    const copy = (tensor: Tensor, channels: number, rank: number) => {
      if (tensor.type !== 'float32' || tensor.dims.length !== rank || tensor.dims[0] !== 1 || tensor.dims[1] !== channels ||
          tensor.data.length !== tensor.dims.reduce((size, dimension) => size * dimension, 1)) {
        throw new Error('Đầu ra GPU phân vùng SFX không hợp lệ.');
      }
      const data = (tensor.data as Float32Array).slice();
      if (data.some(value => !Number.isFinite(value))) throw new Error('Mặt nạ SFX GPU chứa giá trị không hợp lệ.');
      return { data, dims: tensor.dims };
    };
    const output0 = copy(result.output0, 40, 3), output1 = copy(result.output1, 32, 4);
    workerSelf.postMessage({ output0, output1 }, [output0.data.buffer, output1.data.buffer]);
  } catch (error) {
    workerSelf.postMessage({ error: error instanceof Error ? error.message : String(error) });
  } finally {
    input?.dispose();
    if (result) Object.values(result).forEach(tensor => tensor.dispose());
  }
};
