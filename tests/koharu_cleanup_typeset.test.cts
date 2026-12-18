const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const wasmBytes = readFileSync(join(__dirname, '../dist/site/assets/koharu-page.wasm'));

const koharuBundle = bundleFrontend(`
  export {
    dilateAlphaBuffer,
    erodeAlphaBuffer,
    fillBoxesOnMaskCanvas,
    fillRectOnMaskCanvas,
    readPageMask,
    restorePageMask,
    setupMaskEditor,
  } from './local-typeset/mask-editor.js';
  export { extractMaskRegions, featherMaskAlpha, splitOversizedMaskBoxes } from './local-typeset/cleanup.js';
  export { readCleanupStrategyFromDom } from './editor/shared-settings.js';
  export {
    createDialogueInspector,
    deleteCustomStylePreset,
    KOHARU_STYLE_PRESETS,
    loadCustomStylePresets,
    saveCustomStylePreset,
  } from './local-typeset/dialogue-inspector.js';
  export {
    computeArcGlyphPlacements,
    computeRegionContrast,
    layOutVerticalColumns,
    measureTextWithSpacing,
  } from './local-typeset/lettering.js';
  export { BUILTIN_VI_FONTS, withRoleFonts } from './local-typeset/preset-fonts.js';
  export { rgbToHex, setupPagePaint } from './local-typeset/page-paint.js';
  export { snapMovedBox } from './local-typeset/room-editor.js';
  export { readProject, writeProject } from './local-typeset/project.js';
  export { setEditorCore } from './local-typeset/wasm.js';
`, ['@wllama/wllama', 'onnxruntime-web']);

function createMockCanvasContext(canvas) {
  let data = new Uint8ClampedArray(canvas.width * canvas.height * 4);
  const ensureSize = () => {
    const need = Math.max(0, canvas.width * canvas.height * 4);
    if (data.length !== need) data = new Uint8ClampedArray(need);
  };
  return {
    canvas,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'round',
    lineJoin: 'round',
    globalCompositeOperation: 'source-over',
    save() {},
    restore() {},
    setTransform() {},
    clearRect(x, y, w, h) {
      ensureSize();
      const x0 = Math.max(0, Math.floor(x));
      const y0 = Math.max(0, Math.floor(y));
      const x1 = Math.min(canvas.width, Math.ceil(x + w));
      const y1 = Math.min(canvas.height, Math.ceil(y + h));
      for (let py = y0; py < y1; py++) {
        for (let px = x0; px < x1; px++) {
          const i = (py * canvas.width + px) * 4;
          data[i] = data[i + 1] = data[i + 2] = data[i + 3] = 0;
        }
      }
    },
    fillRect(x, y, w, h) {
      ensureSize();
      const alpha = this.globalCompositeOperation === 'destination-out' ? 0 : 255;
      const x0 = Math.max(0, Math.floor(x));
      const y0 = Math.max(0, Math.floor(y));
      const x1 = Math.min(canvas.width, Math.ceil(x + w));
      const y1 = Math.min(canvas.height, Math.ceil(y + h));
      for (let py = y0; py < y1; py++) {
        for (let px = x0; px < x1; px++) {
          const i = (py * canvas.width + px) * 4;
          data[i] = alpha;
          data[i + 1] = 0;
          data[i + 2] = 0;
          data[i + 3] = alpha;
        }
      }
    },
    beginPath() {},
    arc(cx, cy, r) {
      this._arc = { cx, cy, r };
    },
    moveTo() {},
    lineTo() {},
    stroke() {},
    fill() {
      if (!this._arc) return;
      ensureSize();
      const { cx, cy, r } = this._arc;
      const alpha = this.globalCompositeOperation === 'destination-out' ? 0 : 255;
      const rr = r * r;
      const x0 = Math.max(0, Math.floor(cx - r));
      const y0 = Math.max(0, Math.floor(cy - r));
      const x1 = Math.min(canvas.width, Math.ceil(cx + r));
      const y1 = Math.min(canvas.height, Math.ceil(cy + r));
      for (let py = y0; py < y1; py++) {
        for (let px = x0; px < x1; px++) {
          const dx = px - cx;
          const dy = py - cy;
          if (dx * dx + dy * dy <= rr) {
            const i = (py * canvas.width + px) * 4;
            data[i] = alpha;
            data[i + 1] = 0;
            data[i + 2] = 0;
            data[i + 3] = alpha;
          }
        }
      }
    },
    drawImage(src, _sx, _sy, sw, sh) {
      if (src?._mockPixel && sw === 1 && sh === 1) {
        ensureSize();
        data.set(src._mockPixel.subarray(0, 4));
      }
    },
    getImageData(_x, _y, w, h) {
      ensureSize();
      return { width: w, height: h, data: new Uint8ClampedArray(data) };
    },
    putImageData(imgData) {
      ensureSize();
      data.set(imgData.data.subarray(0, data.length));
    },
  };
}

