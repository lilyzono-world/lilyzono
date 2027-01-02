const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { buildSync } = require('esbuild');

const bundle = buildSync({
  entryPoints: [resolve(__dirname, '../../frontend/companion/window-translation.ts')],
  bundle: true,
  format: 'iife',
  globalName: 'frontend',
  // Lower the external dynamic import to require so the VM can supply a model stub.
  supported: { 'dynamic-import': false },
  external: [
    '../editor/process.js', '../i18n.js', '../page-worker/japanese-page.js', './live-pixels.js',
    '../translation/index-page.js', '../translation/api-key.js', '../lettering/gai-bang.js', '../lettering/lettering.js', '../translation/providers.js',
  ],
  write: false,
}).outputFiles[0].text;

const settings = {
  translationModel: 'jvr', sourceLang: 'ko', target: 'en', readingOrder: 'ltr',
  cleanupStrategy: 'medium', keepScreentone: true, sfxMode: 'keep',
};
const text = (ja, fields = {}) => ({ ja, source: { x: 10, y: 20, width: 30, height: 40 }, kind: 'dialogue', ...fields });
const image = new Blob(['capture'], { type: 'image/bmp' });
const frame = { width: 800, height: 600 };
const rendered = { lettered: true };
const page = { drawn: true };

function load(overrides = {}) {
  const calls = [];
  const preview = {
    width: 800, height: 600,
    getContext: () => ({ getImageData: (...area) => { calls.push(['read', ...area]); return rendered; } }),
  };
  const overlay = {};
  const deps = {
    '../editor/process.js': { readStudioTranslationSettings: () => 'settings' in overrides ? overrides.settings : settings },
    '../i18n.js': { t: key => key },
    '../page-worker/japanese-page.js': {
      async readJapaneseLayout(...args) {
        calls.push(['ocr', ...args]);
        return overrides.readLayout ? overrides.readLayout() : [text('안녕'), text(''), text('  ')];
      },
      async cleanJapanesePage(...args) {
        calls.push(['clean', ...args]);
        return { overlay, skipped: [0] };
      },
    },
    '../translation/index-page.js': {
      async translateIndexPage(...args) {
        calls.push(['translate', ...args]);
        return { entries: overrides.entries ?? [text('안녕', { translation: 'Hello' })] };
      },
    },
    '../translation/api-key.js': {
      async translateWithApiKey(...args) {
        calls.push(['api', ...args]);
        if (overrides.api) return overrides.api(...args);
        return { entries: [text('안녕', { translation: 'Hello' })] };
      },
    },
    '../translation/providers.js': {
      async translateWithGoogle(...args) {
        calls.push(['google', ...args]);
        return [text('안녕', { translation: 'Hello' })];
      },
    },
    './live-pixels.js': {
      async shiftedFrame(...args) {
        calls.push(['shift', ...args]);
        const rows = overrides.shift?.(...args) ?? null;
        return rows === null ? null : { rows, columns: 785 };
      },
      async frameFile({ width, height }, _top = 0, rows = height) {
        return overrides.file?.(width, rows) ?? image;
      },
      async fastPaper(...args) {
        calls.push(['fast', ...args]);
        return overlay;
      },
    },
    '../lettering/gai-bang.js': {
      async applyGaiBang(_image, entries) {
        calls.push(['effects', ...entries]);
        return entries.map(entry => ({ ...entry, corroboratedSmall: true }));
      },
    },
    '../lettering/lettering.js': {
      async pageForPixels(_image, entries) { calls.push(['page', ...entries]); return page; },
      async renderPage(options) {
        calls.push(['render', options]);
        overrides.onRender?.();
        return { preview: overrides.preview?.(options) ?? preview };
      },
    },
  };
  const api = runInNewContext(bundle + ';frontend', {
    require: name => deps[name], crypto: globalThis.crypto, performance, AbortSignal, AbortController,
    ImageData: class { constructor(data, width, height) { Object.assign(this, { data, width, height }); } },
    OffscreenCanvas: class {
      constructor(width, height) { this.width = width; this.height = height; }
      getContext() {
        return {
          putImageData: (...args) => overrides.put?.(this, ...args),
          getImageData: (...args) => overrides.get?.(...args),
        };
      }
    },
  });
  const controller = new AbortController();
  return {
    ...api, calls, preview, overlay, controller,
    translate(report = (...step) => calls.push(['status', ...step]), chosen = settings) {
      return api.translateWindowFrame(frame, chosen, controller.signal, report);
    },
  };
}

