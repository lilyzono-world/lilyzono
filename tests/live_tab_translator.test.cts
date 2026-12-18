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
  export {
    bindLiveTabKeys,
    createLivePageChangeTracker,
    encodeLiveTabImage,
    findLiveStripOverlap,
    filterLiveTabRegions,
    isClippedLiveDialogue,
    liveTabCacheKey,
    liveTabSettingsSignature,
    readSavedLiveCrop,
    saveLiveCrop,
    shouldShowLivePreview,
    stepLiveTabZoom,
    computeCaptureCropRect,
    computeDHash64FromLumaGrid,
    computeFrameDiffScore,
    computeLumaGridFromRgba,
    createFrameStabilityTracker,
    detectAutoComicCropRect,
    findMatchingCachedFrameIndex,
    hammingDistanceHex64,
    isBlankSampleGrid,
    syncDocumentPipStyles,
  } from './raw/live-tab-helpers.js';
  export { createLiveTabCache, liveTabFrameForStudio } from './raw/live-tab-cache.js';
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

test('computeLumaGridFromRgba & computeFrameDiffScore quantify frame motion accurately', () => {
  const mod = createEnv();
  const dark = new Uint8ClampedArray(4 * 4);
  const bright = new Uint8ClampedArray(4 * 4);
  for (let i = 0; i < dark.length; i += 4) {
    dark[i] = dark[i + 1] = dark[i + 2] = 0;
    dark[i + 3] = 255;
    bright[i] = bright[i + 1] = bright[i + 2] = 255;
    bright[i + 3] = 255;
  }

  const gDark = mod.computeLumaGridFromRgba(dark, 2, 2);
  const gBright = mod.computeLumaGridFromRgba(bright, 2, 2);
  assert.equal(mod.computeFrameDiffScore(gDark, gDark), 0);
  assert.equal(mod.computeFrameDiffScore(gDark, gBright), 1);
  assert.equal(mod.computeFrameDiffScore(gDark, new Uint8Array(2)), 1);
});

test('createFrameStabilityTracker waits for page settle and respects cooldown', () => {
  const mod = createEnv();
  const tracker = mod.createFrameStabilityTracker({
    changeThreshold: 0.05,
    settleThreshold: 0.015,
    settleTicks: 2,
    cooldownMs: 2000,
  });

  const frameA = new Uint8Array(16).fill(20);
  const frameBScroll1 = new Uint8Array(16).fill(110);
  const frameBStable = new Uint8Array(16).fill(180);

  // First frame fires immediately
  assert.equal(tracker.observe(frameA, 1000).shouldTranslate, true);
  tracker.markTranslated(frameA, 1000);

  // Identical frame is ignored even after cooldown
  assert.equal(tracker.observe(frameA, 5000).shouldTranslate, false);

  // Active scroll frame (diffFromPrev = large) resets settle counter
  assert.equal(tracker.observe(frameBScroll1, 5200).shouldTranslate, false);
  const jump = tracker.observe(frameBStable, 5500);
  assert.equal(jump.shouldTranslate, false);
  assert.equal(jump.settledCount, 0);

  // 1st settled tick after scroll stops -> not enough yet
  const settle1 = tracker.observe(frameBStable, 5900);
  assert.equal(settle1.settledCount, 1);
  assert.equal(settle1.shouldTranslate, false);

  // 2nd settled tick triggers translation
  const settle2 = tracker.observe(frameBStable, 6300);
  assert.equal(settle2.settledCount, 2);
  assert.equal(settle2.shouldTranslate, true);
  tracker.markTranslated(frameBStable, 6300);

  // Cooldown blocks rapid re-trigger within 2000ms even on big change
  const frameC = new Uint8Array(16).fill(240);
  assert.equal(tracker.observe(frameC, 6500).shouldTranslate, false);
  assert.equal(tracker.observe(frameC, 6700).shouldTranslate, false);
  assert.equal(tracker.observe(frameC, 7000).shouldTranslate, false);
  assert.equal(tracker.observe(frameC, 8500).shouldTranslate, true);
});

