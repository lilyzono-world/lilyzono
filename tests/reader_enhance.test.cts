const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const readerModule = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/reader-core.wasm')));
const code = bundleFrontend(`
  export * from './raw/reader-enhance-pixels.js';
  export { setReaderCore } from './raw/reader-wasm.js';
  export { setupReaderEnhance } from './raw/reader-enhance.js';
  export { setUiLanguage } from './i18n.js';
`, ['./analytics.js']);
function offline(name) {
  assert.equal(name, './analytics.js');
  return {};
}
const context = { require: offline };
runInNewContext(code, context);
context.frontend.setReaderCore(new WebAssembly.Instance(readerModule, {}).exports);
const { fitsRecovery, checkRecoverySource, recoverStrip, recoveryStrips, setupReaderEnhance } = context.frontend;
const defaults = { denoise: true, sharpen: true, tones: true, scale: 1 };
const gray = values => Uint8ClampedArray.from(values.flatMap(v => [v, v, v, 255]));

function png(width = 3, height = 3) {
  const header = Buffer.alloc(24);
  header.writeUInt32BE(0x89504e47);
  header.writeUInt32BE(width, 16); header.writeUInt32BE(height, 20);
  return new Blob([header], { type: 'image/png' });
}

test('bounds reject oversized dimensions, files and raster headers before canvas allocation', async () => {
  setupReaderEnhance({}); // No document during module import or setup.
  assert.equal(fitsRecovery(1024, 1024, 4), true);
  for (const args of [[1025, 1024, 4], [100, 8193, 2], [1, 0, 1], [NaN, 1, 1], [4, 4, 3]]) {
    assert.equal(fitsRecovery(...args), false);
  }
  assert.throws(() => recoverStrip(gray([0]), 2, 2, defaults), { name: 'RangeError' });
  await assert.rejects(checkRecoverySource({ size: 33 * 1024 * 1024 }), { name: 'RangeError' });
  await assert.rejects(checkRecoverySource(png(5000, 5000)), { name: 'RangeError' });
  await assert.rejects(checkRecoverySource(new Blob(['<svg>invalid</svg>'])), /Unsupported/);
  const jpeg = Buffer.from('ffd8ffe000040000ffc2001108ffff0010000000', 'hex');
  await assert.rejects(checkRecoverySource(new Blob([jpeg])), { name: 'RangeError' });
  jpeg.writeUInt16BE(640, 13);
  await checkRecoverySource(new Blob([jpeg]));
});

test('model-free cleanup reduces JPEG fluctuations, sharpens lines and preserves screened dots', () => {
  const noisy = gray([127,127,127,127,142,127,127,127,127]);
  const original = noisy.slice();
  const cleaned = recoverStrip(noisy, 3, 3, defaults);
  assert.ok(cleaned[16] < 134 && cleaned[16] >= 127);
  assert.deepEqual(noisy, original);
  const line = gray([220,70,220,220,70,220,220,70,220]);
  assert.ok(recoverStrip(line, 3, 3, defaults)[16] < 70);
  const dots = gray([70,180,70,180,70,180,70,180,70]);
  assert.equal(recoverStrip(dots, 3, 3, defaults)[16], 70);
  assert.ok(recoverStrip(dots, 3, 3, { ...defaults, tones: false })[16] < 70);
  dots[19] = 125;
  assert.deepEqual([...recoverStrip(dots, 3, 3, defaults)], [...dots]);
});