test('window translation shares Studio settings, but has no pages for a ready-made script', () => {
  assert.equal(load().windowTranslator(), settings);
  const { windowTranslator } = load({ settings: undefined });
  assert.throws(windowTranslator, /window\.needsTranslator/);
});

test('Google and APIs get the recognised text and never the captured picture', async () => {
  const { translationModel: _, ...online } = settings;
  const apiKeyConfig = { provider: 'gemini', apiKey: 'test', model: 'm' };
  for (const [name, chosen] of [['google', online], ['api', { ...online, apiKeyConfig }]]) {
    const ui = load();
    assert.equal(await ui.translate(undefined, chosen), rendered);
    assert.deepEqual(ui.calls.map(([call]) => call), ['ocr', 'status', name, 'effects', 'page', 'clean', 'render', 'read']);
    assert.deepEqual(ui.calls[1], ['status', 'translating', '']);
    const [, entries, options] = ui.calls[2];
    assert.deepEqual(Array.from(entries, entry => entry.ja), ['안녕']);
    assert.equal(options.signal, ui.controller.signal);
    assert.equal(options.config, chosen.apiKeyConfig);
    assert.equal('image' in options, false);
    for (const value of [...Object.values(options), ...entries.flatMap(entry => Object.values(entry))]) {
      assert.equal(value instanceof Blob, false);
    }
  }
});

test('translation uses the legacy detector and cleans and letters only replaceable regions', async () => {
  const kept = text('안녕', { translation: 'Hello', balloon: { shape: 'ellipse' } });
  const ui = load({ entries: [text('가', { translation: '  ' }), kept, text(' 나', { translation: '나 ' })] });

  assert.equal(await ui.translate(), rendered);
  assert.deepEqual(ui.calls.map(([name]) => name), ['ocr', 'status', 'translate', 'effects', 'page', 'clean', 'render', 'read']);
  const [ocr, , translation, effects, , clean, render] = ui.calls;
  assert.equal(ocr[1], image);
  assert.deepEqual(ocr.slice(3), [false, undefined, 'keep', 'ko', true, 'legacy', ui.controller.signal, undefined]);
  assert.deepEqual(Array.from(translation[1], entry => entry.ja), ['안녕']);
  assert.equal(translation[2].sourceLang, 'ko');
  assert.equal(translation[2].language, 'en');
  assert.equal(translation[2].translationModel, settings.translationModel);
  assert.equal(translation[2].pages.length, 0);
  assert.equal(translation[2].signal, ui.controller.signal);
  assert.equal(translation[2].keepHistory, false);
  assert.deepEqual(effects.slice(1), [kept]);
  assert.equal(render[1].page, page);
  assert.equal(clean[1], image);
  assert.deepEqual(Array.from(clean[2], region => ({ ...region })), [{
    source: kept.source, kind: kept.kind, balloon: kept.balloon, outlinedEffect: undefined, corroboratedSmall: true,
  }]);
  assert.deepEqual(clean.slice(4), [true, undefined, 'medium', false, false, undefined, ui.controller.signal]);
  assert.equal(render[1].image, image);
  assert.equal(render[1].language, 'en');
  assert.equal(render[1].uniform, true);
  assert.equal(render[1].clean, ui.overlay);
  assert.deepEqual(Array.from(render[1].cleanupSkipped), [1]);
  assert.deepEqual(Array.from(render[1].entries, entry => entry.translation), ['Hello']);
  assert.deepEqual([ui.preview.width, ui.preview.height], [0, 0]);
});