test('computeCaptureCropRect trims wide web chrome and caps output at 1920px', () => {
  const mod = createEnv();

  const cropped = mod.computeCaptureCropRect(3840, 2160, true);
  assert.equal(cropped.sx, Math.round(3840 * 0.11));
  assert.equal(cropped.sw, Math.round(3840 * 0.78));
  assert.ok(Math.max(cropped.outW, cropped.outH) <= 1920);

  const full = mod.computeCaptureCropRect(1200, 1800, true);
  assert.equal(full.sx, 0);
  assert.equal(full.sy, 0);
  assert.equal(full.sw, 1200);
  assert.equal(full.sh, 1800);

  const spread = mod.computeCaptureCropRect(1920, 1080, true, null, { x: 0, y: 0, w: 1, h: 1 });
  assert.equal(spread.sx, 0);
  assert.equal(spread.sw, 1920);
  const untrimmed = mod.computeCaptureCropRect(1920, 1080, false);
  assert.equal(untrimmed.sx, 0);
  assert.equal(untrimmed.sw, 1920);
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

test('isBlankSampleGrid and findMatchingCachedFrameIndex prevent redundant re-translation across tab switches', () => {
  const mod = createEnv();

  assert.equal(mod.isBlankSampleGrid(new Uint8Array(0)), true);
  assert.equal(mod.isBlankSampleGrid(new Uint8Array(16).fill(250)), true);

  const pageA = new Uint8Array(16).map((_, i) => (i % 2 === 0 ? 15 : 220));
  const pageB = new Uint8Array(16).map((_, i) => (i < 8 ? 240 : 12));
  assert.equal(mod.isBlankSampleGrid(pageA), false);

  const cached = [
    { sampleGrid: pageA, settingsSig: 'free|vi|ja' },
    { sampleGrid: pageB, settingsSig: 'free|vi|ja' },
  ];

  // Switching away and returning to pageA matches index 0
  const nearPageA = pageA.map(v => Math.max(0, Math.min(255, v + 2)));
  assert.equal(mod.findMatchingCachedFrameIndex(cached, nearPageA, 'free|vi|ja'), 0);

  // Matching pageB prefers index 1
  assert.equal(mod.findMatchingCachedFrameIndex(cached, pageB, 'free|vi|ja'), 1);

  // Changed settings signature misses cache cleanly
  assert.equal(mod.findMatchingCachedFrameIndex(cached, pageA, 'api|vi|ja'), -1);

  // Unseen page misses cache
  const pageC = new Uint8Array(16).map((_, i) => (i % 3 === 0 ? 250 : 90));
  assert.equal(mod.findMatchingCachedFrameIndex(cached, pageC, 'free|vi|ja'), -1);
});

test('dHash perceptual matcher hits cached frame across slight luminance jitter on tab switch', () => {
  const mod = createEnv();
  const w = 18;
  const h = 16;
  const gridA = new Uint8Array(w * h);
  const gridBright = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const base = Math.round(((x * 13 + y * 5) % 180) + 30);
      gridA[y * w + x] = base;
      // Global +14 brightness shift pushes pixel-MSE slightly past 0.038 while dHash gradient holds!
      gridBright[y * w + x] = Math.min(255, base + 14);
    }
  }
  const hashA = mod.computeDHash64FromLumaGrid(gridA, w, h);
  const hashBright = mod.computeDHash64FromLumaGrid(gridBright, w, h);
  assert.equal(hashA.length, 16);
  assert.equal(mod.hammingDistanceHex64(hashA, hashA), 0);
  assert.ok(mod.hammingDistanceHex64(hashA, hashBright) <= 3);

  const inverted = new Uint8Array(w * h).map((_, i) => 255 - gridA[i]);
  const hashInv = mod.computeDHash64FromLumaGrid(inverted, w, h);
  assert.ok(mod.hammingDistanceHex64(hashA, hashInv) >= 50);

  const frames = [{ sampleGrid: gridA, dHash: hashA, settingsSig: 'sticker|api|vi' }];
  assert.equal(
    mod.findMatchingCachedFrameIndex(frames, gridBright, 'sticker|api|vi', 0.038, hashBright, 6),
    0,
  );
});

test('detectAutoComicCropRect trims uniform sidebars and computeCaptureCropRect honors customRegion', () => {
  const mod = createEnv();
  const w = 48;
  const h = 36;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const inSidebar = x < 10 || x >= 38;
      const inNavbar = y < 3;
      const v = inSidebar ? 245 : inNavbar ? 28 : ((x * 29 + y * 41) % 210) + 20;
      rgba[idx] = v;
      rgba[idx + 1] = v;
      rgba[idx + 2] = v;
      rgba[idx + 3] = 255;
    }
  }
  const autoCrop = mod.detectAutoComicCropRect(rgba, w, h);
  assert.ok(autoCrop.x >= 0.16 && autoCrop.x <= 0.28);
  assert.ok(autoCrop.y >= 0.04 && autoCrop.y <= 0.14);
  assert.ok(autoCrop.w >= 0.44 && autoCrop.w <= 0.65);

  const customRect = mod.computeCaptureCropRect(
    1920,
    1080,
    true,
    { x: 0.25, y: 0.1, w: 0.5, h: 0.8 },
    autoCrop,
  );
  assert.equal(customRect.sx, 480);
  assert.equal(customRect.sy, 108);
  assert.equal(customRect.sw, 960);
  assert.equal(customRect.sh, 864);
  assert.ok(Math.max(customRect.outW, customRect.outH) <= 1600);
});

