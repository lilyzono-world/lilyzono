const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cjs');

const proBundle = bundleFrontend(`
  export {
    computeAdaptiveMaskDilation,
    guardMaskAgainstBorders,
    isSmoothBoundaryForTelea,
    planVerticalUnetTiles,
    teleaInpaintRegion,
  } from './local-typeset/cleanup-pro.js';
  export { setupPagePaint } from './local-typeset/page-paint.js';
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
  return { mod, makeEl };
}

test('isSmoothBoundaryForTelea accepts smooth gradient and rejects sharp black/white linework', () => {
  const { mod } = createMod();
  const w = 24;
  const h = 24;
  const gradRgba = new Uint8ClampedArray(w * h * 4);
  const maskRgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i4 = (y * w + x) * 4;
      const v = Math.round(60 + (x / (w - 1)) * 140);
      gradRgba[i4] = v;
      gradRgba[i4 + 1] = v;
      gradRgba[i4 + 2] = 220;
      gradRgba[i4 + 3] = 255;
      if (x >= 9 && x <= 14 && y >= 9 && y <= 14) {
        maskRgba[i4 + 3] = 255;
      }
    }
  }
  assert.equal(mod.isSmoothBoundaryForTelea(gradRgba, maskRgba, w, h), true);

  const sharpRgba = new Uint8ClampedArray(gradRgba);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i4 = (y * w + x) * 4;
      const c = ((x ^ y) & 1) ? 0 : 255;
      sharpRgba[i4] = sharpRgba[i4 + 1] = sharpRgba[i4 + 2] = c;
    }
  }
  assert.equal(mod.isSmoothBoundaryForTelea(sharpRgba, maskRgba, w, h), false);
});

test('teleaInpaintRegion smoothly reconstructs gradient hole while keeping outside pixels identical', () => {
  const { mod } = createMod();
  const w = 24;
  const h = 24;
  const cleanRgba = new Uint8ClampedArray(w * h * 4);
  const damagedRgba = new Uint8ClampedArray(w * h * 4);
  const maskRgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i4 = (y * w + x) * 4;
      const v = Math.round(40 + (x / (w - 1)) * 180);
      cleanRgba[i4] = v;
      cleanRgba[i4 + 1] = 120;
      cleanRgba[i4 + 2] = 200;
      cleanRgba[i4 + 3] = 255;
      damagedRgba[i4] = cleanRgba[i4];
      damagedRgba[i4 + 1] = cleanRgba[i4 + 1];
      damagedRgba[i4 + 2] = cleanRgba[i4 + 2];
      damagedRgba[i4 + 3] = 255;
      if (x >= 9 && x <= 14 && y >= 9 && y <= 14) {
        damagedRgba[i4] = 0;
        damagedRgba[i4 + 1] = 0;
        damagedRgba[i4 + 2] = 0;
        maskRgba[i4 + 3] = 255;
      }
    }
  }

  const out = mod.teleaInpaintRegion(damagedRgba, maskRgba, w, h, 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i4 = (y * w + x) * 4;
      if (maskRgba[i4 + 3] < 128) {
        assert.equal(out[i4], damagedRgba[i4]);
      } else {
        const diff = Math.abs(out[i4] - cleanRgba[i4]);
        assert.ok(diff <= 20, `Expected smooth gradient reconstruction at (${x},${y}), got ${out[i4]} vs ${cleanRgba[i4]}`);
      }
    }
  }
});

test('guardMaskAgainstBorders trims dark panel border overhang without erasing enclosed mask interior', () => {
  const { mod } = createMod();
  const w = 20;
  const h = 20;
  const page = new Uint8ClampedArray(w * h * 4);
  const mask = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h * 4; i += 4) {
    page[i] = page[i + 1] = page[i + 2] = 255;
    page[i + 3] = 255;
  }
  // Vertical dark border along x=5 spanning y=2..17
  for (let y = 2; y <= 17; y++) {
    const i4 = (y * w + 5) * 4;
    page[i4] = page[i4 + 1] = page[i4 + 2] = 10;
  }
  // User mask overlaps border at x=5..12, y=8..12, plus an isolated dark dot inside at (9, 10)
  page[(10 * w + 9) * 4] = page[(10 * w + 9) * 4 + 1] = page[(10 * w + 9) * 4 + 2] = 15;
  for (let y = 8; y <= 12; y++) {
    for (let x = 5; x <= 12; x++) {
      mask[(y * w + x) * 4 + 3] = 255;
    }
  }

  const guarded = mod.guardMaskAgainstBorders(page, mask, w, h);
  assert.equal(guarded[(10 * w + 5) * 4 + 3], 0, 'Border pixel touching outside continuous line must be protected');
  assert.equal(guarded[(10 * w + 9) * 4 + 3], 255, 'Interior masked dark text away from outside border stays masked');
});

test('computeAdaptiveMaskDilation captures bright white halos around dark glyph cores', () => {
  const { mod } = createMod();
  const w = 20;
  const h = 20;
  const page = new Uint8ClampedArray(w * h * 4);
  const mask = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h * 4; i += 4) {
    page[i] = page[i + 1] = page[i + 2] = 120;
    page[i + 3] = 255;
  }
  // Dark text core at (10,10) + white halo ring at distance 2 (12,10)
  page[(10 * w + 10) * 4] = page[(10 * w + 10) * 4 + 1] = page[(10 * w + 10) * 4 + 2] = 15;
  for (let x = 11; x <= 12; x++) {
    page[(10 * w + x) * 4] = page[(10 * w + x) * 4 + 1] = page[(10 * w + x) * 4 + 2] = 248;
  }
  mask[(10 * w + 10) * 4 + 3] = 255;

  const adaptive = mod.computeAdaptiveMaskDilation(page, mask, w, h, 1, 2);
  assert.equal(adaptive[(10 * w + 12) * 4 + 3], 255, 'Bright halo adjacent to base-dilated core should be covered');
  assert.equal(adaptive[(10 * w + 15) * 4 + 3], 0, 'Distant gray background remains unmasked');
});

test('planVerticalUnetTiles keeps standard manga 1-pass and splits tall webtoons completely', () => {
  const { mod } = createMod();
  const manga = mod.planVerticalUnetTiles(1000, 1400, 1024);
  assert.equal(manga.length, 1);
  assert.equal(manga[0].top, 0);
  assert.equal(manga[0].height, 1400);

  const webtoon = mod.planVerticalUnetTiles(800, 3600, 1024);
  assert.ok(webtoon.length >= 3);
  assert.equal(webtoon[0].top, 0);
  const last = webtoon[webtoon.length - 1];
  assert.equal(last.top + last.height, 3600);
});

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