test('lettering follows the font-fitting setting of Studio', async () => {
  const ui = load();
  await ui.translate(undefined, { ...settings, keepScreentone: false });
  const [, render] = ui.calls.find(([name]) => name === 'render');
  assert.equal(render.uniform, false);
  const [, , , , keepScreentone] = ui.calls.find(([name]) => name === 'clean');
  assert.equal(keepScreentone, false);
});

test('a page without text in the source language skips translation and cleanup', async () => {
  const ui = load({ readLayout: () => [text(''), text('  ')] });
  assert.equal(await ui.translate(), null);
  assert.deepEqual(ui.calls.map(([name]) => name), ['ocr']);
});

test('blank and unchanged translations fail before erasing original text', async () => {
  const ui = load({ entries: [text('안녕', { translation: ' ' }), text(' 안녕', { translation: '안녕 ' })] });
  await assert.rejects(ui.translate(), /window\.error/);
  assert.deepEqual(ui.calls.map(([name]) => name), ['ocr', 'status', 'translate']);
});

test('abort before OCR and while OCR is pending prevents translation', async () => {
  const before = load();
  before.controller.abort(new Error('closed'));
  await assert.rejects(before.translate(), { message: 'closed' });
  assert.deepEqual(before.calls, []);

  const layout = Promise.withResolvers();
  const pending = load({ readLayout: () => layout.promise });
  const work = pending.translate();
  await new Promise(resolve => setImmediate(resolve));
  pending.controller.abort(new Error('scrolled'));
  layout.resolve([text('안녕')]);
  await assert.rejects(work, { message: 'scrolled' });
  assert.deepEqual(pending.calls.map(([name]) => name), ['ocr']);
});

test('the rendered canvas is cleared when the job is aborted', async () => {
  const cancelled = load({ onRender: () => cancelled.controller.abort(new Error('closed')) });
  await assert.rejects(cancelled.translate(), { message: 'closed' });
  assert.deepEqual([cancelled.preview.width, cancelled.preview.height], [0, 0]);
});

const line = (ja, top = 0.4, bottom = 0.5) => {
  const source = { left: 0.1, right: 0.2, top, bottom };
  return text(ja, { source, room: source });
};
const picture = (id, height = 600) => ({ width: 800, height, data: new Uint8ClampedArray([id]) });
const apiSettings = { ...settings, translationModel: undefined, apiKeyConfig: { provider: 'gemini', model: 'm' } };
const reply = entries => ({ entries: entries.map(entry => ({ ...entry, translation: `EN:${entry.ja}` })) });

function liveHarness(overrides = {}) {
  const stats = [], writes = [];
  const ui = load({
    readLayout: () => [line('안녕')],
    api: reply,
    file: (width, height) => ({ type: 'image/bmp', width, height }),
    preview: ({ image }) => ({
      width: image.width, height: image.height,
      getContext: () => ({ getImageData: () => picture(99, image.height) }),
    }),
    put: (_, ...args) => writes.push(args),
    get: () => picture(100),
    ...overrides,
  });
  return {
    ...ui, stats, writes,
    named: name => ui.calls.filter(([call]) => call === name),
    run(id, options = {}, chosen = apiSettings, signal = ui.controller.signal) {
      return ui.translateWindowFrame(picture(id), chosen, signal, () => {}, {
        session: 1, mode: 'fast', onStats: event => stats.push(event), ...options,
      });
    },
  };
}

