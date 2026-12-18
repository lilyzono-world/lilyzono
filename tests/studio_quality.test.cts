const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');
const pageModule = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/koharu-page.wasm')));
const initWasm = target => target.setEditorCore(new WebAssembly.Instance(pageModule, { canvas: { measure: () => 0 } }).exports);

const core = runInNewContext(`${bundleFrontend(`
  export { setEditorCore } from './local-typeset/wasm.js';
  export { checkProjectQuality, editorIssuePositions } from './local-typeset/quality-check.js';
  export * from './local-typeset/quality-presets.js';
`)}; frontend`, { TextEncoder, TextDecoder });
initWasm(core);
const plain = value => JSON.parse(JSON.stringify(value));
const entry = (ja, translation, fields = {}) => ({
  ja, translation, kind: 'dialogue', source: { left: 20, top: 22, right: 38, bottom: 48 }, ...fields,
});
const edited = (entries, fields = {}) => ({ entries, overflow: [], cleanupSkipped: [], unplaced: [], layoutPending: false, ...fields });

function memoryStorage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
}

test('review checks all pages, including unassigned lines and unprocessed pages; hidden/kept effects are not false alarms', () => {
  const input = [
    { pageIndex: 0, editor: edited([
      entry('会いたい', '  '), entry('안 녕!', '안녕。'), entry('面白い', 'That was 面白い!'),
      entry('', 'Wait! ﾊｲ'), entry('会いたい', '', { visible: false }),
      entry('ドン', '', { kind: 'free_text' }), entry('！？', '!?'), entry('', 'A very long English line'),
      entry('It is me.', 'IT IS ME!'), entry('Nagi', 'Nagi'),
    ], { overflow: [4, 7], cleanupSkipped: [7], unplaced: ['Next script line', '  '] }) },
    { pageIndex: 1, editor: edited([entry('またね', 'Hẹn gặp lại')], { overflow: [0], layoutPending: true }) },
    { pageIndex: 2 },
  ];
  const before = plain(input);
  const report = core.checkProjectQuality(input);
  assert.equal(report.pageCount, 3);
  assert.equal(report.pendingLayouts, 1);
  assert.equal(report.checkedLines, 8);
  assert.deepEqual(plain(report.issues.map(i => [i.kind, i.pageIndex, i.lineIndex ?? i.unplacedIndex])), [
    ['missing', 0, 0], ['unchanged', 0, 1], ['original', 0, 2], ['original', 0, 3], ['overflow', 0, 7],
    ['uncleaned', 0, 7], ['unchanged', 0, 8], ['unplaced', 0, 0], ['unopened', 2, null],
  ]);
  assert.deepEqual(input, before);
});

test('glossary review matches explicit names, longest source first, with sensible target boundaries', () => {
  const report = core.checkProjectQuality([{ pageIndex: 4, editor: edited([
    entry('凪子と話した。', 'I spoke to Nagiko.'),
    entry('凪さんだよ。', 'That’s Kanagi.'),
    entry('凪と凪が話した。', 'Nagi talked to his friend.'),
    entry('玲 is speaking', 'Đại   Linh đang nói.'),
    entry('Xưng hô: Mai', 'Current pronoun'),
    entry('曖昧だ', 'This is ambiguous'),
    entry('Sara is arriving', 'Sarah is arriving'),
    entry('Saran is arriving', 'Saran is here'),
  ]) }], [
    '- 凪 -> Nagi', '凪子 → Nagiko', '玲 => Đại Linh', 'Xưng hô: Mai → An (xưng "em", gọi "chị")',
    '曖昧 = Unclear', '曖昧 → Ambiguous', 'Sara → Sara', '別名 → Nickname/Alias',
  ].join('\n'));
  assert.deepEqual(plain(report.issues.map(i => [i.kind, i.lineIndex, i.term])), [
    ['term', 1, { source: '凪', target: 'Nagi' }], ['term', 6, { source: 'Sara', target: 'Sara' }],
  ]);
});