const frame = phase => Uint8Array.from({ length: 32 * 24 }, (_, i) => (i * 17 + phase) % 256);
const blank = new Uint8Array(32 * 24).fill(255);

test('preemption waits for the latest stable page, then releases it immediately for a new run', () => {
  const { createLivePageChangeTracker } = createEnv();
  const changes = createLivePageChangeTracker();
  const a = frame(0);
  const b = frame(85);
  const c = frame(162);
  assert.equal(changes.observe(b, a, 0), false);
  assert.equal(changes.observe(b, a, 880), false);
  // A second turn restarts the hold. The queued frame must be C, never B.
  assert.equal(changes.observe(c, a, 1100), false);
  assert.equal(changes.observe(c, a, 1980), false);
  assert.equal(changes.observe(c, a, 2200), true);
  changes.reset();
  assert.equal(changes.observe(a, c, 2420), false);
});

test('a blank frame, cursor or return to the page being translated cannot cancel that page', () => {
  const { createLivePageChangeTracker } = createEnv();
  const changes = createLivePageChangeTracker();
  const a = frame(0);
  const b = frame(85);
  const cursor = a.slice();
  cursor.fill(255, 0, 12);
  assert.equal(changes.observe(cursor, a, 0), false);
  assert.equal(changes.observe(cursor, a, 2200), false);
  assert.equal(changes.observe(b, a, 2420), false);
  assert.equal(changes.observe(blank, a, 2640), false);
  assert.equal(changes.observe(b, a, 3740), false);
  assert.equal(changes.observe(a, a, 4840), false);
  assert.equal(changes.observe(b, a, 5060), false);
});

test('live preview keeps the translation through motion and checks perceptual cache before showing raw', () => {
  const { shouldShowLivePreview, findMatchingCachedFrameIndex, computeDHash64FromLumaGrid } = createEnv();
  const a = frame(0);
  const b = frame(85);
  const banner = a.slice();
  banner.fill(230, 0, 60);
  assert.equal(shouldShowLivePreview(banner, a, true, false), false);
  assert.equal(shouldShowLivePreview(b, a, false, false), false);
  const cache = [{ sampleGrid: b, dHash: computeDHash64FromLumaGrid(b, 32, 24), settingsSig: 'vi' }];
  const nearB = b.map(value => Math.min(255, value + 12));
  const hit = findMatchingCachedFrameIndex(
    cache, nearB, 'vi', 0.038, computeDHash64FromLumaGrid(nearB, 32, 24),
  ) === 0;
  assert.equal(hit, true);
  assert.equal(shouldShowLivePreview(nearB, a, true, hit), false);
  assert.equal(shouldShowLivePreview(b, a, true, false), true);
  assert.equal(shouldShowLivePreview(a, undefined, false, false), true);
});

test('edge guard rejects cut text fragments but keeps complete nearby dialogue', () => {
  const { isClippedLiveDialogue } = createEnv();
  const box = (left, top, right, bottom) => ({ left, top, right, bottom });
  assert.equal(isClippedLiveDialogue({ source: box(0.3, 0.001, 0.5, 0.031) }), true);
  assert.equal(isClippedLiveDialogue({ source: box(0.3, 0.99, 0.5, 1) }), true);
  assert.equal(isClippedLiveDialogue({
    source: box(0.3, 0.028, 0.5, 0.15), balloon: box(0.2, 0.005, 0.6, 0.20),
  }), true);
  assert.equal(isClippedLiveDialogue({
    source: box(0.3, 0.05, 0.5, 0.15), balloon: box(0.2, 0.005, 0.6, 0.20),
  }), false);
  assert.equal(isClippedLiveDialogue({ source: box(0.005, 0.2, 0.04, 0.5) }), false);
});