for (const shift of [100, -100]) {
  test(`live shift ${shift}: read, clean and letter only the padded strip, then reuse the exact reverse view`, async () => {
    const layouts = [[line('안녕')], shift > 0
      ? [line('안녕', .1, .2), line('지금', .7, .9)]
      : [line('지금', .1, .3), line('안녕', .7, .9)]];
    const ui = liveHarness({ shift: () => shift, readLayout: () => layouts.shift() });
    const mode = shift > 0 ? 'fast' : 'quality';
    const first = await ui.run(1, { mode });
    assert.equal((await ui.run(2, { mode })).height, 600);
    assert.equal(await ui.run(1, { mode }), first);
    assert.deepEqual(ui.named('ocr').map(([, image]) => image.height), [600, 250]);
    assert.deepEqual(ui.named(mode === 'fast' ? 'fast' : 'clean').map(([, image]) => image.height), [600, 250]);
    assert.equal(ui.named(mode === 'fast' ? 'clean' : 'fast').length, 0);
    assert.deepEqual(ui.named('render').map(([, options]) => options.image.height), [600, 250]);
    assert.deepEqual(ui.named('api').map(([, entries]) => Array.from(entries, e => e.ja)), [['안녕'], ['지금']]);
    assert.deepEqual(Array.from(ui.named('api')[1][2].companion.context), ['안녕 → EN:안녕']);
    // The scroll bar at the right and the line of the browser above are those of the new frame.
    assert.deepEqual(ui.writes.at(-3).slice(1), [0, 0]);
    assert.deepEqual(ui.writes.at(-2), [first, 0, -shift, 0, 4, 785, 592]);
    assert.deepEqual(ui.writes.at(-1).slice(1), shift > 0 ? [0, 350, 0, 150, 800, 100] : [0, 0, 0, 0, 800, 100]);
    assert.deepEqual(ui.stats.map(s => s.reused), [0, 1, 1]);
    assert.equal(ui.stats[2].input, null);
  });
}

test('empty strip preserves shifted lettering and copies original new rows without cleaning', async () => {
  const layouts = [[line('안녕')], []];
  const ui = liveHarness({ shift: () => 100, readLayout: () => layouts.shift() });
  await ui.run(1);
  assert.ok(await ui.run(2));
  assert.equal(ui.named('render').length, 1);
  assert.deepEqual(ui.writes.at(-1), [picture(2), 0, 0, 0, 500, 800, 100]);
});

test('unsafe seam falls back before requesting translation; unreliable shifts always read the full frame', async () => {
  const layouts = [[line('안녕')], [line('가', 0, .9)], [line('나')], [], [], []];
  const shifts = [100, null, 0, 580];
  const ui = liveHarness({ shift: () => shifts.shift(), readLayout: () => layouts.shift() });
  for (let i = 0; i < 5; ++i) await ui.run(i);
  assert.deepEqual(ui.named('ocr').map(([, image]) => image.height), [600, 250, 600, 600, 600, 600]);
  assert.deepEqual(ui.named('api').map(([, entries]) => entries[0].ja), ['안녕', '나']);
});

test('concurrent frames and repeated lines share work, preserve geometry and count actual usage once', async () => {
  const ui = liveHarness({
    readLayout: () => [line('안녕', .1, .2), line('안녕', .6, .7)],
    api(entries, options) {
      assert.equal(entries.length, 1);
      assert.equal('image' in options, false);
      options.companion.onUsage({ input: 12, output: 5 });
      options.companion.onUsage({ input: 13, output: 6 });
      return reply(entries);
    },
  });
  await Promise.all([ui.run(1), ui.run(1), ui.run(2)]);
  assert.equal(ui.named('api').length, 1);
  assert.equal(ui.named('ocr').length, 2);
  assert.deepEqual(ui.stats.map(s => [s.input, s.output, s.reused]), [[25, 11, 1], [null, null, 2], [null, null, 2]]);
  for (const s of ui.stats) assert.ok(s.readMs >= 0 && s.translateMs >= 0 && s.renderMs >= 0);
  assert.deepEqual(Array.from(ui.named('render')[1][1].entries, e => e.source.top), [.1, .6]);
});

