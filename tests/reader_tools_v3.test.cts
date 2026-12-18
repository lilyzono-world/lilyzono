const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const readerModule = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/reader-core.wasm')));
const bundle = bundleFrontend(`
  export * from './raw/reader-tools.js';
  export * from './raw/reader-tools-position.js';
  export { readBubbleSettings } from './raw/bubble-provider.js';
  export { setupBubbleTranslation } from './raw/bubble-translate.js';
  export { setReaderCore } from './raw/reader-wasm.js';
  export { setupRoomEditor } from './local-typeset/room-editor.js';
`);

class MockEvent {
  constructor(type, data) { this.type = type; Object.assign(this, data); }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.stopped = true; }
  stopImmediatePropagation() { this.stopped = true; }
}
const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
class Element {
  children = []; listeners = {}; dataset = {}; className = ''; attrs = {}; hidden = false; isConnected = true;
  classList = { contains: name => this.className.split(' ').includes(name), toggle() {}, add() {} };
  style = { setProperty(k, v) { this[k] = v; }, getPropertyValue(k) { return this[k]; } };
  constructor(tag, doc) { this.tagName = tag.toUpperCase(); this.ownerDocument = doc; }
  setAttribute(key, value) { this.attrs[key] = String(value); }
  getAttribute(key) { return this.attrs[key] ?? null; }
  removeAttribute(key) { delete this.attrs[key]; }
  append(...nodes) { for (const node of nodes) { node.parentElement = this; this.children.push(node); } }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  find(predicate) { return this.children.find(predicate) || this.children.map(node => node.find(predicate)).find(Boolean); }
  contains(node) { return Boolean(this.find(el => el === node)); }
  querySelector(selector) {
    if (selector.startsWith('.chapter-page:')) return this.find(el => el.tagName === 'IMG' && !el.hidden);
    if (selector === 'textarea') return this.find(el => el.tagName === 'TEXTAREA');
    if (selector.startsWith('.inline-bubble-editor')) {
      const editor = this.find(el => el.className === 'inline-bubble-editor' && !el.hidden);
      return selector.endsWith('textarea') ? editor?.querySelector('textarea') : editor;
    }
    return this.find(el => `.${el.className}` === selector);
  }
  getBoundingClientRect() { return this.rect ?? rect(0, 0, 400, 600); }
  addEventListener(type, fn, options) { (this.listeners[type] ??= []).push([fn, options === true || !!options?.capture]); }
  dispatchEvent(event) {
    event.target = this;
    const path = [];
    for (let el = this; el; el = el.parentElement) path.push(el);
    for (const capture of [true, false]) {
      for (const el of capture ? [...path].reverse() : path) {
        for (const [fn, cap] of el.listeners[event.type] ?? []) if (cap === capture) fn(event);
        if (event.stopped) return;
      }
    }
  }
  click() { this.dispatchEvent(new MockEvent('click')); }
  scrollIntoView() {}
  focus() { this.ownerDocument.activeElement = this; }
}
const flush = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
  const draws = [], jobs = [], requests = [];
  const doc = new Element('html');
  const win = doc.defaultView = { innerWidth: 410, innerHeight: 800, location: new URL('https://synthetic.invalid/') };
  doc.getElementById = id => doc.find(el => el.id === id);
  doc.createElement = tag => {
    const el = new Element(tag, doc);
    if (tag === 'canvas') {
      el.getContext = () => ({ fillRect() {}, drawImage(...args) { draws.push(args); } });
      el.toBlob = callback => callback(new Blob(['mock-crop']));
    }
    return el;
  };
  function make(parent, tag, id, cls = '') {
    const node = Object.assign(doc.createElement(tag), { id, className: cls });
    parent.append(node);
    return node;
  }
  const section = make(doc, 'section', 'chapter-reader');
  const controls = make(section, 'div', 'chapter-reader-controls');
  const provider = make(controls, 'select', 'chapter-reader-provider');
  provider.value = 'hy-mt3-vi';
  const pages = make(section, 'div', 'chapter-reader-pages');
  const figure = make(pages, 'figure', 'page', 'chapter-page');
  const view = make(figure, 'div', 'view', 'chapter-page-view');
  const original = make(view, 'img', 'raw');
  const image = doc.createElement('img');
  for (const el of [image, original]) Object.assign(el, { naturalWidth: 800, naturalHeight: 1200, complete: true });
  original.hidden = true;
  original.setAttribute('src', 'blob:synthetic-original');
  original.rect = rect(0, 0, 0, 0);
  const context = {
    window: win, document: doc, Event: MockEvent, MouseEvent: MockEvent, Option: Element, URL, URLSearchParams,
    Blob, AbortController, TextEncoder, TextDecoder, clearTimeout, setTimeout: (...args) => setTimeout(...args).unref(),
    Worker: class { postMessage(data) { jobs.push({ data, reply: text => this.onmessage({ data: { result: [text] } }) }); } terminate() {} },
    fetch: async url => { requests.push(String(url)); return { ok: true, json: async () => [[['Mock result']]] }; },
  };
  runInNewContext(bundle, context);
  const api = context.frontend;
  api.setReaderCore(new WebAssembly.Instance(readerModule, {}).exports);
  const room = { left: .2, top: .2, right: .4, bottom: .4 };
  const entries = [{ source: room, room, ja: 'mock', translation: 'Existing' }];
  let selected = -1;
  const editor = api.setupRoomEditor(image, {
    rooms: () => entries, selected: () => selected, choose: i => { selected = i; },
    onTextChange: (i, translation) => { entries[i] = { ...entries[i], translation }; },
    onMode() { assert.fail('must not activate dragging'); },
  });
  const frame = editor.frame;
  view.append(frame);
  const divider = make(frame, 'div', 'divider', 'split-compare-divider');
  const page = { image, inspector: { hidden: true }, viewMode: 'rendered', dialogueEntries: entries,
    get selectedDialogue() { return selected; }, get boxesVisible() { return editor.boxesVisible; }, setBoxesVisible: editor.setBoxesVisible };
  api.bindReaderEditor(page, original, view);
  return { api, doc, view, page, divider, frame, image, original, provider, room, entries, draws, jobs, requests };
}

