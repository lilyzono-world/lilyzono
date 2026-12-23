const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('../helpers/bundle-frontend.cts');
const { pageModule, pageWasm } = require('../helpers/frontend-harness.cts');

const coreBundle = bundleFrontend(`
  export { checkProjectQuality, editorIssuePositions, hasVisibleTranslation } from './quality/quality-check.js';
  export { setEditorCore } from './core/wasm.js';
  export * from './quality/quality-presets.js';
`);

function loadCore(withCore = true) {
  const loaded = runInNewContext(`${coreBundle}; frontend`, { TextEncoder, TextDecoder });
  if (withCore) {
    loaded.setEditorCore(new WebAssembly.Instance(pageModule, { canvas: { measure: () => 0 } }).exports);
  }
  return loaded;
}

const core = loadCore();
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

test('quality WASM bridge projects pages safely, preserves inputs, and throws when WASM is unloaded', () => {
  const unloaded = loadCore(false);
  assert.throws(() => unloaded.checkProjectQuality([]), /WASM/);
  assert.throws(() => unloaded.editorIssuePositions([], [], []), /WASM/);
  assert.throws(() => unloaded.hasVisibleTranslation([]), /WASM/);

  const circular = {};
  circular.self = circular;
  const pageEntries = [entry('凪に会った', 'I met Nagee.'), entry('会いたい', '  ')];
  const before = plain(pageEntries);
  const report = core.checkProjectQuality([
    { pageIndex: 0, host: circular, editor: edited(pageEntries, { overflow: [0] }) },
    { pageIndex: 1 },
  ], '凪 → Nagi');
  assert.deepEqual(plain(pageEntries), before);
  assert.equal(report.pageCount, 2);
  assert.equal(report.checkedLines, 1);
  assert.deepEqual(plain(report.issues.map(i => [i.kind, i.pageIndex, i.lineIndex ?? null])), [
    ['term', 0, 0], ['overflow', 0, 0], ['missing', 0, 1], ['unopened', 1, null],
  ]);
  assert.equal(core.hasVisibleTranslation(pageEntries), true);
  assert.equal(core.hasVisibleTranslation([entry('あ', '  '), entry('い', 'hi', { visible: false })]), false);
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
  assert.doesNotMatch(storage.getItem('lilyzono.studio.series-style.v1'), /private|size|leading|ellipse/);
  assert.equal(core.saveSeriesStyle('', preset, storage), false);
  assert.equal(core.saveSeriesStyle('Test', preset, { ...storage, setItem() { throw Error('quota'); } }), false);
  storage.setItem('lilyzono.studio.series-style.v1', 'not JSON');
  assert.equal(core.loadSeriesStyle('Frieren', storage), undefined);
});

const uiBundle = bundleFrontend(`
  export { setupQualityTools, warnStudioQualityBeforeExport } from './quality/quality.js';
  export { editorCore, setEditorCore } from './core/wasm.js';
  export { setUiLanguage } from './i18n.js';
  export { editorState } from './editor/state.js';
  export { setGlossary, setupGlossary } from './translation/glossary.js';
  export { setupFindReplace } from './editor/find-replace.js';
  export { setupSeriesMemory } from './translation/series-memory.js';
`, ['../editor/workbench.js', './workbench.js', '../editor/session.js', './session.js', './series-memory-store.js']);

