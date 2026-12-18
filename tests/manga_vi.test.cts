const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const wasmBytes = readFileSync(process.env.LETTERING_WASM || join(__dirname, '../dist/site/assets/koharu-page.wasm'));
const decoder = new TextDecoder();
const width = text => Array.from(text).length;
let wasm;
const { setEditorCore, balanceMangaVi } = runInNewContext(
  bundleFrontend(`export { setEditorCore } from './local-typeset/wasm.js'; export { balanceMangaVi } from './local-typeset/manga-vi.js'`) + ';frontend',
  { TextEncoder, TextDecoder },
);
wasm = new WebAssembly.Instance(new WebAssembly.Module(wasmBytes), {
  canvas: { measure: (ptr, len) => width(decoder.decode(new Uint8Array(wasm.memory.buffer, ptr, len))) },
}).exports;
setEditorCore(wasm);

test('Manga Việt WASM boundary preserves phrase balancing and budget constraints', () => {
  const input = ['CÔ ẤY SẴN', 'SÀNG TỪ', 'BỎ TẤT', 'CẢ'];
  const output = balanceMangaVi(input.join(' '), input, width, 10);
  assert.deepEqual([...output], ['CÔ ẤY', 'SẴN SÀNG', 'TỪ BỎ', 'TẤT CẢ']);
  assert.equal(output.join(' '), input.join(' '));
  assert.ok(output.every(line => width(line) <= 10));

  const bands = [9, 13, 14, 12, 10];
  const curvedInput = ['HỰ... SAO', 'NGƯỜI MÌNH', 'LẠI NÓNG', 'BỪNG LÊN', 'THẾ NÀY...'];
  const curved = balanceMangaVi(curvedInput.join(' '), curvedInput, width, 14, bands);
  assert.ok(curved.every((line, i) => width(line) <= bands[i]));
  assert.ok(curved.some(line => line.includes('NÓNG BỪNG')));
});
