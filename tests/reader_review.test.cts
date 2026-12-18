const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');
const pageModule = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/koharu-page.wasm')));

const bundle = bundleFrontend(`
  export { setEditorCore } from './local-typeset/wasm.js';
  export { setupReaderReview } from './raw/reader-review.js';
  export { checkReaderPages } from './raw/reader-review-quality.js';
  export { setUiLanguage } from './i18n.js';
`, ['../editor/shared-settings.js', '../translation/japanese-page.js', './browser-llm.js', './analytics.js', '../analytics.js']);
const entry = (ja, translation = '', extras) => ({ ja, translation, kind: 'dialogue', ...extras });
const response = content => ({ ok: true, json: async () => content });
const google = line => response([[[line]]]);
const completion = lines => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(lines) } }] });
function defer() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { resolve, promise };
}
class Element {
  children = []; listeners = {}; attrs = {}; dataset = {}; textContent = ''; hidden = false; disabled = false;
  constructor(tag, id = '') { this.tag = tag; this.id = id; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(key, value) { this.attrs[key] = value; }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  async fire(type) { for (const fn of this.listeners[type] ?? []) await fn({ target: this }); }
  async click() { if (!this.disabled) await this.fire('click'); }
  flat() { return [this, ...this.children.flatMap(child => child.flat())]; }
  text() { return this.flat().map(node => node.textContent).join(' '); }
  set innerHTML(_) { assert.fail('unsafe DOM assignment'); }
}

function harness({ fallback = false, noHost = false } = {}) {
  const doc = new Element('document');
  doc.createElement = tag => new Element(tag);
  doc.getElementById = id => doc.flat().find(node => node.id === id) ?? null;
  const mount = (id, value = '') => {
    const el = new Element('div', id);
    el.value = value;
    doc.append(el);
    return el;
  };
  if (!noHost) mount('chapter-reader-controls');
  if (!fallback && !noHost) mount('chapter-reader-extras');
  const target = mount('raw-target', 'en');
  const state = {
    page: { image: new Blob(['private pixels']), filename: 'private.png', index: 6, series: 'private series', guide: '雪 → Snow' },
    config: { provider: 'openai', baseUrl: 'https://example.invalid/v1', model: 'test-model', apiKey: 'fake-only', sendImage: true },
    source: 'ja', busy: false, pages: [], reads: [], requests: [], local: [], jumps: [], scans: 0,
    ocr: () => [entry('雪だ', '', { layoutMask: { blob: 'mask data' } }), entry('またね'), entry(''), entry('hidden', '', { visible: false })],
    fetch: url => url.includes('googleapis') ? google('Google text') : response(completion({ B2: 'Bye', B1: 'API snow' })),
  };
  const modules = {
    './analytics.js': {}, '../analytics.js': {},
    '../editor/shared-settings.js': {
      readSourceLangFromDom: () => state.source, readSfxModeFromDom: () => 'keep',
      readApiKeyConfigFromDom: () => { if (!state.config) throw Error('private failure'); return state.config; },
    },
    '../translation/japanese-page.js': { readJapaneseLayout: async (...args) => { state.reads.push(args); return state.ocr(); } },
    './browser-llm.js': { browserChat: async (model, params) => {
      state.local.push({ model, params });
      return completion({ B001: 'Tuyết rơi', B002: 'Tạm biệt' });
    } },
  };
  const ui = runInNewContext(`${bundle}; frontend`, {
    require(path) { assert.ok(modules[path], `Unexpected module: ${path}`); return modules[path]; },
    URL, URLSearchParams, AbortController, AbortSignal, setTimeout, clearTimeout, document: doc,
    TextEncoder, TextDecoder,
    fetch: async (url, init) => { state.requests.push({ url: String(url), init }); return state.fetch(String(url), init); },
  });
  ui.setEditorCore(new WebAssembly.Instance(pageModule, { canvas: { measure: () => 0 } }).exports);
  const opts = {
    current: () => state.page, busy: () => state.busy,
    translated: async () => { state.scans++; return state.pages; },
    jump: index => { state.jumps.push(index); state.page = { ...state.page, image: new Blob(), index }; },
  };
  ui.setupReaderReview(opts);
  ui.setupReaderReview(opts);
  const find = suffix => doc.getElementById(`reader-review-${suffix}`);
  const click = id => find(id).click();
  return { doc, ui, target, state, find, click, en: () => ui.setUiLanguage('en', doc) };
}

test('reader review is optional, idempotent and idle on mount, open, settings changes and relocalization', async () => {
  assert.doesNotThrow(() => runInNewContext(`${bundle}; frontend.setupReaderReview({})`, { require: () => ({}) }));
  assert.doesNotThrow(() => harness({ noHost: true }));
  for (const fallback of [true, false]) {
    const { doc, state, en, find } = harness({ fallback });
    const root = doc.getElementById('reader-review');
    assert.equal(doc.flat().filter(n => n.id === root.id).length, 1);
    assert.ok(doc.getElementById(fallback ? 'chapter-reader-controls' : 'chapter-reader-extras').children.includes(root));
    root.open = true;
    await root.fire('toggle');
    assert.match(find('quality').textContent, /Kiểm tra/);
    en();
    assert.match(find('quality').textContent, /Check translated/);
    find('a').value = 'index-translate-9b';
    await find('a').fire('change');
    assert.equal(find('confirm').hidden, true);
    assert.equal(state.reads.length + state.requests.length + state.local.length + state.scans, 0);
  }
});

test('two-stage trial sends only approved text and guide; original, chapter and credentials stay private', async () => {
  const { doc, state, click, find, en } = harness();
  const original = state.page;
  await click('ocr');
  assert.equal(state.reads.length, 1);
  assert.equal(state.reads[0][0], original.image);
  assert.equal(state.reads[0][4], 'keep');
  assert.equal(state.requests.length, 0);
  assert.equal(find('confirm').hidden, false);
  en();
  assert.match(find('copy').text(), /雪だ.*またね.*雪 → Snow/);
  assert.doesNotMatch(find('copy').text(), /hidden/);
  assert.match(find('consent').text(), /No image.*Google Translate.*OpenAI.*test-model.*charges/);
  await Promise.all([click('confirm'), click('confirm')]);
  assert.equal(state.requests.length, 3);
  const [first, second, api] = state.requests;
  const query = new URL(first.url).searchParams;
  assert.equal(query.get('q'), 'LZTERM0QZだ');
  assert.equal(query.get('tl'), 'en');
  assert.equal(new URL(second.url).searchParams.get('q'), 'またね');
  assert.equal(api.url, 'https://example.invalid/v1/chat/completions');
  assert.equal(api.init.cache, 'no-store');
  assert.equal(api.init.redirect, 'error');
  assert.equal(api.init.headers.Authorization, `Bearer ${state.config.apiKey}`);
  assert.match(api.init.body, /雪 → Snow/);
  assert.deepEqual(JSON.parse(JSON.parse(api.init.body).messages[1].content), { B1: '雪だ', B2: 'またね' });
  assert.doesNotMatch(api.init.body, /private|fake-only|mask data|blob:|image_url/);
  assert.doesNotMatch(doc.text(), /fake-only|private series|private.png/);
  assert.match(find('copy').text(), /雪だ.*Google text.*API snow.*またね.*Google text.*Bye/);
  assert.match(find('status').text(), /Page 7.*2\/2.*2\/2/);
  assert.equal(find('confirm').hidden, true);
  assert.equal(state.page, original);
  assert.equal(state.scans + state.jumps.length, 0);
});

test('a fully local pair runs only after approval, using the same text without page history', async () => {
  const { state, target, find, click, en } = harness();
  en();
  target.value = 'vi';
  state.config = null;
  find('a').value = 'index-translate-9b';
  find('b').value = 'jvr';
  await click('ocr');
  assert.equal(state.local.length, 0);
  assert.match(find('confirm').text(), /on device/);
  await click('confirm');
  assert.deepEqual(state.local.map(call => call.model), ['index-translate-9b', 'jvr']);
  for (const { params } of state.local) {
    assert.equal(params.messages.length, 2);
    assert.match(params.messages[0].content, /雪 → Snow/);
    assert.deepEqual(JSON.parse(params.messages[1].content), { B001: '雪だ', B002: 'またね' });
  }
  assert.match(find('copy').text(), /Tuyết rơi.*Tuyết rơi/);
  assert.equal(state.requests.length, 0);
});

test('stale OCR, settings changes and cancellation never launch later providers or publish late output', async () => {
  const { state, click, find, en } = harness();
  en();
  const original = state.ocr;
  const pending = defer();
  const started = defer();
  state.ocr = () => { started.resolve(); return pending.promise; };
  const read = click('ocr');
  await started.promise;
  state.page = { ...state.page, image: new Blob() };
  pending.resolve(original());
  await read;
  assert.equal(find('confirm').hidden, true);
  assert.match(find('status').text(), /changed/);
  state.ocr = original;
  await click('ocr');
  state.config.model = 'new-model';
  await click('confirm');
  assert.equal(state.requests.length, 0);
  const first = defer();
  state.fetch = () => first.promise;
  await click('ocr');
  const run = click('confirm');
  assert.equal(state.requests.length, 1);
  await click('clear');
  await click('ocr');
  first.resolve(google('late message'));
  await run;
  assert.equal(state.requests.length, 1);
  assert.doesNotMatch(find('copy').text(), /late message/);
  assert.equal(find('confirm').hidden, false);
  state.busy = true;
  await click('confirm');
  assert.equal(state.requests.length, 1);
});

test('invalid selections, missing API settings, no text and provider errors fail without leaking data', async () => {
  const { state, click, find, en, doc } = harness();
  en();
  const config = state.config;
  state.config = null;
  await click('ocr');
  assert.match(find('status').text(), /API key/);
  state.config = config;
  find('b').value = 'google';
  await click('ocr');
  find('b').value = 'jvr';
  await click('ocr');
  assert.equal(state.reads.length, 0);
  find('b').value = 'api';
  state.ocr = () => [];
  await click('ocr');
  assert.match(find('status').text(), /No text/);
  assert.equal(find('confirm').hidden, true);
  state.ocr = () => [entry('<em>text</em>')];
  state.fetch = url => {
    if (url.includes('googleapis')) return google('<img src=x>');
    throw Error('private failure fake-only');
  };
  await click('ocr');
  await click('confirm');
  assert.match(find('copy').text(), /<em>text<\/em>.*<img src=x>.*Failed/);
  assert.doesNotMatch(doc.text(), /fake-only|private failure/);
  assert.equal(state.requests.length, 2);
});

test('quality uses Studio checks with sparse indices and one-based renderer warnings, without OCR or translation', async () => {
  const { state, click, find, en, doc, ui } = harness();
  state.pages = [
    { index: 2, entries: [entry('雪', 'Rain'), entry('未訳'), entry('会話', '会話'), entry('안녕', 'Hi 안녕'),
      entry('x', '', { visible: false }), entry('ドン', '', { kind: 'free_text' })],
      overflow: [1, 4], cleanupSkipped: [3], unplaced: ['more'] },
    { index: 17, entries: [entry('空', 'Sky')] },
  ];
  const before = structuredClone(state.pages);
  const report = ui.checkReaderPages(state.pages, state.page.guide);
  assert.deepEqual(Array.from(report.issues, i => `${i.kind}:${i.pageIndex}:${i.lineIndex ?? '-'}`), [
    'term:2:0', 'overflow:2:0', 'missing:2:1', 'unchanged:2:2', 'uncleaned:2:2', 'original:2:3', 'overflow:2:3', 'unplaced:2:-',
  ]);
  await click('quality');
  assert.match(find('summary').text(), /8 cảnh báo/);
  en();
  assert.match(find('summary').text(), /2 pages.*8 warnings.*Fit unavailable for 1/);
  assert.match(find('issues').text(), /Page 3 · Line 1.*Snow.*does not fit.*Missing translation.*Source characters/);
  await click('jump_6');
  assert.deepEqual(state.jumps, [2]);
  assert.deepEqual(state.pages, before);
  assert.equal(state.scans, 1);
  assert.equal(state.reads.length + state.local.length + state.requests.length, 0);
  const ids = doc.flat().filter(n => n.tag === 'button').map(n => n.dataset.gaButton);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every(id => /^[a-z][a-z0-9_]{0,23}$/.test(id)));
});

