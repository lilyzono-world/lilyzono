const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');
const pageModule = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/koharu-page.wasm')));
const initWasm = target => target.setEditorCore(new WebAssembly.Instance(pageModule, { canvas: { measure: () => 0 } }).exports);
const context = {};
runInNewContext(bundleFrontend("export { setEditorCore } from './local-typeset/wasm.js'; export { includeCaptionEllipses, supportedCaptionAlpha } from './local-typeset/caption-mask.js';"), context);
initWasm(context.frontend);

test('caption-mask TS wrappers marshal RGBA buffers across the WASM boundary', () => {
  const scene = new Uint8ClampedArray(400), glyph = new Uint8ClampedArray(400);
  for (let i = 0; i < 100; i++) {
    if (i < 80) scene[i * 4 + 3] = 255;
    if (i % 2 === 0) glyph[i * 4 + 3] = 255;
  }
  const result = context.frontend.supportedCaptionAlpha(scene, glyph);
  assert.ok(result && result.length === 400 && result[3] === 255 && result[7] === 0);

  const width = 40, height = 40, pixels = new Uint8ClampedArray(width * height * 4).fill(255);
  const selected = new Uint8ClampedArray(pixels.length);
  for (const y of [8, 16, 24]) for (let dy = 0; dy < 3; dy++) for (let dx = 0; dx < 3; dx++) {
    const i = ((y + dy) * width + (10 + dx)) * 4;
    pixels[i] = pixels[i + 1] = pixels[i + 2] = 0;
  }
  context.frontend.includeCaptionEllipses(selected, pixels, width, height, { left: 5, top: 4, right: 35, bottom: 35 });
  assert.equal(selected[(8 * width + 10) * 4 + 3], 255);
});
