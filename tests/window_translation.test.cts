const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { buildSync } = require('esbuild');

const bundle = buildSync({
  entryPoints: [resolve(__dirname, '../frontend/local-typeset/window-translation.ts')],
  bundle: true,
  format: 'iife',
  globalName: 'frontend',
  // Lower the external dynamic import to require so the VM can supply a model stub.
  supported: { 'dynamic-import': false },
  external: [
    '../editor/process.js', '../i18n.js', '../translation/japanese-page.js',
    '../translation/index-page.js', '../translation/api-key.js', './gai-bang.js', './lettering.js', './providers.js',
  ],
  write: false,
}).outputFiles[0].text;

const settings = {
  translationModel: 'jvr', sourceLang: 'ko', target: 'en', readingOrder: 'ltr',
  cleanupStrategy: 'medium', keepScreentone: true, sfxMode: 'keep',
};
const text = (ja, fields = {}) => ({ ja, source: { x: 10, y: 20, width: 30, height: 40 }, kind: 'dialogue', ...fields });
const image = new Blob(['capture'], { type: 'image/webp' });
const frame = { width: 800, height: 600 };
const rendered = { lettered: true };

function load(overrides = {}) {
  const calls = [];
  const formats = [];
  const preview = {
    width: 800, height: 600,
    getContext: () => ({ getImageData: (...area) => { calls.push(['read', ...area]); return rendered; } }),
  };
  const overlay = {};
  const deps = {
    '../editor/process.js': { readStudioTranslationSettings: () => 'settings' in overrides ? overrides.settings : settings },
    '../i18n.js': { t: key => key },
    '../translation/japanese-page.js': {
      async readJapaneseLayout(...args) {
        calls.push(['ocr', ...args]);
        return overrides.readLayout ? overrides.readLayout() : [text('안녕'), text('かな'), text('  ')];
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
        return { entries: [text('안녕', { translation: 'Hello' })] };
      },
    },
    './providers.js': {
      async translateWithGoogle(...args) {
        calls.push(['google', ...args]);
        return [text('안녕', { translation: 'Hello' })];
      },
    },
    './gai-bang.js': {
      async applyGaiBang(_image, entries) {
        calls.push(['effects', ...entries]);
        return entries.map(entry => ({ ...entry, corroboratedSmall: true }));
      },
    },
    './lettering.js': {
      async renderPage(options) {
        calls.push(['render', options]);
        overrides.onRender?.();
        return { preview };
      },
    },
  };
  const api = runInNewContext(bundle + ';frontend', {
    require: name => deps[name],
    OffscreenCanvas: class {
      getContext() { return { putImageData() {} }; }
      async convertToBlob({ type }) { formats.push(type); return (overrides.encode ?? (() => image))(type); }
    },
  });
  const controller = new AbortController();
  return {
    ...api, calls, formats, preview, overlay, controller,
    translate(report = (...step) => calls.push(['status', ...step]), chosen = settings) {
      return api.translateWindowFrame(frame, chosen, controller.signal, report);
    },
  };
}

test('encoding prefers WebP and falls back to JPEG when the encoder returns PNG', async () => {
  const jpeg = new Blob(['jpeg'], { type: 'image/jpeg' });
  const png = new Blob(['png'], { type: 'image/png' });
  const fallback = load({ encode: type => type === 'image/webp' ? png : jpeg });
  await fallback.translate();
  assert.deepEqual(fallback.formats, ['image/webp', 'image/jpeg']);
  assert.equal(fallback.calls[0][1], jpeg);

  const none = load({ encode: () => png });
  await assert.rejects(none.translate(), /window\.error/);
  assert.deepEqual(none.calls, []);
});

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
    assert.deepEqual(ui.calls.map(([call]) => call), ['ocr', 'status', name, 'effects', 'clean', 'render', 'read']);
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
  assert.deepEqual(ui.calls.map(([name]) => name), ['ocr', 'status', 'translate', 'effects', 'clean', 'render', 'read']);
  const [ocr, , translation, effects, clean, render] = ui.calls;
  assert.equal(ocr[1], image);
  assert.deepEqual(ocr.slice(3), [false, undefined, 'keep', 'ko', true, 'legacy', ui.controller.signal]);
  assert.deepEqual(Array.from(translation[1], entry => entry.ja), ['안녕']);
  assert.equal(translation[2].sourceLang, 'ko');
  assert.equal(translation[2].language, 'en');
  assert.equal(translation[2].translationModel, settings.translationModel);
  assert.equal(translation[2].pages.length, 0);
  assert.equal(translation[2].signal, ui.controller.signal);
  assert.equal(translation[2].keepHistory, false);
  assert.deepEqual(effects.slice(1), [kept]);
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

test('no text in the configured source script skips translation and cleanup', async () => {
  const ui = load({ readLayout: () => [text('ASCII'), text('かな'), text('  ')] });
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
