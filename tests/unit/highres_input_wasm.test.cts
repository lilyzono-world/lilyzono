const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInThisContext } = require('node:vm');
const { bundleFrontend } = require('../helpers/bundle-frontend.cts');

// The resizing is tested in crates/pipeline; this checks the page and the
// bands that cross the WASM boundary.
const { loadHighResPage, prepareHighResInput } = runInThisContext(`(() => {${bundleFrontend(`export * from './detection/highres-input.js';`)}; return frontend; })()`);
const moduleBytes = readFileSync(join(__dirname, '../../dist/site/assets/koharu-page.wasm'));
const core = new WebAssembly.Instance(new WebAssembly.Module(moduleBytes), { canvas: { measure: () => 0 } }).exports;

test('HighRes: the page arrives as RGB and the bands join into one planar tensor', () => {
  try {
    // At the model's own size each value is its pixel, normalised.
    const side = 70, height = 33, rgba = new Uint8ClampedArray(side * height * 4);
    for (let i = 0; i < rgba.length; i++) rgba[i] = (i * 37 + i % 647) & 255;
    const rgb = loadHighResPage(core, rgba, side, height);
    assert.deepEqual(Array.from(rgb), Array.from(rgba).filter((_, i) => i % 4 !== 3));
    const tensor = prepareHighResInput(core, rgba, side, height, side);
    assert.equal(tensor.length, 3 * side * side);
    const mean = [.485, .456, .406], deviation = [.229, .224, .225];
    for (let c = 0; c < 3; c++) for (let i = 0; i < side * side; i++) {
      const value = i < side * height ? rgba[i * 4 + c] : 255;
      assert.equal(tensor[c * side * side + i], Math.fround((value / 255 - mean[c]) / deviation[c]));
    }
  } finally { core.highres_release(); }
});

test('HighRes: reject wrong sizes and release per-page scratch on completion', () => {
  const rgba = new Uint8ClampedArray(5 * 2 * 4);
  assert.throws(() => loadHighResPage(core, rgba, 5, 3), /không hợp lệ/);
  assert.throws(() => prepareHighResInput(core, rgba, 5, 2, 0.5), /Không chuẩn bị được/);
  loadHighResPage(core, rgba, 5, 2);
  assert.ok(core.highres_input_band(5, 2, 64, 0, 32));
  assert.equal(core.highres_input_band(5, 2, 64, 0, 33), 0);
  assert.equal(core.highres_input_band(5, 2, 64, 60, 10), 0);
  assert.equal(core.highres_input_band(2, 2, 64, 0, 32), 0);
  core.highres_release();
  assert.equal(core.highres_input_band(5, 2, 64, 0, 32), 0);
});
