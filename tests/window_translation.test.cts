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
    '../translation/index-page.js', './gai-bang.js', './lettering.js',
  ],
  write: false,
}).outputFiles[0].text;

const settings = {
  translationModel: 'jvr', sourceLang: 'ko', target: 'en', readingOrder: 'ltr',
  cleanupStrategy: 'medium', keepScreentone: true, sfxMode: 'keep',
};
const text = (ja, fields = {}) => ({ ja, source: { x: 10, y: 20, width: 30, height: 40 }, kind: 'dialogue', ...fields });
const image = new Blob(['capture'], { type: 'image/webp' });
const rendered = new Blob(['lettered output'], { type: 'image/webp' });

function load(overrides = {}) {
  const calls = [];
  const preview = {
    width: 800, height: 600,
    toBlob(callback) { callback(rendered); },
  };
  const overlay = {};
  const deps = {
    '../editor/process.js': { readLocalTranslationSettings: () => 'settings' in overrides ? overrides.settings : settings },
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
  });
  const controller = new AbortController();
  return {
    ...api, calls, preview, overlay, controller,
    translate(onTranslating = () => calls.push(['status']), chosen = settings) {
      return api.translateWindowFrame(image, chosen, controller.signal, onTranslating);
    },
  };
}

test('encoding prefers WebP and falls back to JPEG when the encoder returns PNG', async () => {
  const { encodeFrame } = load();
  const requests = [];
  const canvas = (respond) => ({
    toBlob(callback, mime) {
      requests.push(mime);
      callback(respond(mime));
    },
  });
  assert.equal(await encodeFrame(canvas(() => rendered)), rendered);
  assert.deepEqual(requests.splice(0), ['image/webp']);

  const jpeg = new Blob(['jpeg'], { type: 'image/jpeg' });
  const png = new Blob(['png'], { type: 'image/png' });
  assert.equal(await encodeFrame(canvas(mime => mime === 'image/webp' ? png : jpeg)), jpeg);
  assert.deepEqual(requests.splice(0), ['image/webp', 'image/jpeg']);

  await assert.rejects(encodeFrame(canvas(mime => mime === 'image/webp' ? null : png)), /window\.error/);
  assert.deepEqual(requests, ['image/webp', 'image/jpeg']);
});

test('window translation shares Studio settings and requires an on-device model', () => {
  assert.deepEqual({ ...load().windowTranslator() }, settings);
  // Google, API key and script files are not on-device: their settings are not read at all.
  for (const remote of [undefined, { target: 'en' }]) {
    const { windowTranslator } = load({ settings: remote });
    assert.throws(windowTranslator, /window\.needsLocal/);
  }
});

test('translation uses the legacy detector and cleans and letters only replaceable regions', async () => {
  const kept = text('안녕', { translation: 'Hello', balloon: { shape: 'ellipse' } });
  const ui = load({ entries: [text('가', { translation: '  ' }), kept, text(' 나', { translation: '나 ' })] });

  assert.equal(await ui.translate(), rendered);
  assert.deepEqual(ui.calls.map(([name]) => name), ['ocr', 'status', 'translate', 'effects', 'clean', 'render']);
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
  pending.controller.abort(new Error('scrolled'));
  layout.resolve([text('안녕')]);
  await assert.rejects(work, { message: 'scrolled' });
  assert.deepEqual(pending.calls.map(([name]) => name), ['ocr']);
});

test('the rendered canvas is cleared when encoding fails or the job is aborted', async () => {
  const failure = load();
  failure.preview.toBlob = callback => callback(null);
  await assert.rejects(failure.translate(), /window\.error/);
  assert.deepEqual([failure.preview.width, failure.preview.height], [0, 0]);

  const cancelled = load();
  cancelled.preview.toBlob = callback => {
    cancelled.controller.abort(new Error('closed during encode'));
    callback(rendered);
  };
  await assert.rejects(cancelled.translate(), { message: 'closed during encode' });
  assert.deepEqual([cancelled.preview.width, cancelled.preview.height], [0, 0]);
});