function createHarness({ userAgent = '', coarsePhoneViewport = false, gpu = '' } = {}) {
  const nodes = new Map();
  const storage = new Map();
  const docHandlers = {};
  const makeEl = (id, tag = 'div') => {
    const attrs = {};
    const handlers = {};
    let ctx2d;
    const node = {
      id,
      tagName: tag.toUpperCase(),
      hidden: false,
      disabled: false,
      width: 0,
      height: 0,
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
      removeEventListener(type, fn) {
        if (handlers[type]) handlers[type] = handlers[type].filter(x => x !== fn);
      },
      dispatchEvent(ev) { for (const fn of handlers[ev.type] || []) fn(ev); },
      click() { this.dispatchEvent({ type: 'click', target: this, preventDefault() {} }); },
      closest() { return null; },
      scrollIntoView() {},
      focus() {},
      setPointerCapture() {},
      getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 100 }; },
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
      getContext(kind) {
        if (kind === 'webgl') {
          return gpu ? {
            RENDERER: 0x1f01,
            getExtension: name => name === 'WEBGL_debug_renderer_info' ? { UNMASKED_RENDERER_WEBGL: 0x9246 } : null,
            getParameter: key => key === 0x9246 ? gpu : 'WebKit WebGL',
          } : null;
        }
        if (kind !== '2d') return null;
        if (!ctx2d) ctx2d = createMockCanvasContext(node);
        return ctx2d;
      },
      toBlob(cb) {
        cb(new Blob(['png'], { type: 'image/png' }));
      },
    };
    if (id) nodes.set(id, node);
    return node;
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
    window: { innerWidth: 1280, innerHeight: 800, dataLayer: [], location: { hostname: 'localhost' } },
    navigator: { userAgent },
    matchMedia: query => ({ matches: query === '(max-width: 760px) and (pointer: coarse)' && coarsePhoneViewport }),
    Event,
    Blob,
    File,
    TextEncoder,
    TextDecoder,
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL() {} },
    Option: MockOption,
    Date,
    Math,
    Uint8Array,
    Uint8ClampedArray,
    Int32Array,
    WeakMap,
    Image: class {},
    setTimeout,
    clearTimeout,
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
    },
    require(name) {
      if (name === '@wllama/wllama') return { Wllama: class {} };
      if (name === 'onnxruntime-web' || name === 'onnxruntime-web/webgpu') {
        return { InferenceSession: {}, Tensor: class {}, env: { versions: { web: '1.31.0' }, wasm: {}, webgpu: {} } };
      }
      return {};
    },
    document: {
      body: makeEl('', 'body'),
      getElementById: id => nodes.get(id) ?? null,
      createElement: tag => makeEl('', tag),
      addEventListener: (t, fn) => { (docHandlers[t] ||= []).push(fn); },
    },
  };
  const mod = runInNewContext(`${koharuBundle}\nfrontend;`, context);
  return { mod, nodes, storage, makeEl };
}

test('dilateAlphaBuffer expands foreground mask pixels monotonically without leaking', () => {
  const { mod } = createHarness();
  const w = 9;
  const h = 9;
  const src = new Uint8ClampedArray(w * h * 4);
  src[(4 * w + 4) * 4 + 3] = 255;

  const dilated1 = mod.dilateAlphaBuffer(src, w, h, 1);
  assert.equal(dilated1[(4 * w + 4) * 4 + 3], 255);
  assert.equal(dilated1[(3 * w + 4) * 4 + 3], 255);
  assert.equal(dilated1[(4 * w + 3) * 4 + 3], 255);
  assert.equal(dilated1[3], 0);

  const dilated2 = mod.dilateAlphaBuffer(src, w, h, 2);
  assert.equal(dilated2[(2 * w + 4) * 4 + 3], 255);
  assert.equal(dilated2[(6 * w + 4) * 4 + 3], 255);
  assert.equal(dilated2[3], 0);
});

test('extractMaskRegions groups adjacent active mask cells into padded pixel boxes', () => {
  const { mod } = createHarness();
  const w = 80;
  const h = 80;
  const rgba = new Uint8ClampedArray(w * h * 4);
  const paintDot = (x, y) => {
    const i = (y * w + x) * 4;
    rgba[i] = 255;
    rgba[i + 3] = 255;
  };
  for (let y = 10; y <= 14; y++) {
    for (let x = 10; x <= 14; x++) paintDot(x, y);
  }
  for (let y = 55; y <= 60; y++) {
    for (let x = 55; x <= 62; x++) paintDot(x, y);
  }
  const boxes = mod.extractMaskRegions(rgba, w, h, 16);
  assert.equal(boxes.length, 2);
  assert.equal(boxes[0].left, 8);
  assert.equal(boxes[0].top, 8);
  assert.equal(boxes[0].right, 17);
  assert.equal(boxes[0].bottom, 17);
  assert.equal(boxes[1].left, 53);
  assert.equal(boxes[1].top, 53);
  assert.equal(boxes[1].right, 65);
  assert.equal(boxes[1].bottom, 63);
});

