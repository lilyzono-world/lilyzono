const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const readerModule = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/reader-core.wasm')));
const proBundle = bundleFrontend(`
  export { setupPagePaint } from './local-typeset/page-paint.js';
  export { setEditorCore } from './local-typeset/wasm.js';
  export { setReaderCore } from './raw/reader-wasm.js';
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
    fillRect(x, y, w, h) {
      ensureSize();
      const x0 = Math.max(0, Math.floor(x));
      const y0 = Math.max(0, Math.floor(y));
      const x1 = Math.min(canvas.width, Math.ceil(x + w));
      const y1 = Math.min(canvas.height, Math.ceil(y + h));
      for (let py = y0; py < y1; py++) {
        for (let px = x0; px < x1; px++) {
          const i = (py * canvas.width + px) * 4;
          data[i] = data[i + 1] = data[i + 2] = 0;
          data[i + 3] = 255;
        }
      }
    },
    clearRect() {
      ensureSize();
      data.fill(0);
    },
    drawImage() {},
    getImageData(x, y, w, h) {
      ensureSize();
      const out = new Uint8ClampedArray(Math.max(0, w * h * 4));
      for (let row = 0; row < h; row++) {
        const sy = y + row;
        if (sy < 0 || sy >= canvas.height) continue;
        for (let col = 0; col < w; col++) {
          const sx = x + col;
          if (sx < 0 || sx >= canvas.width) continue;
          const src4 = (sy * canvas.width + sx) * 4;
          const dst4 = (row * w + col) * 4;
          out[dst4] = data[src4];
          out[dst4 + 1] = data[src4 + 1];
          out[dst4 + 2] = data[src4 + 2];
          out[dst4 + 3] = data[src4 + 3];
        }
      }
      return { width: w, height: h, data: out };
    },
    putImageData(img, dx = 0, dy = 0) {
      ensureSize();
      const w = img.width || canvas.width;
      const h = img.height || canvas.height;
      for (let row = 0; row < h; row++) {
        const ty = dy + row;
        if (ty < 0 || ty >= canvas.height) continue;
        for (let col = 0; col < w; col++) {
          const tx = dx + col;
          if (tx < 0 || tx >= canvas.width) continue;
          const src4 = (row * w + col) * 4;
          const dst4 = (ty * canvas.width + tx) * 4;
          data[dst4] = img.data[src4];
          data[dst4 + 1] = img.data[src4 + 1];
          data[dst4 + 2] = img.data[src4 + 2];
          data[dst4 + 3] = img.data[src4 + 3];
        }
      }
    },
  };
}

function createMod() {
  const makeEl = (_id, tag = 'div') => {
    let ctx2d;
    const handlers = {};
    const node = {
      tagName: tag.toUpperCase(),
      hidden: false,
      width: 0,
      height: 0,
      children: [],
      style: {},
      classList: {
        set: new Set(),
        add(c) { this.set.add(c); },
        remove(c) { this.set.delete(c); },
        contains(c) { return this.set.has(c); },
        toggle(c, f) { const on = f === undefined ? !this.set.has(c) : Boolean(f); if (on) this.set.add(c); else this.set.delete(c); return on; },
      },
      setAttribute() {},
      addEventListener(type, fn) { (handlers[type] ||= []).push(fn); },
      dispatchEvent(ev) { for (const fn of handlers[ev.type] || []) fn(ev); },
      append(...items) { this.children.push(...items); },
      setPointerCapture() {},
      getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 100 }; },
      getContext(kind) {
        if (kind !== '2d') return null;
        if (!ctx2d) ctx2d = createMockCanvasContext(node);
        return ctx2d;
      },
      toBlob(cb) { cb(new Blob(['png'], { type: 'image/png' })); },
    };
    return node;
  };
  const context = {
    Blob,
    Event,
    Math,
    Uint8Array,
    Uint8ClampedArray,
    Float32Array,
    WebAssembly,
    setTimeout,
    clearTimeout,
    window: {
      dataLayer: [],
      location: { href: 'https://lilyzono.pages.dev/', hostname: 'lilyzono.pages.dev' },
      addEventListener() {},
    },
    document: {
      referrer: '',
      head: { append() {}, appendChild() {} },
      createElement: tag => makeEl('', tag),
      getElementById: id => makeEl(id),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      dispatchEvent() {},
    },
    require(name) {
      if (name === '@wllama/wllama') return { Wllama: class {} };
      if (name === 'onnxruntime-web' || name === 'onnxruntime-web/webgpu') {
        return { InferenceSession: {}, Tensor: class {}, env: { versions: { web: '1.31.0' }, wasm: {}, webgpu: {} } };
      }
      return {};
    },
  };
  const mod = runInNewContext(`${proBundle}\nfrontend;`, context);
  mod.setReaderCore(new WebAssembly.Instance(readerModule, {}).exports);
  return { mod, makeEl };
}

test('setupPagePaint clone mode requires sample, sets reticle on Alt+Click, stamps with tool=2, and notifies history', async () => {
  const { mod, makeEl } = createMod();
  let lastTool = -1;
  const mem = new WebAssembly.Memory({ initial: 4 });
  mod.setEditorCore({
    memory: mem,
    paint_input() { return 64; },
    paint_segment(_w, _h, _fx, _fy, _tx, _ty, _r, _c, tool) {
      lastTool = tool;
      return 1;
    },
  });

  const image = makeEl('', 'img');
  image.naturalWidth = 100;
  image.naturalHeight = 100;
  const frame = makeEl('', 'div');
  const file = new Blob(['x'], { type: 'image/png' });
  let lastErr = '';
  let historyTicks = 0;
  const ctrl = mod.setupPagePaint(
    image,
    frame,
    file,
    (msg, err) => { if (err) lastErr = msg; },
    () => {},
    () => { historyTicks++; },
  );

  const reticle = frame.children.find(el => el.className?.includes?.('page-clone-source'));
  assert.ok(reticle);
  await ctrl.mode({ size: () => 20, color: () => 0xffffffff, clone: true });

  // Clicking before Alt+Click warns and does not stamp
  frame.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, pointerId: 1, clientX: 50, clientY: 50, preventDefault() {} });
  assert.ok(lastErr.length > 0);
  assert.equal(ctrl.canUndo, false);

  // Alt+Click sets sample reticle
  frame.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, pointerId: 1, altKey: true, clientX: 20, clientY: 20, preventDefault() {} });
  assert.equal(reticle.hidden, false);

  // Drag stamps with tool=2
  frame.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, pointerId: 1, clientX: 60, clientY: 60, preventDefault() {} });
  frame.dispatchEvent({ type: 'pointerup', button: 0, isPrimary: true, pointerId: 1, clientX: 70, clientY: 70, preventDefault() {} });
  assert.equal(lastTool, 2);
  assert.equal(ctrl.canUndo, true);
  assert.equal(ctrl.undo(), true);
  assert.equal(ctrl.canRedo, true);
  assert.ok(historyTicks >= 3);
});
