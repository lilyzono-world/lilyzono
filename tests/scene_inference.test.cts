const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { transformSync } = require('esbuild');
const code = transformSync(readFileSync('frontend/detection/scene-inference.ts', 'utf8'), {
  loader: 'ts', format: 'cjs', target: 'es2020',
}).code;

function harness({ gpu = true, failure, query = '' } = {}) {
  const calls = { workers: 0, terminated: 0, cpu: 0, cpuLoads: 0, disposed: 0, saved: 0, requests: [] };
  const output = () => ({ data: new Float32Array([.25]), dims: [1, 40, 1], dispose() { calls.disposed++; } });
  class Worker {
    constructor() { calls.workers++; }
    postMessage(message, transfer) {
      calls.requests.push(message);
      assert.ok(transfer.includes(message.rgb.buffer));
      queueMicrotask(() => this.onmessage({ data: failure ? { error: failure } : { output0: output(), output1: output() } }));
    }
    terminate() { calls.terminated++; }
  }
  const module = { exports: {} };
  runInNewContext(code, {
    module, Worker, setTimeout, clearTimeout, console: { warn() {} }, location: { search: query },
    navigator: { gpu: gpu ? { requestAdapter: async () => ({ info: { isFallbackAdapter: false } }) } : undefined },
    require(name) {
      if (name === 'onnxruntime-web') return { InferenceSession: { create: async (_bytes, options) => {
        assert.equal(options.executionProviders[0], 'wasm'); calls.cpuLoads++;
        return { run: async ({ images }) => { calls.cpu++; assert.deepEqual(Array.from(images.data), [.5, .25, 1]); return { output0: output(), output1: output() }; } };
      } } };
      if (name === '../models/inference-weights.js') return {
        saveWeights: async () => { assert.equal(calls.workers, 0, 'the time limit of the GPU worker does not cover the download'); calls.saved++; },
        inferenceWeights: async () => new ArrayBuffer(0),
      };
      throw Error(name);
    },
  });
  const input = { data: new Float32Array([.5, .25, 1]), dims: [1, 3, 1, 1] };
  return { calls, input, predict: () => module.exports.predictScene(input, () => {}) };
}

test('scene GPU reuses its worker and transfers a copy while retaining CPU retry input', async () => {
  const h = harness();
  await h.predict(); await h.predict();
  assert.equal(h.calls.workers, 1); assert.equal(h.calls.cpu, 0); assert.equal(h.calls.saved, 1);
  assert.notEqual(h.calls.requests[0].rgb.buffer, h.input.data.buffer);
  assert.deepEqual(Array.from(h.input.data), [.5, .25, 1]);
});

test('failed scene GPU retries the same pixels on CPU and does not repeat failed GPU work', async () => {
  const h = harness({ failure: 'device lost' });
  const first = await h.predict(); first.dispose();
  const second = await h.predict(); second.dispose();
  assert.equal(h.calls.workers, 1); assert.equal(h.calls.terminated, 1);
  assert.equal(h.calls.cpuLoads, 1); assert.equal(h.calls.cpu, 2); assert.equal(h.calls.disposed, 4);
});

test('scene detection supports CPU-only devices and the explicit CPU override', async () => {
  for (const options of [{ gpu: false }, { query: '?cpu=1' }, { query: '?sceneCpu=1' }]) {
    const h = harness(options); const result = await h.predict(); result.dispose();
    assert.equal(h.calls.workers, 0); assert.equal(h.calls.cpu, 1); assert.equal(h.calls.disposed, 2);
  }
});
