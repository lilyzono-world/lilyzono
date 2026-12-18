const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');
const pageModule = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/koharu-page.wasm')));

const ui = runInNewContext(`${bundleFrontend(`
  export { setEditorCore } from './local-typeset/wasm.js';
  export { checkReaderPages, describeReaderIssue } from './raw/reader-review-quality.js';
  export { setUiLanguage } from './i18n.js';
`, ['./analytics.js'])}; frontend`, { require: () => ({}), document: { getElementById: () => null }, TextEncoder, TextDecoder });
ui.setEditorCore(new WebAssembly.Instance(pageModule, { canvas: { measure: () => 0 } }).exports);
const line = (ja, translation, extra) => ({ kind: 'dialogue', ja, translation, ...extra });
const check = entries => ui.checkReaderPages([{ index: 6, entries }], '').issues;

test('reader review crosses the WASM boundary without mutating inputs and formats TS bilingual descriptions', () => {
  const entries = [line('待って', 'Chờ đã'), line('あと１２分！', 'Còn ２１ phút!')];
  const before = structuredClone(entries);
  const issues = check(entries);
  assert.deepEqual(entries, before);
  assert.deepEqual(JSON.parse(JSON.stringify(issues)), [{
    kind: 'number', pageIndex: 6, lineIndex: 1, number: { source: '12', target: '21' }, excerpt: 'Còn ２１ phút!',
  }]);
  ui.setUiLanguage('vi');
  assert.equal(ui.describeReaderIssue(issues[0]), 'Kiểm tra số: 12 → 21');
  ui.setUiLanguage('en');
  assert.equal(ui.describeReaderIssue(issues[0]), 'Check number: 12 → 21');
});
