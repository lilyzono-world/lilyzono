const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');
const { pageModule } = require('./helpers/frontend-harness.cts');

const proBundle = bundleFrontend(`
  export { setEditorCore } from './local-typeset/wasm.js';
  export { attachTouchZoom } from './editor/page-zoom.js';
  export { createDialogueInspector } from './local-typeset/dialogue-inspector.js';
`, ['@wllama/wllama', 'onnxruntime-web']);

function createMockDom() {
  const nodes = new Map();
  const docHandlers = {};
  const makeEl = (id, tag = 'div') => {
    const attrs = {};
    const handlers = {};
    const node = {
      id,
      tagName: tag.toUpperCase(),
      hidden: false,
      disabled: false,
      value: '',
      max: '',
      type: '',
      checked: false,
      rows: 2,
      lang: '',
      placeholder: '',
      textContent: '',
      scrollTop: 0,
      dataset: {},
      attributes: attrs,
      children: [],
      options: [],
      style: {
        props: {},
        fontFamily: '',
        setProperty(k, v) { this.props[k] = v; },
        removeProperty(k) { delete this.props[k]; },
      },
      classList: {
        set: new Set(),
        add(c) { this.set.add(c); },
        remove(c) { this.set.delete(c); },
        contains(c) { return this.set.has(c); },
        toggle(c, force) {
          const on = force === undefined ? !this.set.has(c) : Boolean(force);
          if (on) this.set.add(c); else this.set.delete(c);
          return on;
        },
      },
      firstElementChild: null,
      setAttribute(k, v) { attrs[k] = String(v); },
      getAttribute(k) { return attrs[k]; },
      removeAttribute(k) { delete attrs[k]; },
      checkValidity() { return true; },
      replaceChildren(...items) {
        this.children = items;
        this.options = items;
        this.firstElementChild = items[0] ?? null;
      },
      append(...items) {
        this.children.push(...items);
        if (!this.firstElementChild) this.firstElementChild = items[0] ?? null;
      },
      appendChild(item) {
        this.children.push(item);
        if (!this.firstElementChild) this.firstElementChild = item;
        return item;
      },
      prepend(...items) {
        this.children.unshift(...items);
        this.firstElementChild = this.children[0] ?? null;
      },
      addEventListener(type, fn) { (handlers[type] ||= []).push(fn); },
      dispatchEvent(ev) { for (const fn of handlers[ev.type] || []) fn(ev); },
      click() { this.dispatchEvent({ type: 'click', target: this, preventDefault() {} }); },
      closest() { return null; },
      scrollIntoView() {},
      focus() {},
      contains() { return false; },
      querySelector(sel) {
        if (sel === 'summary') return this.children.find(c => c.tagName === 'SUMMARY') ?? null;
        return null;
      },
      querySelectorAll(sel) {
        if (sel === 'button') {
          return this.children.flatMap(c => (c.tagName === 'BUTTON' ? [c] : c.children?.filter?.(n => n.tagName === 'BUTTON') ?? []));
        }
        return [];
      },
    };
    if (id) nodes.set(id, node);
    return node;
  };
  return { nodes, docHandlers, makeEl };
}

function loadProModule(extra = {}) {
  const { nodes, docHandlers, makeEl } = createMockDom();
  const winHandlers = {};
  const storage = new Map();
  const windowObj = {
    innerWidth: 390,
    innerHeight: 844,
    scrollY: 0,
    location: { hostname: 'localhost' },
    addEventListener(type, fn) { (winHandlers[type] ||= []).push(fn); },
    ...extra.window,
  };
  class MockOption {
    constructor(text, value = '') {
      this.textContent = text;
      this.value = value;
      this.disabled = false;
      this.style = { fontFamily: '' };
    }
  }
  const context = {
    window: windowObj,
    Event,
    TextEncoder,
    TextDecoder,
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL() {} },
    Blob,
    crypto: require('node:crypto').webcrypto,
    Option: MockOption,
    Date,
    Math,
    require(name) {
      if (name === '@wllama/wllama') return { Wllama: class {} };
      if (name === 'onnxruntime-web' || name === 'onnxruntime-web/webgpu') {
        return { InferenceSession: {}, Tensor: class {}, env: { versions: { web: '1.31.0' }, wasm: {}, webgpu: {} } };
      }
      return {};
    },
    setTimeout,
    clearTimeout,
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
    },
    Image: class {
      constructor() {
        this.handlers = {};
        this.naturalWidth = 0;
        this.naturalHeight = 0;
      }
      addEventListener(t, fn) { (this.handlers[t] ||= []).push(fn); }
    },
    document: {
      body: makeEl('', 'body'),
      getElementById: id => nodes.get(id) ?? null,
      createElement: tag => makeEl('', tag),
      createElementNS: (_ns, tag) => makeEl('', tag),
      addEventListener: (t, fn) => { (docHandlers[t] ||= []).push(fn); },
      ...extra.document,
    },
    ...extra.globals,
  };
  const mod = runInNewContext(`${proBundle}\nfrontend;`, context);
  mod.setEditorCore(new WebAssembly.Instance(pageModule, { canvas: { measure: () => 0 } }).exports);
  return { mod, nodes, docHandlers, winHandlers, storage, windowObj, makeEl };
}