test('strip overlap trims a vertical scroll but preserves unrelated, flat and ambiguous content', () => {
  const { findLiveStripOverlap } = createEnv();
  const width = 24;
  const height = 240;
  const comic = Uint8Array.from({ length: width * 500 }, (_, i) => {
    const x = i % width;
    const y = Math.floor(i / width);
    return ((x + 17) * (y + 31) * 53) % 256;
  });
  const viewport = y => comic.slice(y * width, (y + height) * width);
  const a = viewport(0);
  const b = viewport(143).map(value => Math.min(255, value + 4));
  assert.equal(findLiveStripOverlap(a, b, width), 97);
  assert.equal(findLiveStripOverlap(a, viewport(17), width), 223);
  assert.equal(findLiveStripOverlap(a, viewport(248), width), 0);
  const paper = new Uint8Array(width * height).fill(255);
  assert.equal(findLiveStripOverlap(paper, paper, width), 0);
  const repeat = Uint8Array.from({ length: width * height }, (_, i) => (i % width) * 10);
  assert.equal(findLiveStripOverlap(repeat, repeat, width), 0);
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

test('shortcuts work in both documents, release Space on up and blur, and unbind independently', () => {
  const { bindLiveTabKeys, stepLiveTabZoom } = createEnv();
  const keyDoc = () => Object.assign(new EventTarget(), { defaultView: new EventTarget() });
  const first = keyDoc();
  const pip = keyDoc();
  const events = [];
  const handle = action => { events.push(action); return true; };
  const release = () => events.push('release');
  const offFirst = bindLiveTabKeys(first, handle, release);
  const offPip = bindLiveTabKeys(pip, handle, release);
  const key = (doc, type, value, props) => doc.dispatchEvent(Object.assign(
    new Event(type, { cancelable: true }), { key: value, ...props },
  ));
  assert.equal(key(pip, 'keydown', ' '), false);
  key(pip, 'keyup', ' ');
  for (const value of ['ArrowLeft', 'ArrowRight', 'D', 'Enter', '+', '-', '0', 'Escape']) {
    assert.equal(key(pip, 'keydown', value), false);
  }
  assert.equal(key(first, 'keydown', 'd', { ctrlKey: true }), true);
  pip.defaultView.dispatchEvent(new Event('blur'));
  offPip();
  assert.equal(key(pip, 'keydown', 'd'), true);
  assert.equal(key(first, 'keydown', 'd'), false);
  offFirst();
  assert.deepEqual(events, [
    'peek', 'release', 'prev', 'next', 'translate', 'translate', 'zoomIn', 'zoomOut',
    'zoomReset', 'escape', 'release', 'release', 'translate', 'release',
  ]);
  assert.equal(stepLiveTabZoom('fit', 1), 'width');
  assert.equal(stepLiveTabZoom('100', 1), '130');
  assert.equal(stepLiveTabZoom('130', 1), '160');
  assert.equal(stepLiveTabZoom('160', 1), '160');
  assert.equal(stepLiveTabZoom('160', 1, true), 'fit');
  assert.equal(stepLiveTabZoom('fit', -1), 'fit');
});

test('manual crop survives a fresh reader and cache keys include frame and settings independently', () => {
  const { readSavedLiveCrop, saveLiveCrop, liveTabCacheKey } = createEnv();
  const values = new Map();
  const storage = {
    getItem: key => values.get(key),
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
  const crop = { x: 0.12, y: 0.08, w: 0.72, h: 0.81 };
  saveLiveCrop(storage, crop);
  assert.deepEqual({ ...createEnv().readSavedLiveCrop(storage) }, crop);
  saveLiveCrop(storage, null);
  assert.equal(readSavedLiveCrop(storage), null);
  assert.equal(readSavedLiveCrop({ getItem: () => '{' }), null);
  assert.equal(readSavedLiveCrop({ getItem: () => JSON.stringify({ ...crop, w: 2 }) }), null);
  assert.equal(readSavedLiveCrop({ getItem: () => { throw Error('blocked'); } }), null);
  assert.deepEqual(JSON.parse(liveTabCacheKey('abcdef', 'vi|crop')), ['abcdef', 'vi|crop']);
  assert.notEqual(liveTabCacheKey('abcdef', 'vi|crop'), liveTabCacheKey('abcdef', 'en|crop'));
  assert.notEqual(liveTabCacheKey('abcdef', 'vi|crop'), liveTabCacheKey('123456', 'vi|crop'));
});

test('live tab still works when IndexedDB is unavailable', async () => {
  const cache = createEnv().createLiveTabCache();
  assert.equal(await cache.get('abcdef', 'vi', frame(0)), null);
  await cache.put({});
  assert.equal(await cache.clear(), true);
});

test('Live Tab can send SFX to OCR without losing the dialogue edge guard or reusing the dialogue-only cache entry', () => {
  const { filterLiveTabRegions, liveTabSettingsSignature } = createEnv();
  const dialogue = { kind: 'dialogue', source: { left: 0.2, top: 0.2, right: 0.4, bottom: 0.4 } };
  const clipped = { kind: 'dialogue', source: { left: 0.2, top: 0, right: 0.4, bottom: 0.02 } };
  const sfx = { ...clipped, kind: 'free_text' };
  const regions = [dialogue, clipped, sfx];
  assert.deepEqual([...filterLiveTabRegions(regions, 'keep')], [dialogue]);
  assert.deepEqual([...filterLiveTabRegions(regions, 'remove')], [dialogue, sfx]);
  const settings = [1, 'Series', 'bergamot', 'ja', 'vi', 'rtl', true, '', true, null, 100];
  const dialogueKey = liveTabSettingsSignature(settings, 'keep');
  assert.equal(dialogueKey, JSON.stringify(settings));
  assert.notEqual(liveTabSettingsSignature(settings, 'remove'), dialogueKey);
});

test('Studio opens cached frames with editable layers and leaves the Live Tab snapshot independent', () => {
  const { liveTabFrameForStudio, liveTabSettingsSignature } = createEnv();
  const original = new File(['original'], 'live.webp', { type: 'image/webp' });
  const rendered = new Blob(['flattened'], { type: 'image/png' });
  const editorOutput = new Blob(['unpainted'], { type: 'image/png' });
  const entries = [{ kind: 'dialogue', translation: 'Xin chào', style: { size: 24 } }];
  const before = {
    original, rendered, entries,
    settingsSig: liveTabSettingsSignature([1, '', 'bergamot', 'ja', 'vi', 'rtl', true], 'keep'),
  };
  const legacy = liveTabFrameForStudio(before);
  assert.equal(legacy.output, rendered);
  assert.equal(legacy.clean, null);
  assert.equal(legacy.language, 'vi');
  assert.equal(legacy.sfxMode, 'keep');
  const editorPage = {
    clean: new Blob(['clean']),
    baseClean: new Blob(['manual cleanup']),
    paint: new Blob(['paint']),
    mask: new Blob(['mask']),
    font: 'Arial',
    entries,
    cleanupSkipped: [],
    cleanKey: 'cleanup plan:live',
    sfxMode: 'remove',
  };
  const page = liveTabFrameForStudio({ ...before, editorPage, editorOutput });
  assert.equal(page.image, original);
  assert.equal(page.output, editorOutput);
  assert.equal(page.cleanKey, 'cleanup plan');
  assert.equal(page.sfxMode, 'remove');
  assert.equal(page.baseClean.size, editorPage.baseClean.size);
  assert.equal(page.clean.size, editorPage.clean.size);
  assert.equal(page.paint.size, editorPage.paint.size);
  assert.equal(page.mask.size, editorPage.mask.size);
  page.entries[0].translation = 'Đã sửa';
  page.entries[0].style.size = 32;
  assert.equal(entries[0].translation, 'Xin chào');
  assert.equal(entries[0].style.size, 24);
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

test('old automatic cleanup is refreshed while Studio PNG edits remain in Live Tab cache', async () => {
  const grid = frame(25);
  const candidate = {
    settingsSig: 'settings', dHash: 'abcdef1234567890', sampleGrid: grid,
    rendered: new Blob(['old'], { type: 'image/webp' }),
  };
  const read = async record => {
    const indexedDB = {
      open() {
        const request = { result: {
          transaction: () => ({ objectStore: () => ({
            get() {
              const request = { result: record };
              queueMicrotask(() => request.onsuccess());
              return request;
            },
            put() {},
          }) }),
        } };
        queueMicrotask(() => request.onsuccess());
        return request;
      },
    };
    const { createLiveTabCache } = createEnv({ indexedDB });
    return createLiveTabCache().get(candidate.dHash, candidate.settingsSig, grid);
  };
  assert.equal(await read(candidate), null);
  const current = { ...candidate, cleanupRevision: createEnv().CLEANUP_REVISION };
  assert.equal(await read(current), current);
  const edited = { ...candidate, rendered: new Blob(['hand edited'], { type: 'image/png' }) };
  assert.equal(await read(edited), edited);
});