test('renderer indices are translated to actual editor rows across reordered or cloned blocks', () => {
  const stable = entry('雪', 'Snow', { id: 'snow' });
  const legacy = entry('水', 'Water');
  const a = entry('文', 'Text');
  const b = { ...a };
  const rendered = [{ ...stable }, entry('', 'An added effect'), { ...legacy }, { ...b }, a];
  assert.deepEqual(plain(core.editorIssuePositions([legacy, stable, a, b], rendered, [1, 2, 3, 4, 5, 0, 6, 1])), [1, 0, 2]);
});

test('series presets are separate and portable, and do not save fixed sizes or unknown keys', () => {
  const storage = memoryStorage();
  const rgb = [0, 100, 255];
  const preset = core.captureSeriesStyle('  Lora  ', {
    font: 'Manga Face', fill: rgb, size: 28, shape: 'ellipse', leading: 1.2, rotate: -10, vertical: false,
    uppercase: true, curve: Infinity, strokeFill: [123, 456, 0], apiKey: 'private',
  });
  rgb[0] = 100;
  assert.deepEqual(plain(preset), { font: 'Lora', style: { font: 'Manga Face', fill: [0, 100, 255], vertical: false, uppercase: true, rotate: -10 } });
  assert.equal(core.saveSeriesStyle('  Ｆrieren  ', preset, storage), true);
  assert.equal(core.saveSeriesStyle('Another Manga', { font: 'Tahoma', style: { italic: true } }, storage), true);
  assert.deepEqual(plain(core.loadSeriesStyle('frieren', storage)), plain(preset));
  assert.equal(core.loadSeriesStyle('ANOTHER   MANGA', storage).font, 'Tahoma');
  assert.equal(core.loadSeriesStyle('third', storage), undefined);
  assert.doesNotMatch(storage.getItem(core.SERIES_STYLE_STORAGE_KEY), /private|size|leading|ellipse/);
  assert.equal(core.saveSeriesStyle('', preset, storage), false);
  assert.equal(core.saveSeriesStyle('Test', preset, { ...storage, setItem() { throw Error('quota'); } }), false);
  storage.setItem(core.SERIES_STYLE_STORAGE_KEY, 'not JSON');
  assert.equal(core.loadSeriesStyle('Frieren', storage), undefined);
});

const uiBundle = bundleFrontend(`
  export { setEditorCore } from './local-typeset/wasm.js';
  export { setupQualityTools, warnStudioQualityBeforeExport } from './local-typeset/quality.js';
  export { setUiLanguage } from './i18n.js';
  export { editorState } from './editor/state.js';
`, ['../editor/workbench.js', './session.js', '../translation/series-memory.js', '../editor/glossary-presets.js']);