test('real room editor receives double-click edits without entering room drag mode or leaving guides on', () => {
  const { api, frame, image, entries, page, view } = fixture();
  image.dispatchEvent(new MockEvent('pointerdown', { clientX: 120, clientY: 180, isPrimary: true, button: 0 }));
  assert.equal(page.selectedDialogue, -1);
  view.rect = rect(75, 0, 250, 600);
  assert.equal(api.openReaderDialogue(image, 120, 180), true);
  assert.equal(page.boxesVisible, false);
  assert.equal(page.selectedDialogue, 0);
  const popover = frame.querySelector('.inline-bubble-editor:not([hidden])');
  assert.equal(popover.style['--reader-edit-width'], '242px');
  const field = popover.querySelector('textarea');
  field.value = 'Edited <b>';
  field.dispatchEvent(new MockEvent('input'));
  assert.equal(entries[0].translation, 'Edited <b>');
  assert.equal(api.openReaderDialogue(image, 12, 40), false);
});

test('split slider consumes swipe/click and arrow navigation, and edits refuse split or stale targets', () => {
  const { api, image, entries, room, page, view, divider } = fixture();
  const apply = api.regionEdit(image, room);
  entries[0] = { ...entries[0], translation: 'Newer' };
  assert.equal(apply('Late'), false);
  assert.equal(entries[0].translation, 'Newer');
  entries.push({ ...entries[0] });
  assert.equal(api.regionEdit(image, room), undefined);
  page.viewMode = 'split';
  assert.equal(api.openReaderDialogue(image, 120, 180), false);
  for (const type of ['touchstart', 'touchend', 'click', 'keydown']) {
    view.addEventListener(type, () => assert.fail(`Reader intercepted slider ${type}`));
    divider.dispatchEvent(new MockEvent(type, { key: 'ArrowLeft' }));
  }
});

