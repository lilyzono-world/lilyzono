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

test('numeric review keeps the original text and reports one changed value with bilingual context', () => {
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

test('matches unordered integers once each, including repeats and zero', () => {
  const issues = check([
    line('３人で２日間', '2 days for 3 people'), line('０７分', '7 phút'),
    line('3人で3日間', '4 days for 3 people'), line('남은 기회는 0번', 'You have 1 try left'),
  ]);
  assert.deepEqual(Array.from(issues, i => [i.lineIndex, i.number.source, i.number.target]), [[2, '3', '4'], [3, '0', '1']]);
});

test('does not infer numbers from formatting, words, codes or ambiguous pairings', () => {
  assert.deepEqual(Array.from(check([
    line('１，２００円です', 'Giá 1.200 yên'), line('1500円', 'Giá 1\u202f500 yên'), line('重さは２．５キロ', 'Nặng 2,50 kg'),
    line('２万円', '20000 yen'), line('3000円', '3 nghìn yên'), line('午後３時', 'Lúc 15 giờ'),
    line('３日後', 'Ba ngày nữa'), line('二人いる', 'There are 2 people'), line('3人で2日', '2 days for three people'),
    line('3人で2日', '4 days for 5 people'), line('型番A12', 'Model B13'), line('１２？', '21!'),
  ])), []);
});

test('only translated visible dialogue gets numeric warnings; existing issues are preserved', () => {
  const issues = check([
    ...[{ visible: false }, { kind: 'free_text' }, { fontRole: 'sfx' }, { outlinedEffect: true }]
      .map(extra => line('あと3回', '4 lần nữa', extra)),
    line('あと3回', ''), line('あと3回', 'あと4回'),
  ]);
  assert.deepEqual(Array.from(issues, i => [i.lineIndex, i.kind]), [[4, 'missing'], [5, 'original']]);
});