function harness() {
  let focused;
  class Node {
    children = []; dataset = {}; attrs = {}; listeners = {}; textContent = ''; className = ''; hidden = false; disabled = false; value = '';
    constructor(tag, id = '') { this.tag = tag; this.id = id; }
    append(...children) { children.forEach(child => { child.parentElement = this; }); this.children.push(...children); }
    insertBefore(child, target) { child.parentElement = this; this.children.splice(this.children.indexOf(target), 0, child); }
    replaceChildren(...children) { this.children.forEach(child => { child.parentElement = null; }); this.children = []; this.append(...children); }
    setAttribute(key, value) { this.attrs[key] = value; }
    addEventListener(key, cb) { (this.listeners[key] ??= []).push(cb); }
    fire(key, event = { target: this }) { for (const cb of this.listeners[key] ?? []) cb(event); }
    click() { if (!this.disabled) this.fire('click'); }
    focus() { focused = this; }
    flat() { return [this, ...this.children.flatMap(n => n.flat())]; }
    get classList() { return { contains: value => this.className.split(/\s+/).includes(value) }; }
    querySelectorAll(selector) {
      if (selector.startsWith('.')) return this.flat().filter(n => n.classList.contains(selector.slice(1)));
      return [];
    }
    closest(selector) {
      if (this.dataset.format && this.dataset.format !== 'lzp' && selector.includes(`#${this.parentElement?.id} [data-format]`)) return this;
      return null;
    }
  }
  const dom = new Node('document');
  const append = (parent, id, tag = 'div') => { const node = new Node(tag, id); parent.append(node); return node; };
  const dock = append(dom, 'dock');
  const dockBody = append(dock, 'dock-body');
  append(dockBody, 'dock-layers-panel');
  const edit = append(dockBody, 'dock-edit', 'button');
  const fileList = append(dom, 'file-list');
  const local = append(dom, 'local-typeset-results');
  const manual = append(dom, 'manual-typeset-results');
  const localExport = append(dom, 'local-typeset-exports');
  const manualExport = append(dom, 'manual-typeset-exports');
  const guide = append(dom, 'api-guide', 'textarea');
  manualExport.className = 'inactive-export';
  const doc = Object.assign(dom, {
    getElementById: id => dom.flat().find(node => node.id === id) ?? null,
    createElement: tag => new Node(tag),
    documentElement: {},
  });
  const ids = id => doc.getElementById(id);
  const selection = { files: ['one.png', 'two.png', 'three.png'].map(name => ({ name })), index: 0 };
  const calls = [];
  const handles = new Map();
  for (let i = 0; i < selection.files.length; i++) {
    const button = append(fileList, `thumb-${i}`, 'button');
    button.className = 'page-select';
    button.addEventListener('click', () => { selection.index = i; calls.push(`page:${i}`); });
  }
  edit.addEventListener('click', () => calls.push('dialogue'));
  const addHandle = (root, index, snapshot) => {
    const article = append(root, '', 'article');
    article.hidden = index !== selection.index || root === manual;
    const handle = {
      index, file: selection.files[index],
      getQualitySnapshot: () => snapshot,
      get dialogueEntries() { return snapshot.entries; },
      selectDialogue: line => calls.push(`line:${index}:${line}`),
      selectUnplacedLine: line => calls.push(`unplaced:${index}:${line}`),
      captureSeriesStyle() { calls.push(`capture:${index}`); return { font: 'Lora', style: { uppercase: true, fill: [10, 20, 30] } }; },
      applySeriesStyle(preset) { calls.push(['apply', index, plain(preset)]); },
    };
    handles.set(article, handle);
    return { article, handle };
  };
  const modules = {
    '../editor/workbench.js': {
      getWorkbenchSelection: () => selection,
      showWorkbenchResults: root => calls.push(`group:${root.id}`),
    },
    './session.js': { getPageEditor: article => handles.get(article) },
    '../translation/series-memory.js': { getActiveSeries: () => 'Sora' },
    '../editor/glossary-presets.js': { findGlossaryPresetByName: () => undefined, loadGlossaryPresets: () => [] },
  };
  const storage = memoryStorage();
  const ui = runInNewContext(`${uiBundle}; frontend`, {
    document: doc, localStorage: storage, window: { location: { href: 'https://example.test/' } },
    TextEncoder, TextDecoder,
    require: path => { assert.ok(modules[path], `unexpected module ${path}`); return modules[path]; },
    fetch() { assert.fail('quality tools must not fetch'); },
  });
  initWasm(ui);
  return { dom, doc, ui, ids, local, manual, localExport, manualExport, guide, addHandle, append, selection, calls, storage, focused: () => focused };
}

