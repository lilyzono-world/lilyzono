const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { bundle, mockElement, loadFrontend } = require('./helpers/frontend-harness.cts');

test('tracks editor and raw downloads with the exported file extension', () => {
  const { app, events } = loadFrontend();
  app.trackDownload('editor_batch', 'psd');
  app.trackDownload('editor_page', 'png');
  app.trackDownload('raw_chapter', 'raw');
  assert.deepEqual(events('lilyzono_download'), [{
    download_type: 'editor_batch', content_format: 'psd', file_extension: 'zip', transport_type: 'beacon',
  }, {
    download_type: 'editor_page', content_format: 'png', file_extension: 'png', transport_type: 'beacon',
  }, {
    download_type: 'raw_chapter', content_format: 'raw', file_extension: 'zip', transport_type: 'beacon',
  }]);
  assert.equal(events('lilyzono_psd_download').length, 1);
  assert.deepEqual(events('file_download'), events('lilyzono_png_download'));
  assert.equal(events('file_download').length, 1);
});

test('feature counters reject invalid names and count separate actions even within the same second', () => {
  const { app, events } = loadFrontend();
  app.trackFeatureUse('runtime_connect');
  app.trackFeatureUse('runtime_connect');
  app.trackFeatureUse('typeset_english');
  app.trackFeatureUse('https://private-runtime.invalid/v1');
  assert.deepEqual(events('lilyzono_feature_runtime_connect'), [
    { transport_type: 'beacon' }, { transport_type: 'beacon' },
  ]);
  assert.deepEqual(events('lilyzono_feature_typeset_english'), [{ transport_type: 'beacon' }]);
  assert.equal(events('lilyzono_feature_https://private-runtime.invalid/v1').length, 0);
});

test('multi-page runs report each feature once, and a subsequent run reports it again', () => {
  const { app, events } = loadFrontend();
  const first = app.createFeatureRun();
  first('translate_runtime');
  first('translate_runtime');
  first('typeset_english');
  first('typeset_english');
  assert.equal(events('lilyzono_feature_translate_runtime').length, 1);
  assert.equal(events('lilyzono_feature_typeset_english').length, 1);
  app.createFeatureRun()('translate_runtime');
  assert.equal(events('lilyzono_feature_translate_runtime').length, 2);
});

test('the editor counts the cleanup mode that ran and OCR export once per job', async () => {
  let fail = true;
  const cleanupLayouts = [];
  const { app, events, fields } = loadFrontend({
    File, URL,
    Worker: class {
      postMessage({ type, input }) {
        if (type === 'layout') cleanupLayouts.push(input.prepareCleanup);
        assert.ok(type === 'layout' || type === 'ocr-layout' || type === 'clean');
        const result = type === 'clean' ? { overlay: null, added: [], rejected: [], skipped: [] } : [];
        queueMicrotask(() => this.onmessage({ data: fail ? { error: 'OCR failed' } : { result } }));
      }
      terminate() {}
    },
  });
  app.editorState.files = ['first.png', 'second.png'].map(name => new File(['image'], name, { type: 'image/png' }));
  const submit = { preventDefault() {}, submitter: { id: 'clean-submit-btn' } };
  const keeps = () => events('lilyzono_feature_cleanup_keep_sfx').length;
  const removes = () => events('lilyzono_feature_cleanup_remove_sfx').length;
  fields.set('process-all-pages', mockElement());
  fields.get('process-all-pages').setAttribute('aria-pressed', 'true');
  await app.handleProcessSubmit(submit);
  assert.deepEqual([keeps(), removes()], [0, 0]);

  fail = false;
  fields.get('sfx-mode').value = 'keep';
  await app.handleProcessSubmit(submit);
  assert.deepEqual([keeps(), removes()], [1, 0]);
  assert.equal(fields.get('local-typeset-results').childElementCount, 2);
  fields.get('sfx-mode').value = 'remove';
  await app.handleProcessSubmit(submit);
  assert.match(fields.get('status-banner').textContent, /Đã xử lý xóa chữ/);
  assert.deepEqual([keeps(), removes()], [1, 1]);
  assert.equal(events('lilyzono_feature_cleanup_page').length, 2);
  assert.ok(cleanupLayouts.length >= 2 && cleanupLayouts.every(Boolean));

  await app.exportOcrProject();
  assert.equal(events('lilyzono_feature_ocr').length, 1);
  assert.equal(events('lilyzono_feature_export_ocr_project').length, 1);
});

