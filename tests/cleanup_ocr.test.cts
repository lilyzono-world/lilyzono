const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { loadFrontend } = require('./helpers/frontend-harness.cts');

test('native OCR sends only missing regions to MangaOCR and retains unread regions', async () => {
  const forms = [];
  const source = (left, right) => ({ left, top: 0, right, bottom: 1 });
  const regions = [source(.5, 1), source(.25, .5), source(0, .25)].map((bounds, index) => ({
    kind: index === 2 ? 'free_text' : 'dialogue', ja: '', source: bounds, room: bounds,
  }));
  const { app } = loadFrontend({
    TextDetector: class {
      async detect() { return [{ rawValue: 'こんにちは', boundingBox: { x: 16, y: 3, width: 11, height: 12 } }]; }
    },
    Worker: class {
      postMessage({ type, input }) {
        forms.push({ type, input });
        queueMicrotask(() => this.onmessage({ data: { result: type === 'layout' ? regions : ['ありがとう', ''] } }));
      }
    },
  });
  const entries = await app.readJapaneseLayout(new Blob(), () => {}, true, 1234);
  assert.deepEqual(Array.from(entries, entry => entry.ja), ['こんにちは', 'ありがとう', '']);
  assert.equal(entries[2].kind, 'free_text');
  assert.equal(forms[0].type, 'layout');
  assert.equal(forms[0].input.recognize, false);
  assert.equal(forms[0].input.reviewStartedAt, 1234);
  assert.equal(forms[1].type, 'ocr-regions');
  assert.equal(forms[1].input.regions.length, 2);
  assert.deepEqual(forms[1].input.regions[0].source, regions[1].source);
});

test('MangaOCR fallback retains small-effect review when native OCR is unavailable', async () => {
  const calls = [];
  const { app } = loadFrontend({
    Worker: class {
      postMessage(message) {
        calls.push(message);
        queueMicrotask(() => this.onmessage({ data: { result: [] } }));
      }
    },
  });
  await app.readJapaneseLayout(new Blob(), () => {}, true, 5678);
  assert.equal(calls[0].type, 'layout');
  assert.equal(calls[0].input.recognize, true);
  assert.equal(calls[0].input.reviewStartedAt, 5678);
});

test('keep-SFX OCR uses the scoped layout path even without native OCR', async () => {
  const calls = [];
  const { app } = loadFrontend({ Worker: class {
    postMessage(message) { calls.push(message); queueMicrotask(() => this.onmessage({ data: { result: [] } })); }
  } });
  await app.readJapaneseLayout(new Blob(), () => {}, true, undefined, 'keep');
  assert.equal(calls[0].type, 'layout');
  assert.equal(calls[0].input.sfxMode, 'keep');
  assert.equal(calls[0].input.reviewStartedAt, undefined);
});

test('native OCR does not reintroduce outside text when keep-SFX layout is empty', async () => {
  const { app } = loadFrontend({
    TextDetector: class { async detect() { return [{ rawValue: 'こんにちは', boundingBox: { x: 16, y: 3, width: 11, height: 12 } }]; } },
    Worker: class { postMessage() { queueMicrotask(() => this.onmessage({ data: { result: [] } })); } },
  });
  const entries = await app.readJapaneseLayout(new Blob(), () => {}, true, undefined, 'keep');
  assert.equal(entries.length, 0);
});

test('native redraw windows merge nearby regions and keep every wide section in its tile', () => {
  const { app } = loadFrontend();
  const boxes = [
    { left: 20, top: 30, right: 80, bottom: 90 },
    { left: 110, top: 50, right: 160, bottom: 110 },
    { left: 500, top: 700, right: 1340, bottom: 730 },
  ];
  const windows = app.redrawWindows(boxes.map(box => ({ box })), 1400, 900);
  assert.equal(windows.length, 4);
  assert.equal(windows[0].regions.length, 2);
  let span = 0;
  for (const [index, { box, regions }] of windows.entries()) {
    assert.equal(box.right - box.left, 512);
    assert.equal(box.bottom - box.top, 512);
    for (const { box: piece } of regions) {
      assert(piece.left >= box.left && piece.right <= box.right);
      assert(piece.top >= box.top && piece.bottom <= box.bottom);
      if (index) span += piece.right - piece.left;
    }
  }
  assert.equal(span, 840);
  const spaced = [
    { left: 20, top: 30, right: 80, bottom: 110 },
    { left: 260, top: 60, right: 330, bottom: 125 },
    { left: 720, top: 75, right: 790, bottom: 150 },
  ].map(box => ({ box }));
  assert.equal(app.redrawWindows(spaced, 1000, 900).length, 3);
  const packed = app.redrawWindows(spaced, 1000, 900, true);
  assert.equal(packed.length, 2);
  assert.deepEqual(Array.from(packed[0].regions, region => region.box.left), [20, 260]);
  assert.equal(packed[0].box.right - packed[0].box.left, 512);
  const compact = app.compactRedrawWindows(spaced, 1000, 900);
  assert.equal(compact.flatMap(window => window.regions).length, spaced.length);
  for (const { box, regions } of compact) {
    assert.equal((box.right - box.left) % 32, 0);
    assert.equal((box.bottom - box.top) % 32, 0);
    assert(box.bottom - box.top < 512);
    for (const { box: piece } of regions) {
      assert(piece.left >= box.left && piece.right <= box.right);
      assert(piece.top >= box.top && piece.bottom <= box.bottom);
    }
  }
});

test('redraw windows only merge regions owned by the same panel', () => {
  const { app } = loadFrontend();
  const panel = { left: 12, top: 15, right: 196, bottom: 230 };
  const other = { ...panel, left: 210, right: 400 };
  const regions = [
    { panel, box: { left: 156, top: 64, right: 183, bottom: 91 } },
    { panel: { ...panel }, box: { left: 162, top: 104, right: 181, bottom: 138 } },
    { panel: other, box: { left: 215, top: 64, right: 242, bottom: 91 } },
  ];
  for (const plan of [app.redrawWindows, app.compactRedrawWindows]) {
    const windows = plan(regions, 512, 512);
    assert.equal(windows.length, 2);
    assert.equal(windows[0].regions.length, 2);
    assert.equal(windows[1].regions.length, 1);
    assert.equal(windows[1].box.left, other.left);
    assert(windows[0].box.left >= panel.left);
  }
});

test('a larger repair window stays aligned and on the same panel', () => {
  const { app } = loadFrontend();
  const panel = { left: 20, top: 25, right: 480, bottom: 550 };
  const box = { left: 46, top: 70, right: 80, bottom: 109 };
  const [first] = app.compactRedrawWindows([{ panel, box }], 900, 1200);
  const wider = app.widerRedrawWindow(first, 900, 1200);
  assert(wider.box.right > first.box.right);
  assert(wider.box.bottom > first.box.bottom);
  assert(wider.box.left >= panel.left && wider.box.top >= panel.top);
  assert(wider.box.right <= panel.right && wider.box.bottom <= panel.bottom);
  assert.equal((wider.box.right - wider.box.left) % 32, 0);
});