test('saving during PNG encoding reads the latest mask and stale callbacks cannot overwrite or restore it', async () => {
  const { mod, makeEl } = createHarness();
  const image = Object.assign(makeEl('', 'img'), { naturalWidth: 64, naturalHeight: 64 });
  const frame = makeEl('', 'div'), file = new File(['page'], 'page.png');
  const ctrl = mod.setupMaskEditor(image, frame, file, () => {}, () => {});
  ctrl.setVisible(true);
  const overlay = frame.children.find(el => el.className === 'koharu-mask-overlay');
  const pending = [];
  overlay.toBlob = cb => pending.push(cb);
  const fill = () => ctrl.fillBoxes([{ left: .1, right: .3, top: .1, bottom: .3 }]);
  const first = new Blob(['first']), latest = new Blob(['latest']);
  fill();
  const saving = mod.readPageMask(file);
  pending.shift()(first);
  assert.equal(await saving, first);
  fill(); fill();
  pending.pop()(latest);
  pending.shift()(first);
  await Promise.resolve();
  assert.equal(await mod.readPageMask(file), latest);
  fill(); ctrl.clear(); pending.shift()(latest);
  await Promise.resolve();
  assert.equal(await mod.readPageMask(file), undefined);
});

test('setupMaskEditor supports visible toggle, dilate, undo, and clear on active mask canvas', () => {
  const { mod, makeEl } = createHarness();
  const image = makeEl('', 'img');
  image.naturalWidth = 64;
  image.naturalHeight = 64;
  const frame = makeEl('', 'div');
  const file = new Blob(['x'], { type: 'image/png' });
  let changes = 0;
  const ctrl = mod.setupMaskEditor(image, frame, file, () => {}, () => { changes++; });

  assert.equal(ctrl.hasMask, false);
  assert.equal(ctrl.canUndo, false);
  ctrl.setVisible(true);
  const overlay = frame.children.find(
    el => el.className?.includes?.('koharu-mask-overlay') || el.classList?.contains?.('koharu-mask-overlay'),
  );
  assert.ok(overlay);
  assert.equal(overlay.hidden, false);

  ctrl.mode('mask-add', () => 8);
  frame.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, pointerId: 1, clientX: 20, clientY: 20, preventDefault() {}, stopPropagation() {} });
  frame.dispatchEvent({ type: 'pointermove', button: 0, isPrimary: true, pointerId: 1, clientX: 28, clientY: 24, preventDefault() {}, stopPropagation() {} });
  frame.dispatchEvent({ type: 'pointerup', button: 0, isPrimary: true, pointerId: 1, clientX: 28, clientY: 24, preventDefault() {}, stopPropagation() {} });
  assert.equal(ctrl.hasMask, true);
  assert.equal(ctrl.dilate(2), true);
  assert.equal(ctrl.hasMask, true);
  assert.equal(ctrl.canUndo, true);
  assert.ok(changes >= 1);

  assert.equal(ctrl.undo(), true);
  ctrl.clear();
  assert.equal(ctrl.hasMask, false);
});