function harness({ preloadCore = true, fetch: customFetch } = {}) {
  let focused;
  class Node {
    children = []; dataset = {}; attrs = {}; listeners = {}; textContent = ''; className = ''; hidden = false; disabled = false; checked = false; value = '';
    constructor(tag, id = '') { this.tag = tag; this.id = id; }
    append(...added) {
      const children = added.map(child => typeof child === 'string' ? Object.assign(new Node('#text'), { textContent: child }) : child);
      children.forEach(child => { child.parentElement = this; });
      this.children.push(...children);
    }
    insertBefore(child, target) { child.parentElement = this; this.children.splice(this.children.indexOf(target), 0, child); }
    replaceChildren(...children) { this.children.forEach(child => { child.parentElement = null; }); this.children = []; this.append(...children); }
    setAttribute(key, value) { this.attrs[key] = value; }
    addEventListener(key, cb) { (this.listeners[key] ??= []).push(cb); }
    fire(key, event = { target: this }) { for (const cb of this.listeners[key] ?? []) cb(event); }
    click() { if (!this.disabled) this.fire('click'); }
    focus() { focused = this; }
    get lastElementChild() { return this.children.at(-1) ?? null; }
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
  const localExport = append(dom, 'local-typeset-exports');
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
    article.hidden = index !== selection.index;
    const handle = {
      index, file: selection.files[index],
      language: 'vi',
      getQualitySnapshot: () => snapshot,
      get dialogueEntries() { return snapshot.entries; },
      get unplacedLines() { return snapshot.unplaced; },
      selectDialogueText: (field, start, end) => calls.push(`text:${index}:${field}:${start}-${end}`),
      editLines(edits, label, group) {
        calls.push(['edit', index, plain(edits), Boolean(group)]);
        for (const { field, index: line, text } of edits) {
          if (field === 'unplaced') snapshot.unplaced[line] = text;
          else snapshot.entries[line] = { ...snapshot.entries[line], [field]: text };
        }
      },
      undoGroup(group) { calls.push(['undo', index, group]); return { changed: 2, later: 1 }; },
      selectDialogue: line => calls.push(`line:${index}:${line}`),
      selectUnplacedLine: line => calls.push(`unplaced:${index}:${line}`),
      captureSeriesStyle() { calls.push(`capture:${index}`); return { font: 'Lora', style: { uppercase: true, fill: [10, 20, 30] } }; },
      applySeriesStyle(preset) { calls.push(['apply', index, plain(preset)]); },
    };
    handles.set(article, handle);
    return { article, handle };
  };
  const workbench = { getWorkbenchSelection: () => selection };
  const session = {
    getPageEditor: article => handles.get(article),
    groupMessage: (name, changed, later) => `${name} ${changed}/${later}`,
  };
  // Imported from frontend/editor and from the folders next to it.
  const modules = {
    '../editor/workbench.js': workbench,
    './workbench.js': workbench,
    '../editor/session.js': session,
    './session.js': session,
  };
  const storage = memoryStorage();
  // IndexedDB in the browser.
  const series = new Map();
  class TooManySeriesError extends Error {}
  modules['./series-memory-store.js'] = {
    SERIES_LIMIT: 50,
    TooManySeriesError,
    savedSeriesNames: async () => [...series.keys()],
    loadSeriesLines: async name => series.get(name.trim().toLowerCase()),
    saveSeriesLines: async (name, lines) => {
      if (series.full) throw new TooManySeriesError();
      series.set(name.trim().toLowerCase(), plain(lines));
    },
    deleteSeriesLines: async name => { series.delete(name.trim().toLowerCase()); },
  };
  const ui = runInNewContext(`${uiBundle}; frontend`, {
    document: doc, localStorage: storage, window: { location: { href: 'https://example.test/' }, confirm: message => { calls.push(`confirm:${message}`); return true; } },
    TextEncoder, TextDecoder, WebAssembly, Response, crypto, setTimeout, clearTimeout,
    require: path => { assert.ok(modules[path], `unexpected module ${path}`); return modules[path]; },
    fetch: customFetch ?? (() => { assert.fail('quality tools must not fetch'); }),
  });
  if (preloadCore) {
    ui.setEditorCore(new WebAssembly.Instance(pageModule, { canvas: { measure: () => 0 } }).exports);
  }
  return { dom, doc, ui, ids, local, localExport, addHandle, append, selection, calls, storage, series, focused: () => focused };
}

