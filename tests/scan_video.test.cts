const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { getEventListeners } = require('node:events');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const readerModule = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/reader-core.wasm')));
const bundle = bundleFrontend(`export { extractScanVideo } from './raw/scan-video.ts';
  export { setReaderCore } from './raw/reader-wasm.ts';`);
const recording = new File(['data'], 'private-title.webm', { type: 'video/webm' });
// One seeded strip of pixels. Each viewport starts at a different source row.
let seed = 17;
const strip = Uint8Array.from({ length: 2048 * 48 }, () => (seed = seed * 16807 % 2147483647) % 256);
const art = row => strip.slice(row * 48, (row + 128) * 48);
const blank = new Uint8Array(48 * 128).fill(240);

function fixture(rows, config = {}) {
  const controller = new AbortController(), urls = new Set(), canvases = [], seeks = [], messages = [];
  const duration = (rows.length - 1) / 5;
  class Video extends EventTarget {
    videoWidth = 480; videoHeight = 1280; readyState = 1; time = 0;
    duration = config.unknown ? Infinity : config.duration ?? duration;
    set src(url) {
      this.url = url;
      queueMicrotask(() => this.dispatchEvent(new Event(config.error ? 'error' : 'loadedmetadata')));
    }
    get currentTime() { return this.time; }
    set currentTime(time) {
      seeks.push(time);
      if (config.abort === 'seek') return controller.abort();
      this.duration = duration;
      this.time = Math.min(duration, time);
      this.index = Math.round(this.time * 5);
      this.readyState = 2;
      queueMicrotask(() => this.dispatchEvent(new Event('seeked')));
    }
    removeAttribute() { this.url = undefined; }
    pause() { this.paused = true; }
    load() { this.reset = true; }
  }
  const video = new Video();
  function canvas() {
    const el = { getContext() {
      return { drawImage(src, ...args) {
        el.index = src.index;
        el.region = args.length === 8 && args[0] === 120;
        el.patch = args.length === 8 && args[2] === 48;
        if (el.width === video.videoWidth) el.full = args.join(',') === '0,0,480,1280';
      }, getImageData() {
        const row = rows[el.index];
        const grid = row === null || (el.patch && config.soft === el.index) ? blank
          : art(row + (config.overlay && !el.region && !el.patch ? 200 * el.index : 0));
        const data = new Uint8ClampedArray(grid.length * 4);
        grid.forEach((n, i) => data.fill(n, 4 * i, 4 * i + 3));
        return { data };
      } };
    }, toBlob(done, type) {
      if (config.abort === 'encode') return controller.abort();
      done(el.full ? new Blob([Uint8Array.of(el.index)], { type }) : null);
    } };
    canvases.push(el);
    return el;
  }
  const api = runInNewContext(bundle + '\nfrontend', {
    DOMException, setTimeout, clearTimeout, window: { location: {}, addEventListener() {} },
    document: { addEventListener() {}, createElement: tag => tag === 'video' ? video : canvas() },
    URL: { createObjectURL(file) { urls.add(file); return file; }, revokeObjectURL(file) { urls.delete(file); } },
  });
  api.setReaderCore(new WebAssembly.Instance(readerModule, {}).exports);
  const run = options => api.extractScanVideo(config.file ?? recording, { mode: 'auto', hd: false, slots: 100, bytes: 200,
    signal: controller.signal, progress: message => messages.push(message), ...options });
  function cleaned() {
    assert.equal(urls.size, 0);
    assert.ok(video.paused && video.reset && video.muted && video.playsInline && !video.url);
    assert.ok(canvases.every(el => !el.width && !el.height));
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    for (const event of ['error', 'loadedmetadata', 'seeked']) assert.equal(getEventListeners(video, event).length, 0);
  }
  return { run, cleaned, seeks, messages };
}
const indices = images => Promise.all(images.map(async image => new Uint8Array(await image.blob.arrayBuffer())[0]));

test('page mode keeps the sharper repaint and last page, not blanks, duplicates or transitions', async () => {
  const f = fixture([null, 0, 0, 0, null, 0, 900, 300, 300, 600], { soft: 1 });
  const { images, warning } = await f.run({ mode: 'page', hd: true });
  assert.deepEqual(await indices(images), [2, 7, 9]);
  assert.ok(images.every(image => image.blob.type === 'image/png'));
  assert.ok(warning && !warning.includes(recording.name));
  assert.match(f.messages.at(-1), /100%/);
  assert.ok(f.seeks[0] > 0 && f.seeks[0] <= .001);
  assert.ok(f.seeks.every((t, i) => !i || t > f.seeks[i - 1]));
  f.cleaned();
});

test('continuous scrolling captures overlapping checkpoints and a short final movement, even with unknown duration', async () => {
  for (const mode of ['auto', 'scroll']) {
    const f = fixture([0, 20, 40, 60, 80, 100, 120, 130], { unknown: true });
    const { images, warning } = await f.run({ mode });
    assert.equal(warning, '');
    assert.deepEqual(await indices(images), [0, 3, 6, 7]);
    assert.ok(f.seeks[0] > 600);
    assert.equal(f.seeks[1], 0);
    f.cleaned();
  }
});

test('a large scroll jump preserves the intermediate frame needed for a seam', async () => {
  const f = fixture([0, 50, 125]);
  const { images } = await f.run();
  assert.deepEqual(await indices(images), [0, 1, 2]);
  f.cleaned();
});

test('region filters changing overlays but review gets original dimensions and full grid', async () => {
  const f = fixture([0, 0, 0, 0], { overlay: true, soft: 0 });
  const { images } = await f.run({ region: { left: 250, right: 750, top: 0, bottom: 1000 } });
  assert.deepEqual(await indices(images), [1]);
  assert.deepEqual(Uint8Array.from(images[0].grid), art(200));
  assert.equal(images[0].blob.type, 'image/jpeg');
  assert.equal(images[0].width, 480);
  assert.equal(images[0].height, 1280);
  f.cleaned();
});

test('M4V is accepted by extension or MIME type independently', async () => {
  for (const file of [new File(['data'], 'clip.M4V'), new File(['data'], 'clip', { type: 'video/x-m4v' })]) {
    const f = fixture([0, 0], { file });
    const { images, warning } = await f.run();
    assert.equal(warning, '');
    assert.deepEqual(await indices(images), [0]);
    f.cleaned();
  }
});

test('output budgets retain only the allowed prefix', async () => {
  for (const options of [{ slots: 1 }, { bytes: 1 }]) {
    const f = fixture([0, 0, 300, 300, 600, 600]);
    const { images, warning } = await f.run(options);
    assert.deepEqual(await indices(images), [0]);
    assert.ok(warning);
    f.cleaned();
  }
});

test('unsupported codec, duration limit and blank recordings are safe, local failures', async () => {
  for (const config of [{ error: true }, { duration: 601 }, {}]) {
    const f = fixture([null, null], config);
    const { images, warning } = await f.run();
    assert.equal(images.length, 0);
    assert.ok(warning && !warning.includes(recording.name));
    if (config.duration || config.error) assert.equal(f.seeks.length, 0);
    f.cleaned();
  }
});

test('aborting a stalled seek or encode releases listeners, pixels and URL', async () => {
  for (const abort of ['seek', 'encode']) {
    const f = fixture([0, 0], { abort });
    await assert.rejects(f.run(), { name: 'AbortError' });
    f.cleaned();
  }
});