test('only two cleanup modes: NVIDIA when the GPU is NVIDIA, otherwise CPU; the retired light mode maps to CPU', () => {
  const nvidia = createHarness({ gpu: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Laptop GPU Direct3D11 vs_5_0 ps_5_0, D3D11)' });
  assert.equal(nvidia.mod.readCleanupStrategyFromDom(), 'koharu');
  nvidia.storage.set('lilyzono.cleanup.strategy', 'medium');
  assert.equal(nvidia.mod.readCleanupStrategyFromDom(), 'medium');

  const { mod, makeEl, storage } = createHarness({ gpu: 'ANGLE (Intel, Intel(R) UHD Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)' });
  assert.equal(mod.readCleanupStrategyFromDom(), 'medium');
  storage.set('lilyzono.cleanup.strategy', 'safe');
  assert.equal(mod.readCleanupStrategyFromDom(), 'medium');
  storage.set('lilyzono.cleanup.strategy', 'koharu');
  assert.equal(mod.readCleanupStrategyFromDom(), 'koharu');
  storage.clear();

  const select = makeEl('cleanup-strategy', 'select');
  select.value = 'safe';
  assert.equal(mod.readCleanupStrategyFromDom(), 'medium');
  select.value = 'koharu';
  assert.equal(mod.readCleanupStrategyFromDom(), 'koharu');
  select.value = 'invalid';
  assert.equal(mod.readCleanupStrategyFromDom(), 'medium');

  const phone = createHarness({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' });
  assert.equal(phone.mod.readCleanupStrategyFromDom(), 'medium');
});

test('reader defaults use the four Studio roles without replacing saved fonts or mutating dialogue', () => {
  const { mod } = createHarness();
  const families = ['000 WildWords2 TB', '000 AnimeAce3 [TeddyBear]', '00 CE Scriptorama Markdown JF', 'MTO augie'];
  const definitions = ['normal', 'thought', 'square', 'sfx'].map((role, i) => ({ role, family: families[i] }));
  const entries = definitions.map(({ role }) => ({ kind: 'dialogue', fontRole: role }));
  const auto = mod.withRoleFonts(entries, 'Arial', definitions);
  assert.deepEqual(Array.from(auto, e => e.style.font), families);
  assert.equal(auto[0].style.leading, 1.28);
  assert.equal(auto[1].style.italic, true);
  assert.equal(entries[0].style, undefined);
  const manual = { kind: 'dialogue', manual: true, style: { leading: 1.5 } };
  const selected = { kind: 'dialogue', style: { font: 'My Lettering' } };
  const [a, b, c] = mod.withRoleFonts([manual, selected, { kind: 'dialogue' }], 'Arial', definitions);
  assert.equal(a.style.font, families[0]); assert.equal(a.style.leading, 1.5);
  assert.equal(b, selected); assert.equal(c.style.font, families[0]);
  assert.equal(mod.withRoleFonts([manual], 'Custom page font', definitions)[0], manual);
});

test('createDialogueInspector applies Koharu 1-click presets, uppercase/letterSpacing batch styles, and Auto size reset', () => {
  const { mod } = createHarness();
  const page = {
    image: new Blob(['x'], { type: 'image/png' }),
    language: 'vi',
    keepScreentone: true,
    clean: null,
    cleanupSkipped: [],
    font: 'Arial',
    entries: [
      {
        ja: 'うおお！',
        translation: 'Không thể nào!',
        kind: 'dialogue',
        room: { left: 0.1, top: 0.1, right: 0.5, bottom: 0.3 },
        source: { left: 0.1, top: 0.1, right: 0.5, bottom: 0.3 },
        style: { size: 32 },
      },
      {
        ja: '…',
        translation: 'Thật sao?',
        kind: 'dialogue',
        room: { left: 0.5, top: 0.4, right: 0.9, bottom: 0.6 },
        source: { left: 0.5, top: 0.4, right: 0.9, bottom: 0.6 },
      },
    ],
  };
  let changes = 0;
  const inspector = mod.createDialogueInspector(page, {
    onChange() { changes++; },
    onSelect() {},
    notify() {},
  });

  const { room, source } = inspector.entries[0];
  assert.equal(inspector.applyPreset('dialogue'), true);
  assert.equal(inspector.entries[0].style.font, '000 WildWords2 TB');
  assert.equal(inspector.applyPreset('manga'), true);
  assert.equal(inspector.entries[0].style.font, '000 WildWords2 TB');
  assert.equal(inspector.entries[0].style.leading, 1.28);
  assert.deepEqual(inspector.entries[0].room, room);
  assert.deepEqual(inspector.entries[0].source, source);
  assert.equal(inspector.applyPreset('manga-vi'), true);
  const vi = inspector.entries[0].style;
  assert.equal(vi.font, '000 WildWords2 TB');
  assert.equal(vi.mangaVi, true);
  assert.equal(vi.italic, false);
  assert.equal(vi.bold, false);
  assert.equal(vi.uppercase, true);
  assert.equal(vi.leading, 1.31);
  assert.equal(vi.stroke, 0);
  assert.equal(vi.align, 'center');
  assert.equal(vi.size, 32);
  assert.deepEqual(inspector.entries[0].room, room);
  assert.equal(inspector.applyPreset('shout'), true);
  assert.equal(inspector.entries[0].style.mangaVi, undefined);
  assert.equal(inspector.entries[0].style.font, 'Bangers');
  assert.equal(inspector.entries[0].style.uppercase, true);
  assert.equal(inspector.entries[0].style.stroke, 3);
  assert.equal(inspector.entries[0].style.size, 32);

  inspector.resetAutoSize();
  assert.equal(inspector.entries[0].style.size, undefined);

  inspector.applyBatchStyle({ uppercase: true, letterSpacing: 1.5, bold: true }, 'Bangers');
  assert.equal(inspector.entries[1].style.uppercase, true);
  assert.equal(inspector.entries[1].style.letterSpacing, 1.5);
  assert.ok(changes >= 3);
});

test('erodeAlphaBuffer shrinks foreground mask without underflowing boundaries', () => {
  const { mod } = createHarness();
  const w = 9;
  const h = 9;
  const src = new Uint8ClampedArray(w * h * 4);
  for (let y = 3; y <= 5; y++) {
    for (let x = 3; x <= 5; x++) {
      src[(y * w + x) * 4 + 3] = 255;
    }
  }
  const eroded = mod.erodeAlphaBuffer(src, w, h, 1);
  assert.equal(eroded[(4 * w + 4) * 4 + 3], 255);
  assert.equal(eroded[(3 * w + 4) * 4 + 3], 0);
  assert.equal(eroded[(4 * w + 3) * 4 + 3], 0);
});

test('featherMaskAlpha preserves solid core and softens boundary pixels', () => {
  const { mod } = createHarness();
  const w = 9;
  const h = 9;
  const src = new Uint8ClampedArray(w * h * 4);
  for (let y = 2; y <= 6; y++) {
    for (let x = 2; x <= 6; x++) {
      src[(y * w + x) * 4 + 3] = 255;
    }
  }
  const feathered = mod.featherMaskAlpha(src, w, h, 1);
  assert.equal(feathered[(4 * w + 4) * 4 + 3], 255);
  assert.equal(feathered[3], 0);
  const edgeAlpha = feathered[(2 * w + 4) * 4 + 3];
  assert.ok(edgeAlpha > 0 && edgeAlpha < 255, `Expected intermediate edge alpha, got ${edgeAlpha}`);
});

test('splitOversizedMaskBoxes subdivides wide masks into overlapping tiles <= maxSpan', () => {
  const { mod } = createHarness();
  const boxes = mod.splitOversizedMaskBoxes([{ left: 0, top: 10, right: 900, bottom: 210 }], 420, 48);
  assert.ok(boxes.length >= 3, `Expected >= 3 overlapping tiles, got ${boxes.length}`);
  for (const box of boxes) {
    assert.ok(box.right - box.left <= 420);
    assert.ok(box.bottom - box.top <= 420);
  }
  assert.equal(boxes[0].left, 0);
  assert.equal(boxes[boxes.length - 1].right, 900);
});

test('measureTextWithSpacing and layOutVerticalColumns compute consistent cross-browser spacing & vertical columns', () => {
  const { mod } = createHarness();
  const fakeCtx = {
    letterSpacing: '99px',
    measureText: text => ({ width: [...text].length * 10 }),
  };
  const widthZero = mod.measureTextWithSpacing(fakeCtx, 'ABCD', 0);
  assert.equal(widthZero, 40);
  assert.equal(fakeCtx.letterSpacing, '0px');

  const widthSpaced = mod.measureTextWithSpacing(fakeCtx, 'ABCD', 3);
  assert.equal(widthSpaced, 49);

  const cols = mod.layOutVerticalColumns('ABCDE\n12', 3);
  assert.deepEqual(JSON.parse(JSON.stringify(cols)), [
    ['A', 'B', 'C'],
    ['D', 'E'],
    ['1', '2'],
  ]);
});

test('restorePageMask + writeProject/readProject round-trips pages/0/mask.png inside LZP archive and supports batch vertical/gradient', async () => {
  const { mod } = createHarness();
  const { instance } = await WebAssembly.instantiate(wasmBytes, { canvas: { measure: () => 0 } });
  mod.setEditorCore(instance.exports);

  const file = new File([new Uint8Array([1, 2, 3])], 'p1.png', { type: 'image/png' });
  const maskBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const maskBlob = new Blob([maskBytes], { type: 'image/png' });
  mod.restorePageMask(file, maskBlob);
  assert.equal(await mod.readPageMask(file), maskBlob);

  const page = {
    image: file,
    clean: null,
    language: 'vi',
    keepScreentone: true,
    cleanupSkipped: [],
    font: 'Arial',
    entries: [
      {
        ja: 'テスト',
        translation: 'Thử nghiệm',
        kind: 'dialogue',
        room: { left: 0.1, top: 0.1, right: 0.4, bottom: 0.5 },
        source: { left: 0.1, top: 0.1, right: 0.4, bottom: 0.5 },
      },
    ],
  };
  const inspector = mod.createDialogueInspector(page, {
    onChange() {},
    onSelect() {},
    notify() {},
  });
  inspector.applyBatchStyle({ vertical: true, fillEnd: [249, 115, 22] }, 'Bangers');
  assert.equal(inspector.entries[0].style.vertical, true);
  assert.deepEqual(Array.from(inspector.entries[0].style.fillEnd), [249, 115, 22]);

  page.cleanupStrategy = 'koharu';
  const lzp = await mod.writeProject([page]);
  const bytes = new Uint8Array(await lzp.arrayBuffer());
  const latin1 = Buffer.from(bytes).toString('latin1');
  assert.match(latin1, /pages\/0\/mask\.png/);

  const reopened = await mod.readProject(new File([lzp], 'test.lzp', { type: 'application/octet-stream' }));
  assert.equal(reopened.length, 1);
  assert.equal(reopened[0].cleanupStrategy, 'koharu');
  assert.ok(reopened[0].mask instanceof Blob);
  assert.deepEqual(new Uint8Array(await reopened[0].mask.arrayBuffer()), maskBytes);
});

test('computeArcGlyphPlacements arches up/down smoothly and keeps straight zero flat', () => {
  const { mod } = createHarness();
  const flat = mod.computeArcGlyphPlacements([20, 20, 20], 0, 0);
  assert.equal(flat.length, 3);
  assert.equal(flat[1].dy, 0);
  assert.equal(flat[1].angle, 0);

  const archUp = mod.computeArcGlyphPlacements([20, 20, 20, 20, 20], 2, 60);
  assert.ok(archUp[2].dy < 0, `Center glyph must lift on positive curve, got ${archUp[2].dy}`);
  assert.ok(archUp[0].angle < 0 && archUp[4].angle > 0);

  const dipDown = mod.computeArcGlyphPlacements([20, 20, 20, 20, 20], 2, -60);
  assert.ok(dipDown[2].dy > 0, `Center glyph must dip on negative curve, got ${dipDown[2].dy}`);
  assert.ok(dipDown[0].angle > 0 && dipDown[4].angle < 0);
});

test('setupMaskEditor supports fillBoxes, setOpacity, Shift-click straight stroke, and live brush cursor', () => {
  const { mod, makeEl } = createHarness();
  const image = makeEl('', 'img');
  image.naturalWidth = 100;
  image.naturalHeight = 100;
  const frame = makeEl('', 'div');
  const file = new Blob(['x'], { type: 'image/png' });
  const ctrl = mod.setupMaskEditor(image, frame, file, () => {}, () => {});

  const cursor = frame.children.find(el => el.className?.includes?.('koharu-brush-cursor'));
  assert.ok(cursor);
  assert.equal(cursor.hidden, true);

  assert.equal(ctrl.fillBoxes([{ left: 0.1, top: 0.2, right: 0.3, bottom: 0.4 }]), true);
  assert.equal(ctrl.hasMask, true);

  ctrl.setOpacity(0.8);
  const overlay = frame.children.find(el => el.className?.includes?.('koharu-mask-overlay'));
  assert.equal(overlay.style.opacity, '0.8');

  ctrl.mode('mask-erase', () => 16);
  frame.dispatchEvent({ type: 'pointermove', button: 0, isPrimary: true, pointerId: 1, clientX: 15, clientY: 15, preventDefault() {}, stopPropagation() {} });
  assert.equal(cursor.hidden, false);
  assert.equal(cursor.classList.contains('is-erase'), true);

  frame.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, pointerId: 1, shiftKey: true, clientX: 25, clientY: 25, preventDefault() {}, stopPropagation() {} });
  frame.dispatchEvent({ type: 'pointerup', button: 0, isPrimary: true, pointerId: 1, clientX: 25, clientY: 25, preventDefault() {}, stopPropagation() {} });
  ctrl.mode(undefined);
  assert.equal(cursor.hidden, true);
});

test('BUILTIN_VI_FONTS includes Lora and createDialogueInspector propagates curve in batch style', () => {
  const { mod } = createHarness();
  assert.ok(Array.from(mod.BUILTIN_VI_FONTS).includes('Lora'));
  const page = {
    image: new Blob(['x'], { type: 'image/png' }),
    language: 'vi',
    keepScreentone: true,
    cleanupSkipped: [],
    font: 'Arial',
    entries: [
      {
        ja: 'ドドン',
        translation: 'RẦM',
        kind: 'free_text',
        room: { left: 0.1, top: 0.1, right: 0.5, bottom: 0.3 },
        source: { left: 0.1, top: 0.1, right: 0.5, bottom: 0.3 },
      },
    ],
  };
  const inspector = mod.createDialogueInspector(page, { onChange() {}, onSelect() {}, notify() {} });
  inspector.applyBatchStyle({ curve: 45 }, 'Bangers');
  assert.equal(inspector.entries[0].style.curve, 45);
});

test('mask-editor supports redo/canRedo, fillRectOnMaskCanvas, and mask-rect drag', () => {
  const { mod, makeEl } = createHarness();
  const image = makeEl('', 'img');
  image.naturalWidth = 100;
  image.naturalHeight = 100;
  const frame = makeEl('', 'div');
  const file = new Blob(['x'], { type: 'image/png' });
  let changes = 0;
  const ctrl = mod.setupMaskEditor(image, frame, file, () => {}, () => { changes++; });

  const cursor = frame.children.find(el => el.className?.includes?.('koharu-brush-cursor'));
  assert.ok(cursor);
  assert.equal(ctrl.canRedo, false);

  ctrl.mode('mask-rect', () => 16);
  frame.dispatchEvent({ type: 'pointermove', button: 0, isPrimary: true, pointerId: 1, clientX: 20, clientY: 20, preventDefault() {}, stopPropagation() {} });
  assert.equal(cursor.hidden, true);

  frame.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, pointerId: 1, clientX: 10, clientY: 10, preventDefault() {}, stopPropagation() {} });
  frame.dispatchEvent({ type: 'pointermove', button: 0, isPrimary: true, pointerId: 1, clientX: 40, clientY: 40, preventDefault() {}, stopPropagation() {} });
  frame.dispatchEvent({ type: 'pointerup', button: 0, isPrimary: true, pointerId: 1, clientX: 40, clientY: 40, preventDefault() {}, stopPropagation() {} });
  const canvas = frame.children.find(el => el.className?.includes?.('koharu-mask-overlay'));
  assert.ok(canvas);
  assert.equal(mod.fillRectOnMaskCanvas(canvas, 0.2, 0.2, 0.2, 0.2), false);
  assert.equal(ctrl.hasMask, true);
  assert.equal(ctrl.canUndo, true);
  assert.equal(ctrl.canRedo, false);

  assert.equal(ctrl.undo(), true);
  assert.equal(ctrl.hasMask, false);
  assert.equal(ctrl.canRedo, true);

  assert.equal(ctrl.redo(), true);
  assert.equal(ctrl.hasMask, true);
  assert.equal(ctrl.canRedo, false);
  assert.ok(changes >= 3);
});