test('full context review keeps the exact authorized masks and panel', () => {
  const { app } = loadFrontend();
  const panel = { left: 10, top: 20, right: 900, bottom: 1100 };
  const region = { box: { left: 400, top: 500, right: 460, bottom: 590 }, drawMask() {}, panel };
  const [compact] = app.compactRedrawWindows([region], 1000, 1200);
  const full = app.fullRedrawWindow(compact, 1000, 1200);
  assert.equal(full.box.right - full.box.left, 512);
  assert.equal(full.box.bottom - full.box.top, 512);
  assert.equal(full.regions, compact.regions);
  assert.equal(full.panel, panel);
  assert.equal(full.regions[0].drawMask, region.drawMask);
  assert.equal(app.fullRedrawWindow(full, 1000, 1200), null);
});

test('automatic cleanup can finish after 30 seconds and retry after a stalled worker', async () => {
  const tasks = new Map();
  let timerId = 0;
  let opened = 0;
  let stopped = 0;
  let active;
  const done = { skipped: [] };
  const { app } = loadFrontend({
    Date: class extends Date { static now() { return 50_000; } },
    setTimeout(callback, ms) { tasks.set(++timerId, { callback, ms }); return timerId; },
    clearTimeout(id) { tasks.delete(id); },
    Worker: class {
      constructor(url) { opened++; active = this; this.url = url; }
      postMessage() {}
      terminate() { stopped++; }
    },
  });
  const image = new Blob(['raw']);
  const progress = [];
  const first = app.cleanJapanesePage(image, [], message => progress.push(message), true, 15_000);
  await Promise.resolve();
  assert.equal(tasks.get(1).ms, 300_000);
  active.onmessage({ data: { progress: 'LaMa' } });
  assert.equal(tasks.has(1), false);
  assert.equal(tasks.get(2).ms, 300_000);
  active.onmessage({ data: { result: done } });
  assert.equal(await first, done);
  assert.deepEqual(progress, ['LaMa']);

  const stalled = app.cleanJapanesePage(image, [], () => {}, true, 50_000);
  await Promise.resolve();
  tasks.get(3).callback();
  for (let i = 0; i < 8; i++) await Promise.resolve();
  assert.equal(opened, 2);
  assert.match(active.url, /cpu=1/);
  tasks.get(4).callback();
  await assert.rejects(stalled, /hết thời gian xóa chữ/);
  assert.equal(stopped, 2);
  assert.equal(tasks.size, 0);

  const retry = app.cleanJapanesePage(image, [], () => {}, true, 50_000);
  await Promise.resolve();
  assert.equal(opened, 3);
  active.onmessage({ data: { result: done } });
  assert.equal(await retry, done);
  assert.equal(tasks.size, 0);
});

test('quality review distinguishes retained high-contrast strokes from cleaned background', () => {
  const { app } = loadFrontend();
  const width = 32, height = 32;
  const raw = new Uint8Array(width * height * 4).fill(255);
  const filled = raw.slice();
  const previous = new Uint8Array(raw.length);
  const index = (x, y) => 4 * (y * width + x);
  for (let y = 7; y <= 24; y++) {
    raw.fill(15, index(13, y), index(13, y) + 3);
    previous[index(12, y) + 3] = 255;
  }
  const first = app.retainedInk(raw, raw, previous, width, height, false);
  assert.equal(first.count, 18);
  assert.equal(app.retainedInk(raw, filled, previous, width, height, false).count, 0);
  assert.equal(app.residualImproved(raw, filled, first.map, first.count), true);
  assert.equal(app.residualImproved(raw, raw, first.map, first.count), false);
  for (let y = 7; y <= 24; y++) previous[index(13, y) + 3] = 255;
  assert(app.seamError(raw, raw, previous, width, height) > app.seamError(raw, filled, previous, width, height));

  const cmW = 16, cmH = 16;
  const { app: maskApp } = loadFrontend({
    OffscreenCanvas: class MockCanvas {
      constructor(w, h) { this.width = w; this.height = h; }
      getContext() { return { putImageData: (v) => { this.data = v.data; } }; }
    },
  });
  const cmEvidence = new Uint8Array(cmW * cmH);
  for (let x = 2; x < 14; x++) cmEvidence[4 * cmW + x] = 1;
  const cmImage = { data: new Uint8ClampedArray(cmW * cmH * 4).fill(255), width: cmW, height: cmH };
  const support = new Uint8ClampedArray(cmW * cmH * 4).fill(255);
  support[(4 * cmW + 13) * 4 + 3] = 0;
  assert.equal(maskApp.confirmedMask(cmImage, cmEvidence, support, { left: 0, top: 0, right: cmW, bottom: cmH }), null);
  const confirmed = maskApp.confirmedMask(cmImage, cmEvidence, undefined, { left: 10, top: 20, right: 26, bottom: 36 });
  assert.equal(confirmed.confirmed, 12);
  assert.equal(cmImage.data[(6 * cmW + 6) * 4 + 3], 255);
  assert.equal(cmImage.data[(14 * cmW + 6) * 4 + 3], 0);
});

test('whiteInkView thresholds light pixels via WASM when initialized', () => {
  const buf = new Uint8ClampedArray([240, 240, 240, 255, 241, 240, 240, 255]);
  const { app } = loadFrontend({
    OffscreenCanvas: class MockCanvas {
      constructor(w, h) { this.width = w; this.height = h; this.data = buf; }
      getContext() {
        return {
          drawImage() {},
          getImageData: () => ({ data: this.data }),
          putImageData: v => { this.data = v.data; },
        };
      }
    },
  });
  const out = app.whiteInkView({ width: 2, height: 1 });
  assert.deepEqual(Array.from(out.data), [255, 255, 255, 255, 0, 0, 0, 255]);
});

test('automatic cleanup requires consistent Japanese readings before authorizing a mask', () => {
  const { app } = loadFrontend();
  const read = (text, confidence = .95) => ({ text, confidence });
  assert.equal(app.confirmedJapanese([read('ドキッ…'), read('どき')], 'free_text'), true);
  assert.equal(app.confirmedJapanese([read('ドキ', .94), read('だぞ', .48)], 'free_text'), true);
  assert.equal(app.confirmedJapanese([read('ドキ', .79), read('だぞ', .48)], 'free_text'), false);
  assert.equal(app.confirmedJapanese([read('ギュ', .84), read('ギュ', .48)], 'free_text'), true);
  assert.equal(app.confirmedJapanese([read('ギュ', .65), read('ギュ', .48)], 'free_text'), false);
  assert.equal(app.confirmedJapanese([read('51'), read('51')], 'free_text'), false);
  assert.equal(app.confirmedJapanese([read('...'), read('...')], 'dialogue'), false);
  assert.equal(app.confirmedJapanese([read('東京'), read('東京')], 'free_text'), false);
  assert.equal(app.confirmedJapanese([read('女子'), read('女子')], 'dialogue', { japanesePage: true }), true);
  assert.equal(app.confirmedJapanese([read('女子', .88), read('女子')], 'dialogue', { japanesePage: true }), false);
  assert.equal(app.confirmedJapanese([read('3人ですね'), read('3人ですね。')], 'dialogue'), true);
  assert.equal(app.confirmedJapanese([read('ばっ', .69), read('ばっ', .84)], 'free_text'), true);
  assert.equal(app.confirmedJapanese([read('ピッ', .83), read('!?')], 'free_text', { japanesePage: true, detected: true }), true);
  const separated = [read('バサー', .27), read('バサバ', .43), read('じゃあ', .56)];
  assert.equal(app.confirmedJapanese(separated, 'free_text'), false);
  assert.equal(app.confirmedJapanese(separated, 'free_text', { separated: true }), true);
  assert.equal(app.confirmedJapanese([read('もしかして', .36), read('......', .78), read('私はすごい', .44)], 'free_text'), false);
  assert.equal(app.corroboratedOutlinedJapanese([read('!!', .72)], read('', 0), read('いや', .60)), false);
  assert.equal(app.corroboratedOutlinedJapanese([read('!!', .72)], read('!!?', .60), read('いや', .60)), true);
  assert.equal(app.corroboratedOutlinedJapanese([read('!!', .72)], read('!!?', .60), read('!!', .89)), false);
});