test('quality panel mounts once, scans both Studio result trees, localizes, and navigates directly to rows', () => {
  const h = harness();
  h.addHandle(h.local, 0, edited([entry('凪に会った', 'I met Nagi.')], { overflow: [0] }));
  h.addHandle(h.manual, 0, edited([entry('짜증', '짜증')])); // Ignore the inactive copy of page one.
  h.addHandle(h.manual, 1, edited([entry('行こう', '   '), entry('凪に会った', 'I met Nagee.')], { unplaced: ['One more line'] }));
  h.guide.value = '凪 → Nagi';
  h.ui.editorState.translationMode = 'api';
  h.ui.setupQualityTools();
  h.ui.setupQualityTools();
  assert.equal(h.dom.flat().filter(n => n.id === 'studio-quality-tools').length, 1);
  assert.equal(h.ids('studio-quality-open').textContent, 'Kiểm tra bản dịch');
  assert.equal(h.ids('studio-quality-panel').hidden, true);

  h.ids('studio-quality-open').click();
  assert.equal(h.ids('studio-quality-open').attrs['aria-expanded'], 'true');
  let rows = h.ids('studio-quality-issues').children;
  assert.deepEqual(Array.from(rows, n => n.dataset.qualityIssue), ['overflow', 'missing', 'term', 'unplaced', 'unopened']);
  assert.equal(rows[2].dataset.qualityPage, '2');
  assert.equal(rows[2].dataset.qualityLine, '2');
  assert.equal(h.ids('studio-quality-status').dataset.tone, 'warning');
  h.ui.setUiLanguage('en', h.doc);
  rows = h.ids('studio-quality-issues').children;
  assert.equal(h.ids('studio-quality-open').textContent, 'Project quality');
  assert.equal(rows[2].children[0].children[0].textContent, 'Page 2 · Line 2');
  assert.match(rows[2].children[0].children[1].textContent, /the glossary uses.*Nagi/i);

  rows[2].children[0].click();
  assert.deepEqual(h.calls, ['group:manual-typeset-results', 'page:1', 'dialogue', 'line:1:1']);
  rows[3].children[0].click();
  assert.equal(h.calls.at(-1), 'unplaced:1:0');
  rows[4].children[0].click();
  assert.equal(h.selection.index, 2);
  assert.equal(h.focused(), h.ids('thumb-2'));
  const analytics = h.ids('studio-quality-tools').flat().filter(n => n.tag === 'button').map(n => n.dataset.gaButton);
  assert.equal(new Set(analytics).size, analytics.length);
  assert.ok(analytics.every(value => /^[a-z][a-z0-9_]{0,23}$/.test(value)));
});

test('export advisory is read-only and does not block, open the panel, or steal focus', () => {
  const h = harness();
  const snapshot = edited([entry('凪', '')]);
  h.selection.files.length = 1;
  h.addHandle(h.local, 0, snapshot);
  h.ui.setupQualityTools();
  const exportControl = h.append(h.localExport, 'export', 'button');
  exportControl.dataset.format = 'pdf';
  const e = { target: exportControl, preventDefault: () => assert.fail('export was cancelled'), stopPropagation: () => assert.fail('export click was intercepted') };
  exportControl.focus();
  h.dom.fire('click', e);
  assert.equal(h.ids('studio-quality-panel').hidden, true);
  assert.equal(h.ids('studio-quality-status').textContent, '1 mục cần xem');
  assert.equal(h.focused(), exportControl);
  snapshot.entries = [entry('凪', 'Nagi')];
  h.ui.warnStudioQualityBeforeExport();
  assert.equal(h.ids('studio-quality-status').textContent, 'Không thấy cảnh báo');
  assert.equal(h.calls.length, 0);
});

test('series style controls use the live page editor, plus a manual series override', () => {
  const h = harness();
  h.addHandle(h.local, 0, edited([entry('', 'A word')], { layoutPending: true }));
  h.ui.setupQualityTools();
  h.ids('studio-quality-open').click();
  h.ids('studio-style-capture').click();
  const input = h.ids('studio-style-series');
  assert.equal(input.placeholder, 'Sora');
  assert.equal(core.loadSeriesStyle('Sora', h.storage).font, 'Lora');
  input.value = 'Other';
  h.ids('studio-style-apply').click();
  assert.deepEqual(h.calls, ['capture:0']);
  input.value = '';
  h.ids('studio-style-apply').click();
  assert.deepEqual(h.calls.at(-1), ['apply', 0, { font: 'Lora', style: { uppercase: true, fill: [10, 20, 30] } }]);
  h.ui.editorState.processing = true;
  h.ids('studio-style-apply').click();
  assert.equal(h.calls.length, 2);
});
