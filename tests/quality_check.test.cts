const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');
const { pageModule } = require('./helpers/frontend-harness.cts');

const code = bundleFrontend(`
  export { checkReaderPages, describeReaderIssue } from './raw/reader-review-quality.js';
  export { setEditorCore } from './local-typeset/wasm.js';
  export { setUiLanguage } from './i18n.js';
`, ['./analytics.js']);

function loadUi(withCore = true) {
  const ui = runInNewContext(`${code}; frontend`, {
    require: () => ({}),
    document: { getElementById: () => null },
    TextEncoder,
    TextDecoder,
  });
  if (withCore) {
    ui.setEditorCore(new WebAssembly.Instance(pageModule, { canvas: { measure: () => 0 } }).exports);
  }
  return ui;
}

const line = (ja, translation, extra) => ({ kind: 'dialogue', ja, translation, ...extra });

test('numeric review keeps the original text and reports one changed value with bilingual context', () => {
  const ui = loadUi();
  const entries = [line('待って', 'Chờ đã'), line('あと１２分！', 'Còn ２１ phút!')];
  const before = structuredClone(entries);
  const issues = ui.checkReaderPages([{ index: 6, entries }], '').issues;
  assert.deepEqual(entries, before);
  assert.deepEqual(JSON.parse(JSON.stringify(issues)), [{
    kind: 'number', pageIndex: 6, lineIndex: 1, number: { source: '12', target: '21' }, excerpt: 'Còn ２１ phút!',
  }]);
  ui.setUiLanguage('vi');
  assert.equal(ui.describeReaderIssue(issues[0]), 'Kiểm tra số: 12 → 21');
  ui.setUiLanguage('en');
  assert.equal(ui.describeReaderIssue(issues[0]), 'Check number: 12 → 21');
});

test('reader quality bridge rejects unloaded WASM and tolerates lone surrogates across JSON', () => {
  const unloaded = loadUi(false);
  assert.throws(() => unloaded.checkReaderPages([{ index: 0, entries: [line('あ', 'a')] }], ''), /WASM/);

  const ui = loadUi();
  const report = ui.checkReaderPages([{
    index: 2,
    entries: [line('あと3回 \uD83D', '4 lần nữa \uDC00')],
  }], '');
  assert.equal(report.pageCount, 1);
  assert.equal(report.checkedLines, 1);
  assert.equal(report.issues.length, 1);
  assert.equal(report.issues[0].kind, 'number');
  assert.deepEqual(JSON.parse(JSON.stringify(report.issues[0].number)), { source: '3', target: '4' });
});