test('punctuation-only cleanup needs a confirmed Japanese page and speech balloon', () => {
  const { app } = loadFrontend();
  const reads = [{ text: '......!', confidence: .97 }, { text: '⋮！', confidence: .96 }];
  const options = { japanesePage: true, inBalloon: true };
  assert.equal(app.confirmedJapanese(reads, 'dialogue', options), true);
  assert.equal(app.confirmedJapanese(reads, 'dialogue', { ...options, inBalloon: false }), false);
  assert.equal(app.confirmedJapanese(reads, 'dialogue', { ...options, japanesePage: false }), false);
  assert.equal(app.confirmedJapanese(reads, 'free_text', options), false);
  assert.equal(app.confirmedJapanese([reads[0], { ...reads[1], confidence: .45 }], 'dialogue', options), false);
  assert.equal(app.confirmedJapanese([reads[0], { ...reads[1], text: '!?ッ' }], 'dialogue', options), false);
});

test('scene text verification tolerates individual OCR errors in a shared Japanese phrase', () => {
  const { app } = loadFrontend();
  const read = (text, confidence = .87) => ({ text, confidence });
  const a = read('今の私の態度絶対よくなかったよ');
  const b = read('今の私の態度絶対良くなかったよ');
  assert.equal(app.corroboratedJapanesePhrase([a, b]), true);
  assert.equal(app.corroboratedJapanesePhrase([a, { ...b, confidence: .43 }]), false);
  assert.equal(app.corroboratedJapanesePhrase([read('それは、'), read('それは。')]), false);
  assert.equal(app.corroboratedJapanesePhrase([a, read('それは私の番ですから')]), false);
  assert.equal(app.corroboratedJapanesePhrase([read('原創漫畫人物登場'), read('原創漫畫人物登場')]), false);
  const stylized = [read('パチポイ', .38), read('パチャポイ', .30)];
  assert.equal(app.corroboratedJapaneseBlock(stylized, .37), true);
  assert.equal(app.corroboratedJapaneseBlock(stylized, .27), false);
  assert.equal(app.corroboratedJapaneseBlock([read('それは', .4), read('それは', .4)], .77), false);
});

test('scene OCR verifies stylized kana while preserving Latin labels and uncorroborated glyphs', () => {
  const { app } = loadFrontend();
  const read = (text, confidence) => ({ text, confidence });
  const repeated = [read('ぬくぬく…', .63), read('あああ', .49)];
  assert.equal(app.confirmedSceneJapanese(repeated, { japanesePage: true, support: .57, matched: true }), true);
  assert.equal(app.confirmedSceneJapanese(repeated, { japanesePage: true, support: .57 }), false);
  assert.equal(app.confirmedSceneJapanese([read('ガチャ', .97), read('ーガチャッ', .95)]), true);
  assert.equal(app.confirmedSceneJapanese([read('bin', .97), read('bin', .95)], { japanesePage: true, support: .80 }), false);
  assert.equal(app.confirmedSceneJapanese([read('漢字', .97), read('漢字', .96)]), false);
  const isolated = [read('ン', .70), read('ン', .65)];
  const options = { japanesePage: true, support: .30, matched: true };
  assert.equal(app.confirmedSceneJapanese(isolated, options), false);
  assert.equal(app.confirmedSceneJapanese(isolated, { ...options, isolatedEffect: true }), true);
});

test('a loose second box cannot use already confirmed lettering to remove nearby artwork', () => {
  const { app } = loadFrontend();
  const verified = { index: 0, kind: 'free_text', source: { left: 30, top: 15, right: 85, bottom: 84 } };
  const loose = { left: 33, top: 20, right: 142, bottom: 109 };
  assert.equal(app.overlapsExistingText(loose, [verified], new Set()), true);
  assert.equal(app.overlapsExistingText(loose, [verified], new Set([0])), true);
  assert.equal(app.overlapsExistingText(verified.source, [verified], new Set([0])), false);
  assert.equal(app.overlapsExistingText({ left: 101, top: 20, right: 142, bottom: 109 }, [verified], new Set()), false);
});

test('glyph detector proposes only distinct, unclaimed Japanese regions', () => {
  const { app } = loadFrontend();
  const row = (x, y, objectness, english = .03, japanese = .91) => [x, y, 20, 30, objectness, english, japanese];
  const segmentation = { sx: .5, sy: .5, blocks: new Float32Array([
    ...row(35, 45, .95), ...row(36, 45, .81), ...row(5, 10, .83),
    ...row(75, 75, .97, .92, .51), ...row(87, 20, .07),
  ]) };
  const claimed = [{ left: 50, top: 60, right: 91, bottom: 121 }];
  const proposals = app.detectedGlyphBlocks(segmentation, claimed, 200, 200);
  assert.equal(proposals.length, 1);
  assert.deepEqual({ ...proposals[0].source }, { left: 0, top: 0, right: 30, bottom: 50 });
});

test('recovering the start of a caption leaves its missing line ends eligible for review', () => {
  const { app } = loadFrontend();
  const original = { index: 4, source: { left: 40, top: 60, right: 340, bottom: 180 } };
  const fragment = { left: 40, top: 60, right: 220, bottom: 180 };
  assert.equal(app.recoveredEntryIndex(fragment, original), undefined);
  assert.equal(app.recoveredEntryIndex({ ...fragment, right: 320 }, original), undefined);
  assert.equal(app.recoveredEntryIndex(original.source, original), 4);
  assert.equal(app.recoveredEntryIndex({ left: 38, top: 59, right: 345, bottom: 185 }, original), 4);
  assert.equal(app.recoveredEntryIndex(fragment, undefined), undefined);
});

test('small SFX candidates need agreement on location before cleanup OCR', () => {
  const { app } = loadFrontend();
  const page = [70, 40, 101, 80, .057, 2];
  const crop = [71, 41, 100, 80, .109, 2];
  assert.equal(app.supplementalEffects([page], [[crop]]).length, 0);
  assert.equal(app.supplementalEffects([page], [], true).length, 0);
  const found = app.supplementalEffects([page], [[crop]], true);
  assert.equal(found.length, 1);
  assert.equal(found[0][4], app.CORROBORATED_SMALL_SCORE);
  assert.equal(found[0][0], crop[0]);
});

