const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const wasmBytes = readFileSync(join(__dirname, '../dist/site/assets/koharu-page.wasm'));
const ctx = { TextEncoder, TextDecoder };
runInNewContext(
  bundleFrontend(`export { balanceMangaVi } from './local-typeset/manga-vi.js'; export { setEditorCore } from './local-typeset/wasm.js';`),
  ctx,
);
const { balanceMangaVi, setEditorCore } = ctx.frontend;
let measureActive;
const { exports: core } = new WebAssembly.Instance(new WebAssembly.Module(wasmBytes), {
  canvas: {
    measure(ptr, len) {
      const text = new TextDecoder().decode(new Uint8Array(core.memory.buffer, ptr, len));
      return measureActive ? measureActive(text) : Array.from(text).length;
    },
  },
});
setEditorCore(core);

const width = text => Array.from(text).length;

test('balanceMangaVi crosses the WASM boundary and matches the fitted row budget', () => {
  const input = ['CÔ ẤY SẴN', 'SÀNG TỪ', 'BỎ TẤT', 'CẢ'];
  measureActive = width;
  const output = balanceMangaVi(input.join(' '), input, width, 10);
  assert.deepEqual([...output], ['CÔ ẤY', 'SẴN SÀNG', 'TỪ BỎ', 'TẤT CẢ']);
  assert.equal(balanceMangaVi('TỪ BỎ\nTẤT CẢ', ['TỪ BỎ', 'TẤT CẢ'], width, 14).join('\n'), 'TỪ BỎ\nTẤT CẢ');
});