test('attachTouchZoom handles 2-finger pinch scaling, double-tap zoom, and suppresses tap flicker', () => {
  const { mod, makeEl } = loadProModule();
  const host = makeEl('host', 'div');
  const zoomCalls = [];
  const doubleTapCalls = [];
  const handle = mod.attachTouchZoom(host, {
    zoom: (factor, pt) => { zoomCalls.push({ factor, pt }); return true; },
    onDoubleTap: pt => { doubleTapCalls.push(pt); return true; },
  });

  // 2-finger pinch out (100px -> 150px = 1.5x)
  host.dispatchEvent({
    type: 'touchstart',
    touches: [{ clientX: 100, clientY: 200 }, { clientX: 200, clientY: 200 }],
    target: host,
  });
  let prevented = false;
  host.dispatchEvent({
    type: 'touchmove',
    touches: [{ clientX: 75, clientY: 200 }, { clientX: 225, clientY: 200 }],
    preventDefault() { prevented = true; },
  });
  assert.equal(prevented, true);
  assert.equal(zoomCalls.length, 1);
  assert.ok(Math.abs(zoomCalls[0].factor - 1.5) < 1e-4);
  host.dispatchEvent({ type: 'touchend', touches: [], changedTouches: [{ clientX: 75, clientY: 200 }] });
  assert.equal(handle.isRecentGesture(), true);

  // Double-tap on single finger
  host.dispatchEvent({ type: 'touchstart', touches: [{ clientX: 120, clientY: 300 }], target: host });
  host.dispatchEvent({ type: 'touchend', touches: [], changedTouches: [{ clientX: 120, clientY: 300 }], target: host });
  host.dispatchEvent({ type: 'touchstart', touches: [{ clientX: 124, clientY: 302 }], target: host });
  host.dispatchEvent({ type: 'touchend', touches: [], changedTouches: [{ clientX: 124, clientY: 302 }], target: host });
  assert.equal(doubleTapCalls.length, 1);
});

test('Studio dialogue inspector supports duplicateSelected, rotate/shadow styles, batch apply, and edits of several lines', () => {
  const { mod } = loadProModule();
  const page = {
    font: 'Arial',
    language: 'vi',
    entries: [
      {
        kind: 'dialogue',
        ja: 'ルフィ！',
        translation: 'Luffy đang tới!',
        room: { left: 0.1, top: 0.2, right: 0.4, bottom: 0.4 },
        source: { left: 0.1, top: 0.2, right: 0.4, bottom: 0.4 },
        style: { rotate: -12, shadow: true, font: 'Bangers' },
      },
    ],
    unplaced: [],
  };
  let changes = 0;
  const inspector = mod.createDialogueInspector(page, {
    onChange() { changes++; },
    onSelect() {},
    notify() {},
  });

  // Duplicate bubble
  assert.equal(inspector.duplicateSelected(), true);
  assert.equal(inspector.entries.length, 2);
  assert.equal(inspector.selected, 1);
  assert.equal(inspector.entries[1].translation, 'Luffy đang tới!');
  assert.equal(inspector.entries[1].style.rotate, -12);
  assert.equal(inspector.entries[1].style.shadow, true);
  assert.ok(inspector.entries[1].room.left > 0.1);

  // Batch apply style
  inspector.applyBatchStyle({ rotate: 15, shadow: false, bold: true }, 'Comic Neue');
  assert.equal(inspector.entries[0].style.rotate, 15);
  assert.equal(inspector.entries[1].style.bold, true);
  assert.equal(inspector.font, 'Comic Neue');

  // Several lines change as one step.
  const before = changes;
  inspector.editLines([
    { field: 'translation', index: 0, text: 'Zoro đang tới!' },
    { field: 'ja', index: 0, text: 'ゾロ！' },
    { field: 'translation', index: 1, text: 'Zoro đang tới!' },
  ], 'Thay thế "luffy"');
  assert.equal(changes, before + 1);
  assert.deepEqual(Array.from(inspector.entries, entry => [entry.ja, entry.translation]),
    [['ゾロ！', 'Zoro đang tới!'], ['ルフィ！', 'Zoro đang tới!']]);
  inspector.action('undo');
  assert.deepEqual(Array.from(inspector.entries, entry => [entry.ja, entry.translation]),
    [['ルフィ！', 'Luffy đang tới!'], ['ルフィ！', 'Luffy đang tới!']]);
});