test('completes a selected outlined stroke while preserving nearby unselected art', () => {
  const width = 64, height = 105;
  const region = { left: 0, top: 0, right: width, bottom: height };
  const offset = (x, y) => 4 * (y * width + x);
  const pixels = new Uint8ClampedArray(width * height * 4).fill(240);
  for (let y = 15; y < 90; y++) {
    for (const start of [15, 43]) {
      for (let x = start; x < start + 7; x++) pixels.fill(12, offset(x, y), offset(x, y) + 3);
    }
  }
  const { app } = loadFrontend({
    ImageData: class ImageData { constructor(data) { this.data = data; } },
    OffscreenCanvas: class OffscreenCanvas {
      constructor() { this.data = new Uint8ClampedArray(pixels.length); }
      getContext() {
        const data = this.data;
        return { data, translate() {}, getImageData: () => ({ data }), putImageData() {} };
      }
    },
  });
  const mask = app.completeSceneStrokes({ getImageData: () => ({ data: pixels }) }, region, region, ({ data }) => {
    for (let y = 15; y < 23; y++) for (let x = 15; x < 22; x++) data[offset(x, y) + 3] = 255;
  });
  mask({ drawImage(canvas) {
    const { data } = canvas.getContext();
    assert.equal(data[offset(17, 80) + 3], 255);
    assert.equal(data[offset(44, 80) + 3], 0);
  } });
  // A small accidental overlap with an adjacent art component must not be
  // enough to extend a confirmed SFX mask beyond its detection.
  const incidental = ({ data }) => {
    for (let y = 15; y < 23; y++) for (let x = 15; x < 22; x++) data[offset(x, y) + 3] = 255;
  };
  assert.equal(app.completeSceneStrokes({ getImageData: () => ({ data: pixels }) },
    region, region, incidental, .20), incidental);
});

test('zoom review accepts a corroborated effect with a matching box', () => {
  const { app } = loadFrontend();
  const cue = [40, 30, 80, 86, .17, 2];
  const sharp = [41, 29, 81, 86, .58, 2];
  const other = [115, 30, 150, 84, .70, 2];
  const known = [100, 26, 159, 90, .80, 1];
  assert.deepEqual(Array.from(app.uncertainEffects([[other, cue, cue]], [known]), b => Array.from(b)), [cue]);
  assert.equal(app.confirmedZoomEffect(cue, [other, [41, 29, 81, 86, .3, 2]]), undefined);
  assert.deepEqual(Array.from(app.confirmedZoomEffect(cue, [other, sharp])), [41, 29, 81, 86, .30, 2]);
});

test('small effects need independent agreement, with dialogue and duplicates excluded', () => {
  const { app } = loadFrontend();
  const dialogue = [100, 100, 160, 195, .90, 1];
  const effect = [175, 115, 210, 182, .21, 2];
  const duplicate = [176, 114, 210, 180, .20, 2];
  const insideDialogue = [110, 110, 150, 160, .85, 2];
  assert.equal(app.supplementalEffects([dialogue], [[effect, duplicate, insideDialogue]]).length, 0);
  const combined = app.supplementalEffects([dialogue], [[effect, insideDialogue], [duplicate, insideDialogue]]);
  assert.deepEqual(Array.from(combined[0]), [175, 115, 210, 182, .30, 2]);
  assert.equal(combined.length, 1);
  const faintOnPage = [175, 110, 212, 182, .16, 2];
  const faintInCrop = [176, 112, 210, 180, .08, 2];
  assert.equal(app.supplementalEffects([faintOnPage], []).length, 0);
  assert.equal(app.supplementalEffects([], [[faintInCrop]]).length, 0);
  const confirmed = app.supplementalEffects([faintOnPage], [[faintInCrop]]);
  assert.deepEqual(Array.from(confirmed[0]), [175, 110, 212, 182, .30, 2]);
});

test('LaMa spatial declarations change in place without touching graph weights', () => {
  const { app } = loadFrontend();
  const image = Buffer.from('0a05696d616765121d0a1b080112170a07120562617463680a0208030a030880040a03088004', 'hex');
  const mask = Buffer.from('0a046d61736b121d0a1b080112170a07120562617463680a0208010a030880040a03088004', 'hex');
  const output = Buffer.from('0a066f757470757412330a310801122d0a07120562617463680a0208030a07120562617463680a1512135369676d6f69646f75747075745f64696d5f33', 'hex');
  const tensor = Buffer.from([0x08, 0x80, 0x04, 0x08, 0x80, 0x04]);
  const field = (n, b) => Buffer.concat([Buffer.from(b.length < 128
    ? [n * 8 + 2, b.length] : [n * 8 + 2, (b.length % 128) + 128, Math.floor(b.length / 128)]), b]);
  const bytes = field(7, Buffer.concat([field(5, tensor), field(11, image), field(11, mask), field(12, output)]));
  const model = Uint8Array.from(bytes).buffer;
  assert.equal(app.allowLamaWindows(model), model);
  const result = Buffer.from(model);
  assert(result.includes(tensor));
  assert.equal(result.toString('hex').split('0a031201480a03120157').length - 1, 2);
  assert(result.includes(Buffer.from('img_h')));
  assert.equal(result.length, bytes.length);
  assert.throws(() => app.allowLamaWindows(model), /Unexpected LaMa input dimensions/);
});

test('light ink script evidence needs three substantial kana readings and a shared phrase', () => {
  const {app}=loadFrontend();
  const read=(text,confidence=.55)=>({text,confidence});
  assert.equal(app.confirmedWhiteJapanese([read('やっぱりそれは'),read('ああ、それは'),read('きゃあっ')]),true);
  assert.equal(app.confirmedWhiteJapanese([read('あああ'),read('あああ'),read('あああ')]),false);
  assert.equal(app.confirmedWhiteJapanese([read('...'),read('...'),read('...')]),false);
  assert.equal(app.confirmedWhiteJapanese([read('やっぱりそれは'),read('ああ、それは')]),false);
  assert.equal(app.confirmedWhiteJapanese([read('foo'),read('foo'),read('foobar')]),false);
  assert.equal(app.confirmedWhiteJapanese([read('あいう'),read('かきく'),read('さしす')]),false);
});

test('white glyph mask excludes connected artwork at crop edges', () => {
  const pixels=new Uint8ClampedArray(100*100*4).fill(255);
  for(const [l,t,r,b] of [[15,15,25,30],[40,35,50,50],[60,65,70,80],[88,0,95,100]])
    for(let y=t;y<b;y++)for(let x=l;x<r;x++)pixels.fill(0,(y*100+x)*4,(y*100+x)*4+3);
  const {app}=loadFrontend({OffscreenCanvas:class {
    getContext(){return {createImageData:()=>({data:new Uint8ClampedArray(40000)}),putImageData:(value)=>this.data=value.data};}
  }});
  const draw=app.whiteLetterMask({getContext:()=>({getImageData:()=>({data:pixels})})},
    {left:0,top:0,right:100,bottom:100});
  assert.equal(typeof draw,'function');
  draw({drawImage(canvas){assert.equal(canvas.data[(20*100+20)*4+3],255);
    assert.equal(canvas.data[(50*100+90)*4+3],0);}});
});

