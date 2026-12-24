const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { loadFrontend } = require('../helpers/frontend-harness.cts');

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

test('a cancelled OCR request that is still waiting is not sent to the worker', async () => {
  const sent = [];
  let release;
  const { app } = loadFrontend({
    Worker: class {
      postMessage(message) {
        sent.push(message.input.reviewStartedAt);
        const reply = () => this.onmessage({ data: { result: [] } });
        if (sent.length === 1) release = reply; else queueMicrotask(reply);
      }
    },
  });
  const first = app.readJapaneseLayout(new Blob(), () => {}, true, 1);
  await new Promise(resolve => setTimeout(resolve));
  const controller = new AbortController();
  const cancelled = app.readJapaneseLayout(new Blob(), () => {}, true, 2, 'remove', 'ja', false, undefined, controller.signal);
  const next = app.readJapaneseLayout(new Blob(), () => {}, true, 3);
  controller.abort(new Error('replaced'));
  release();
  await first;
  await assert.rejects(cancelled, /replaced/);
  await next;
  assert.deepEqual(sent, [1, 3]);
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
  await new Promise(setImmediate);
  assert.equal(tasks.get(1).ms, 300_000);
  active.onmessage({ data: { progress: 'LaMa' } });
  assert.equal(tasks.has(1), false);
  assert.equal(tasks.get(2).ms, 300_000);
  active.onmessage({ data: { result: done } });
  assert.equal(await first, done);
  assert.deepEqual(progress, ['LaMa']);

  const stalled = app.cleanJapanesePage(image, [], () => {}, true, 50_000);
  await new Promise(setImmediate);
  tasks.get(3).callback();
  await new Promise(setImmediate);
  assert.equal(opened, 2);
  assert.match(active.url, /cpu=1/);
  tasks.get(4).callback();
  await assert.rejects(stalled, /hết thời gian xóa chữ/);
  assert.equal(stopped, 2);
  assert.equal(tasks.size, 0);

  const retry = app.cleanJapanesePage(image, [], () => {}, true, 50_000);
  await new Promise(setImmediate);
  assert.equal(opened, 3);
  active.onmessage({ data: { result: done } });
  assert.equal(await retry, done);
  assert.equal(tasks.size, 0);
});

