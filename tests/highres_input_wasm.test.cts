const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInThisContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const { highResInput, prepareHighResInput } = runInThisContext(`(() => {${bundleFrontend(`export * from './translation/highres-input.js';`)}; return frontend; })()`);
const moduleBytes = readFileSync(join(__dirname, '../dist/site/assets/koharu-page.wasm'));
const core = new WebAssembly.Instance(new WebAssembly.Module(moduleBytes), { canvas: { measure: () => 0 } }).exports;

function fixture(w, h, seed) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < rgba.length; ++i) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    rgba[i] = seed >>> 24;
  }
  return rgba;
}

function check(w, h, side) {
  const rgba = fixture(w, h, w + h * side);
  const expected = highResInput(rgba, w, h, side);
  const { tensor, engine } = prepareHighResInput(core, rgba, w, h, side);
  assert.equal(engine, 'rust');
  assert.equal(tensor.length, 3 * side * side);
  assert.equal(Buffer.compare(Buffer.from(tensor.buffer), Buffer.from(expected.buffer)), 0, `FP32 parity ${w}x${h} to ${side}`);
  const ptr = core.highres_page_input(w * h * 3);
  const rgb = new Uint8Array(core.memory.buffer, ptr, w * h * 3);
  for (let p = 0; p < w * h; p += Math.max(1, Math.floor(w * h / 1000))) {
    for (let c = 0; c < 3; c++) assert.equal(rgb[p * 3 + c], rgba[p * 4 + c]);
  }
}

test('HighRes: real WASM bands give bit-identical tensors across both filters, tails and padding', () => {
  try {
    for (const dims of [[1, 1, 1], [2, 1, 1], [1, 5, 9], [2, 3, 32], [35, 48, 33], [59, 33, 65], [17, 2051, 129], [2093, 71, 65], [256, 256, 256], [191, 257, 1920]]) {
      check(...dims);
    }
    for (let i = 1; i <= 50; ++i) check((113 * i) % 309 + 1, (79 * i) % 193 + 1, (19 * i) % 151 + 1);
  } finally { core.highres_release(); }
});

test('HighRes: reject out-of-range bands and release per-page scratch on completion', () => {
  core.highres_page_input(30);
  assert.ok(core.highres_input_band(5, 2, 64, 0, 32));
  assert.equal(core.highres_input_band(5, 2, 64, 0, 33), 0);
  assert.equal(core.highres_input_band(5, 2, 64, 60, 10), 0);
  assert.equal(core.highres_input_band(2, 2, 64, 0, 32), 0);
  core.highres_release();
  assert.equal(core.highres_input_band(5, 2, 64, 0, 32), 0);
});

test('HighRes: an older cached core uses the original TypeScript path', () => {
  const old = { memory: core.memory, highres_page_input: core.highres_page_input };
  const rgba = fixture(16, 24, 50);
  const { tensor, engine } = prepareHighResInput(old, rgba, 16, 24, 65);
  assert.equal(engine, 'typescript');
  assert.deepEqual(tensor, highResInput(rgba, 16, 24, 65));
  assert.throws(() => prepareHighResInput(old, rgba, 1, 1, 5), RangeError);
  core.highres_release();
});
