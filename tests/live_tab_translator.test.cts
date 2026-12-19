const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');
const pageWasm = readFileSync(join(__dirname, '../dist/site/assets/koharu-page.wasm'));
const pageModule = new WebAssembly.Module(pageWasm);
const readerModule = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/reader-core.wasm')));

const bundleCode = bundleFrontend(`
  export { setEditorCore } from './local-typeset/wasm.js';
  export { setReaderCore } from './raw/reader-wasm.js';
  export { computeLumaGridFromRgba, encodeLiveTabImage, filterLiveTabRegions, syncDocumentPipStyles } from './raw/live-tab-helpers.js';
  export { flatLiveBalloonColor, whiteDialogueInkMask } from './local-typeset/paper-sample.js';
  export { CLEANUP_REVISION } from './local-typeset/cleanup-version.js';
`);

function createEnv(overrides = {}) {
  const mod = runInNewContext(`${bundleCode}\nfrontend;`, {
    URL,
    TextEncoder,
    TextDecoder,
    Date,
    Math,
    performance,
    Blob,
    structuredClone,
    Uint8Array,
    Uint8ClampedArray,
    window: {
      dataLayer: [],
      location: { href: 'https://lilyzono.pages.dev/', hostname: 'lilyzono.pages.dev' },
      addEventListener() {},
    },
    document: {
      referrer: '',
      head: { append() {}, appendChild() {} },
      createElement: () => ({}),
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      dispatchEvent() {},
    },
    ...overrides,
  });
  mod.setEditorCore(new WebAssembly.Instance(pageModule, { canvas: { measure: () => 0 } }).exports);
  mod.setReaderCore(new WebAssembly.Instance(readerModule, {}).exports);
  return mod;
}

test('luma grids and the capture-edge filter cross the WASM boundary', () => {
  const { computeLumaGridFromRgba, filterLiveTabRegions } = createEnv();
  const dark = computeLumaGridFromRgba(new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255]), 2, 2);
  const bright = computeLumaGridFromRgba(new Uint8ClampedArray(16).fill(255), 2, 2);
  assert.ok(dark.length > 0 && dark.length === bright.length);
  assert.ok(dark.every(v => v === 0) && bright.every(v => v === 255));

  const dialogue = { kind: 'dialogue', source: { left: 0.2, top: 0.2, right: 0.4, bottom: 0.4 } };
  const clipped = { kind: 'dialogue', source: { left: 0.2, top: 0, right: 0.4, bottom: 0.02 } };
  const sfx = { ...clipped, kind: 'free_text' };
  const regions = [dialogue, clipped, sfx];
  assert.deepEqual([...filterLiveTabRegions(regions, 'keep')], [dialogue]);
  assert.deepEqual([...filterLiveTabRegions(regions, 'remove')], [dialogue, sfx]);
});

test('syncDocumentPipStyles copies external stylesheets without creating inline style elements', () => {
  const mod = createEnv();
  const appended = [];
  const bodyClasses = new Set();
  const pipAttrs = {};

  const sourceDoc = {
    documentElement: { getAttribute: name => (name === 'data-theme' ? 'dark' : null) },
    head: {
      querySelectorAll: () => [
        { href: 'https://lilyzono.pages.dev/assets/bundles/app.min.css' },
        { getAttribute: () => '/assets/reader-home.css' },
      ],
    },
  };
  const pipDoc = {
    documentElement: { setAttribute: (k, v) => { pipAttrs[k] = v; } },
    body: { classList: { add: c => bodyClasses.add(c) } },
    head: { append: node => appended.push(node) },
    createElement: tag => ({ tagName: tag.toUpperCase(), rel: '', href: '' }),
  };

  mod.syncDocumentPipStyles(sourceDoc, pipDoc);
  assert.equal(pipAttrs['data-theme'], 'dark');
  assert.equal(bodyClasses.has('live-pip-body'), true);
  assert.equal(appended.length, 2);
  assert.equal(appended.some(el => el.tagName === 'STYLE'), false);
  assert.equal(appended[0].tagName, 'LINK');
  assert.equal(appended[0].rel, 'stylesheet');
  assert.equal(appended[0].href, 'https://lilyzono.pages.dev/assets/bundles/app.min.css');
});