test('keyline completion follows seeded white ink but leaves paper and unseeded art intact', () => {
  const w=100,h=100,pixels=new Uint8ClampedArray(w*h*4).fill(130);
  const alpha=new Uint8ClampedArray(w*h*4);
  const fill=(data,l,t,r,b,value,channel)=>{for(let y=t;y<b;y++)for(let x=l;x<r;x++){
    if(channel===3)data[(y*w+x)*4+3]=value;
    else data.fill(value,(y*w+x)*4,(y*w+x)*4+3);
  }};
  fill(pixels,20,20,35,45,255); // isolated keyline
  fill(alpha,24,23,32,42,255,3);
  fill(pixels,0,70,100,95,255); // paper connected to the crop edge
  fill(alpha,25,75,35,90,255,3);
  fill(pixels,55,25,70,45,255); // nearby art without a text seed
  let output;
  const {app}=loadFrontend({OffscreenCanvas:class {
    getContext(){return {translate(){},getImageData:()=>({data:alpha.slice()}),putImageData:value=>{this.data=value.data}};}
  }});
  const source={left:15,top:15,right:75,bottom:95};
  const result=app.completeLetterKeylines({canvas:{width:w,height:h},getImageData:()=>({data:pixels})},
    source,{left:0,top:0,right:w,bottom:h},()=>{});
  result.drawMask({drawImage:canvas=>{output=canvas.data}});
  assert.equal(output[(21*w+21)*4+3],255);
  assert.equal(output[(80*w+15)*4+3],0);
  assert.equal(output[(80*w+21)*4+3],255); // bounded light fringe
  assert.equal(output[(50*w+40)*4+3],0); // darker unselected background
  assert.equal(output[(30*w+60)*4+3],0);
});

test('unverified captions stay intact instead of losing just a recognized word', () => {
  const {app}=loadFrontend();
  const caption={left:10,top:10,right:210,bottom:150};
  const word={left:30,top:40,right:80,bottom:60};
  const existing=[{index:0,kind:'free_text',source:caption}];
  assert.equal(app.fragmentOfUnverifiedCaption({source:word,sfx:false},existing,new Set([0])),true);
  assert.equal(app.fragmentOfUnverifiedCaption({source:word,sfx:true},existing,new Set([0])),false);
  assert.equal(app.fragmentOfUnverifiedCaption({source:caption,sfx:false},existing,new Set([0])),false);
  assert.equal(app.fragmentOfUnverifiedCaption({source:word,sfx:false},existing,new Set()),false);
});

test('background band repair requires matching sides and never changes unmasked pixels', () => {
  const {app}=loadFrontend(),w=60,h=50;
  const original=new Uint8ClampedArray(w*h*4),painted=new Uint8ClampedArray(w*h*4),mask=new Uint8ClampedArray(w*h*4);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const i=(y*w+x)*4,value=y>=18&&y<=21?30:180;
    original.fill(value,i,i+3);original[i+3]=255;
    painted.set(original.subarray(i,i+4),i);
    if(y>=10&&y<=40&&x>=20&&x<=30){mask[i+3]=255;painted.fill(230,i,i+3);}
  }
  const repaired=app.continueBackgroundBands(original,painted,mask,w,h);
  assert.equal(repaired[(19*w+25)*4],30);
  assert.equal(repaired[(15*w+25)*4],180);
  for(let i=0;i<w*h;i++)if(!mask[i*4+3])assert.deepEqual(Array.from(repaired.subarray(i*4,i*4+4)),Array.from(painted.subarray(i*4,i*4+4)));
  for(let y=0;y<h;y++)original.fill(10,(y*w+32)*4,(y*w+32)*4+3);
  const ambiguous=app.continueBackgroundBands(original,painted,mask,w,h);
  assert.equal(ambiguous[(19*w+25)*4],230);
  assert.equal(ambiguous[(15*w+25)*4],230);
});

test('large captions complete bounded white backing without swallowing connected paper', () => {
  const w=100,h=300,pixels=new Uint8ClampedArray(w*h*4).fill(130);
  const alpha=new Uint8ClampedArray(w*h*4);
  for(let y=20;y<280;y++)for(let x=20;x<60;x++) {
    pixels.fill(255,(y*w+x)*4,(y*w+x)*4+3);
    if(x>=25&&x<55)alpha[(y*w+x)*4+3]=255;
  }
  // Separate, edge-connected white artwork must remain unselected.
  for(let y=0;y<h;y++)for(let x=80;x<w;x++)pixels.fill(255,(y*w+x)*4,(y*w+x)*4+3);
  let output;
  const {app}=loadFrontend({OffscreenCanvas:class {
    getContext(){return {translate(){},getImageData:()=>({data:alpha.slice()}),putImageData:value=>{this.data=value.data}};}
  }});
  const result=app.completeLetterKeylines({canvas:{width:w,height:h},getImageData:()=>({data:pixels})},
    {left:15,top:15,right:65,bottom:285},{left:0,top:0,right:w,bottom:h},()=>{});
  result.drawMask({drawImage:canvas=>{output=canvas.data}});
  assert.equal(output[(150*w+21)*4+3],255);
  assert.equal(output[(150*w+58)*4+3],255);
  assert.equal(output[(150*w+85)*4+3],0);
  assert.equal(output[(150*w+10)*4+3],0);
});

test('large redraw context contains selected pieces and stays within its panel', () => {
  const {app}=loadFrontend();
  const panel={left:100,top:600,right:1100,bottom:1500};
  const regions=[{index:0,box:{left:850,top:650,right:950,bottom:1030},drawMask(){}}];
  const window=app.contextualRedrawWindow({box:{left:600,top:600,right:1112,bottom:1112},panel,regions},1411,2000);
  assert.equal(window.regions,regions);
  assert.ok(window.box.right-window.box.left>=768);
  assert.ok(window.box.left>=panel.left&&window.box.right<=panel.right);
  assert.ok(window.box.top>=panel.top&&window.box.bottom<=panel.bottom);
  for(const {box} of regions)assert.ok(window.box.left<=box.left&&window.box.top<=box.top&&window.box.right>=box.right&&window.box.bottom>=box.bottom);
  const narrow={left:1100,top:0,right:1411,bottom:580};
  const edge=app.contextualRedrawWindow({box:narrow,panel:narrow,regions:[{index:0,box:{left:1300,top:0,right:1411,bottom:300},drawMask(){}}]},1411,2000);
  assert.deepEqual(JSON.parse(JSON.stringify(edge.box)),narrow);
});

test('wide context uses aligned model dimensions including fixed-shape fallback', () => {
  const {app}=loadFrontend();
  const box={left:10,top:20,right:321,bottom:788};
  assert.deepEqual({...app.redrawInputSize(box,false)},{width:224,height:512});
  assert.deepEqual({...app.redrawInputSize(box,true)},{width:512,height:512});
  assert.deepEqual({...app.redrawInputSize({left:0,top:0,right:320,bottom:288},false)},{width:320,height:288});
  assert.deepEqual({...app.redrawInputSize({left:0,top:0,right:400,bottom:444},false)},{width:416,height:448});
});

