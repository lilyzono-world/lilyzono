const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInThisContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

// The layout itself is tested in crates/pipeline; this checks the values
// that cross the WASM boundary.
const api = runInThisContext(`(() => {${bundleFrontend(`export * from './translation/highres-layout.js'; export { loadHighResPage } from './translation/highres-input.js';`)}; return frontend; })()`);
const moduleBytes = readFileSync(join(__dirname, '../dist/site/assets/koharu-page.wasm'));
const core = new WebAssembly.Instance(new WebAssembly.Module(moduleBytes), { canvas: { measure: () => 0 } }).exports;

test('a dialogue block in a balloon comes back with its balloon, box and mask', () => {
  const width = 200, height = 200, side = 480;
  const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
  for (const top of [60, 80, 100]) for (let y = top; y < top + 12; y++) for (let x = 94; x < 106; x++) rgba.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 3);
  const logits = new Float32Array(1500).fill(-20);
  const boxes = new Float32Array(1200);
  logits[0] = 4; // query 0: dialogue
  logits[7] = 4; // query 1: balloon
  boxes.set([0.5, 0.43, 0.08, 0.28, 0.5, 0.45, 0.5, 0.6]);
  const square = (l, t, r, b) => {
    const m = new Float32Array(side * side).fill(-4);
    for (let y = t; y < b; y++) m.fill(4, y * side + l, y * side + r);
    return m;
  };
  api.loadHighResPage(core, rgba, width, height);
  const queries = api.planHighResLayout(core, logits, boxes, width, height);
  assert.deepEqual(queries, [0, 1]);
  api.projectHighResMask(core, 0, square(228, 144, 252, 264));
  api.projectHighResMask(core, 1, square(120, 72, 360, 360));
  const layout = api.finishHighResLayout(core, true);
  // The app engine sends the same numbers as little-endian f64, then the masks.
  const numbers = new Float64Array(core.memory.buffer, core.highres_layout_meta(), 2 + 4 + 22).slice();
  const maskBytes = layout.texts.reduce((sum, t) => sum + (t.mask ? t.mask.pixels.length : 0), 0);
  const body = new Uint8Array(numbers.length * 8 + maskBytes);
  numbers.forEach((n, i) => new DataView(body.buffer).setFloat64(i * 8, n, true));
  body.set(new Uint8Array(core.memory.buffer, core.highres_layout_masks(), maskBytes), numbers.length * 8);
  core.highres_release();
  const fromEngine = api.decodeEngineLayout(body.buffer);
  assert.deepEqual(JSON.stringify(fromEngine), JSON.stringify(layout));
  assert.throws(() => api.decodeEngineLayout(body.buffer.slice(0, body.length - 1)));
  const { texts, balloons } = layout;
  assert.equal(balloons.length, 1);
  assert.equal(texts.length, 1);
  const [text] = texts;
  assert.equal(text.label, 0);
  assert.equal(text.assisted, false);
  assert.deepEqual({ ...text.balloon }, { ...balloons[0] });
  assert.equal(text.panel, undefined);
  const { box, pixels } = text.mask;
  assert.equal(pixels.length, (box.right - box.left) * (box.bottom - box.top));
  const at = (x, y) => pixels[(y - box.top) * (box.right - box.left) + x - box.left];
  for (const y of [65, 85, 105]) assert.equal(at(100, y), 255);
});

test('wrong model output sizes are refused before reaching the core', () => {
  assert.throws(() => api.planHighResLayout(core, new Float32Array(10), new Float32Array(1200), 10, 10));
});
