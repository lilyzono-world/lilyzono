const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { transformSync } = require('esbuild');
const code = transformSync(readFileSync('frontend/local-typeset/scene-gpu-worker.ts', 'utf8'), {
  loader: 'ts', format: 'cjs', target: 'es2020',
}).code;

async function run({ invalid = false, fails = false } = {}) {
  let disposed = 0, response;
  const output = channels => ({ type: 'float32', dims: channels === 32 ? [1, channels, 1, 1] : [1, channels, 1], data: new Float32Array(channels).fill(invalid ? NaN : .5), dispose() { disposed++; } });
  const self = { location: { origin: 'https://example.test' }, postMessage(value) { response = value; } };
  runInNewContext(code, {
    self, URL, Error,
    require(name) {
      if (name === 'onnxruntime-web/webgpu') return {
        env: { wasm: {}, webgpu: {}, versions: { web: 'fixture' } },
        Tensor: class { dispose() { disposed++; } },
        InferenceSession: { create: async (_bytes, options) => {
          assert.equal(options.executionProviders[0], 'webgpu');
          return { run: async () => { if (fails) throw Error('device lost'); return { output0: output(40), output1: output(32) }; } };
        } },
      };
      if (name.endsWith('vision-runtime.js')) return { visionThreads: 2 };
      if (name.endsWith('inference-weights.js')) return { inferenceWeights: async () => new ArrayBuffer(0) };
      throw Error(name);
    },
  });
  await self.onmessage({ data: { url: 'fixture', rgb: new Float32Array(3), side: 1 } });
  return { response, disposed };
}

test('scene GPU releases input and output tensors after successful inference', async () => {
  const { response, disposed } = await run();
  assert.equal(response.output0.data[0], .5); assert.equal(disposed, 3);
});
test('non-finite scene GPU masks are rejected so the caller can retry on CPU', async () => {
  const { response, disposed } = await run({ invalid: true });
  assert.ok(response.error); assert.equal(response.output0, undefined); assert.equal(disposed, 3);
});
test('scene GPU releases input when inference fails', async () => {
  const { response, disposed } = await run({ fails: true });
  assert.equal(response.error, 'device lost'); assert.equal(disposed, 1);
});