test('loading the analytics module from multiple bundles initializes GA4 once', () => {
  const scripts = [];
  const { app, dataLayer, events, loadBundle } = loadFrontend({
    document: { head: { append(tag) { scripts.push(tag); } } },
  });
  app.trackFeatureUse('page_fit');
  loadBundle().trackFeatureUse('page_fit');
  assert.equal(scripts.length, 1);
  assert.equal(dataLayer.filter(([command]) => command === 'config').length, 1);
  assert.equal(events('lilyzono_feature_page_fit').length, 2);
});

test('button analytics records trusted activations once without reading control contents', () => {
  const handlers = [];
  const { events, loadBundle } = loadFrontend({ document: {
    addEventListener(type, handler, capture) { handlers.push({ type, handler, capture }); },
  } });
  loadBundle();
  const button = { dataset: { gaButton: 'runtime_connect' }, matches: () => false };
  const target = { closest: () => button, textContent: 'private input' };
  const click = handlers.filter(entry => entry.type === 'click');
  assert.equal(click.length, 1);
  assert.equal(click[0].capture, true);
  click[0].handler({ target, isTrusted: false });
  click[0].handler({ target, isTrusted: true });
  click[0].handler({ target, isTrusted: true });
  button.matches = () => true;
  click[0].handler({ target, isTrusted: true });
  assert.deepEqual(events('lilyzono_button_runtime_connect'), [
    { transport_type: 'beacon' }, { transport_type: 'beacon' },
  ]);
});

test('zoom reports one use per handled wheel gesture without counting ignored input', () => {
  let time = 0;
  const { app } = loadFrontend({ Date: class extends Date { static now() { return time; } } });
  const element = mockElement();
  let steps = 0;
  let gestures = 0;
  let prevented = 0;
  app.altWheelZoom(element, () => ++steps !== 4, () => gestures++);
  const wheel = (at, altKey = true) => {
    time = at;
    element.wheel({ altKey, deltaY: 1, preventDefault() { prevented++; } });
  };
  wheel(0, false);
  wheel(10);
  wheel(50);
  wheel(90);
  wheel(105);
  wheel(360);
  assert.deepEqual([steps, gestures, prevented], [5, 2, 4]);
});

test('analytics uses the clean page and referrer URLs for feature events', () => {
  const { app, events } = loadFrontend({ document: { referrer: 'https://example.test/start?q=private' } },
    'lilyzono.pages.dev', 'https://lilyzono.pages.dev/?q=private#runtime=private');
  app.trackFeatureUse('runtime_connect');
  const metadata = { page_location: 'https://lilyzono.pages.dev/', page_referrer: 'https://example.test/start' };
  assert.deepEqual(events('lilyzono_feature_runtime_connect'), [{ ...metadata, transport_type: 'beacon' }]);
});

test('counts Google OCR when no readable source exists and skips blank pages', () => {
  const { app, events } = loadFrontend();
  app.trackGoogleTranslation({ ocr_used: false, translation_used: false }, 'editor', 'en');
  app.trackGoogleTranslation({ ocr_used: true, translation_used: false }, 'chapter_reader', 'vi');
  app.trackGoogleTranslation({ ocr_used: true, translation_used: true, translated: 0 }, 'editor', 'en');
  assert.deepEqual(events('lilyzono_ocr').map(event => event.surface), ['chapter_reader', 'editor']);
  assert.deepEqual(events('lilyzono_translation').map(event => event.target_language), ['en']);
});