test('quality panel mounts once, scans the Studio result list, localizes, and navigates directly to rows', () => {
  const h = harness();
  h.addHandle(h.local, 0, edited([entry('凪に会った', 'I met Nagi.')], { overflow: [0] }));
  h.addHandle(h.local, 1, edited([entry('行こう', '   '), entry('凪に会った', 'I met Nagee.')], { unplaced: ['One more line'] }));
  h.ui.editorState.glossary = '凪 → Nagi';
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
  assert.match(rows[2].children[0].children[1].textContent, /names and terms has “Nagi” for “凪”/i);

  rows[2].children[0].click();
  assert.deepEqual(h.calls, ['page:1', 'dialogue', 'line:1:1']);
  rows[3].children[0].click();
  assert.equal(h.calls.at(-1), 'unplaced:1:0');
  rows[4].children[0].click();
  assert.equal(h.selection.index, 2);
  assert.equal(h.focused(), h.ids('thumb-2'));
});

test('quality panel loads the WASM core before scanning when opened cold, without faking clean results', async () => {
  let resolveWasm;
  const wasmReady = new Promise(resolve => { resolveWasm = resolve; });
  const h = harness({
    preloadCore: false,
    fetch: async url => {
      assert.match(String(url), /^\/assets\/koharu-page\.wasm\?/);
      await wasmReady;
      return new Response(pageWasm, { headers: { 'Content-Type': 'application/wasm' } });
    },
  });
  h.selection.files.length = 1;
  h.addHandle(h.local, 0, edited([entry('凪', '')]));
  h.ui.setupQualityTools();
  h.ids('studio-quality-open').click();
  assert.equal(h.ids('studio-quality-status').textContent, 'Đang tải lõi xử lý…');
  assert.equal(h.ids('studio-quality-status').dataset.tone, 'warning');
  assert.equal(h.ids('studio-quality-issues').children.length, 0);
  resolveWasm();
  await h.ui.editorCore();
  await Promise.resolve();
  assert.equal(h.ids('studio-quality-status').textContent, '1 mục cần xem');
  assert.deepEqual(Array.from(h.ids('studio-quality-issues').children, n => n.dataset.qualityIssue), ['missing']);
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

test('series style controls use the live page editor and the typed series name', () => {
  const h = harness();
  h.addHandle(h.local, 0, edited([entry('', 'A word')], { layoutPending: true }));
  h.ui.setupQualityTools();
  h.ids('studio-quality-open').click();
  const input = h.ids('studio-style-series');
  input.value = 'Sora';
  h.ids('studio-style-capture').click();
  assert.equal(core.loadSeriesStyle('Sora', h.storage).font, 'Lora');
  input.value = 'Other';
  h.ids('studio-style-apply').click();
  assert.deepEqual(h.calls, ['capture:0']);
  input.value = 'Sora';
  h.ids('studio-style-apply').click();
  assert.deepEqual(h.calls.at(-1), ['apply', 0, { font: 'Lora', style: { uppercase: true, fill: [10, 20, 30] } }]);
  h.ui.editorState.processing = true;
  h.ids('studio-style-apply').click();
  assert.equal(h.calls.length, 2);
});

test('names and terms show what is used, keep edits in the project, and merge a list saved for a series', async () => {
  const h = harness();
  // A list saved by a version before 0.9.3.
  h.storage.setItem('lilyzono.glossary.presets', JSON.stringify([
    { id: 'old', name: 'Frieren', content: '凪 = Nagi\n玲 = Rei', updatedAt: 1 },
  ]));
  let changes = 0;
  h.ui.setupQualityTools();
  h.ui.setupGlossary(() => changes++);
  h.ui.setupGlossary(() => changes++);
  h.ui.setUiLanguage('en', h.doc);
  assert.equal(h.dom.flat().filter(n => n.id === 'studio-names-open').length, 1);
  const settle = () => new Promise(resolve => setImmediate(resolve));

  h.ui.setGlossary('凪 = Nagi\nNagi speaks politely');
  await settle();
  assert.equal(h.ids('studio-names-text').value, '凪 = Nagi\nNagi speaks politely');
  assert.equal(h.ids('studio-names-open').textContent, 'Names and terms (1)');
  assert.match(h.ids('studio-names-status').textContent, /^Not used: line 2\./);
  assert.equal(changes, 0);

  h.ids('studio-names-open').click();
  assert.equal(h.ids('studio-names-panel').hidden, false);
  assert.deepEqual(h.ids('studio-names-saved').children.map(option => option.value), ['Frieren']);
  h.ids('studio-names-series').value = 'frieren ';
  h.ids('studio-names-load').click();
  await settle();
  assert.equal(h.ui.editorState.glossary, '凪 = Nagi\nNagi speaks politely\n玲 = Rei');
  assert.equal(h.ids('studio-names-open').textContent, 'Names and terms (2)');
  assert.equal(changes, 1);
  h.ids('studio-names-load').click();
  assert.equal(changes, 1);

  const text = h.ids('studio-names-text');
  text.value = '凪 = Nagi';
  text.fire('input');
  await settle();
  assert.equal(h.ui.editorState.glossary, '凪 = Nagi');
  assert.equal(h.ids('studio-names-status').textContent, '1 in use.');
  h.ids('studio-names-save').click();
  const saved = JSON.parse(h.storage.getItem('lilyzono.glossary.presets'));
  assert.deepEqual(saved.map(({ id, name, content }) => [id, name, content]), [['old', 'frieren', '凪 = Nagi']]);
});

test('find and replace lists every match with its page and line, and opens it', async () => {
  const h = harness();
  h.addHandle(h.local, 0, edited([entry('凪、急げ！', 'Nagi, nhanh lên!'), entry('東口', 'Lối ra')]));
  h.addHandle(h.local, 1, edited([entry('遅いよ', 'Muộn rồi, NAGI\nơi. Nagisa đâu?')], { unplaced: ['Nagi, tớ ở đây!'] }));
  h.ui.setupQualityTools();
  h.ui.setupFindReplace();
  h.ui.setupFindReplace();
  h.ui.setUiLanguage('en', h.doc);
  assert.equal(h.dom.flat().filter(n => n.id === 'studio-find-panel').length, 1);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const type = async (id, value, event = 'input') => {
    h.ids(id).value = value;
    h.ids(id).fire(event);
    await settle();
  };
  const listed = () => h.ids('studio-find-matches').children.map(row => row.children[0].children[0].textContent);
  const status = () => h.ids('studio-find-status').textContent;

  h.ids('studio-find-open').click();
  await settle();
  assert.equal(h.focused(), h.ids('studio-find-text'));
  // The third page has no lines yet.
  assert.equal(status(), 'Searches the dialogue of 2 open pages.');
  assert.equal(h.ids('studio-find-replace-all').disabled, true);

  await type('studio-find-text', 'nagi');
  assert.deepEqual(listed(), ['Page 1 · Line 1', 'Page 2 · Line 1', 'Page 2 · Line 1', 'Page 2 · Unplaced line 1']);
  assert.equal(status(), '4 matches in 3 lines on 2 pages.');
  const text = h.ids('studio-find-matches').children[1].children[0].children[1];
  assert.deepEqual(text.children.map(n => [n.tag, n.textContent]),
    [['#text', 'Muộn rồi, '], ['mark', 'NAGI'], ['#text', ' ơi. Nagisa đâu?']]);

  h.ids('studio-find-matches').children[1].children[0].click();
  assert.deepEqual(h.calls, ['page:1', 'dialogue', 'line:1:0', 'text:1:translation:10-14']);
  h.ids('studio-find-matches').children[3].children[0].click();
  assert.equal(h.calls.at(-1), 'unplaced:1:0');

  // Enter goes on from the match shown last, and wraps around.
  h.calls.length = 0;
  h.ids('studio-find-text').fire('keydown', { key: 'Enter', preventDefault() {} });
  assert.deepEqual(h.calls, ['page:0', 'dialogue', 'line:0:0']);
  assert.equal(h.ids('studio-find-matches').children[0].children[0].attrs['aria-current'], 'true');

  h.ids('studio-find-word').checked = true;
  h.ids('studio-find-word').fire('change');
  await settle();
  assert.equal(listed().length, 3);
  h.ids('studio-find-case').checked = true;
  h.ids('studio-find-case').fire('change');
  await settle();
  assert.deepEqual(listed(), []);
  await type('studio-find-text', 'Nagi');
  assert.deepEqual(listed(), ['Page 1 · Line 1', 'Page 2 · Unplaced line 1']);

  await type('studio-find-scope', 'both', 'change');
  await type('studio-find-text', '凪');
  assert.deepEqual(listed(), ['Page 1 · Line 1 · Original']);
  await type('studio-find-text', 'Rei');
  assert.equal(status(), 'Not found on 2 open pages.');
});

test('find and replace changes one match or all of them, and offers one undo for all pages', async () => {
  const h = harness();
  const first = edited([entry('凪、急げ！', 'Nagi, Nagi ơi!'), entry('東口', 'Lối ra')]);
  const second = edited([entry('遅いよ', 'Chào Nagi.')], { unplaced: ['Nagi!'] });
  const third = edited([entry('はい', 'Ừ.')]);
  [first, second, third].forEach((snapshot, i) => h.addHandle(h.local, i, snapshot));
  h.ui.setupQualityTools();
  h.ui.setupFindReplace();
  h.ui.setUiLanguage('en', h.doc);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  h.ids('studio-find-open').click();
  h.ids('studio-find-text').value = 'nagi';
  h.ids('studio-find-text').fire('input');
  h.ids('studio-find-replacement').value = 'Nagisa';
  await settle();
  const rows = () => h.ids('studio-find-matches').children;
  const edits = () => h.calls.filter(call => call[0] === 'edit');

  rows()[1].children[1].click();
  await settle();
  assert.deepEqual(edits(), [['edit', 0, [{ field: 'translation', index: 0, text: 'Nagi, Nagisa ơi!' }], false]]);
  // It goes on to the match after the new text, not to the one inside it.
  assert.equal(h.focused(), rows()[2].children[1]);

  // While a page is being processed nothing is replaced.
  h.ui.editorState.processing = true;
  h.ids('studio-find-replace-all').click();
  await settle();
  assert.equal(edits().length, 1);
  h.ui.editorState.processing = false;

  h.selection.index = 2;
  h.calls.length = 0;
  h.ids('studio-find-replace-all').click();
  await settle();
  assert.deepEqual(edits(), [
    ['edit', 0, [{ field: 'translation', index: 0, text: 'Nagisa, Nagisasa ơi!' }], true],
    ['edit', 1, [{ field: 'translation', index: 0, text: 'Chào Nagisa.' }, { field: 'unplaced', index: 0, text: 'Nagisa!' }], true],
    // The page on screen, so that undo works from there too.
    ['edit', 2, [], true],
  ]);
  assert.equal(h.ids('studio-find-status').textContent, 'Replaced 4 matches in 3 lines on 2 pages.');
  // “Nagisa” holds “nagi”: the list stays empty, so a second press cannot make it “Nagisasa”.
  assert.equal(rows().length, 0);
  assert.equal(h.ids('studio-find-replace-all').disabled, true);
  assert.equal(h.focused(), h.ids('studio-find-undo'));

  h.ids('studio-find-undo').click();
  await settle();
  assert.equal(h.calls.filter(call => call[0] === 'undo').length, 1);
  assert.equal(h.ids('studio-find-status').textContent, 'undo 2/1');
  assert.equal(h.ids('studio-find-undo').hidden, true);
});

test('past lines are kept for a series and offered in a later chapter, without changing a line by themselves', async () => {
  const h = harness();
  const page = edited([
    entry('行くぞ！', 'Đi thôi!'), entry('うん', 'Ừ.'), entry('看板', 'Biển hiệu', { visible: false }), entry('……', '...'),
  ]);
  h.addHandle(h.local, 0, page);
  h.ui.setupQualityTools();
  h.ui.setupSeriesMemory();
  h.ui.setUiLanguage('en', h.doc);
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };
  const press = async control => { control.click(); await settle(); };
  const type = async name => { h.ids('studio-memory-series').value = name; h.ids('studio-memory-series').fire('input'); await settle(); };
  const rows = () => h.ids('studio-memory-offers').children;
  const offered = () => rows().map(row => {
    const [line, source, text] = row.children[0].children;
    return [line.textContent, source.textContent, ...text.children.map(n => `${n.tag}:${n.textContent}`)];
  });

  await press(h.ids('studio-memory-open'));
  await press(h.ids('studio-memory-keep'));
  assert.equal(h.ids('studio-memory-kept').textContent, 'Enter a series name to keep the lines.');
  assert.equal(h.series.size, 0);
  await type('Frieren');
  assert.equal(h.ids('studio-memory-kept').textContent, 'No lines are kept for “Frieren” yet.');
  assert.equal(h.ids('studio-memory-delete').hidden, true);
  await press(h.ids('studio-memory-keep'));
  // A hidden line and one without words are left out.
  assert.deepEqual(h.series.get('frieren'), [
    { source: '行くぞ！', language: 'vi', translations: ['Đi thôi!'] },
    { source: 'うん', language: 'vi', translations: ['Ừ.'] },
  ]);
  assert.equal(h.ids('studio-memory-kept').textContent, 'Added the lines of the open pages. 2 lines kept for “Frieren”.');
  assert.equal(offered().length, 0);

  // The next chapter: one line without a translation, one with another.
  page.entries = [entry('うん', ''), entry('はい', 'Vâng.'), entry('行くぞ！', 'Mình đi nào!')];
  await type('frieren');
  assert.equal(h.ids('studio-memory-open').textContent, 'Past lines (2)');
  assert.equal(h.ids('studio-memory-status').textContent, 'Earlier translations for 2 lines on 1 page.');
  assert.deepEqual(offered(), [
    ['Page 1 · Line 1', 'うん', 'ins:Ừ.'],
    ['Page 1 · Line 3', '行くぞ！', 'mark:Mình đi nào!', 'ins:Đi thôi!'],
  ]);
  assert.equal(h.calls.length, 0, 'an offer changes nothing');

  await press(rows()[1].children[1]);
  assert.deepEqual(h.calls, ['page:0', 'dialogue', 'line:0:2', ['edit', 0, [{ field: 'translation', index: 2, text: 'Đi thôi!' }], false]]);
  assert.equal(offered().length, 1);
  assert.equal(h.focused(), rows()[0].children[1]);
  await press(h.ids('studio-memory-use-all'));
  assert.deepEqual(h.calls.at(-1), ['edit', 0, [{ field: 'translation', index: 0, text: 'Ừ.' }], true]);
  assert.equal(h.ids('studio-memory-status').textContent, 'Used the earlier translation for 1 line on 1 page.');
  await press(h.ids('studio-memory-undo'));
  assert.equal(h.calls.at(-1)[0], 'undo');

  // One wrong translation can be dropped, or everything kept for the series.
  page.entries = [entry('うん', 'Ờ.')];
  await type('Frieren');
  await press(rows()[0].children[2]);
  assert.deepEqual(h.series.get('frieren').map(line => line.source), ['行くぞ！']);
  await press(h.ids('studio-memory-delete'));
  assert.equal(h.calls.at(-1), 'confirm:Delete the 1 line kept for “Frieren” on this computer?');
  assert.equal(h.series.size, 0);

  h.series.full = true;
  await press(h.ids('studio-memory-keep'));
  assert.equal(h.ids('studio-memory-kept').textContent, 'Lines are kept for 50 series. Delete one and try again.');
  h.series.full = false;
  h.series.set('frieren', [{ source: 'うん' }]);
  await type('Frieren');
  assert.match(h.ids('studio-memory-kept').textContent, /cannot be read/);
});
