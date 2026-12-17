import { env } from 'onnxruntime-web';
import { inpaintMask, type RestoreRequest } from './local-typeset/cleanup.js';
import { visionThreads } from './translation/vision-runtime.js';
import type { WorkerScope } from './types/worker.js';

export type RestoreResponse = { progress: string } | { result: Blob } | { error: string };

const worker = self as unknown as WorkerScope<RestoreRequest, RestoreResponse>;
const file = 'ort-wasm-simd-threaded';
const version = env.versions.web;
env.wasm.numThreads = visionThreads;
env.wasm.wasmPaths = {
  mjs: new URL(`/assets/${file}.mjs?v=${version}`, worker.location.origin).href,
  wasm: new URL(`/assets/${file}.wasm?v=${version}`, worker.location.origin).href,
};

// The editor's WASM scratch buffers and the GPU worker are shared by all pages.
// Finish a request (including an error response) before starting the next one.
let pending = Promise.resolve();
worker.onmessage = ({ data }) => {
  pending = pending.then(async () => {
    try {
      worker.postMessage({ progress: 'Reading image and selection…' });
      const result = await inpaintMask(data, progress => worker.postMessage({ progress }));
      worker.postMessage({ result });
    } catch (error) {
      worker.postMessage({ error: error instanceof Error ? error.message : String(error) });
    }
  });
  return pending;
};