test('fonts, paper and balloon shapes are ready before the translator answers, and made anew when it leaves lines out', async () => {
  for (const left of [false, true]) {
    const answer = Promise.withResolvers();
    const ui = liveHarness({
      readLayout: () => [line('안녕', .1, .2), line('지금', .6, .7)],
      api: entries => answer.promise.then(() => reply(left ? entries.slice(0, 1) : entries)),
    });
    const work = ui.run(1, { picture: '1-7' });
    while (!ui.named('fast').length) await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(ui.calls.map(([name]) => name).filter(name => ['effects', 'page', 'fast', 'render'].includes(name)), ['effects', 'page', 'fast']);
    answer.resolve();
    await work;
    const times = left ? 2 : 1;
    assert.deepEqual(['effects', 'page', 'fast'].map(name => ui.named(name).length), [times, times, times]);
    assert.deepEqual(Array.from(ui.named('fast').at(-1)[2], entry => entry.ja), left ? ['안녕'] : ['안녕', '지금']);
    assert.deepEqual(Array.from(ui.named('render')[0][1].entries, entry => entry.translation), left ? ['EN:안녕'] : ['EN:안녕', 'EN:지금']);
    assert.equal(ui.named('ocr')[0].at(-1), '1-7');
  }
});

test('only the whole frame is known to the app by its name', async () => {
  const layouts = [[line('안녕')], [line('안녕', .1, .2)]];
  const ui = liveHarness({ shift: () => 100, readLayout: () => layouts.shift() });
  await ui.run(1, { picture: '1-1' });
  await ui.run(2, { picture: '1-2' });
  assert.deepEqual(ui.named('ocr').map(call => call.at(-1)), ['1-1', undefined]);
});

test('live caches are bounded and do not cross session, settings or reset boundaries', async () => {
  let layout = Array.from({ length: 257 }, (_, i) => line(`안녕${i}`));
  const ui = liveHarness({ readLayout: () => layout });
  await ui.run(1);
  layout = [line('안녕0')];
  for (let i = 2; i <= 7; ++i) await ui.run(i);
  await ui.run(1);
  assert.equal(ui.named('ocr').length, 8);
  assert.equal(ui.named('api').length, 2);
  assert.equal(ui.named('api')[1][2].companion.context.length, 6);
  await ui.run(1, { session: 2 });
  ui.resetLiveSession();
  await ui.run(1, { session: 2 });
  await ui.run(1, { session: 2 }, { ...apiSettings, target: 'vi' });
  assert.equal(ui.named('api').length, 5);
  for (const [, , opts] of ui.named('api').slice(2)) assert.equal(opts.companion.context, undefined);
});

test('reset during translation discards late results, progress, stats and session memory', async () => {
  const pending = Promise.withResolvers(), started = Promise.withResolvers();
  const ui = liveHarness({ api(entries, opts) { started.resolve(opts); return pending.promise.then(() => reply(entries)); } });
  const old = ui.run(1);
  const opts = await started.promise;
  ui.resetLiveSession();
  assert.equal(opts.signal.aborted, true);
  pending.resolve();
  await assert.rejects(old, { name: 'AbortError' });
  assert.equal(ui.stats.length, 0);
  assert.equal(ui.named('render').length, 0);
  await ui.run(1);
  assert.equal(ui.named('api').length, 2);
});

test('abort during render leaves the next job free to retry without stale translations', async () => {
  const ui = liveHarness({ onRender: () => ui.controller.abort(new Error('moved')) });
  await assert.rejects(ui.run(1), /moved/);
  assert.equal(ui.stats.length, 0);
  await ui.run(1, {}, apiSettings, new AbortController().signal);
  assert.equal(ui.named('api').length, 2);
  assert.equal(ui.stats.length, 1);
});

test('crop read failure retries full size but a cancelled crop never retries', async () => {
  for (const abort of [false, true]) {
    let reads = 0;
    const ui = liveHarness({
      shift: () => 100,
      readLayout() {
        if (++reads === 2) {
          if (abort) ui.controller.abort(new Error('closed'));
          throw new Error('bad crop');
        }
        return [line('안녕')];
      },
    });
    await ui.run(1);
    if (abort) await assert.rejects(ui.run(2), /closed/);
    else assert.ok(await ui.run(2));
    assert.deepEqual(ui.named('ocr').map(([, image]) => image.height), abort ? [600, 250] : [600, 250, 600]);
    assert.equal(ui.named('api').length, 1);
  }
});
