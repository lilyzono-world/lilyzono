const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

test('LaMa GPU worker only loads the pinned model, reuses it and rejects an output of the wrong size', async () => {
  const messages = [], downloads = [];
  let loads = 0, disposed = 0;
  const self = { location: { origin: 'https://test.local' }, postMessage: m => messages.push(m) };
  let output = new Float32Array(12).fill(0.75);
  const env = { versions: { web: 'test' }, wasm: {}, webgpu: {} };
  const ort = {
    env, Tensor: class { dispose() { disposed++; } },
    InferenceSession: { async create() {
      loads++;
      return { run: async () => ({ output: { data: output, dispose() { disposed++; } } }) };
    } },
  };
  runInNewContext(bundleFrontend(`import './local-typeset/lama-gpu-worker.js';`, ['onnxruntime-web/webgpu']), {
    self, URL, Blob, AbortController, setTimeout, clearTimeout, performance, require: () => ort,
    navigator: { gpu: { requestAdapter: async () => ({ info: { vendor: 'nvidia' }, limits: {},
      features: new Set(), requestDevice: async () => ({}) }) } },
    fetch: async url => { downloads.push(url); return new Response(new Uint8Array([1])); },
  });
  const request = { data: { url: 'https://untrusted.invalid/', fixedWindows: true, width: 2, height: 2,
    rgb: new Float32Array(12), mask: new Float32Array(4) } };
  await self.onmessage(request);
  assert.deepEqual(messages.at(-1).output, output);
  output = new Float32Array(11);
  await self.onmessage(request);
  assert.match(messages.at(-1).error, /LaMa/);
  assert.equal(disposed, 6);
  assert.equal(loads, 1);
  assert.equal(downloads.length, 1);
  assert.match(downloads[0], /^https:\/\/huggingface\.co\/mayocream\/lama-manga-onnx\/resolve\/[a-f0-9]{40}\/lama-manga\.onnx$/);
  // Only the loader of the asyncify ORT runtime is same-origin.
  assert.equal(new URL(env.wasm.wasmPaths.mjs).origin, self.location.origin);
});