test('quality ignores stale snapshots and invalidates old jumps; larger reports are paged', async () => {
  const { state, click, find, en } = harness();
  en();
  const old = defer();
  state.pages = old.promise;
  const check = click('quality');
  state.page = { ...state.page, image: new Blob() };
  old.resolve([{ entries: [entry('obsolete')] }]);
  await check;
  assert.match(find('summary').text(), /changed/);
  assert.equal(find('issues').children.length, 0);
  state.pages = [{ index: 87, entries: Array.from({ length: 19 }, (_, i) => entry(`new ${i}`)) }];
  await click('quality');
  assert.equal(find('issues').children.length, 12);
  await click('next');
  assert.equal(find('issues').children.length, 7);
  state.page = undefined;
  await click('jump_16');
  assert.equal(state.jumps.length, 0);
  assert.match(find('summary').text(), /changed/);
});

test('Gemini and Claude trials use a single isolated text request; cancellation aborts the API before Google starts', async () => {
  const { state, click, find, en } = harness();
  en();
  find('a').value = 'api';
  find('b').value = 'google';
  state.ocr = () => [entry('雪')];
  for (const provider of ['gemini', 'claude']) {
    state.config.provider = provider;
    state.fetch = url => {
      const text = JSON.stringify({ B1: 'API snow' });
      if (url.includes('translate.googleapis')) return google('Google snow');
      return response(provider === 'gemini'
        ? { candidates: [{ content: { parts: [{ text: 'not visible', thought: true }, { text }] } }] }
        : { content: [{ type: 'text', text: '```json\n' + text + '\n```' }] });
    };
    const start = state.requests.length;
    await click('ocr');
    assert.equal(state.requests.length, start);
    await click('confirm');
    assert.equal(state.requests.length, start + 2);
    const { init } = state.requests[start];
    assert.doesNotMatch(init.body, /inlineData|image|private|fake-only/);
    assert.match(find('copy').text(), /API snow.*Google snow/);
  }
  const pending = defer();
  state.fetch = () => pending.promise;
  await click('ocr');
  const run = click('confirm');
  const signal = state.requests.at(-1).init.signal;
  await click('clear');
  assert.equal(signal.aborted, true);
  pending.resolve(response({}));
  await run;
  assert.equal(state.requests.length, 5);
  assert.equal(find('copy').text(), '');
});