test('2× and cascaded 4× infer subpixel detail, preserve constant colours and do not mutate input', () => {
  const image = gray([230,130,10,230,130,10,230,130,10]);
  const options = { ...defaults, scale: 2, denoise: false, sharpen: false };
  const twice = recoverStrip(image, 3, 3, options);
  assert.equal(twice.length, 6 * 6 * 4);
  const i = 4 * (2 * 6 + 2);
  assert.ok(twice[i] > 130 && twice[i + 4] < 130);
  assert.notDeepEqual([twice[i], twice[i + 4]], [155, 100]); // not bilinear
  const four = recoverStrip(image, 3, 3, { ...options, scale: 4 });
  assert.equal(four.length, 12 * 12 * 4);
  assert.deepEqual(four, recoverStrip(twice, 6, 6, options));
  assert.equal(image[16], 130);
  const pixel = new Uint8ClampedArray([35, 150, 200, 255]);
  assert.deepEqual([...recoverStrip(pixel, 1, 1, { ...defaults, scale: 4 })], Array(16).fill([...pixel]).flat());
});

test('4× strip halos give identical pixels at every join as single-pass recovery', () => {
  const w = 64, h = 269, opts = { ...defaults, scale: 4 };
  const source = gray(Array.from({ length: w * h }, (_, i) => (i * 7 + (i % 23) * 53) % 256));
  const strips = [...recoveryStrips(w, h, 4)];
  assert.ok(strips.length > 1);
  const full = recoverStrip(source, w, h, opts);
  const joined = new Uint8ClampedArray(full.length);
  const pitch = w * 4 * 16;
  for (const { start, height, skip, rows } of strips) {
    const src = source.subarray(start * w * 4, (start + height) * w * 4);
    const out = recoverStrip(src, w, height, opts);
    joined.set(out.subarray(skip * pitch, (skip + rows) * pitch), (start + skip) * pitch);
  }
  assert.equal(Buffer.compare(Buffer.from(joined), Buffer.from(full)), 0);
});