test('GA4 usage counter tracks actions, milestones, cross-bundle state, persistence, and sanitizes tokens', () => {
  const store = new Map();
  const mockStorage = {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, val) => { store.set(key, String(val)); },
  };
  const { app, events, loadBundle } = loadFrontend({ localStorage: mockStorage });

  assert.equal(app.trackUsage('https://bad.url'), null);
  assert.equal(events('lilyzono_usage').length, 0);

  const first = app.trackUsage('translate', {
    surface: 'studio',
    provider: 'jvr',
    source_language: 'ja',
    target_language: 'vi',
    page_count: 3,
  });
  assert.equal(first.totalUses, 1);
  assert.equal(first.sessionUses, 1);
  assert.equal(first.pagesProcessed, 3);
  assert.equal(first.activeDays, 1);

  const usageEvents = events('lilyzono_usage');
  const translateEvents = events('lilyzono_usage_translate');
  assert.equal(usageEvents.length, 1);
  assert.equal(translateEvents.length, 1);
  assert.equal(usageEvents[0].usage_action, 'translate');
  assert.equal(usageEvents[0].page_count, 3);
  assert.equal(usageEvents[0].value, 3);
  assert.equal(usageEvents[0].total_uses, 1);
  assert.equal(usageEvents[0].total_pages, 3);
  assert.equal(usageEvents[0].session_uses, 1);
  assert.equal(usageEvents[0].active_days, 1);
  assert.equal(usageEvents[0].is_first_use, true);
  assert.equal(usageEvents[0].surface, 'studio');
  assert.equal(usageEvents[0].provider, 'jvr');
  assert.equal(usageEvents[0].source_language, 'ja');
  assert.equal(usageEvents[0].target_language, 'vi');

  // Unsafe token values are stripped cleanly
  app.trackUsage('cleanup', { surface: 'C:\\secret.png', format: 'a b', page_count: 2 });
  const secondEv = events('lilyzono_usage')[1];
  assert.equal(secondEv.surface, undefined);
  assert.equal(secondEv.format, undefined);
  assert.equal(secondEv.is_first_use, false);
  assert.equal(secondEv.total_pages, 5);

  // Cross-bundle state is shared via Symbol.for('lilyzono.ga4.usage_state')
  const peer = loadBundle();
  const third = peer.trackUsage('export', { surface: 'studio', format: 'cbz', page_count: 2 });
  assert.equal(third.totalUses, 3);
  assert.equal(third.sessionUses, 3);
  assert.equal(third.pagesProcessed, 7);

  // Reach milestones 5 and 10
  for (let i = 4; i <= 10; i++) {
    app.trackUsage('typeset', { surface: 'studio', page_count: 1 });
  }
  assert.deepEqual(
    events('lilyzono_usage_milestone').map(e => e.milestone),
    [1, 5, 10],
  );

  // Persisted to localStorage and restored cleanly in a fresh session
  const rawSaved = store.get('lilyzono.ga4.usage.v1');
  assert.ok(rawSaved);
  const { app: reloaded } = loadFrontend({ localStorage: mockStorage });
  const beforeUse = reloaded.getUsageSummary();
  assert.equal(beforeUse.totalUses, 10);
  assert.equal(beforeUse.sessionUses, 0);
  assert.equal(beforeUse.pagesProcessed, 14);
  const afterUse = reloaded.trackUsage('read', { surface: 'reader', page_count: 5 });
  assert.equal(afterUse.totalUses, 11);
  assert.equal(afterUse.sessionUses, 1);
  assert.equal(afterUse.pagesProcessed, 19);

  // Throwing localStorage does not break usage tracking
  const throwingStorage = {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('quota'); },
  };
  const { app: fallbackApp, events: fallbackEvents } = loadFrontend({ localStorage: throwingStorage });
  const fallbackSummary = fallbackApp.trackUsage('search', { surface: 'reader', format: 'search' });
  assert.equal(fallbackSummary.totalUses, 1);
  assert.equal(fallbackEvents('lilyzono_usage').length, 1);
});

test('all HTML page buttons carry valid data-ga-button tracking attributes', () => {
  const pages = [
    'index.html',
    'canvas.html',
    'raw-picker.html',
    'translation-settings.html',
    'chapter-reader.html',
    'chapter-scan.html',
    'layer-editor.html',
  ];
  const pagesDir = join(__dirname, '../frontend/pages');
  for (const pageName of pages) {
    const html = readFileSync(join(pagesDir, pageName), 'utf8');
    const buttons = html.match(/<button\b[\s\S]*?>/g) || [];
    assert.ok(buttons.length > 0, `${pageName} should contain button elements`);
    for (const tag of buttons) {
      const match = tag.match(/\bdata-ga-button=["']([^"']+)["']/);
      assert.ok(match, `${pageName} has button missing data-ga-button: ${tag}`);
      assert.match(match[1], /^[a-z][a-z0-9_]{0,23}$/, `${pageName} invalid data-ga-button: ${match[1]}`);
    }
  }
});
