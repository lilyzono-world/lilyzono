const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { existsSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');
const { pageModule } = require('./helpers/frontend-harness.cts');

const proBundle = bundleFrontend(`
  export { setEditorCore } from './local-typeset/wasm.js';
  export { attachTouchZoom } from './editor/page-zoom.js';
  export { createDialogueInspector } from './local-typeset/dialogue-inspector.js';
  export { createChapterReader } from './raw/reader.js';
  export { encodeQrMatrix, renderQrSvg } from './raw/qr-encode.js';
  export { setReaderCore } from './raw/reader-wasm.js';
  export { extractGlossarySuggestions } from './translation/glossary-extract.js';
`, ['@wllama/wllama', 'onnxruntime-web']);
const readerModule = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/reader-core.wasm')));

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
    dataLayer: [],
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
  mod.setReaderCore(new WebAssembly.Instance(readerModule, {}).exports);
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

test('mobile reader supports Webtoon seamless toggle/auto-detect, swipe-down bottom sheet close, and live pill', () => {
  const { mod, nodes, storage, makeEl } = loadProModule();
  for (const id of [
    'chapter-reader', 'chapter-reader-heading', 'chapter-reader-status', 'chapter-reader-jump',
    'chapter-reader-pages', 'chapter-reader-version', 'chapter-reader-fit', 'chapter-reader-retry',
    'chapter-reader-seamless', 'chapter-reader-controls', 'chapter-reader-mobile-controls',
    'chapter-reader-controls-close', 'chapter-reader-sheet-backdrop', 'chapter-reader-live-pill',
    'reader-view',
  ]) {
    makeEl(id, id.includes('pages') || id.includes('controls') ? 'div' : 'button');
  }
  const reader = mod.createChapterReader();
  const list = nodes.get('chapter-reader-pages');
  const seamlessBtn = nodes.get('chapter-reader-seamless');
  const controls = nodes.get('chapter-reader-controls');
  const sec = nodes.get('chapter-reader');

  // Toggle seamless manually and verify persistence
  seamlessBtn.click();
  assert.equal(list.getAttribute('data-reader-seamless'), 'true');
  assert.equal(seamlessBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(storage.get('lilyzono.reader.seamless'), 'true');
  seamlessBtn.click();
  assert.equal(list.getAttribute('data-reader-seamless'), undefined);

  // Fresh reader without stored preference auto-enables seamless when long Webtoon image loads
  const fresh = loadProModule();
  for (const id of [
    'chapter-reader', 'chapter-reader-heading', 'chapter-reader-status', 'chapter-reader-jump',
    'chapter-reader-pages', 'chapter-reader-version', 'chapter-reader-fit', 'chapter-reader-retry',
    'chapter-reader-seamless', 'chapter-reader-controls', 'chapter-reader-mobile-controls',
    'chapter-reader-controls-close', 'chapter-reader-sheet-backdrop', 'reader-view',
  ]) {
    fresh.makeEl(id, 'div');
  }
  const r2 = fresh.mod.createChapterReader();
  r2.open(1, { id: 'w1', manga: 'wt', chapter: '1', title: 'Webtoon' });
  const list2 = fresh.nodes.get('chapter-reader-pages');
  const img2 = list2.children[0].children[0].children[0];
  img2.naturalWidth = 800;
  img2.naturalHeight = 2400; // ratio 3.0 >= 2.2
  for (const fn of img2.handlers.load || []) fn();
  assert.equal(list2.getAttribute('data-reader-seamless'), 'true');
  assert.equal(fresh.nodes.get('chapter-reader-seamless').getAttribute('aria-pressed'), 'true');

  // Swipe-down closes mobile controls sheet when controls.scrollTop <= 0
  nodes.get('chapter-reader-mobile-controls').click();
  assert.equal(sec.classList.contains('is-controls-open'), true);
  controls.scrollTop = 0;
  controls.dispatchEvent({ type: 'touchstart', touches: [{ clientX: 150, clientY: 400 }] });
  controls.dispatchEvent({ type: 'touchend', changedTouches: [{ clientX: 155, clientY: 500 }] });
  assert.equal(sec.classList.contains('is-controls-open'), false);
});

test('Studio dialogue inspector supports duplicateSelected, rotate/shadow styles, batch apply, and find/replace', () => {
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

  // Case-insensitive find & replace across entries
  const replaced = inspector.replaceText('luffy', 'Zoro', false);
  assert.equal(replaced, 2);
  assert.equal(inspector.entries[0].translation, 'Zoro đang tới!');
  assert.equal(inspector.entries[1].translation, 'Zoro đang tới!');
  assert.ok(changes >= 3);
});

test('extractGlossarySuggestions detects recurring character terms and excludes existing glossary lines', () => {
  const { mod } = loadProModule();
  const entries = [
    { ja: 'ルフィは強いな', translation: 'Tên Luffy mạnh thật đấy!' },
    { ja: 'おいルフィ！', translation: 'Này Luffy ơi!' },
    { ja: 'ゾロさん、こっち', translation: 'Anh Zoro ơi, bên này!' },
    { ja: 'ゾロさんはすごい', translation: 'Chú ý Zoro giỏi quá!' },
  ];
  const suggestions = mod.extractGlossarySuggestions(entries, 'ゾロさん → Zoro');
  assert.equal(suggestions.length, 1);
  assert.equal(suggestions[0].source, 'ルフィ');
  assert.equal(suggestions[0].target, 'Luffy');
  assert.equal(suggestions[0].count, 2);
});

test('QR encoder generates ISO-compliant matrices with finder patterns and capacity guard', () => {
  const { mod } = loadProModule();
  const qr = mod.encodeQrMatrix('LZSYNC1:H4sIAAAAAAAA_SAMPLE_PAYLOAD');
  assert.ok(qr);
  assert.ok(qr.size >= 25 && (qr.size - 17) % 4 === 0);
  // Top-left, top-right, bottom-left 7x7 finder outer corners & center 3x3 dark pixels
  for (const [r0, c0] of [[0, 0], [0, qr.size - 7], [qr.size - 7, 0]]) {
    assert.equal(qr.modules[r0][c0], true);
    assert.equal(qr.modules[r0 + 3][c0 + 3], true);
    assert.equal(qr.modules[r0 + 1][c0 + 1], false);
  }
  // SVG render
  const svg = mod.renderQrSvg('https://lilyzono.pages.dev/');
  assert.ok(svg);
  assert.equal(svg.tagName, 'SVG');
  assert.equal(svg.children.length, 2);

  // Oversized payload returns null gracefully instead of throwing
  assert.equal(mod.encodeQrMatrix('A'.repeat(2500)), null);
});

test('Service Worker stays lean on App Shell and manifest.webmanifest provides complete PWA icons', () => {
  const swPath = join(__dirname, '../dist/site/sw.js');
  const swText = readFileSync(swPath, 'utf8');
  const precacheMatch = swText.match(/const PRECACHE_URLS = (\[[\s\S]*?\]);/);
  assert.ok(precacheMatch, 'sw.js must define PRECACHE_URLS');
  const precacheUrls = JSON.parse(precacheMatch[1]);
  assert.ok(precacheUrls.some(u => u.includes('assets/bundles/app-') && u.endsWith('.min.css')));
  assert.ok(precacheUrls.some(u => u.includes('assets/bundles/lilyzono-') && u.endsWith('.js')));
  for (const size of [192, 512]) {
    const icon = `assets/icon-${size}.png`;
    const version = createHash('sha256').update(readFileSync(join(__dirname, '../dist/site', icon))).digest('hex').slice(0, 8);
    assert.ok(precacheUrls.includes(`./${icon}?v=${version}`), `Missing versioned ${icon} in shell cache`);
  }
  assert.equal(precacheUrls.some(u => u.includes('koharu-page.wasm')), false, 'Heavy WASM must be cached on demand, not eagerly precached');
  assert.equal(precacheUrls.some(u => u.includes('ja-en-worker.js')), false, 'Heavy worker JS must be cached on demand, not eagerly precached');

  const manifest = JSON.parse(readFileSync(join(__dirname, '../dist/site/manifest.webmanifest'), 'utf8'));
  const sizes = manifest.icons.map(i => i.sizes);
  assert.ok(sizes.includes('192x192'));
  assert.ok(sizes.includes('512x512'));
  assert.ok(manifest.icons.some(i => i.purpose === 'maskable'));
  assert.ok(existsSync(join(__dirname, '../dist/site/assets/icon-192.png')));
  assert.ok(existsSync(join(__dirname, '../dist/site/assets/icon-512.png')));
});