test('computeRegionContrast distinguishes dark screentone vs white paper', () => {
  const { mod } = createHarness();
  const w = 16;
  const h = 16;
  const box = { left: 0.25, top: 0.25, right: 0.75, bottom: 0.75 };

  const darkRgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < darkRgba.length; i += 4) {
    darkRgba[i] = 15;
    darkRgba[i + 1] = 15;
    darkRgba[i + 2] = 15;
    darkRgba[i + 3] = 255;
  }
  const darkRes = mod.computeRegionContrast(darkRgba, w, h, box);
  assert.equal(darkRes.dark, true);
  assert.ok(darkRes.luma < 40, `Expected low luma on dark box, got ${darkRes.luma}`);

  const lightRgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < lightRgba.length; i += 4) {
    lightRgba[i] = 250;
    lightRgba[i + 1] = 250;
    lightRgba[i + 2] = 250;
    lightRgba[i + 3] = 255;
  }
  const lightRes = mod.computeRegionContrast(lightRgba, w, h, box);
  assert.equal(lightRes.dark, false);
  assert.ok(lightRes.luma > 230, `Expected high luma on light box, got ${lightRes.luma}`);
});

test('custom style presets enforce 12-item cap and onAutoContrast adapts dark ink', async () => {
  const { mod } = createHarness();
  assert.equal(mod.loadCustomStylePresets().length, 0);
  for (let i = 1; i <= 14; i++) {
    mod.saveCustomStylePreset(`Preset ${i}`, { fill: [17, 17, 17], bold: true }, 'Bangers');
  }
  const saved = mod.loadCustomStylePresets();
  assert.equal(saved.length, 12);
  assert.equal(saved[0].name, 'Preset 14');

  const remaining = mod.deleteCustomStylePreset(saved[0].id);
  assert.equal(remaining.length, 11);

  const page = {
    image: new Blob(['x'], { type: 'image/png' }),
    language: 'vi',
    keepScreentone: true,
    cleanupSkipped: [],
    font: 'Arial',
    entries: [
      {
        ja: '闇',
        translation: 'Bóng tối',
        kind: 'dialogue',
        room: { left: 0.1, top: 0.1, right: 0.5, bottom: 0.3 },
        source: { left: 0.1, top: 0.1, right: 0.5, bottom: 0.3 },
      },
    ],
  };
  let changes = 0;
  const inspector = mod.createDialogueInspector(page, {
    onChange() { changes++; },
    onSelect() {},
    notify() {},
    async onAutoContrast() {
      return { dark: true, luma: 22 };
    },
  });
  const findByGa = (node, ga) => {
    if (!node) return null;
    if (node.dataset?.gaButton === ga || node.attributes?.['data-ga-button'] === ga) return node;
    for (const child of node.children || []) {
      const hit = findByGa(child, ga);
      if (hit) return hit;
    }
    return null;
  };
  const contrastBtn = findByGa(inspector.wrapper, 'typography_contrast');
  assert.ok(contrastBtn);
  contrastBtn.click();
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(Array.from(inspector.entries[0].style.fill), [255, 255, 255]);
  assert.deepEqual(Array.from(inspector.entries[0].style.strokeFill), [0, 0, 0]);
  assert.equal(inspector.entries[0].style.stroke, 3);
  assert.equal(inspector.entries[0].style.shadow, true);
  assert.ok(changes >= 1);
});

