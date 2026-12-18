const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const readerModule = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/reader-core.wasm')));
const bundle = bundleFrontend(`export { createVideoCrop } from './raw/video-crop.ts';
  export { setReaderCore } from './raw/reader-wasm.ts';`);

// Paint only pixels requested by the thumbnail canvas. Source coordinates
// are thousandths, independent of the detector's sample resolution.
function fixture(failure) {
  const canvases = [], draws = [];
  const document = { createElement() {
    let source;
    const canvas = { getContext() {
      if (failure === 'context') return null;
      return {
        drawImage(frame, ...args) {
          source = frame;
          draws.push({ id: frame.id, args, w: canvas.width, h: canvas.height });
        },
        getImageData(x, y, w, h) {
          if (failure === 'readback') throw new Error('canvas unavailable');
          const data = new Uint8ClampedArray(w * h * 4);
          for (let i = 0; i < w * h; i++) {
            const value = source.pixel(((i % w) + .5) * 1000 / w, (Math.floor(i / w) + .5) * 1000 / h);
            data[4 * i] = data[4 * i + 1] = data[4 * i + 2] = value;
            data[4 * i + 3] = 255;
          }
          return { data };
        },
      };
    } };
    canvases.push(canvas);
    return canvas;
  } };
  const frontend = runInNewContext(bundle + '\nfrontend', { document });
  frontend.setReaderCore(new WebAssembly.Instance(readerModule, {}).exports);
  const crop = frontend.createVideoCrop();
  return { ...crop, draws, canvases };
}

const frame = (pixel, id = 0) => Object.freeze({ width: 1080, height: 2160, pixel, id });
const art = (x, y) => 65 + (Math.floor(x * 1.7 + y * 3.1) % 125);
function phone({ light = false, top = 50, bottom = 40, side = 0, page = 0 } = {}) {
  return frame((x, y) => {
    const noise = Math.floor(x * 7 + y * 13 + page) % 15 - 7;
    const bg = light ? 245 : 12, ink = 255 - bg;
    if (y < top) {
      const clock = x > 55 && x < 140, icons = x > 820 && x < 945;
      return (y > 12 && y < 30 && (clock || icons) && x % 25 < 15 ? ink : bg) + noise;
    }
    if (y > 1000 - bottom) {
      const gesture = x > 370 && x < 630 && y > 980 && y < 986;
      const buttons = Math.abs(x % 250 - 125) > 105 && x > 200 && x < 800 && y > 970 && y < 990;
      return ((light ? buttons : gesture) ? ink : bg) + noise;
    }
    if (x < side || x > 1000 - side) return 16 + noise;
    return art(x, y + page * 100);
  }, page);
}

test('single noisy portrait detects status icons, gesture / Android navigation and symmetric gutters', () => {
  for (const light of [false, true]) {
    const crop = fixture();
    crop.add(phone({ light, side: 80 }));
    assert.deepEqual({ ...crop.result() }, { left: 80, top: 50, right: 920, bottom: 960 });
  }
});

test('votes independently on each edge, tolerates slight jitter and rejects intermittent UI', () => {
  const crop = fixture();
  for (let page = 0; page < 4; page++) {
    crop.add(phone({ page, top: page === 2 ? 47.5 : 50, bottom: page % 2 ? 0 : 40 }));
  }
  assert.deepEqual({ ...crop.result() }, { left: 0, top: 47, right: 1000, bottom: 1000 });
  const transient = fixture();
  transient.add(phone());
  transient.add(frame(art));
  assert.equal(transient.result(), undefined);
});

test('clean artwork, enclosing borders, white margins, asymmetric gutters and gradients stay intact', () => {
  const border = tone => (x, y) => x < 150 || x > 850 || y < 60 || y > 940 ? tone : art(x, y);
  for (const pixel of [art, border(0), border(255), () => 0, (x, y) => y / 5 + x / 25,
    (x, y) => x < 200 || x > 950 ? 12 : art(x, y),
    (x, y) => y < 45 || y > 950 ? 8 : art(x, y)]) {
    const crop = fixture();
    for (let i = 0; i < 4; i++) crop.add(frame(pixel));
    assert.equal(crop.result(), undefined);
  }
});

test('vertical panel edges are not phone icons and partial side borders are not full gutters', () => {
  for (const [width, height, pixel] of [
    [1080, 2160, (x, y) => x < 50 || x > 950 ? 0 : y < 60 || y > 940 ? 255 : art(x, y)],
    [1080, 2160, (x, y) => (x < 145 || x > 855) && y > 130 && y < 870 ? 0 : art(x, y)],
    [1920, 1080, (x, y) => x < 150 || x > 850 || y < 60 || y > 940 ? 0 : art(x, y)],
  ]) {
    const crop = fixture();
    crop.add({ width, height, pixel });
    assert.equal(crop.result(), undefined);
  }
});

test('clear side gutters work in both portrait and desktop layouts without phone bars', () => {
  for (const [width, height, side] of [[1080, 2160, 160], [1920, 1080, 300]]) {
    const crop = fixture();
    crop.add({ width, height, pixel: (x, y) => x < side || x > 1000 - side ? 15 : art(x, y) });
    assert.deepEqual({ ...crop.result() }, { left: side, top: 0, right: 1000 - side, bottom: 1000 });
  }
});

test('samples are small, bounded and spread across long recordings; original frames stay untouched', () => {
  const crop = fixture();
  for (let page = 1; page <= 1800; page++) crop.add(phone({ page }));
  assert.ok(crop.draws.length <= 16 && crop.draws.at(-1).id > 900);
  for (const { args, w, h } of crop.draws) {
    assert.deepEqual(args, [0, 0, w, h]);
    assert.ok(Math.max(w, h) <= 400);
  }
  assert.ok(crop.canvases.every(c => c.width === 0 && c.height === 0));
  assert.deepEqual({ ...crop.result() }, { left: 0, top: 50, right: 1000, bottom: 960 });
});

test('no canvas or failed readback yields no suggestion and releases scratch storage', () => {
  for (const failure of ['context', 'readback']) {
    const crop = fixture(failure);
    assert.equal(crop.result(), undefined);
    crop.add(phone());
    assert.equal(crop.result(), undefined);
    assert.ok(crop.canvases.every(c => c.width === 0 && c.height === 0));
  }
});

function viewer({ top = 160, bottom = 860, left = 45, right = 955, chrome = true } = {}) {
  return frame((x, y) => {
    if (chrome && (y < 90 || y >= 935)) return y > 20 && y < 38 && (x < 80 || x > 910) ? 238 : 70;
    if (y < top || y >= bottom || x < left || x >= right) return 14;
    if (x < left + 24 || x >= right - 24 || y < top + 24 || y >= bottom - 24) return 248;
    return art(x, y);
  });
}

test('isolates the paper rectangle inside browser chrome and gutters without cutting the white page margin', () => {
  const crop = fixture();
  for (const chrome of [true, false]) {
    const page = crop.add(viewer({ chrome }), true);
    assert.deepEqual({ ...page }, { left: 45, right: 955, top: 160, bottom: 860 });
  }
});

test('page dimensions follow changes in letterboxing including frames between chapter samples', () => {
  const crop = fixture();
  for (let i = 0; i < 10; i++) {
    const top = i % 2 ? 130 : 190, bottom = i % 2 ? 870 : 810;
    const box = crop.add(viewer({ top, bottom, left: 0, right: 1000 }), true);
    assert.deepEqual({ ...box }, { top, bottom, left: 0, right: 1000 });
  }
  assert.equal(crop.add(frame(art), true), undefined);
});
