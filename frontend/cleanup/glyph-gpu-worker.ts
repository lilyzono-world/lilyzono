import { env, InferenceSession, Tensor } from 'onnxruntime-web/webgpu';
import { visionThreads } from '../models/vision-runtime.js';
import type { GlyphGpuWorkerRequest, GlyphGpuWorkerResponse, WorkerScope } from '../types/worker.js';
import { inferenceWeights } from '../models/inference-weights.js';

const workerSelf = self as unknown as WorkerScope<GlyphGpuWorkerRequest, GlyphGpuWorkerResponse>;

const file = 'ort-wasm-simd-threaded.asyncify';
const version = env.versions.web;
env.wasm.numThreads = visionThreads;
env.wasm.wasmPaths = {
  mjs: new URL(`/assets/${file}.mjs?v=${version}`, workerSelf.location.origin).href,
  wasm: `https://cdn.jsdelivr.net/npm/onnxruntime-web@${version}/dist/${file}.wasm`,
};

let detector: InferenceSession | undefined;
workerSelf.onmessage = async ({ data: { url, rgb, side, includeBlocks } }) => {
  try {
    const warm = Boolean(detector);
    detector ??= await InferenceSession.create(await inferenceWeights(url), {
      executionProviders: ['webgpu'],
    });
    const started = performance.now();
    const input = new Tensor('float32', rgb, [1, 3, side, side]);
    const { seg, blk } = await detector.run(
      { images: input },
      includeBlocks ? ['seg', 'blk'] : ['seg'],
    );
    try {
      const data = (seg.data as Float32Array).slice();
      const blocks = blk ? (blk.data as Float32Array).slice() : undefined;
      workerSelf.postMessage(
        { data, blocks, dims: seg.dims, warm, duration: performance.now() - started },
        blocks ? [data.buffer, blocks.buffer] : [data.buffer],
      );
    } finally {
      seg.dispose();
      blk?.dispose();
    }
  } catch (error) {
    workerSelf.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