test('mixed numeric captions require repeated OCR evidence before preserving their fragments',()=>{
 const {app}=loadFrontend();const read=(text,confidence=.6)=>({text,confidence});
 assert.equal(app.numericCaptionEvidence([read('３周年イベントまであと７日'),read('3周年イベントまであと7日')]),true);
 assert.equal(app.numericCaptionEvidence([read('3周年イベントまであと7日')]),false);
 assert.equal(app.numericCaptionEvidence([read('3周年イベントあと2日(', .73),read('3間年代にあと二日(', .46)]),true);
 assert.equal(app.numericCaptionEvidence([read('3周年イベント', .4),read('3周年イベント', .4)]),false);
 assert.equal(app.numericCaptionEvidence([read('3周年イベント'),read('4周年イベント')]),false);
 assert.equal(app.numericCaptionEvidence([read('1234'),read('1234')]),false);
 const source={left:10,top:10,right:210,bottom:150},word={left:30,top:40,right:80,bottom:60};
 assert.equal(app.fragmentOfUnverifiedCaption({source:word,sfx:true},[{source,kind:'free_text',index:0,preserveCaption:true}],new Set([0])),true);
});

test('wideContextRedrawWindows preserves panel isolation and expands context to >= 288px', () => {
  const { app } = loadFrontend();
  const panelA = { left: 0, top: 0, right: 500, bottom: 900 };
  const panelB = { left: 510, top: 0, right: 1000, bottom: 900 };
  const regions = [
    { index: 0, panel: panelA, box: { left: 60, top: 100, right: 100, bottom: 140 }, drawMask() {} },
    { index: 1, panel: panelA, box: { left: 140, top: 110, right: 180, bottom: 150 }, drawMask() {} },
    { index: 2, panel: panelB, box: { left: 520, top: 100, right: 560, bottom: 140 }, drawMask() {} },
  ];
  const windows = app.wideContextRedrawWindows(regions, 1000, 900);
  assert.equal(windows.length, 2);
  assert.equal(windows[0].regions.length, 2);
  assert.equal(windows[1].regions.length, 1);
  assert(windows[0].box.right - windows[0].box.left >= 288);
  assert(windows[0].box.bottom - windows[0].box.top >= 288);
  assert(windows[0].box.right <= panelA.right);
  assert(windows[1].box.left >= panelB.left);
});

test('continueBackgroundBands repairs vertical speedlines without touching unmasked pixels', () => {
  const { app } = loadFrontend();
  const w = 50, h = 60;
  const original = new Uint8ClampedArray(w * h * 4);
  const painted = new Uint8ClampedArray(w * h * 4);
  const mask = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const value = x >= 18 && x <= 21 ? 30 : 180;
      original.fill(value, i, i + 3);
      original[i + 3] = 255;
      painted.set(original.subarray(i, i + 4), i);
      if (x >= 10 && x <= 40 && y >= 20 && y <= 30) {
        mask[i + 3] = 255;
        painted.fill(230, i, i + 3);
      }
    }
  }
  const repaired = app.continueBackgroundBands(original, painted, mask, w, h);
  assert.equal(repaired[(25 * w + 19) * 4], 30);
  assert.equal(repaired[(25 * w + 15) * 4], 180);
  for (let i = 0; i < w * h; i++) {
    if (!mask[i * 4 + 3]) {
      assert.deepEqual(Array.from(repaired.subarray(i * 4, i * 4 + 4)), Array.from(painted.subarray(i * 4, i * 4 + 4)));
    }
  }
});

test('directionalMaskBounds prevents lateral spill outside text direction', () => {
  const { app } = loadFrontend();
  const vertical = { left: 100, top: 200, right: 140, bottom: 400 };
  const vBounds = app.directionalMaskBounds(vertical, 800, 900, 3);
  assert.equal(vBounds.seedBounds.left, 100);
  assert.equal(vBounds.seedBounds.right, 140);
  assert(vBounds.seedBounds.top < 200);
  assert(vBounds.seedBounds.bottom > 400);
  assert.equal(vBounds.finalBounds.left, 97);
  assert.equal(vBounds.finalBounds.right, 143);

  const horizontal = { left: 100, top: 200, right: 320, bottom: 240 };
  const hBounds = app.directionalMaskBounds(horizontal, 800, 900, 3);
  assert.equal(hBounds.seedBounds.top, 200);
  assert.equal(hBounds.seedBounds.bottom, 240);
  assert(hBounds.seedBounds.left < 100);
  assert(hBounds.seedBounds.right > 320);
  assert.equal(hBounds.finalBounds.top, 197);
  assert.equal(hBounds.finalBounds.bottom, 243);
});

test('spreadSlices splits wide double-page spreads with seam overlap and keeps single pages intact', () => {
  const { app } = loadFrontend();
  assert.deepEqual(
    Array.from(app.spreadSlices(700, 1000), s => ({ ...s })),
    [{ left: 0, top: 0, width: 700, height: 1000 }],
  );
  const halves = app.spreadSlices(966, 692);
  assert.equal(halves.length, 2);
  assert.equal(halves[0].left, 0);
  assert(halves[0].width > 483);
  assert(halves[1].left < 483);
  assert.equal(halves[1].left + halves[1].width, 966);
});

test('includeIsolatedTextMarks catches isolated underline and punctuation while ignoring border lines', () => {
  const width = 90, height = 70;
  const page = new Uint8ClampedArray(width * height * 4).fill(245);
  for (let i = 3; i < page.length; i += 4) page[i] = 255;
  const put = (x, y, v) => page.fill(v, (y * width + x) * 4, (y * width + x) * 4 + 3);
  // Existing text mask stroke inside source (20..65, 15..55).
  for (let y = 20; y < 38; y++) for (let x = 28; x < 54; x++) put(x, y, 25);
  // Light underline mark below text (~90 gray), inside source.
  for (let y = 44; y <= 46; y++) for (let x = 32; x <= 50; x++) put(x, y, 90);
  // Dark border stroke touching top edge (should be excluded).
  for (let y = 0; y <= 14; y++) for (let x = 6; x <= 9; x++) put(x, y, 15);

  class FakeImageData {
    constructor(data, w, h) { this.data = data; this.width = w; this.height = h; }
  }
  class FakeCanvas {
    constructor(w, h) {
      this.width = w;
      this.height = h;
      this.data = new Uint8ClampedArray(w * h * 4);
      this.tx = 0;
      this.ty = 0;
    }
    getContext() {
      const self = this;
      return {
        canvas: self,
        translate(x, y) { self.tx += x; self.ty += y; },
        getImageData() { return { data: self.data, width: self.width, height: self.height }; },
        putImageData(img) { self.data.set(img.data); },
        fillRect(rx, ry, rw, rh) {
          for (let y = Math.max(0, ry + self.ty); y < Math.min(self.height, ry + rh + self.ty); y++) {
            for (let x = Math.max(0, rx + self.tx); x < Math.min(self.width, rx + rw + self.tx); x++) {
              self.data[(y * self.width + x) * 4 + 3] = 255;
            }
          }
        },
        drawImage(src, dx, dy) {
          for (let y = 0; y < src.height; y++) {
            for (let x = 0; x < src.width; x++) {
              const tx = dx + self.tx + x, ty = dy + self.ty + y;
              if (tx >= 0 && tx < self.width && ty >= 0 && ty < self.height && src.data[(y * src.width + x) * 4 + 3]) {
                self.data[(ty * self.width + tx) * 4 + 3] = 255;
              }
            }
          }
        },
      };
    }
  }
  const { app } = loadFrontend({ ImageData: FakeImageData, OffscreenCanvas: FakeCanvas });
  const pageCtx = {
    canvas: { width, height },
    getImageData(sx, sy, sw, sh) {
      const out = new Uint8ClampedArray(sw * sh * 4);
      for (let row = 0; row < sh; row++) {
        out.set(page.subarray(((sy + row) * width + sx) * 4, ((sy + row) * width + sx + sw) * 4), row * sw * 4);
      }
      return { data: out, width: sw, height: sh };
    },
  };
  const source = { left: 20, top: 15, right: 65, bottom: 55 };
  const box = { left: 26, top: 18, right: 56, bottom: 40 };
  const initialMask = ctx => ctx.fillRect(28, 20, 26, 18);
  const res = app.includeIsolatedTextMarks(pageCtx, source, box, initialMask);
  const probe = new FakeCanvas(width, height);
  res.drawMask(probe.getContext());
  assert.equal(probe.data[(45 * width + 40) * 4 + 3], 255);
  assert.equal(probe.data[(5 * width + 7) * 4 + 3], 0);
});