function harness(fallback = false) {
  const nodes = [], urls = new Map(), downloads = [], copies = [];
  const state = { page: { image: png(), filename: 'dir/<test>.jpg' }, busy: false, reads: 0, writes: 0, hold: false };
  let serial = 0;
  function make(tag) {
    const handlers = {};
    const node = {
      tag, attrs: {}, children: [], hidden: false, style: { setProperty(k, v) { this[k] = v; } },
      classList: { add() {}, remove() {}, toggle() {} },
      addEventListener(k, fn) { (handlers[k] ??= []).push(fn); },
      emit(k) { return Promise.all((handlers[k] ?? []).map(fn => fn({ target: this }))); },
      append(...children) { this.children.push(...children); },
      remove() { this.removed = true; }, setAttribute(k, v) { this.attrs[k] = v; },
      removeAttribute(k) { delete this[k]; },
      showModal() { this.open = true; }, close() { this.open = false; return this.emit('close'); },
      click() { if (tag === 'a') downloads.push(this.download); return this.emit('click'); },
      async decode() {
        const bytes = new DataView(await urls.get(this.src).arrayBuffer());
        this.naturalWidth = bytes.getUint32(16); this.naturalHeight = bytes.getUint32(20);
      },
      getContext() {
        return {
          drawImage() {}, getImageData: () => ({ data: gray([80,100,170,80,110,160,90,120,165]) }),
          createImageData: (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
          putImageData() { state.writes++; },
        };
      },
      toBlob(fn, mime) {
        assert.equal(mime, 'image/png');
        const done = () => fn(png(this.width, this.height));
        if (state.hold) { state.finish = done; state.encoding(); } else done();
      },
    };
    nodes.push(node);
    return node;
  }
  const host = make('div');
  host.id = fallback ? 'chapter-reader-controls' : 'chapter-reader-extras';
  const document = {
    body: make('body'), createElement: make,
    getElementById: id => nodes.find(n => n.id === id && !n.removed),
  };
  const ctx = { require: offline, document, Blob, File, setTimeout, URL: {
    createObjectURL(blob) { const key = `blob:${++serial}`; urls.set(key, blob); return key; },
    revokeObjectURL(key) { assert.ok(urls.delete(key)); },
  } };
  runInNewContext(code, ctx);
  ctx.frontend.setReaderCore(new WebAssembly.Instance(readerModule, {}).exports);
  const opts = { current: () => { state.reads++; return state.page; }, busy: () => state.busy, openCopy: async file => copies.push(file) };
  ctx.frontend.setupReaderEnhance(opts);
  ctx.frontend.setupReaderEnhance(opts);
  assert.equal(host.children.length, 1);
  const btn = action => nodes.find(n => n.attrs['data-ga-button'] === `enhance_${action}`);
  return { state, urls, downloads, copies, btn, nodes, en: () => ctx.frontend.setUiLanguage('en', document) };
}

test('dialog requires direct actions, exposes bilingual controls, exports PNG and opens only a new copy', async () => {
  const { state, urls, downloads, copies, btn, nodes, en } = harness(true);
  assert.equal(state.reads, 0);
  assert.equal(btn('open').textContent, 'Phục hồi ảnh');
  en();
  assert.equal(btn('open').textContent, 'Restore image');
  await btn('open').click();
  assert.equal(state.writes, 0);
  assert.equal(btn('png').disabled, true);
  const ids = nodes.filter(n => n.tag === 'button').map(n => n.attrs['data-ga-button']);
  assert.equal(new Set(ids).size, 5);
  ids.forEach(id => assert.match(id, /^[a-z][a-z0-9_]{0,23}$/));
  const mode = nodes.find(n => n.tag === 'select');
  mode.value = '2'; await mode.emit('change');
  assert.equal(state.writes, 0);
  await btn('run').click();
  assert.equal(state.writes, 1);
  assert.equal(urls.size, 2);
  const slider = nodes.find(n => n.type === 'range');
  slider.value = '24'; await slider.emit('input');
  assert.equal(slider.attrs['aria-valuetext'], '24% original');
  assert.equal(btn('png').disabled, false);
  assert.deepEqual(downloads, []);
  await btn('png').click();
  assert.deepEqual(downloads, ['<test>-restored-2x.png']);
  assert.equal(copies.length, 0);
  mode.value = '4'; await mode.emit('change');
  assert.equal(btn('copy').disabled, true);
  assert.equal(urls.size, 1);
  await btn('run').click();
  await btn('copy').click();
  assert.equal(copies.length, 1);
  assert.equal(copies[0].type, 'image/png');
  assert.equal(copies[0].name, '<test>-restored-4x.png');
  assert.notEqual(copies[0], state.page.image);
  assert.equal(urls.size, 0);
});

test('busy, replaced or closed pages cannot publish stale async results', async () => {
  for (const reason of ['busy', 'replace', 'close']) {
    const { state, urls, downloads, copies, btn } = harness();
    await btn('open').click();
    state.hold = true;
    const encoding = new Promise(resolve => { state.encoding = resolve; });
    const job = btn('run').click();
    await encoding;
    if (reason === 'close') await btn('close').click();
    if (reason === 'replace') state.page = { ...state.page, image: png() };
    if (reason === 'busy') state.busy = true;
    state.finish(); await job;
    await btn('copy').click(); await btn('png').click();
    assert.equal(copies.length + downloads.length, 0);
    if (reason !== 'close') await btn('close').click();
    assert.equal(urls.size, 0);
  }
});

test('no oversized preview, and a completed result cannot be used on a different page', async () => {
  const oversized = harness();
  oversized.state.page.image = png(1, 17000);
  await oversized.btn('open').click();
  assert.equal(oversized.urls.size, 0);
  assert.equal(oversized.btn('run').disabled, true);
  const { state, btn, copies, downloads, urls } = harness();
  await btn('open').click();
  await btn('run').click();
  assert.equal(btn('copy').disabled, false);
  state.page = undefined;
  await btn('copy').click();
  await btn('png').click();
  assert.equal(copies.length + downloads.length, 0);
  assert.equal(btn('png').disabled, true);
  await btn('close').click();
  assert.equal(urls.size, 0);
});
