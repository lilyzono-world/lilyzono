const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cjs');

const api = runInNewContext(bundleFrontend(`
  export { normalizeMaskAlpha, extractMaskRegions, splitOversizedMaskBoxes } from './local-typeset/cleanup.js';
  export { isSmoothBoundaryForTelea, teleaInpaintRegion, dilateAlphaBuffer } from './local-typeset/cleanup-pro.js';
  export { wideContextRedrawWindows } from './local-typeset/redraw-windows.js';
`, ['onnxruntime-web']) + '\nfrontend', { require: () => ({}) });

test('mask selection uses every nonzero alpha, ignores RGB and clips to page edges', () => {
  const mask = new Uint8ClampedArray(80 * 20 * 4);
  mask.set([255, 255, 255, 0]);
  assert.equal(api.extractMaskRegions(mask, 80, 20).length, 0);
  mask[3] = 1;
  mask[7] = 127;
  mask[mask.length - 1] = 255;
  api.normalizeMaskAlpha(mask);
  assert.deepEqual([mask[3], mask[7], mask[11]], [255, 255, 0]);
  assert.deepEqual(structuredClone(api.extractMaskRegions(mask, 80, 20)), [
    { left: 0, top: 0, right: 4, bottom: 3 },
    { left: 77, top: 17, right: 80, bottom: 20 },
  ]);
  const inferenceMask = api.dilateAlphaBuffer(mask, 80, 20, 3);
  assert.equal(inferenceMask[11], 255);
  assert.equal(mask[11], 0, 'inference expansion must not change the authorized selection');
});

test('oversized selections retain full coverage in overlapping native-resolution windows', () => {
  const bounds = { left: 30, top: 8, right: 1050, bottom: 530 };
  const boxes = api.splitOversizedMaskBoxes([bounds]);
  assert.equal(boxes.length, 6);
  assert.equal(boxes[0].right - boxes[1].left, 48);
  const windows = api.wideContextRedrawWindows(boxes.map(box => ({ box, drawMask() {} })), 1100, 610);
  const covered = new Uint8Array(1100 * 610);
  for (const { box, regions } of windows) {
    for (const size of [box.right - box.left, box.bottom - box.top]) {
      assert.ok(size <= 512 && size % 32 === 0);
    }
    for (const { box: part } of regions) {
      assert.ok(part.left >= box.left && part.top >= box.top && part.right <= box.right && part.bottom <= box.bottom);
      for (let y = part.top; y < part.bottom; y++) covered.fill(1, y * 1100 + part.left, y * 1100 + part.right);
    }
  }
  assert.equal(covered.reduce((sum, pixel) => sum + pixel), (1050 - 30) * (530 - 8));
});

test('Telea repairs a small smooth patch, preserves its surroundings and rejects sharp edges', () => {
  const page = new Uint8ClampedArray(16 * 16 * 4).fill(255);
  const mask = new Uint8ClampedArray(page.length);
  const p = (8 * 16 + 8) * 4;
  page.set([0, 0, 0, 255], p);
  mask[p + 3] = 255;
  assert.ok(api.isSmoothBoundaryForTelea(page, mask, 16, 16));
  const repaired = api.teleaInpaintRegion(page, mask, 16, 16);
  assert.ok(repaired.every(value => value === 255));
  assert.equal(page[p], 0);
  page.set([0, 0, 0, 255], p + 4);
  assert.equal(api.isSmoothBoundaryForTelea(page, mask, 16, 16), false);
});

test('restore worker serializes errors and empty masks without loading any model', async () => {
  const messages = [];
  const self = { location: { origin: 'https://test.local' }, postMessage: m => messages.push(m) };
  const env = { versions: { web: 'test' }, wasm: {} };
  const image = new Blob(['source']), wrong = new Blob(), mask = new Blob(['mask']);
  const original = new Uint8ClampedArray([45, 50, 60, 255, 1, 2, 3, 100]);
  class EmptyCanvas {
    getContext() { return this; }
    drawImage(bitmap) { this.pixels = bitmap.pixels; }
    getImageData() { return { data: this.pixels }; }
    convertToBlob({ type }) { return new Blob([this.pixels], { type }); }
  }
  runInNewContext(bundleFrontend(`import './restore-worker.js';`, ['onnxruntime-web']), {
    self, URL, Blob, OffscreenCanvas: EmptyCanvas, require: () => ({ env }),
    createImageBitmap: async blob => ({
      width: blob === wrong ? 1 : 2, height: 1, close() {},
      pixels: blob === image ? original : new Uint8ClampedArray(8),
    }),
  });
  await Promise.all([wrong, mask].map(mask => self.onmessage({ data: { image, mask } })));
  assert.deepEqual(messages.map(m => Object.keys(m)[0]), ['progress', 'error', 'progress', 'progress', 'result']);
  assert.match(messages[1].error, /same dimensions/);
  const { result } = messages.at(-1);
  assert.equal(result.type, 'image/png');
  assert.deepEqual(new Uint8ClampedArray(await result.arrayBuffer()), original);
  assert.equal(new URL(env.wasm.wasmPaths.wasm).origin, self.location.origin);
});

test('LaMa GPU worker only loads the pinned model, reuses it and rejects a single non-finite output', async () => {
  const messages = [], downloads = [];
  let loads = 0, disposed = 0;
  const self = { location: { origin: 'https://test.local' }, postMessage: m => messages.push(m) };
  const output = new Float32Array(12).fill(0.75);
  const env = { versions: { web: 'test' }, wasm: {}, webgpu: {} };
  const ort = {
    env, Tensor: class { dispose() { disposed++; } },
    InferenceSession: { async create() {
      loads++;
      return { run: async () => ({ output: { data: output, dispose() { disposed++; } } }) };
    } },
  };
  runInNewContext(bundleFrontend(`import './local-typeset/lama-gpu-worker.js';`, ['onnxruntime-web/webgpu']), {
    self, URL, Blob, AbortSignal, performance, require: () => ort,
    navigator: { gpu: { requestAdapter: async () => ({ info: { vendor: 'nvidia' }, limits: {},
      features: new Set(), requestDevice: async () => ({}) }) } },
    fetch: async url => { downloads.push(url); return new Response(new Uint8Array([1])); },
  });
  const request = { data: { url: 'https://untrusted.invalid/', fixedWindows: true, width: 2, height: 2,
    rgb: new Float32Array(12), mask: new Float32Array(4) } };
  await self.onmessage(request);
  assert.deepEqual(messages.at(-1).output, output);
  output[1] = NaN;
  await self.onmessage(request);
  assert.match(messages.at(-1).error, /Invalid LaMa/);
  assert.equal(disposed, 6);
  assert.equal(loads, 1);
  assert.equal(downloads.length, 1);
  assert.match(downloads[0], /^https:\/\/huggingface\.co\/mayocream\/lama-manga-onnx\/resolve\/[a-f0-9]{40}\/lama-manga\.onnx$/);
  assert.equal(new URL(env.wasm.wasmPaths.wasm).origin, self.location.origin);
});