test('flat fill interpolates pale, cream or black paper and rejects outline ink and textured art', () => {
  const { flatLiveBalloonColor } = createEnv();
  const context = (rgb, texture = false) => ({
    canvas: { width: 200, height: 200 },
    getImageData(x, y, w, h) {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < data.length; i += 4) data.set([...rgb, 255], i);
      if (texture) data[4] = Math.abs(rgb[0] - 180);
      return { data };
    },
  });
  const region = { left: 30, right: 65, top: 25, bottom: 80 };
  for (const rgb of [[255, 255, 255], [251, 240, 220], [17, 19, 20]]) {
    assert.equal(flatLiveBalloonColor(context(rgb), region), 'rgb(' + rgb.join(', ') + ')');
  }
  assert.equal(flatLiveBalloonColor(context([245, 245, 245], true), region), null);
  assert.equal(flatLiveBalloonColor(context([160, 160, 160]), region), null);
  assert.equal(flatLiveBalloonColor(context([255, 255, 255]), { ...region, left: 0 }), null);
});

test('WebP encoding retains quality and falls back only to a valid JPEG', async () => {
  const { encodeLiveTabImage } = createEnv();
  const calls = [];
  const canvas = {
    toBlob(done, type, quality) {
      calls.push([type, quality]);
      done(new Blob(['pixels'], { type: type === 'image/webp' ? 'image/png' : type }));
    },
  };
  assert.equal((await encodeLiveTabImage(canvas)).type, 'image/jpeg');
  assert.deepEqual(calls, [['image/webp', 0.92], ['image/jpeg', 0.92]]);
  const webp = (done, type) => done(new Blob(['pixels'], { type }));
  assert.equal((await encodeLiveTabImage({ toBlob: webp })).type, 'image/webp');
  await assert.rejects(encodeLiveTabImage({ toBlob: done => done(null) }), /encode/);
});

test('white dialogue cleanup keeps a curved outline that grazes the detector box', () => {
  const { whiteDialogueInkMask } = createEnv();
  const width = 48, height = 80;
  const pixels = new Uint8ClampedArray(width * height * 4).fill(255);
  const at = (x, y) => (y * width + x) * 4;
  const draw = (x, y, gray) => pixels.fill(gray, at(x, y), at(x, y) + 3);
  const border = [];
  for (let y = 0; y < 38; y++) {
    const x = Math.min(y, 38 - y, 14);
    draw(x, y, 20);
    border.push([x, y]);
  }
  const text = [];
  for (const top of [18, 34, 50]) {
    for (let y = top; y < top + 8; y++) {
      for (const x of [23, 24, 27, 28]) {
        draw(x, y, 60);
        text.push([x, y]);
      }
      draw(22, y, 237);
      text.push([22, y]);
    }
  }
  draw(22, 27, 235); // faint detached edge next to a glyph
  draw(35, 61, 225); // distant texture inside the detection
  draw(42, 45, 0); // outside the detection
  const mask = whiteDialogueInkMask(pixels, width, height, { left: 12, top: 10, right: 36, bottom: 66 });
  assert.ok(mask);
  for (const [x, y] of text) assert.equal(mask[at(x, y) + 3], 255);
  for (const [x, y] of border) assert.equal(mask[at(x, y) + 3], 0);
  assert.equal(mask[at(22, 27) + 3], 255);
  assert.equal(mask[at(35, 61) + 3], 0);
  assert.equal(mask[at(42, 45) + 3], 0);
});

test('white dialogue cleanup defers when a stroke connected to outside artwork crosses the text center', () => {
  const { whiteDialogueInkMask } = createEnv();
  const width = 56, height = 44;
  const pixels = new Uint8ClampedArray(width * height * 4).fill(255);
  const draw = (x, y) => {
    const at = (y * width + x) * 4;
    pixels.fill(0, at, at + 3);
  };
  for (let x = 0; x < width; x++) draw(x, 24);
  for (let y = 10; y <= 17; y++) draw(27, y);
  assert.equal(whiteDialogueInkMask(pixels, width, height, { left: 16, top: 8, right: 39, bottom: 38 }), null);
});