test('pruneWeakPrototypeComponents retains strong SFX components and drops weak ghost blobs', () => {
  const { app } = loadFrontend();
  const w = 12, h = 12;
  const samples = new Float32Array(w * h).fill(-2);
  // Strong primary SFX glyphs (logits 4.8..7.1)
  for (let y = 1; y <= 3; y++) for (let x = 1; x <= 3; x++) samples[y * w + x] = 6.8;
  for (let y = 1; y <= 3; y++) for (let x = 7; x <= 9; x++) samples[y * w + x] = 4.9;
  // Weak ghost limb blob far below peak (maxLogit 1.55, mean 0.66)
  for (let y = 8; y <= 10; y++) {
    for (let x = 8; x <= 9; x++) {
      samples[y * w + x] = (x === 8 && y === 8) ? 1.55 : 0.4;
    }
  }
  const active = app.pruneWeakPrototypeComponents(samples, w, h);
  assert.equal(active[2 * w + 2], 1);
  assert.equal(active[2 * w + 8], 1);
  assert.equal(active[8 * w + 8], 0);
  assert.equal(active[10 * w + 9], 0);
});

test('includeIsolatedTextMarks skips debris fields and does not chain dot-to-dot', () => {
  const width = 100, height = 80;
  const makePage = dots => {
    const page = new Uint8ClampedArray(width * height * 4).fill(245);
    for (let i = 3; i < page.length; i += 4) page[i] = 255;
    const put = (x, y, v) => page.fill(v, (y * width + x) * 4, (y * width + x) * 4 + 3);
    for (let y = 18; y < 30; y++) for (let x = 14; x < 24; x++) put(x, y, 20);
    for (const [dx, dy] of dots) {
      for (let y = dy; y <= dy + 2; y++) for (let x = dx; x <= dx + 2; x++) put(x, y, 25);
    }
    return page;
  };
  class FakeImageData { constructor(data, w, h) { this.data = data; this.width = w; this.height = h; } }
  class FakeCanvas {
    constructor(w, h) { this.width = w; this.height = h; this.data = new Uint8ClampedArray(w * h * 4); this.tx = 0; this.ty = 0; }
    getContext() {
      const self = this;
      return {
        canvas: self,
        translate(x, y) { self.tx += x; self.ty += y; },
        getImageData() { return { data: self.data, width: self.width, height: self.height }; },
        putImageData(img) { self.data.set(img.data); },
        fillRect(rx, ry, rw, rh) {
          for (let y = Math.max(0, ry + self.ty); y < Math.min(self.height, ry + rh + self.ty); y++)
            for (let x = Math.max(0, rx + self.tx); x < Math.min(self.width, rx + rw + self.tx); x++)
              self.data[(y * self.width + x) * 4 + 3] = 255;
        },
        drawImage(src, dx, dy) {
          for (let y = 0; y < src.height; y++) {
            for (let x = 0; x < src.width; x++) {
              const tx = dx + self.tx + x, ty = dy + self.ty + y;
              if (tx >= 0 && tx < self.width && ty >= 0 && ty < self.height && src.data[(y * src.width + x) * 4 + 3]) {
                self.data[(ty * self.width + tx) * 4 + 3] = 255;
              }
            }
          }
        },
      };
    }
  }
  const { app } = loadFrontend({ ImageData: FakeImageData, OffscreenCanvas: FakeCanvas });
  const ctxFor = page => ({
    canvas: { width, height },
    getImageData(sx, sy, sw, sh) {
      const out = new Uint8ClampedArray(sw * sh * 4);
      for (let row = 0; row < sh; row++) {
        out.set(page.subarray(((sy + row) * width + sx) * 4, ((sy + row) * width + sx + sw) * 4), row * sw * 4);
      }
      return { data: out, width: sw, height: sh };
    },
  });
  const source = { left: 10, top: 10, right: 90, bottom: 70 };
  const initialMask = ctx => ctx.fillRect(14, 18, 10, 12);

  // Too many debris dots (> 16) -> skipped cleanly
  const manyDots = Array.from({ length: 18 }, (_, i) => [30 + (i % 6) * 8, 20 + Math.floor(i / 6) * 8]);
  const resDebris = app.includeIsolatedTextMarks(ctxFor(makePage(manyDots)), source, source, initialMask);
  assert.equal(resDebris.drawMask, initialMask);

  // Two isolated dots at x=34 (10px away from mask) and x=54 (20px away from first dot, 30px from mask)
  const resChain = app.includeIsolatedTextMarks(ctxFor(makePage([[34, 20], [54, 20]])), source, source, initialMask);
  const probe = new FakeCanvas(width, height);
  resChain.drawMask(probe.getContext());
  assert.equal(probe.data[(21 * width + 35) * 4 + 3], 255);
  assert.equal(probe.data[(21 * width + 55) * 4 + 3], 0);
});

test('confirmedSceneJapanese accepts dual-detector high-support brush SFX and rejects low-support noise', () => {
  const { app } = loadFrontend();
  const reads = [{ text: 'ザッ', confidence: 0.365 }, { text: 'ザッ', confidence: 0.463 }];
  assert.equal(
    app.confirmedSceneJapanese(reads, { japanesePage: true, matched: true, sfx: true, support: 0.895 }),
    true,
  );
  assert.equal(
    app.confirmedSceneJapanese(reads, { japanesePage: true, matched: false, sfx: true, support: 0.3 }),
    false,
  );
});

test('elongatedStripChunks returns readable sub-windows for tall margin strips and skips normal boxes', () => {
  const { app } = loadFrontend();
  assert.deepEqual(Array.from(app.elongatedStripChunks({ left: 100, top: 100, right: 200, bottom: 260 })), []);
  const chunks = Array.from(app.elongatedStripChunks({ left: 47, top: 131, right: 107, bottom: 1142 }));
  assert.equal(chunks.length, 3);
  assert(chunks[0].top > 240, 'First chunk skips top 12% header overlap');
  for (const chunk of chunks) {
    assert.equal(chunk.left, 47);
    assert.equal(chunk.right, 107);
    assert(chunk.bottom <= 1142 && chunk.bottom > chunk.top);
    assert.equal(chunk.bottom - chunk.top, 240);
  }
});