test('page-paint supports rgbToHex, undo/redo, live cursor, Shift+Click line, and Alt+Click eyedropper', async () => {
  const { mod, makeEl } = createHarness();
  assert.equal(mod.rgbToHex(255, 16, 0), '#ff1000');
  assert.equal(mod.rgbToHex(-10, 300, 12.6), '#00ff0d');

  const mem = new WebAssembly.Memory({ initial: 1 });
  mod.setEditorCore({
    memory: mem,
    paint_input() { return 64; },
    paint_segment(w, h) {
      const view = new Uint8Array(mem.buffer, 64, w * h * 4);
      for (let i = 0; i < view.length; i += 4) {
        view[i] = 10;
        view[i + 1] = 20;
        view[i + 2] = 30;
        view[i + 3] = 255;
      }
      return 1;
    },
  });

  const image = makeEl('', 'img');
  image.naturalWidth = 100;
  image.naturalHeight = 100;
  image._mockPixel = new Uint8ClampedArray([12, 160, 240, 255]);
  const frame = makeEl('', 'div');
  const file = new Blob(['p'], { type: 'image/png' });
  let saves = 0;
  let lastPicked = '';
  const ctrl = mod.setupPagePaint(image, frame, file, () => {}, () => { saves++; });

  const cursor = frame.children.find(el => el.className?.includes?.('page-paint-cursor'));
  assert.ok(cursor);
  assert.equal(cursor.hidden, true);
  assert.equal(ctrl.canUndo, false);
  assert.equal(ctrl.canRedo, false);

  await ctrl.mode({
    size: () => 20,
    color: () => 0xff0000ff,
    setColor(hex) { lastPicked = hex; },
    erase: false,
  });

  frame.dispatchEvent({ type: 'pointermove', button: 0, isPrimary: true, pointerId: 1, altKey: true, clientX: 25, clientY: 25, preventDefault() {} });
  assert.equal(cursor.hidden, false);
  assert.equal(cursor.classList.contains('is-eyedropper'), true);

  frame.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, pointerId: 1, altKey: true, clientX: 25, clientY: 25, preventDefault() {} });
  assert.equal(lastPicked, '#0ca0f0');

  frame.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, pointerId: 1, clientX: 20, clientY: 20, preventDefault() {} });
  frame.dispatchEvent({ type: 'pointerup', button: 0, isPrimary: true, pointerId: 1, clientX: 30, clientY: 30, preventDefault() {} });
  frame.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, pointerId: 1, shiftKey: true, clientX: 60, clientY: 60, preventDefault() {} });
  frame.dispatchEvent({ type: 'pointerup', button: 0, isPrimary: true, pointerId: 1, clientX: 60, clientY: 60, preventDefault() {} });
  await new Promise(r => setTimeout(r, 10));

  assert.equal(ctrl.canUndo, true);
  assert.equal(ctrl.canRedo, false);
  assert.equal(ctrl.undo(), true);
  assert.equal(ctrl.canRedo, true);
  assert.equal(ctrl.redo(), true);
  assert.equal(ctrl.canRedo, false);
  assert.ok(saves >= 3);
  await ctrl.mode(undefined);
  assert.equal(cursor.hidden, true);
});