test('a step made on several pages is undone and redone on all of them, except where a newer edit would be lost', () => {
  const { mod } = loadProModule();
  const pages = [];
  const travelled = [];
  const add = (translation, history) => {
    const inspector = mod.createDialogueInspector({
      font: 'Arial', language: 'vi', history, unplaced: ['Nagi, đợi đã!'],
      entries: [{ kind: 'dialogue', ja: '凪', translation, room: { left: 0.1, top: 0.2, right: 0.4, bottom: 0.4 }, source: { left: 0.1, top: 0.2, right: 0.4, bottom: 0.4 } }],
    }, {
      onChange() {}, onSelect() {}, notify() {},
      onGroupTravel: (name, group) => travelled.push(pages.map(page => page.travelGroup(name, group))),
    });
    pages.push(inspector);
    return inspector;
  };
  const texts = () => pages.map(page => page.entries[0].translation);
  const [first, second, third] = [add('Nagi!'), add('Nagi?'), add('Ừ.')];
  first.editLines([{ field: 'translation', index: 0, text: 'Rei!' }, { field: 'unplaced', index: 0, text: 'Rei, đợi đã!' }], 'Thay', 'g1');
  second.editLines([{ field: 'translation', index: 0, text: 'Rei?' }], 'Thay', 'g1');
  // The page on screen takes part even without a change, so that undo can be asked for there.
  third.editLines([], 'Thay', 'g1');
  assert.deepEqual(Array.from(first.unplaced), ['Rei, đợi đã!']);

  assert.equal(third.action('undo'), true);
  assert.deepEqual(travelled.at(-1), ['moved', 'moved', undefined]);
  assert.deepEqual(texts(), ['Nagi!', 'Nagi?', 'Ừ.']);
  assert.deepEqual(Array.from(first.unplaced), ['Nagi, đợi đã!']);
  first.action('redo');
  assert.deepEqual(travelled.at(-1), ['moved', 'moved', undefined]);
  assert.deepEqual(texts(), ['Rei!', 'Rei?', 'Ừ.']);

  second.editLines([{ field: 'translation', index: 0, text: 'Rei đâu?' }], 'Sửa');
  first.action('undo');
  assert.deepEqual(travelled.at(-1), ['moved', 'later', undefined]);
  assert.deepEqual(texts(), ['Nagi!', 'Rei đâu?', 'Ừ.']);
  // An ordinary step is undone on its own page alone.
  const asked = travelled.length;
  second.action('undo');
  assert.equal(travelled.length, asked);
  assert.deepEqual(texts(), ['Nagi!', 'Rei?', 'Ừ.']);

  // The group is part of the history that a project file keeps.
  const history = JSON.parse(JSON.stringify(second.history));
  assert.equal(history.currentGroup, 'g1');
  const reopened = add('Rei?', history);
  assert.equal(reopened.travelGroup('undo', 'g1'), 'moved');
  assert.equal(reopened.entries[0].translation, 'Nagi?');
});

test('Service Worker stays lean on App Shell', () => {
  const swPath = join(__dirname, '../dist/site/sw.js');
  const swText = readFileSync(swPath, 'utf8');
  const precacheMatch = swText.match(/const PRECACHE_URLS = (\[[\s\S]*?\]);/);
  assert.ok(precacheMatch, 'sw.js must define PRECACHE_URLS');
  const precacheUrls = JSON.parse(precacheMatch[1]);
  assert.ok(precacheUrls.some(u => u.includes('assets/bundles/app-') && u.endsWith('.min.css')));
  assert.ok(precacheUrls.some(u => u.includes('assets/bundles/lilyzono-') && u.endsWith('.js')));
  assert.equal(precacheUrls.some(u => u.includes('koharu-page.wasm')), false, 'Heavy WASM must be cached on demand, not eagerly precached');
  assert.equal(precacheUrls.some(u => u.includes('ja-en-worker.js')), false, 'Heavy worker JS must be cached on demand, not eagerly precached');
});