test('a confirmed mask needs support under every seed and comes back as an image', () => {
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

test('Japanese OCR evidence wrappers cross the WASM boundary with options and Unicode text', () => {
  const { app } = loadFrontend();
  const read = (text, confidence = .95) => ({ text, confidence });
  assert.equal(app.confirmedJapanese([read('ドキッ…'), read('どき')], 'free_text'), true);
  assert.equal(app.confirmedJapanese([read('......!', .97), read('⋮！', .96)], 'dialogue', { japanesePage: true, inBalloon: true }), true);
  assert.equal(app.corroboratedOutlinedJapanese([read('!!', .72)], read('!!?', .60), read('いや', .60)), true);
  assert.equal(app.corroboratedJapanesePhrase([read('今の私の態度絶対よくなかったよ', .87), read('今の私の態度絶対良くなかったよ', .87)]), true);
  assert.equal(app.corroboratedJapaneseBlock([read('パチポイ', .38), read('パチャポイ', .30)], .37), true);
  assert.equal(app.confirmedSceneJapanese([read('ザッ', .365), read('ザッ', .463)], { japanesePage: true, matched: true, sfx: true, support: .895 }), true);
  assert.equal(app.confirmedWhiteJapanese([read('やっぱりそれは', .55), read('ああ、それは', .55), read('きゃあっ', .55)]), true);
  assert.equal(app.numericCaptionEvidence([read('３周年イベントまであと７日', .6), read('3周年イベントまであと7日', .6)]), true);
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

test('preserved unverified caption fragments stay intact even for SFX boxes', () => {
  const { app } = loadFrontend();
  const source = { left: 10, top: 10, right: 210, bottom: 150 }, word = { left: 30, top: 40, right: 80, bottom: 60 };
  assert.equal(app.fragmentOfUnverifiedCaption({ source: word, sfx: true }, [{ source, kind: 'free_text', index: 0, preserveCaption: true }], new Set([0])), true);
});

test('OCR readings reach the core when its memory grows between the buffers', () => {
  const { app } = loadFrontend();
  const core = app.requireEditorCore();
  app.setEditorCore({
    ...core,
    prepare_evidence_reads(count) {
      const ptr = core.prepare_evidence_reads(count);
      core.memory.grow(1);
      return ptr;
    },
  });
  const read = text => ({ text, confidence: .95 });
  assert.equal(app.confirmedJapanese([read('ドキッ…'), read('どき')], 'free_text'), true);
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

test('detector boxes cross the WASM boundary with their views', () => {
  const { app } = loadFrontend();
  const plain = value => JSON.parse(JSON.stringify(value));
  const page = [70, 40, 101, 80, .057, 2], crop = [71, 41, 100, 80, .109, 2];
  assert.equal(app.supplementalEffects([page], [[crop]]).length, 0);
  assert.deepEqual(plain(app.supplementalEffects([page], [[crop]], true)), [[71, 41, 100, 80, .301, 2]]);
  const effect = [175, 115, 210, 182, .21, 2], again = [176, 114, 210, 180, .20, 2];
  // The same box twice in one crop is not agreement; in two crops it is.
  assert.equal(app.supplementalEffects([], [[effect, again]]).length, 0);
  assert.deepEqual(plain(app.supplementalEffects([], [[], [effect], [again]])), [[175, 115, 210, 182, .30, 2]]);

  const cue = [40, 30, 80, 86, .17, 2], known = [100, 26, 159, 90, .80, 1], other = [115, 30, 150, 84, .70, 2];
  assert.deepEqual(plain(app.uncertainEffects([[other], [cue, cue]], [known])), [cue]);
  assert.equal(app.confirmedZoomEffect(cue, [other]), undefined);
  assert.deepEqual(plain(app.confirmedZoomEffect(cue, [other, [41, 29, 81, 86, .58, 2]])), [41, 29, 81, 86, .30, 2]);
  assert.deepEqual(plain(app.zoomView(cue, 600, 900)), { left: 5, top: 0, width: 110, height: 135 });

  const views = plain(app.effectViews(1000, 1500));
  assert.equal(views.length, 6);
  assert.deepEqual(views[1], { left: 400, top: 0, width: 600, height: 765 });
  assert.deepEqual(plain(app.wholeDetections([[404, 9, 500, 90, .5, 2], [405, 9, 500, 90, .5, 1]], views[1], 1000, 1500)),
    [[405, 9, 500, 90, .5, 1]]);

  const tall = [10, 10, 40, 100, .10, 2], next = [12, 12, 42, 102, .09, 2];
  assert.deepEqual(plain(app.nextFaintEffect([known, tall, next], [known], 0, 600, 900)),
    { index: 1, crop: { left: 6, top: 6, right: 44, bottom: 104 } });
  assert.equal(app.nextFaintEffect([known, tall, next], [known, [...tall.slice(0, 4), .30, 2]], 2, 600, 900), null);

  const balloon = [90, 20, 170, 100, .9, 0];
  assert.deepEqual(plain(app.regionTraits([known, [1, 1, 30, 30, .301, 2], [1, 1, 30, 30, .30, 2], other], [balloon])),
    [{ support: 'detected', balloon }, { support: 'small' }, { support: 'agreed' }, { support: 'detected' }]);
  assert.deepEqual(plain(app.regionTraits([], [])), []);
});

test('lettering on art is read token by token, several texts at once', () => {
  const { app } = loadFrontend();
  const load = tokens => app.loadSceneVocabulary(new TextEncoder().encode(JSON.stringify(tokens)));
  assert.throws(() => load(['ド']), /Từ điển OCR/);
  const tokens = Array.from({ length: 14626 }, () => '、');
  tokens[0] = 'ド';
  tokens[1] = '𠮷';
  load(tokens);
  const core = app.requireEditorCore();
  const logits = best => Float32Array.from({ length: 14630 }, (_, i) => i === best ? 20 : 0);
  const first = core.scene_ocr_start(), second = core.scene_ocr_start();
  assert.notEqual(first, second);
  assert.equal(app.nextToken(first, logits(4)).token, 4);
  assert.equal(app.nextToken(second, logits(5)).token, 5);
  const last = app.nextToken(first, logits(5));
  assert.equal(last.token, 5);
  assert.ok(last.logConfidence < 0 && last.logConfidence > -.001);
  assert.equal(app.nextToken(first, logits(2)).token, 2);
  assert.equal(app.finishSceneText(first), 'ド𠮷');
  assert.equal(app.finishSceneText(second), '𠮷');
  assert.throws(() => app.nextToken(first, logits(4)), /không hợp lệ/);
});

test('Korean and Chinese lines cross the WASM boundary, and native OCR is assigned to regions', async () => {
  const { app } = loadFrontend();
  const dictionary = (text, lang) => app.loadLineDictionary(new TextEncoder().encode(text), lang);
  assert.equal(dictionary('안\n녕\n하\n세\n요\r\n니\r\n', 'ko'), 6);
  assert.equal(dictionary('你\n好\n', 'zh'), 2);

  // Classes: 0 is blank, then the dictionary, then a space.
  const T = 9, C = 8;
  const probs = new Float32Array(T * C);
  [0, 1, 1, 0, 2, 7, 3, 4, 5].forEach((cls, t) => { probs[t * C + cls] = .95; });
  const decoded = app.decodeLine(probs, C, 'ko');
  assert.equal(decoded.text, '안녕 하세요');
  assert.ok(Math.abs(decoded.confidence - .95) < 1e-6);
  // Logits are turned into probabilities: two equal classes, one half each.
  assert.deepEqual({ ...app.decodeLine(new Float32Array([-9e9, 5, -9e9, 5]), 4, 'zh') }, { text: '你', confidence: .5 });
  assert.deepEqual({ ...app.decodeLine(new Float32Array(8), 4, 'zh') }, { text: '', confidence: 0 });

  const paint = (w, h, ground, ink, rects) => {
    const rgba = new Uint8ClampedArray(w * h * 4).fill(ground);
    for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
    for (const [x0, y0, x1, y1] of rects) {
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) rgba.fill(ink, (y * w + x) * 4, (y * w + x) * 4 + 3);
    }
    return rgba;
  };
  const dark = paint(120, 90, 20, 245, [[20, 14, 100, 32], [24, 54, 96, 72]]);
  const korean = app.splitLines(dark, 120, 90, 'ko');
  assert.equal(korean.invert, true);
  assert.equal(korean.lines.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(korean.lines[0])),
    { width: 90, height: 28, draws: [[15, 9, 90, 28, 0, 0, 90, 28]] });
  const input = app.lineInput(dark, 120, 90, true);
  assert.deepEqual([input.width, input.height, input.data.length], [64, 48, 3 * 48 * 64]);
  assert.ok(input.data[0] > .8);
  assert.throws(() => app.splitLines(dark, 120, 91, 'ko'), /không khớp/);

  // Two columns of two characters, the right one first.
  const columns = app.splitLines(paint(80, 160, 255, 15,
    [[50, 15, 68, 42], [50, 62, 68, 90], [14, 18, 32, 46], [14, 65, 32, 95]]), 80, 160, 'zh');
  assert.equal(columns.invert, false);
  assert.deepEqual(Array.from(columns.lines, line => [line.height, line.draws.length, line.draws[0][0]]), [[48, 2, 48], [48, 2, 12]]);

  // Native TextDetector assignment preserves Korean Hangul & Chinese Hanzi across the WASM boundary
  const assigned = await app.assignMultilangNativeText(
    [
      { text: '안녕하세요!', bounds: { left: 0.12, top: 0.12, right: 0.35, bottom: 0.18 } },
      { text: '선배님!', bounds: { left: 0.14, top: 0.20, right: 0.33, bottom: 0.26 } },
    ],
    [{ kind: 'dialogue', ja: '', source: { left: 0.1, top: 0.1, right: 0.4, bottom: 0.3 }, room: { left: 0.1, top: 0.1, right: 0.4, bottom: 0.3 } }],
    false,
    'ko',
  );
  assert.deepEqual(Array.from(assigned.texts), ['안녕하세요! 선배님!']);
  assert.equal(app.hasSourceScript('你好', 'zh'), true);
  assert.equal(app.hasSourceScript('Hello', 'ko'), false);
});