test('cancelJapaneseWorker terminates stalled worker with WorkerCancelledError without CPU retry and unblocks queue', async () => {
  let terminated = 0;
  let opened = 0;
  const activeWorkers = [];
  const { app } = loadFrontend({
    Worker: class {
      constructor(url) {
        opened++;
        this.url = url;
        activeWorkers.push(this);
      }
      postMessage({ input }) {
        if (opened === 2) {
          queueMicrotask(() => this.onmessage({ data: { result: [] } }));
        }
        this.lastInput = input;
      }
      terminate() {
        terminated++;
      }
    },
  });

  const first = app.readJapaneseLayout(new Blob(['p1']), () => {}, true, undefined, 'keep');
  for (let i = 0; i < 10 && !opened; i++) await Promise.resolve();
  assert.equal(opened, 1);

  app.cancelJapaneseWorker();
  await assert.rejects(first, error => error instanceof app.WorkerCancelledError);
  assert.equal(terminated, 1);
  assert.equal(opened, 1, 'cancellation must not trigger a CPU retry worker');

  const second = await app.readJapaneseLayout(new Blob(['p2']), () => {}, true, undefined, 'keep');
  assert.deepEqual(second, []);
  assert.equal(opened, 2);
});

test('keep-SFX worker runs enforce 90s idle timeout, reset on progress, and fallback to CPU when stalled', async () => {
  const timers = new Map();
  let nextTimerId = 0;
  const urls = [];
  const instances = [];
  const { app } = loadFrontend({
    setTimeout(callback, ms) {
      timers.set(++nextTimerId, { callback, ms });
      return nextTimerId;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    Worker: class {
      constructor(url) {
        this.url = url;
        urls.push(url);
        instances.push(this);
      }
      postMessage() {}
      terminate() {}
    },
  });

  const progress = [];
  const job = app.readJapaneseLayout(new Blob(['raw']), msg => progress.push(msg), true, undefined, 'keep');
  for (let i = 0; i < 10 && !timers.has(1); i++) await Promise.resolve();
  assert.equal(timers.get(1).ms, app.WORKER_DEFAULT_IDLE_LIMIT);

  instances[0].onmessage({ data: { progress: 'OCR' } });
  assert.equal(timers.has(1), false);
  assert.equal(timers.get(2).ms, app.WORKER_DEFAULT_IDLE_LIMIT);

  timers.get(2).callback();
  for (let i = 0; i < 8; i++) await Promise.resolve();
  assert.equal(urls.length, 2);
  assert.match(urls[1], /cpu=1/);

  instances[1].onmessage({ data: { result: [] } });
  assert.deepEqual(await job, []);
  assert.deepEqual(progress, ['OCR', 'Bộ xử lý bị treo; đang thử lại trang trên CPU…']);
});

test('cjk-ocr decodes CTC tokens, splits Korean multi-line without breaking syllables, segments vertical Chinese Right->Left, and assigns native OCR', () => {
  const { app } = loadFrontend();
  const dict = app.parsePpOcrDict('안\n녕\n하\n세\n요\r\n니\r\n');
  assert.deepEqual(Array.from(dict), ['안', '녕', '하', '세', '요', '니']);

  // numClasses = dict.length + 2 = 8 (0=blank, 1..6=dict, 7=' ')
  // Emit blank, 1, 1, 0, 2, 7 (space), 3, 4, 5
  const T = 9, C = 8;
  const probs = new Float32Array(T * C);
  const picks = [0, 1, 1, 0, 2, 7, 3, 4, 5];
  picks.forEach((cls, t) => { probs[t * C + cls] = 0.95; });
  const decoded = app.decodePpOcrCtc(probs, T, C, dict);
  assert.equal(decoded.text, '안녕 하세요');
  assert.ok(decoded.confidence > 0.9);

  // Dark bubble with white multi-line Korean text (including thin split syllable band) -> invertToDarkOnWhite=true & 2 lines
  const w = 120, h = 90;
  const darkBuf = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    darkBuf[i * 4] = 20; darkBuf[i * 4 + 1] = 20; darkBuf[i * 4 + 2] = 20; darkBuf[i * 4 + 3] = 255;
  }
  const paintRect = (x0, y0, x1, y1) => {
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const idx = (y * w + x) * 4;
        darkBuf[idx] = 245; darkBuf[idx + 1] = 245; darkBuf[idx + 2] = 245;
      }
    }
  };
  paintRect(20, 14, 100, 32); // line 1
  paintRect(24, 54, 96, 72);  // line 2
  const koSplit = app.splitBubbleTextLines(darkBuf, w, h, 'ko');
  assert.equal(koSplit.invertToDarkOnWhite, true);
  assert.equal(koSplit.lines.length, 2);

  // Tensor packing normalizes dark inverted background (255 - 20 = 235 -> ~0.843) and white padding (+1.0)
  const { data, tensorWidth } = app.buildPpOcrLineTensor(darkBuf, w, h, true);
  assert.ok(tensorWidth >= 48);
  assert.ok(data[0] > 0.8);
  const { data: paddedData, tensorWidth: paddedW } = app.buildPpOcrLineTensor(new Uint8ClampedArray(20 * 80 * 4).fill(0), 20, 80, false);
  assert.equal(paddedW, 48);
  assert.equal(paddedData[paddedW - 1], 1);

  // Vertical Chinese columns (height > width * 1.35): 2 columns ordered Right -> Left with stacked characters
  const vw = 80, vh = 160;
  const zhBuf = new Uint8ClampedArray(vw * vh * 4).fill(255);
  const paintDark = (x0, y0, x1, y1) => {
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const idx = (y * vw + x) * 4;
        zhBuf[idx] = 15; zhBuf[idx + 1] = 15; zhBuf[idx + 2] = 15;
      }
    }
  };
  // Right column (x 50..70) with 2 chars
  paintDark(50, 15, 68, 42);
  paintDark(50, 62, 68, 90);
  // Left column (x 14..32) with 2 chars
  paintDark(14, 18, 32, 46);
  paintDark(14, 65, 32, 95);
  const zhSplit = app.splitBubbleTextLines(zhBuf, vw, vh, 'zh');
  assert.equal(zhSplit.lines.length, 2);
  assert.ok(zhSplit.lines[0].left > zhSplit.lines[1].left, 'vertical Chinese columns read Right -> Left');
  assert.equal(zhSplit.lines[0].verticalChars.length, 2);

  // Native TextDetector assignment preserves Korean Hangul & Chinese Hanzi
  const assigned = app.assignMultilangNativeText(
    [
      { text: '안녕하세요!', bounds: { left: 0.12, top: 0.12, right: 0.35, bottom: 0.18 } },
      { text: '선배님!', bounds: { left: 0.14, top: 0.20, right: 0.33, bottom: 0.26 } },
    ],
    [{ kind: 'dialogue', ja: '', source: { left: 0.1, top: 0.1, right: 0.4, bottom: 0.3 }, room: { left: 0.1, top: 0.1, right: 0.4, bottom: 0.3 } }],
    false,
    'ko',
  );
  assert.deepEqual(assigned.texts, ['안녕하세요! 선배님!']);
  assert.equal(app.hasSourceScript('你好', 'zh'), true);
  assert.equal(app.hasSourceScript('Hello', 'ko'), false);
});