test('snapMovedBox snaps horizontally/vertically to page center and peer edges within threshold', () => {
  const { mod } = createHarness();
  const peer = { left: 0.2, top: 0.2, right: 0.4, bottom: 0.5 };
  const nearCenterAndTop = { left: 0.453, top: 0.204, right: 0.553, bottom: 0.404 };
  const snapped = mod.snapMovedBox(nearCenterAndTop, [peer], 0.008);
  assert.equal(snapped.snapX, 0.5);
  assert.equal(snapped.snapY, 0.2);
  assert.ok(Math.abs((snapped.box.left + snapped.box.right) / 2 - 0.5) < 1e-6);
  assert.ok(Math.abs(snapped.box.top - 0.2) < 1e-6);

  const far = { left: 0.7, top: 0.7, right: 0.85, bottom: 0.85 };
  const unchanged = mod.snapMovedBox(far, [peer], 0.008);
  assert.equal(unchanged.snapX, null);
  assert.equal(unchanged.snapY, null);
  assert.equal(unchanged.box.left, far.left);
});

test('createDialogueInspector batch_contrast updates all entries in one undoable commit', async () => {
  const { mod } = createHarness();
  const page = {
    image: new Blob(['x'], { type: 'image/png' }),
    language: 'vi',
    keepScreentone: true,
    cleanupSkipped: [],
    font: 'Arial',
    entries: [
      {
        ja: '闇',
        translation: 'Tối',
        kind: 'dialogue',
        room: { left: 0.1, top: 0.1, right: 0.4, bottom: 0.3 },
        source: { left: 0.1, top: 0.1, right: 0.4, bottom: 0.3 },
      },
      {
        ja: '光',
        translation: 'Sáng',
        kind: 'dialogue',
        room: { left: 0.5, top: 0.5, right: 0.8, bottom: 0.7 },
        source: { left: 0.5, top: 0.5, right: 0.8, bottom: 0.7 },
      },
    ],
  };
  let changes = 0;
  const inspector = mod.createDialogueInspector(page, {
    onChange() { changes++; },
    onSelect() {},
    notify() {},
    async onAutoContrastPage() {
      return [
        { dark: true, luma: 20 },
        { dark: false, luma: 240 },
      ];
    },
  });
  const findByGa = (node, ga) => {
    if (!node) return null;
    if (node.dataset?.gaButton === ga || node.attributes?.['data-ga-button'] === ga) return node;
    for (const child of node.children || []) {
      const hit = findByGa(child, ga);
      if (hit) return hit;
    }
    return null;
  };
  const batchBtn = findByGa(inspector.wrapper, 'batch_contrast');
  assert.ok(batchBtn);
  batchBtn.click();
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(Array.from(inspector.entries[0].style.fill), [255, 255, 255]);
  assert.equal(inspector.entries[0].style.stroke, 3);
  assert.deepEqual(Array.from(inspector.entries[1].style.fill), [0, 0, 0]);
  assert.equal(inspector.entries[1].style.stroke, 0);
  assert.equal(changes, 1);

  assert.equal(inspector.action('undo'), true);
  assert.equal(inspector.entries[0].style, undefined);
});
