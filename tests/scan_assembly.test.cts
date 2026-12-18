const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const readerModule = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/reader-core.wasm')));
const bundle = bundleFrontend(`export { assembleScans, cropScan } from './raw/chapter-scan-capture.ts';
  export { setReaderCore } from './raw/reader-wasm.ts';`);
const region = Object.freeze({ left: 200, top: 100, right: 800, bottom: 900 });
const box = [80, 32, 240, 256];

// The original grids are blank. Only the cropped samples have matching ink;
// the coarse grid quantizes motion to two pixels, the precise rows do not.
function fixture({ fail, gutters = false } = {}) {
  const originals = new Map(), live = new Set(), canvases = [];
  const decoded = [], encoded = [], draws = [], samples = [];
  function page(top, type = 'image/jpeg') {
    const blob = new Blob([`raw:${top}`], { type });
    originals.set(blob, top);
    return Object.freeze({ blob, width: 400, height: 320, grid: new Uint8Array(48 * 128) });
  }
  function canvas() {
    const c = { getContext() {
      let top;
      return { canvas: c, drawImage(src, ...args) {
        if (!src.close) return; // strip-to-output copy
        assert.ok(live.has(src));
        top = src.top;
        if (args.length === 4) return; // page detection
        if (c.width === 48 || c.width === 128) {
          assert.equal(this.imageSmoothingQuality, 'high');
          assert.deepEqual(args, [...box, 0, 0, c.width, c.height]);
          samples.push([top, c.width, c.height]);
        } else draws.push([top, ...args]);
      }, getImageData(_, __, w, h) {
        if (fail === 'sample' && top === 95 && w === 128) throw new Error('read failed');
        const data = new Uint8ClampedArray(w * h * 4);
        for (let i = 0; i < w * h; i++) {
          const x = i % w, y = Math.floor(i / w);
          const line = y + (w === 48 ? Math.floor(top / 2) : top);
          const gutter = gutters && y >= 32 && y < 288 && (x < 80 || x >= 320);
          const ink = w === 400 ? (gutter ? 60 : 245) : ((line * 171 + x * 163) ^ (x * line * 33)) & 255;
          data.fill(ink, i * 4, i * 4 + 3);
          data[i * 4 + 3] = 255;
        }
        return { data };
      } };
    }, toBlob(done, type, quality) {
      encoded.push([c.width, c.height, type, quality]);
      done(fail === 'encode' ? null : new Blob(['output'], { type }));
    } };
    canvases.push(c);
    return c;
  }
  const api = runInNewContext(bundle + '\nfrontend', {
    File, Math, document: { createElement: canvas },
    async createImageBitmap(blob) {
      assert.ok(originals.has(blob), 'never decode an intermediate encode');
      const top = originals.get(blob);
      decoded.push(top);
      const bitmap = { top, width: 400, height: 320, close() { assert.ok(live.delete(this)); } };
      live.add(bitmap);
      assert.ok(live.size <= 2);
      return bitmap;
    },
  });
  api.setReaderCore(new WebAssembly.Instance(readerModule, {}).exports);
  function released() {
    assert.equal(live.size, 0);
    assert.ok(canvases.every(c => c.width === 0 && c.height === 0));
  }
  return { ...api, page, decoded, encoded, samples, draws, released };
}

test('auto crops refine odd seams on original pixels and encode only the final JPEG', async () => {
  const f = fixture({ gutters: true }), progress = [];
  const files = await f.assembleScans([f.page(0), f.page(95), f.page(190)], 'scroll', n => progress.push(n), true);
  assert.deepEqual(progress, [1, 2, 3]);
  assert.deepEqual(f.decoded, [0, 95, 190]);
  assert.deepEqual(f.samples, [[0, 48, 128], [95, 48, 128], [0, 128, 256], [95, 128, 256], [190, 48, 128], [190, 128, 256]]);
  assert.deepEqual(f.draws, [
    [0, 80, 32, 240, 176, 0, 0, 240, 176],
    [95, 80, 113, 240, 95, 0, 176, 240, 95],
    [190, 80, 113, 240, 175, 0, 271, 240, 175],
  ]);
  assert.deepEqual(f.encoded, [[240, 446, 'image/jpeg', 0.95]]);
  assert.deepEqual(Array.from(files, file => file.name), ['001.jpg']);
  f.released();
});

test('manual crop and explicit zero/odd joins skip thumbnails and retain PNG quality', async () => {
  const f = fixture();
  const files = await f.assembleScans([f.page(0), f.page(256, 'image/png'), f.page(461)], 'auto', () => {}, true,
    { region, overlaps: [0, 51] });
  assert.deepEqual(f.decoded, [0, 256, 461]);
  assert.deepEqual(f.samples, [[0, 128, 256], [256, 128, 256], [461, 128, 256]]);
  assert.deepEqual(f.draws, [
    [0, 80, 32, 240, 256, 0, 0, 240, 256],
    [256, 80, 32, 240, 231, 0, 256, 240, 231],
    [461, 80, 58, 240, 230, 0, 487, 240, 230],
  ]);
  assert.deepEqual(f.encoded, [[240, 717, 'image/png', undefined]]);
  assert.equal(files[0].name, '001.png');
  f.released();
});

test('unmatched full frames stay byte exact even when automatic crop finds no edges', async () => {
  for (const autoCrop of [false, true]) {
    const f = fixture();
    const files = await f.assembleScans([f.page(0, 'image/webp'), f.page(95)], 'auto', () => {}, autoCrop);
    assert.deepEqual(await Promise.all(files.map(file => file.text())), ['raw:0', 'raw:95']);
    assert.deepEqual(f.decoded, autoCrop ? [0, 95] : []);
    assert.deepEqual(f.encoded, []);
    f.released();
  }
});

test('public cropScan returns the original without edges or a standalone manual crop and grid', async () => {
  const f = fixture(), a = f.page(0, 'image/webp');
  assert.equal(await f.cropScan(a), a);
  const crop = await f.cropScan(a, region);
  assert.deepEqual([crop.width, crop.height, crop.blob.type], [240, 256, 'image/jpeg']);
  assert.equal(crop.grid.length, 48 * 128);
  assert.ok(crop.grid.some(Boolean));
  assert.ok(!a.grid.some(Boolean));
  assert.deepEqual(f.encoded, [[240, 256, 'image/jpeg', 0.95]]);
  assert.equal(await a.blob.text(), 'raw:0');
  f.released();
});

test('row read and output encode failures release both neighbors and every canvas', async () => {
  for (const failure of ['sample', 'encode']) {
    const f = fixture({ fail: failure });
    await assert.rejects(f.assembleScans([f.page(0), f.page(95)], 'scroll', () => {}, false,
      { region, overlaps: [0] }), failure === 'sample' ? /read failed/ : /Unable to encode image/);
    f.released();
  }
});

test('per-frame crops survive cache eviction and keep page order without recropping a cached page', async () => {
  const f = fixture();
  const one = { ...f.page(1), comic: { region, blob: new Blob(['page1'], { type: 'image/jpeg' }) } };
  const two = { ...f.page(2), comic: { region: { left: 50, top: 150, right: 950, bottom: 850 } } };
  const three = f.page(3);
  const out = await f.assembleScans([two, one, three], 'page', () => {}, false, { individual: true });
  assert.deepEqual(f.decoded, [2]);
  assert.deepEqual(f.draws, [[2, 20, 48, 360, 224, 0, 0, 360, 224]]);
  assert.deepEqual(await Promise.all(out.map(file => file.text())), ['output', 'page1', 'raw:3']);
  f.released();
});