test('drag on lettering OCRs only original pixels; alternate model and Apply both need explicit user action', async () => {
  const { api, doc, image, original, provider, draws, jobs, requests, entries } = fixture();
  const by = name => doc.getElementById(`reader-bubble-${name}`);
  api.setupBubbleTranslation();
  by('toggle').click();
  assert.equal(jobs.length, 0);
  for (const [type, x, y] of [['pointerdown', 80, 120], ['pointerup', 160, 240]]) {
    image.dispatchEvent(new MockEvent(type, { isPrimary: true, pointerId: 1, button: 0, clientX: x, clientY: y }));
  }
  await flush();
  assert.equal(draws[0][0], original);
  assert.deepEqual(draws[0].slice(1, 5), [160, 240, 160, 240]);
  assert.equal(jobs[0].data.type, 'ocr-regions');
  jobs[0].reply('synthetic OCR');
  await flush();
  assert.equal(api.readBubbleSettings().model, 'hy-mt3-vi');
  by('model').value = 'free';
  by('model').dispatchEvent(new MockEvent('change'));
  assert.equal(provider.value, 'hy-mt3-vi');
  assert.equal(requests.length, 0);
  by('send').click();
  await flush();
  assert.equal(requests.length, 1);
  assert.equal(new URL(requests[0]).searchParams.get('q'), 'synthetic OCR');
  assert.equal(entries[0].translation, 'Existing');
  assert.equal(by('translation').textContent, 'Mock result');
  by('send').click();
  await flush();
  assert.equal(jobs.length, 1);
  assert.equal(requests.length, 2);
  doc.getElementById('chapter-reader-region-apply').click();
  assert.equal(entries[0].translation, 'Mock result');
  assert.equal(by('overlay').hidden, true);
});

test('per-chapter anchor scales with viewport and restores individual zoom and pan; corrupt state is ignored', () => {
  const { api, view } = fixture();
  const pages = [{ index: 0, view: new Element('div') }, { index: 1, view }];
  view.dataset.zoomed = 'true';
  view.style.setProperty('--reader-zoom', '976px');
  view.rect = rect(0, -600, 976, 2000);
  view.scrollLeft = 92.5;
  view.scrollTop = 90;
  const saved = { total: 2, position: 1, readerViewport: api.captureViewport(pages, 1, 400) };
  assert.equal(saved.readerViewport.anchor, .5);
  const state = api.savedViewport(saved, 2);
  view.rect = rect(0, 210, 800, 1600);
  assert.equal(api.anchorDelta(view, state.anchor, 300), 710);
  const next = new Element('div');
  pages[1].view = next;
  api.restoreZoom(pages, state);
  api.restorePan(next, state, 1);
  assert.equal(next.style['--reader-zoom'], '976px');
  assert.equal(next.scrollLeft, 92.5);
  assert.equal(next.scrollTop, 90);
  assert.equal(pages[0].view.dataset.zoomed, undefined);
  assert.equal(api.savedViewport(saved, 3), undefined);
  assert.equal(api.savedViewport({ ...saved, position: 0 }, 2), undefined);
  saved.readerViewport.zoom[0].width = Infinity;
  assert.equal(api.savedViewport(saved, 2).zoom.length, 0);
});

// Run the reader controller against a synthetic session to verify that the
// toolbar invokes the existing split implementation rather than replacing DOM.
test('toolbar, chapter identity, series override, split mode and history work across a reopen', async () => {
  const { readFileSync } = require('node:fs');
  const { join } = require('node:path');
  const { transformSync } = require('esbuild');
  const { api, doc, page, frame, image, divider } = fixture();
  const html = readFileSync(join(__dirname, '../frontend/pages/chapter-reader.html'), 'utf8');
  const advanced = html.indexOf('id="chapter-reader-advanced"');
  assert.ok(advanced > 0 && html.indexOf('id="chapter-reader-extras"') > advanced);
  for (const id of ['provider', 'api-model', 'cleanup-strategy']) {
    const position = html.indexOf(`id="chapter-reader-${id}"`);
    assert.ok(position > 0 && position < advanced);
  }
  const nodes = new Map();
  for (const [, id] of html.matchAll(/id="([\w-]+)"/g)) nodes.set(id, doc.createElement('div'));
  const get = id => nodes.get(`chapter-reader-${id}`);
  const noop = () => {};
  const modes = [], writes = [], series = [];
  page.actions = { prepend: noop };
  page.setViewMode = async mode => { page.viewMode = mode; modes.push(mode); };
  const session = {
    reset: noop, lastPage: () => ({}),
    async append(file, options, target) {
      series.push(options.series);
      target.append(frame);
      Object.defineProperty(target, 'childElementCount', { get: () => target.children.length });
    },
  };
  const stubs = { ...api, byId: id => nodes.get(id), maybeById: id => nodes.get(id), onUiLanguageChange: noop,
    createTypesetSession: () => session, getPageEditor: el => el === frame ? page : undefined,
    saveChapterHistory: async data => { writes.push(structuredClone(data)); }, readerCacheSignature: noop,
    readLettering: async () => undefined, readerBudget: noop, readerDecodeWindow: () => new Set([0]), formatChapterTitle: noop,
    altWheelZoom: noop, attachTouchZoom: noop, nextPageSide: () => 'right', t: noop, tf: noop, readerText: (vi, en) => en,
    trackVisibleAppScreen: noop, setStatus: noop, trackFeatureUse: noop, trackEvent: noop, createFeatureRun: () => noop,
    nextReaderPage: (scope, current, ahead, total, done) => done.has(0) ? undefined : 0,
    thinkingProgress: () => noop, LIGHT_CLEANUP: {}, cleanupLayoutDetector: noop, processingMode: value => value, defaultCleanupStrategy: () => 'medium', localTranslationFeature: noop, pageCrop: noop, loadedReaderCore: () => true, readerCore: async () => ({}),
  };
  const module = { exports: {} };
  const source = readFileSync(join(__dirname, '../frontend/raw/reader.ts'), 'utf8');
  const { code } = transformSync(source, { loader: 'ts', format: 'cjs' });
  const win = Object.assign(new Element('window'), { innerWidth: 900, innerHeight: 800, scrollBy: noop });
  const make = tag => { const el = doc.createElement(tag); el.scrollIntoView = noop; return el; };
  runInNewContext(code, { module, require: () => stubs, window: win, document: { ...doc, createElement: make, addEventListener: noop },
    Image: function () { return Object.assign(make('img'), { complete: true, naturalWidth: 800, naturalHeight: 1200 }); },
    Option: function () { return make('option'); }, File, URL: { createObjectURL: () => 'blob:local', revokeObjectURL: noop }, setTimeout: noop, clearTimeout: noop });
  const reader = module.exports.createChapterReader();
  const record = { id: 'id', title: 'Scan title' };
  const originals = [{ filename: 'p.png', image: new Blob(['synthetic']) }];
  reader.open(1, record);
  reader.setOriginals(originals);
  reader.show(false);
  assert.equal(reader.currentPageIndex, 0);
  assert.equal(reader.activeChapterId, 'id');
  assert.equal(reader.translationComplete, false);
  get('advanced-toggle').click();
  assert.equal(get('advanced').hidden, false);
  assert.equal(get('advanced-toggle').getAttribute('aria-expanded'), 'true');
  await reader.translate({ local: true, variant: 'test', seriesName: 'Shared' });
  assert.deepEqual(series, ['Shared']);
  assert.equal(reader.translationComplete, true);
  get('compare').click();
  await flush();
  assert.equal(doc.activeElement, divider);
  assert.equal(get('compare').getAttribute('aria-pressed'), 'true');
  get('compare').click();
  await flush();
  assert.deepEqual(modes, ['split', 'rendered']);
  assert.equal(page.image, image);
  const view = get('pages').children[0].children[0];
  view.rect = rect(0, -564, 800, 1800);
  view.dataset.zoomed = 'true';
  view.style.setProperty('--reader-zoom', '920px');
  view.scrollLeft = 52;
  view.dispatchEvent(new MockEvent('scroll'));
  reader.reset();
  assert.equal(reader.activeChapterId, undefined);
  assert.equal(reader.translationComplete, false);
  const saved = writes.at(-1);
  assert.equal(saved.readerViewport.anchor, .5);
  reader.open(1, record, saved);
  reader.setOriginals(originals);
  let delta;
  win.scrollBy = (_, dy) => { delta = dy; };
  reader.show(false);
  const reopened = get('pages').children[0].children[0];
  assert.equal(reopened.style['--reader-zoom'], '920px');
  assert.equal(reopened.scrollLeft, 52);
  assert.equal(delta, 300 - .42 * win.innerHeight);
});
