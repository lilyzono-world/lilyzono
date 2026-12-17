const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readdirSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');
const pageWasm = readFileSync(join(__dirname, '../dist/site/assets/koharu-page.wasm'));
const pageModule = new WebAssembly.Module(pageWasm);

const bundle = bundleFrontend(`
  export { setEditorCore } from './local-typeset/wasm.js';
  export { createFeatureRun, getUsageSummary, trackDownload, trackFeatureUse, trackGoogleTranslation, trackUsage } from './analytics.js';
  export { altWheelZoom } from './editor/page-zoom.js';
  export { setupAppMode, setAppMode, getAppMode } from './app-mode.js';
  export { setupTranslationTabs, uploadTypeset } from './editor/form.js';
  export { exportOcrProject, runEditorProcess, handleProcessSubmit, moveEditorPage, requestStopProcessing } from './editor/process.js';
  export { readImageArchive } from './local-typeset/project.js';
  export {
    importUserFonts,
    listAvailableFonts,
    removeCustomFont,
    vietnameseFallbackFont,
  } from './local-typeset/preset-fonts.js';
  export { createDialogueInspector } from './local-typeset/dialogue-inspector.js';
  export { setupRoomEditor } from './local-typeset/room-editor.js';
  export { editorState } from './editor/state.js';
  export {
    cancelScheduledDraftSave,
    clearDraft,
    loadDraft,
    peekDraft,
    saveDraftRecord,
    scheduleDraftSave,
  } from './editor/draft-store.js';
  export {
    deleteGlossaryPreset,
    findGlossaryPresetByName,
    loadGlossaryPresets,
    mergeGlossaryPresets,
    saveGlossaryPreset,
  } from './editor/glossary-presets.js';
  export { setupSharedTranslationSettings } from './editor/shared-settings.js';
  export { WORKER_DEFAULT_IDLE_LIMIT, WORKER_TIMEOUT_MESSAGE } from './local-typeset/cleanup-limit.js';
  export { googleProvider, scriptProvider, translateGoogleText } from './local-typeset/providers.js';
  export { redrawWindows, compactRedrawWindows, widerRedrawWindow, fullRedrawWindow, wideContextRedrawWindows, contextualRedrawWindow, redrawInputSize } from './local-typeset/redraw-windows.js';
  export { retainedInk, residualImproved, seamError, confirmedMask } from './local-typeset/cleanup-review.js';
  export { allowLamaWindows } from './local-typeset/lama-shape.js';
  export { confirmedZoomEffect, CORROBORATED_SMALL_SCORE, supplementalEffects, uncertainEffects } from './translation/sfx-detections.js';
  export { numericCaptionEvidence, confirmedWhiteJapanese, confirmedJapanese, confirmedSceneJapanese, corroboratedJapaneseBlock, corroboratedJapanesePhrase, corroboratedOutlinedJapanese } from './translation/japanese-evidence.js';
  export { fragmentOfUnverifiedCaption, overlapsExistingText, recoveredEntryIndex } from './local-typeset/scene-recovery.js';
  export { detectedGlyphBlocks } from './local-typeset/automatic-mask.js';
  export { continueBackgroundBands } from './local-typeset/background-bands.js';
  export { completeLetterKeylines } from './local-typeset/letter-keylines.js';
  export { includeIsolatedTextMarks } from './local-typeset/caption-mask.js';
  export { directionalMaskBounds, pruneWeakPrototypeComponents } from './local-typeset/scene-regions.js';
  export { elongatedStripChunks } from './local-typeset/geometry.js';
  export { spreadSlices } from './local-typeset/spread-split.js';
  export { whiteInkView, whiteLetterMask } from './local-typeset/white-ink.js';
  export { completeSceneStrokes } from './local-typeset/scene-strokes.js';
  export { createRawChapterArchive, readChapterArchive } from './raw/archive.js';
  export {
    buildBackupPayload,
    decodeSyncCode,
    encodeSyncCode,
    importBackupPayload,
    parseBackupPayload,
  } from './raw/backup.js';
  export { groupArchiveSeriesName, inferSharedSeriesTitle, setupLocalReader, setupRawDownload } from './raw/catalog.js';
  export { setupFollowedLibraryUi } from './raw/library-ui.js';
  export { dataUrlToImageFile, unpackLocalFileBundles } from './raw/local-files.js';
  export {
    buildOfficialSearchLinks,
    classifyOfficialLinks,
    cleanFullSynopsis,
    cleanSynopsis,
    fetchOfficialAutocomplete,
    fetchTrendingOfficialManga,
    getTitleMonogram,
    sanitizeOfficialUrl,
    searchOfficialManga,
    searchOfficialMangaAdvanced,
  } from './raw/official-directory.js';
  export {
    incrementChapterLabel,
    loadFollowedManga,
    mergeFollowedManga,
    removeFollowedManga,
    toggleFollowManga,
    updateFollowedChapter,
  } from './raw/official-library.js';
  export {
    damerauLevenshtein,
    normalizeSearchText,
    resolveLocalTitleSuggestions,
    suggestCorrectedQuery,
  } from './raw/official-search-intel.js';
  export {
    EN_UI_STRINGS,
    applyUiLanguage,
    getUiLanguage,
    onUiLanguageChange,
    setUiLanguage,
    t,
    tf,
    toggleUiLanguage,
  } from './i18n.js';
  export { buildPdfFromJpegs } from './local-typeset/pdf-export.js';
  export {
    clearAllChapterHistory,
    deleteChapterHistory,
    formatChapterTitle,
    pruneOldLetteringPages,
    readLettering,
    saveChapterHistory,
    saveLettering,
  } from './raw/history.js';
  export { createLocalChapterLoader } from './raw/images.js';
  export { createChapterReader } from './raw/reader.js';
  export { createTypesetSession } from './local-typeset/session.js';
  export {
    cancelJapaneseWorker,
    cleanJapanesePage,
    readJapaneseLayout,
    WorkerCancelledError,
  } from './translation/japanese-page.js';
  export { translateIndexPage, checkedLines } from './translation/index-page.js';
  export { translateWithApiKey, testApiKeyConnection, extractJsonObject, validateApiKeyConfig } from './translation/api-key.js';
  export {
    classifyJvrPronounRegisters,
    isJvrRomajiSfxLeak,
    lookupJvrSfxHints,
    hasJvrEnglishLeak,
    hasJvrRepetitionDefect,
    hasJvrPageRepetitionDefect,
    hasJvrRomajiDialogueLeak,
    detectJvrJaPronounCues,
    detectJvrPronounDrift,
    cleanJvrTranslationText,
    repairJvrTranslationText,
  } from './translation/jvr-manga.js';
  export { inferenceWeights } from './local-typeset/inference-weights.js';
  export { BROWSER_MODELS, browserChat, inspectBrowserModels, installBrowserModel, clearBrowserModelCache, abortBrowserModelDownload } from './translation/browser-llm.js';
  export { parseSourceLanguage, readSourceLangFromDom } from './editor/shared-settings.js';
  export { isVisionCapableApiConfig } from './translation/api-providers.js';
  export { translatePageWithVisionApi, VisionUnsupportedError } from './translation/api-key.js';
  export {
    parsePpOcrDict,
    decodePpOcrCtc,
    splitBubbleTextLines,
    buildPpOcrLineTensor,
    hasSourceScript,
  } from './translation/cjk-ocr.js';
  export { assignMultilangNativeText } from './translation/native-ocr.js';
  export { onRequestPost as translateQwenRequest } from '../functions/api/translate/ja-en.js';
`, ['@wllama/wllama', 'onnxruntime-web']);

function mockElement() {
  const attributes = new Map();
  return {
    classList: { toggle() {} },
    parentElement: { classList: { toggle() {} } },
    children: [],
    get childElementCount() { return this.children.length; },
    value: '',
    addEventListener(type, handler) { this[type] = handler; },
    replaceChildren(...children) {
      this.children = children;
      this.selectedOptions = children.slice(0, 1);
      this.value = children[0]?.value ?? '';
    },
    append(...children) { this.children.push(...children); },
    prepend(...children) { this.children.unshift(...children); },
    appendChild(child) { this.children.push(child); },
    setAttribute(name, value) { attributes.set(name, String(value)); },
    getAttribute(name) { return attributes.get(name) ?? null; },
    focus() {},
    scrollIntoView() {},
  };
}

function mockTranslationWorker(recognize) {
  return class {
    constructor(url, options) {
      assert.match(url, /^\/assets\/ja-en-worker\.js\?/);
      assert.equal(options.type, 'module');
    }
    postMessage({ type, input }) {
      queueMicrotask(() => {
        if (type === 'clean') {
          this.onmessage({ data: { result: { overlay: null, added: [], rejected: [], skipped: [] } } });
          return;
        }
        assert.ok(type === 'ocr-layout' || type === 'layout');
        const image = type === 'layout' ? input.image : input;
        assert.ok(image instanceof Blob);
        if (type === 'layout') assert.equal(typeof input.recognize, 'boolean');
        const response = recognize(image);
        this.onmessage({ data: Array.isArray(response) ? { result: response } : { error: response } });
      });
    }
    terminate() {}
  };
}

function mockCanvas(blob = new Blob(['rendered'], { type: 'image/png' })) {
  return {
    setAttribute() {},
    getContext: () => ({ fillRect() {}, drawImage() {} }),
    toBlob: callback => callback(blob),
  };
}

function loadFrontend({ document: documentMocks, ...globals } = {}, hostname = 'localhost', href) {
  const listeners = new Map();
  const fields = new Map();
  const window = { dataLayer: [], location: { hostname, href } };
  const context = {
    window,
    isSecureContext: true,
    crossOriginIsolated: true,
    navigator: { storage: { getDirectory() {} }, hardwareConcurrency: 4 },
    AbortController,
    AbortSignal,
    Blob,
    crypto: require('node:crypto').webcrypto,
    OffscreenCanvas: class {
      constructor(width, height) { this.width = width; this.height = height; }
      getContext() { return { drawImage() {}, fillRect() {}, clearRect() {}, canvas: this }; }
      async convertToBlob() { return new Blob(['scene-overlay'], { type: 'image/png' }); }
    },
    TextEncoder,
    TextDecoder,
    require(name) {
      if (name === '@wllama/wllama') return {
        Wllama: class {
          constructor(paths) { globals.browserConstruct?.(paths); }
          setCompat(paths) { globals.browserCompat?.(paths); }
          async loadModelFromUrl(url, options) { await globals.browserLoad?.(url, options); }
          async loadModel(blobs, options) { await globals.browserLoadBlobs?.(blobs, options); }
          async createChatCompletion(request) {
            if (!globals.browserCompletion) throw new Error('Unexpected inference');
            return globals.browserCompletion(request);
          }
          async exit() { globals.browserExit?.(); }
        },
        ...(globals.CacheManager ? { CacheManager: globals.CacheManager } : {}),
        ...(globals.ModelManager ? { ModelManager: globals.ModelManager } : {}),
      };
      if (name === 'onnxruntime-web' || name === 'onnxruntime-web/webgpu') {
        return globals.ort || {
          InferenceSession: {},
          Tensor: class {},
          env: { versions: { web: '1.31.0' }, wasm: {}, webgpu: {} },
        };
      }
      throw new Error(`Unexpected module ${name}`);
    },
    createImageBitmap: async () => ({ width: 30, height: 30, close() {} }),
    URLSearchParams,
    setTimeout,
    clearTimeout,
    Image: function Image() { return mockElement(); },
    Option: class Option {
      constructor(textContent, value) { Object.assign(this, { textContent, value }); }
    },
    document: {
      addEventListener(type, listener) { listeners.set(type, listener); },
      getElementById(id) {
        if (!fields.has(id)) fields.set(id, mockElement());
        return fields.get(id);
      },
      createElement: tag => tag === 'canvas' ? mockCanvas() : Object.assign(mockElement(), { dataset: {}, click() {} }),
      ...documentMocks,
    },
    ...globals,
  };
  // These tests exercise UI/analytics with synthetic rasters. The image-scene
  // suite separately runs actual masks and inpainting in a real Chromium worker.
  if (context.Worker) {
    const LegacyWorker = context.Worker;
    context.Worker = class extends LegacyWorker {
      postMessage(message) {
        const { type, input } = message;
        if (!type.startsWith('scene-')) return super.postMessage(message);
        const entries = input.entries.filter(entry => !input.ids || input.ids.includes(entry.id));
        const raster = { box: { left: 1, top: 1, right: 2, bottom: 2 }, blob: new Blob(['mask']) };
        const result = type === 'scene-ocr' ? entries.map(entry => ({ id: entry.id, text: entry.ja }))
          : entries.map(entry => ({ id: entry.id, geometry: JSON.stringify([entry.source, entry.balloon, entry.panel, entry.polygon, entry.kind]), mask: raster,
            ...(type === 'scene-inpaint' ? { cleanup: raster } : {}), status: type === 'scene-inpaint' ? 'cleaned' : 'detected' }));
        queueMicrotask(() => this.onmessage({ data: { result } }));
      }
    };
  }
  context.fetch = (url, options) => {
    if (typeof url === 'string' && url.startsWith('/assets/koharu-page.wasm?')) {
      return Promise.resolve(new Response(pageWasm, { headers: { 'Content-Type': 'application/wasm' } }));
    }
    return globals.fetch(url, options);
  };
  const loadBundle = () => {
    const loaded = runInNewContext(`${bundle}\nfrontend;`, context);
    loaded.setEditorCore(new WebAssembly.Instance(pageModule, { canvas: { measure: () => 0 } }).exports);
    return loaded;
  };
  const app = loadBundle();
  const events = name => window.dataLayer
    .filter(([kind, event]) => kind === 'event' && event === name)
    .map(([, , params]) => ({ ...params }));
  return { app, events, listeners, fields, loadBundle, dataLayer: window.dataLayer };
}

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

test('a supplied script follows reading order and preserves extra lines', async () => {
  const source = { left: 0, top: 0, right: 1, bottom: 1 };
  const effect = { kind: 'free_text', ja: '', source, room: source };
  const dialogue = { ...effect, kind: 'dialogue' };
  const { app } = loadFrontend({
    Worker: class {
      postMessage({ type, input }) {
        assert.equal(type, 'layout');
        assert.equal(input.recognize, false);
        this.onmessage({ data: { result: [effect, dialogue] } });
      }
    },
  });
  const provide = app.scriptProvider([{ key: 0, lines: ['Chào!', 'Câu dư'] }], { pageCount: 1 });
  const page = await provide({ name: '1.png' }, () => {});
  assert.deepEqual(Array.from(page.entries, entry => entry.translation), ['', 'Chào!']);
  assert.deepEqual(Array.from(page.unplaced), ['Câu dư']);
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
  assert.deepEqual(Array.from(app.uncertainEffects([[other, cue, cue]], [known])), [cue]);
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

test('local reader opens user files without any network requests', async () => {
  const image = new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' });
  const fetched = [];
  const { app, events, fields } = loadFrontend({
    File,
    URL: {
      createObjectURL: () => 'blob:test',
      revokeObjectURL() {},
    },
    setTimeout() {},
    async fetch(url) {
      fetched.push(url);
      throw new Error(`Unexpected external fetch: ${url}`);
    },
    document: {
      body: mockElement(),
      createElement() { return mockElement(); },
    },
  }, 'lilyzono.pages.dev');
  const readerCtl = app.setupLocalReader();
  const localFile = new File([image], '001.png', { type: 'image/png' });
  await readerCtl.openLocalFiles([localFile], false);
  await fields.get('raw-read').click();

  assert.equal(events('lilyzono_raw_read').length, 1);
  assert.equal(fields.get('chapter-reader-pages').children.length, 1);
  assert.deepEqual(fetched, []);
});

test('keeps all 120 local chapter images in order and rejects invalid page counts', async () => {
  const { app } = loadFrontend();
  const entries = Array.from({ length: 120 }, (_, index) => ({
    filename: `${String(index + 1).padStart(3, '0')}.png`,
    image: new Blob([Buffer.from(`89504e470d0a1a0a${index.toString(16).padStart(2, '0')}`, 'hex')], { type: 'image/png' }),
  }));
  const loader = app.createLocalChapterLoader(entries);
  assert.equal(loader.count, 120);
  const loaded = await loader.all(() => {});
  assert.equal(loaded.length, 120);
  const archived = await app.readChapterArchive(await app.createRawChapterArchive(loaded));
  for (let i = 0; i < archived.length; i++) {
    assert.equal(new Uint8Array(await archived[i].image.arrayBuffer())[8], i);
  }
  assert.throws(() => app.createLocalChapterLoader([]), /Số trang/);
  assert.throws(() => app.createLocalChapterLoader(new Array(121).fill(entries[0])), /Số trang/);
});

test('Index translates inside the browser and retries invalid output without the previous page', async () => {
  const previous = { entries: [{ ja: 'おはよう', translation: 'Chào cậu!' }, { ja: '待って', translation: 'Đợi tớ!' }] };
  const entries = [{ ja: '大丈夫？' }, { ja: '' }, { ja: '平気だ' }];
  const requests = [];
  const { app } = loadFrontend({
    async browserCompletion(request) {
      requests.push(request);
      const replies = [
        { B001: 'Chào cậu!', B003: 'thiếu ngữ cảnhかな' },
        { B003: 'Tớ ổn.', B001: 'Cậu có sao không?' },
      ];
      return {
        model: 'index-translate-9b',
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(replies[requests.length - 1]) } }],
      };
    },
  });
  const { entries: translated } = await app.translateIndexPage(entries, {
    language: 'vi', instructions: 'Nagi ↔ Haru: tớ/cậu', pages: [previous], progress() {},
  });
  assert.deepEqual(Array.from(translated, entry => entry.translation), ['Cậu có sao không?', '', 'Tớ ổn.']);
  assert.deepEqual(requests.map(request => request.messages.length), [4, 2]);
  assert.deepEqual(Array.from(requests[0].response_format.json_schema.schema.required), ['B001', 'B003']);
  assert.match(requests[1].messages[0].content, /Nagi ↔ Haru: tớ\/cậu/);
});

test('local reader resumes the failed page and Google uses the same local worker', async () => {
  const png = new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' });
  let calls = 0;
  const { app, events, fields } = loadFrontend({
    File,
    URL: { createObjectURL: () => 'blob:page', revokeObjectURL() {} },
    Worker: mockTranslationWorker(() => ++calls === 2 ? 'Không tải được model.' : []),
    async fetch(url) {
      throw new Error('Unexpected network request ' + url);
    },
  }, 'lilyzono.pages.dev');
  const readerCtl = app.setupLocalReader();
  const get = id => fields.get(id);
  get('raw-translation-provider').value = 'local';
  get('raw-target').value = 'en';
  await readerCtl.openLocalFiles([
    new File([png], '001.png', { type: 'image/png' }),
    new File([png], '002.png', { type: 'image/png' }),
  ], false);
  await get('raw-translate').click();
  assert.equal(calls, 2);
  assert.match(get('chapter-reader-status').textContent, /1\/2.*Không tải được model/);
  await get('chapter-reader-retry').click();
  assert.equal(calls, 3);
  get('raw-translation-provider').value = 'free';
  get('raw-target').value = 'vi';
  get('raw-translation-provider').change();
  await get('raw-translate').click();
  assert.equal(calls, 5);
  assert.deepEqual(events('lilyzono_raw_translate').map(event => event.target_language), ['en', 'vi']);
});

test('uploads and local reader chapters use the same on-device lettering controls without a translation server', async () => {
  const png = new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' });
  const recognized = [];
  const { app, fields } = loadFrontend({
    File, URL,
    Worker: mockTranslationWorker(image => { recognized.push(image.name); return []; }),
    createImageBitmap: async () => ({ width: 30, height: 30, close() {} }),
    document: {
      createElement(tag) {
        if (tag === 'canvas') return mockCanvas(png);
        return Object.assign(mockElement(), { dataset: {} });
      },
    },
    async fetch(url) {
      throw Error('Unexpected server request ' + url);
    },
  }, 'codex-local-typeset.lilyzono.pages.dev');
  app.editorState.translationMode = 'local';
  app.editorState.files = [new File([png], 'upload.png', { type: png.type })];
  await app.handleProcessSubmit({ preventDefault() {} });
  const readerCtl = app.setupLocalReader();
  fields.get('raw-translation-provider').value = 'local';
  await readerCtl.openLocalFiles([new File([png], '001.png', { type: png.type })], false);
  await fields.get('raw-translate').click();

  assert.deepEqual(recognized, ['upload.png', '001.png']);
  const upload = fields.get('local-typeset-results').children[0];
  const [original, lettering] = fields.get('chapter-reader-pages').children[0].children[0].children;
  const labels = article => Array.from(article.children[0].children[1].children)
    .filter(button => !button.hidden).map(button => button.className === 'page-output-menu' ? button.children[0].textContent : button.textContent);
  assert.deepEqual(labels(upload), ['So sánh', 'Xem ảnh gốc', 'Xuất và lớp ảnh', 'Xử lý từng khối']);
  assert.deepEqual(upload.children[0].children[1].children.find(item => item.children[0]?.textContent === 'Xuất và lớp ảnh').children[1].children.map(button => button.textContent),
    ['Tải PNG', 'Tải PSD', 'Chỉnh lớp ảnh']);
  assert.deepEqual(labels(lettering.children[0]), ['Chỉnh sửa trang', ...labels(upload)]);
  assert.equal(original.hidden, true);
  fields.get('chapter-reader-version').click();
  assert.equal(original.hidden, false);
  assert.equal(lettering.hidden, true);
});


test('counts Google OCR when no readable source exists and skips blank pages', () => {
  const { app, events } = loadFrontend();
  app.trackGoogleTranslation({ ocr_used: false, translation_used: false }, 'editor', 'en');
  app.trackGoogleTranslation({ ocr_used: true, translation_used: false }, 'chapter_reader', 'vi');
  app.trackGoogleTranslation({ ocr_used: true, translation_used: true, translated: 0 }, 'editor', 'en');
  assert.deepEqual(events('lilyzono_ocr').map(event => event.surface), ['chapter_reader', 'editor']);
  assert.deepEqual(events('lilyzono_translation').map(event => event.target_language), ['en']);
});

test('resumes the typesetting session without uploading or repeating finished pages', async () => {
  const responses = [
    [],
    'Không tải được model.',
    [],
  ];
  const read = [];
  const { app, events, fields } = loadFrontend({
    Worker: mockTranslationWorker(image => {
      read.push(image.name);
      return responses.shift();
    }),
    URL: { createObjectURL: file => `blob:${file.name}`, revokeObjectURL() {} },
    async fetch() { assert.fail('Editor translation must not send a request'); },
  }, 'lilyzono.pages.dev');
  const files = ['private-first.png', 'private-blank.png'].map(name => new File(['picture'], name, { type: 'image/png' }));
  Object.assign(app.editorState, { translationMode: 'local', files });
  const submit = { preventDefault() {}, submitter: { id: 'translate-submit-btn' } };

  fields.set('process-all-pages', mockElement());
  fields.get('process-all-pages').setAttribute('aria-pressed', 'true');
  await app.handleProcessSubmit(submit);
  assert.match(fields.get('status-banner').textContent, /2\/2.*Không tải/);
  assert.equal(fields.get('translate-submit-btn').textContent, 'Dịch tiếp');

  await app.handleProcessSubmit(submit);
  assert.equal(fields.get('local-typeset-results').childElementCount, 2);
  assert.equal(fields.get('translate-submit-btn').disabled, false);
  assert.deepEqual(read, [files[0].name, files[1].name, files[1].name]);

});

test('Pages prefers Qwen and serves only validated text', async () => {
  const origin = 'https://lilyzono.pages.dev';
  const source = 'data:image/png;base64,aW1hZ2U=';
  const body = JSON.stringify({ image: source, prompt: 'User-supplied prompt' });
  const request = (requestOrigin, length = Buffer.byteLength(body)) => new Request(origin + '/api/translate/ja-en', {
    method: 'POST',
    headers: { origin: requestOrigin, 'Content-Type': 'application/json', 'Content-Length': String(length) },
    body,
  });
  const { app } = loadFrontend({ Response, URL });
  let calls = 0;
  const env = { TRANSLATION_AI: {
    async run(model, options, runtimeOptions) {
      calls++;
      assert.equal(model, '@cf/qwen/qwen3.8-27b');
      assert.equal(options.messages[0].content[0].image_url.url, source);
      assert.match(options.messages[0].content[1].text, /translate it into natural English/);
      assert.equal(runtimeOptions.rejectIfBusy, true);
      return { choices: [{ message: { content: '```json\n{"dialogue": [], "sfx": [{"ja": "ギィ", "en": "CREAK"}]}\n```' } }] };
    },
  } };
  assert.equal((await app.translateQwenRequest({ request: request('https://other.example'), env })).status, 403);
  assert.equal((await app.translateQwenRequest({ request: request(origin, 7_000_000), env })).status, 413);
  assert.equal(calls, 0);
  const result = await app.translateQwenRequest({ request: request(origin), env });
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await result.json(), { entries: [{ kind: 'sfx', ja: 'ギィ', en: 'CREAK' }], model: 'Qwen 3.8 27B' });
  assert.equal(calls, 1);
});

test('Pages switches models after capacity errors or truncated text and skips a model on cooldown', async () => {
  const origin = 'https://lilyzono.pages.dev';
  const body = JSON.stringify({ image: 'data:image/png;base64,aW1hZ2U=' });
  const request = () => new Request(`${origin}/api/translate/ja-en`, {
    method: 'POST', headers: { origin, 'Content-Type': 'application/json', 'Content-Length': String(body.length) }, body,
  });
  const { app } = loadFrontend({ Response, URL, console: { warn() {} } });
  const calls = [];
  const env = { TRANSLATION_AI: { async run(model) {
    calls.push(model);
    const content = '{"dialogue":[]}';
    if (model.includes('qwen')) throw Object.assign(new Error('Capacity temporarily exceeded'), { code: 3040, status: 429 });
    if (model.includes('gemma')) return { choices: [{ finish_reason: 'length', message: { content } }] };
    return { choices: [{ finish_reason: 'stop', message: { content } }] };
  } } };
  for (let page = 0; page < 2; page++) {
    const result = await app.translateQwenRequest({ request: request(), env });
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { entries: [], model: 'Llama 4 Scout' });
  }
  assert.deepEqual(calls, [
    '@cf/qwen/qwen3.8-27b', '@cf/google/gemma-4-26b-a4b-it', '@cf/meta/llama-4-scout-17b-16e-instruct',
    '@cf/google/gemma-4-26b-a4b-it', '@cf/meta/llama-4-scout-17b-16e-instruct',
  ]);
});

test('Pages stops the chain when Cloudflare reports the shared daily quota is exhausted', async () => {
  const origin = 'https://lilyzono.pages.dev';
  const body = JSON.stringify({ image: 'data:image/png;base64,aW1hZ2U=' });
  const request = () => new Request(`${origin}/api/translate/ja-en`, {
    method: 'POST', headers: { origin, 'Content-Type': 'application/json', 'Content-Length': String(body.length) }, body,
  });
  const { app } = loadFrontend({ Response, URL });
  let calls = 0;
  const env = { TRANSLATION_AI: { async run() {
    calls++;
    throw Object.assign(new Error('Account limited'), { code: 3036 });
  } } };
  for (let page = 0; page < 2; page++) {
    const result = await app.translateQwenRequest({ request: request(), env });
    assert.equal(result.status, 429);
    assert.match((await result.json()).detail, /hạn mức miễn phí chung/);
    assert.ok(Number(result.headers.get('Retry-After')) > 0);
  }
  assert.equal(calls, 1);
});

test('Pages uses the configured Modal endpoint before Workers AI and rejects other destinations', async () => {
  const origin = 'https://lilyzono.pages.dev';
  const image = 'data:image/png;base64,aW1hZ2U=';
  const body = JSON.stringify({ image });
  const request = () => new Request(`${origin}/api/translate/ja-en`, {
    method: 'POST', headers: { origin, 'Content-Type': 'application/json', 'Content-Length': String(body.length) }, body,
  });
  const entry = { kind: 'dialogue', ja: 'こんにちは', en: 'Hello' };
  const model = 'MangaOCR + Hy-MT2 Manga';
  let modalCalls = 0;
  let cloudflareCalls = 0;
  let modalAvailable = true;
  const env = {
    MODAL_TRANSLATION_ORIGIN: 'https://workspace--lilyzono-translation.us-east.modal.run',
    MODAL_PROXY_TOKEN_ID: 'test-key', MODAL_PROXY_TOKEN_SECRET: 'test-secret', LILYZONO_TRANSLATION_TOKEN: 'test-backend-token',
    TRANSLATION_AI: { async run() {
      cloudflareCalls++;
      return { response: '{"dialogue":[]}' };
    } },
  };
  const { app } = loadFrontend({ Response, URL, async fetch(url, options) {
    modalCalls++;
    assert.equal(url.href, `${env.MODAL_TRANSLATION_ORIGIN}/api/translate/ja-en`);
    assert.equal(options.headers.Authorization, 'Bearer test-backend-token');
    assert.equal(options.headers['Modal-Key'], 'test-key');
    assert.equal(options.headers['Modal-Secret'], 'test-secret');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(JSON.parse(options.body), { image });
    return modalAvailable ? Response.json({ entries: [entry], model }) : new Response(null, { status: 429 });
  } });

  const result = await app.translateQwenRequest({ request: request(), env });
  assert.deepEqual(await result.json(), { entries: [entry], model });
  assert.equal(cloudflareCalls, 0);

  modalAvailable = false;
  const fallback = await app.translateQwenRequest({ request: request(), env });
  assert.equal((await fallback.json()).model, 'Qwen 3.8 27B');

  env.MODAL_TRANSLATION_ORIGIN = 'https://outside.test';
  const invalid = await app.translateQwenRequest({ request: request(), env });
  assert.equal((await invalid.json()).model, 'Qwen 3.8 27B');
  assert.equal(modalCalls, 2);
  assert.equal(cloudflareCalls, 2);
});

test('Pages submits one PaddleOCR image and sends one ordered page to Apps Script', async () => {
  const origin = 'https://lilyzono.pages.dev';
  const body = JSON.stringify({ image: 'data:image/png;base64,aW1hZ2U=' });
  const request = () => new Request(`${origin}/api/translate/ja-en`, {
    method: 'POST', headers: { origin, 'Content-Type': 'application/json', 'Content-Length': String(body.length) }, body,
  });
  const jobs = 'https://paddleocr.aistudio-app.com/api/v2/ocr/jobs';
  const scriptUrl = 'https://script.google.com/macros/s/test-script/exec';
  const googleResult = 'https://script.googleusercontent.com/macros/echo?fixture=1';
  const validOcrResult = 'https://example.bj.bcebos.com/result.jsonl';
  const japanesePage = ['右です。', '左です。', '下です。'];
  const englishPage = ['On the right.', 'On the left.', 'Down below.'];
  let resultUrl = validOcrResult;
  let pending = true;
  let cloudflareCalls = 0;
  const calls = [];
  const env = {
    PADDLEOCR_ACCESS_TOKEN: 'test-paddle-token',
    LILYZONO_GOOGLE_TRANSLATE_URL: scriptUrl,
    LILYZONO_GOOGLE_TRANSLATE_TOKEN: 'test-google-token',
    TRANSLATION_AI: { async run() {
      cloudflareCalls++;
      return { response: '{"dialogue":[]}' };
    } },
  };
  const { app } = loadFrontend({ Blob, FormData, Response, URL, atob, setTimeout: queueMicrotask, async fetch(url, options) {
    const destination = String(url);
    calls.push(destination);
    if (destination === jobs) {
      assert.equal(options.headers.Authorization, 'Bearer test-paddle-token');
      assert.equal(options.body.get('model'), 'PP-OCRv6');
      assert.equal(await options.body.get('file').text(), 'image');
      return Response.json({ code: 0, data: { jobId: 'ocrjob-test' } });
    }
    if (destination === `${jobs}/ocrjob-test`) {
      if (pending) {
        pending = false;
        return Response.json({ code: 0, data: { state: 'pending' } });
      }
      return Response.json({ code: 0, data: { state: 'done', resultUrl: { jsonUrl: resultUrl } } });
    }
    if (destination === validOcrResult) {
      assert.equal(options.headers, undefined);
      return Response.json({ result: { ocrResults: [{ prunedResult: {
        rec_texts: ['左です。', '右です。', '下です。', 'Lilyzono'],
        rec_boxes: [[5, 10, 35, 75], [60, 18, 90, 70], [10, 80, 27, 90], [1, 91, 32, 110]],
      } }] } });
    }
    if (destination === scriptUrl) {
      assert.deepEqual(JSON.parse(options.body), { token: 'test-google-token', target: 'en', page: japanesePage });
      return Response.redirect(googleResult, 302);
    }
    if (destination === googleResult) {
      assert.equal(options.body, undefined);
      assert.equal(options.headers, undefined);
      return Response.json({ translations: englishPage });
    }
    assert.fail(`Unexpected destination ${destination}`);
  } });

  const result = await app.translateQwenRequest({ request: request(), env });
  assert.deepEqual(await result.json(), {
    model: 'PaddleOCR + Google Translate',
    entries: japanesePage.map((ja, index) => ({ kind: 'dialogue', ja, en: englishPage[index] })),
  });
  assert.deepEqual(calls, [jobs, `${jobs}/ocrjob-test`, `${jobs}/ocrjob-test`, validOcrResult, scriptUrl, googleResult]);
  assert.equal(cloudflareCalls, 0);

  resultUrl = 'https://example.net/result.jsonl';
  calls.length = 0;
  const fallback = await app.translateQwenRequest({ request: request(), env });
  assert.equal((await fallback.json()).model, 'Qwen 3.8 27B');
  assert.deepEqual(calls, [jobs, `${jobs}/ocrjob-test`]);
  assert.equal(cloudflareCalls, 1);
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

test('Hy-MT3 mode is English-only, uses user-only context and validates region IDs', async () => {
  const requests = [];
  const { app } = loadFrontend({ async browserCompletion(request) {
    requests.push(request);
    return { model: 'hy-mt3', choices: [{ finish_reason: 'stop', message: {
      content: JSON.stringify(requests.length === 1 ? { wrong: 'Thanks!' } : { B001: 'Thanks!' }),
    } }] };
  } });
  const entries = [{ ja: 'ありがとう' }];
  const options = { language: 'en', translationModel: 'hy-mt3', instructions: '凪 → Nagi', pages: [], progress() {} };
  await assert.rejects(app.translateIndexPage(entries, { ...options, language: 'vi' }), /English/);
  assert.equal(requests.length, 0);
  const result = await app.translateIndexPage(entries, options);
  assert.equal(result.entries[0].translation, 'Thanks!');
  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.equal(request.messages.length, 1);
    assert.equal(request.messages[0].role, 'user');
    assert.match(request.messages[0].content, /English/);
    assert.match(request.messages[0].content, /凪 → Nagi/);
    assert.equal(request.temperature, .7);
    assert.equal(request.chat_template_kwargs, undefined);
    assert.deepEqual(Array.from(request.response_format.json_schema.schema.required), ['B001']);
  }
});

test('browser model loading failures never fall back to a server', async () => {
  let requests = 0;
  const { app } = loadFrontend({
    async browserLoad(url) {
      assert.match(url, /tencent\/Hy-MT3-1.8B-GGUF\/resolve\/[0-9a-f]{40}\//);
      throw new Error('Insufficient memory');
    },
    async fetch() { requests++; throw new Error('Unexpected network request'); },
  });
  await assert.rejects(app.translateIndexPage([{ ja: 'こんにちは' }], {
    language: 'en', translationModel: 'hy-mt3', pages: [], progress() {},
  }), /Insufficient memory/);
  assert.equal(requests, 0);
});

test('browser inference serializes jobs, reuses weights and unloads on model switch', async () => {
  const loaded = []; let exits = 0, active = 0, peak = 0;
  const { app } = loadFrontend({
    browserLoad(url) { loaded.push(url); },
    browserExit() { exits++; },
    async browserCompletion() {
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, 5));
      active--;
      return { choices: [] };
    },
  });
  await Promise.all(['hy-mt3', 'hy-mt3', 'index-translate-9b'].map(model => app.browserChat(model, { messages: [] }, () => {})));
  assert.equal(loaded.length, 2);
  assert.match(loaded[0], /Hy-MT3-1.8B-Q4_K_M/);
  assert.match(loaded[1], /Index-Translate-9B.Q4_K_M/);
  assert.equal(exits, 1);
  assert.equal(peak, 1);
});

test('a failed browser generation releases its worker and does not poison retry', async () => {
  let loads = 0, calls = 0, exits = 0;
  const { app } = loadFrontend({
    browserLoad() { loads++; },
    browserExit() { exits++; },
    async browserCompletion() {
      if (++calls === 1) throw new Error('GPU device lost');
      return { choices: [] };
    },
  });
  await assert.rejects(app.browserChat('hy-mt3', { messages: [] }, () => {}), /GPU device lost/);
  await app.browserChat('hy-mt3', { messages: [] }, () => {});
  assert.equal(loads, 2);
  assert.equal(exits, 1);
});

test('browser inference checks isolation before downloading a multi-GB model', async () => {
  let loads = 0;
  const { app } = loadFrontend({ crossOriginIsolated: false, browserLoad() { loads++; } });
  await assert.rejects(app.browserChat('index-translate-9b', { messages: [] }, () => {}), /đa luồng/);
  assert.equal(loads, 0);
});

test('a native GPU crash retries the same cached model on CPU only once', async () => {
  const loads = []; let calls = 0;
  const { app } = loadFrontend({
    browserLoad(url, options) { loads.push({ url, options }); },
    async browserCompletion(request) {
      assert.equal(request.cache_prompt, false);
      if (++calls <= 2) {
        const error = new Error('(ABORT)'); error.name = 'RuntimeError'; throw error;
      }
      return { choices: [] };
    },
  });
  await assert.rejects(app.browserChat('index-translate-9b', { messages: [] }, () => {}), /ABORT/);
  assert.equal(calls, 2);
  assert.equal(loads.length, 2);
  assert.equal(loads[0].url, loads[1].url);
  assert.equal(loads[0].options.n_gpu_layers, undefined);
  assert.equal(loads[1].options.n_gpu_layers, 0);
  await app.browserChat('index-translate-9b', { messages: [] }, () => {});
  assert.equal(loads[2].options.n_gpu_layers, 0);
});

test('setupSharedTranslationSettings syncs browser model selection and Hy-MT3 English lock between editor and raw UI', () => {
  const domFields = new Map();
  const dispatched = [];
  const makeEl = (id, init = {}) => {
    const handlers = {};
    const el = {
      getAttribute() { return null; },
      id,
      value: '',
      hidden: false,
      disabled: false,
      textContent: '',
      options: [],
      addEventListener(type, fn) {
        (handlers[type] ||= []).push(fn);
      },
      dispatchEvent(ev) {
        dispatched.push({ id, type: ev.type });
        for (const fn of handlers[ev.type] || []) fn(ev);
      },
      click() {
        this.dispatchEvent({ type: 'click' });
      },
      replaceChildren(...items) {
        this.options = items;
        this.value = items[0]?.value ?? '';
      },
      ...init,
    };
    domFields.set(id, el);
    return el;
  };
  const tabs = [
    makeEl('script-local-tab', { textContent: 'Index / Hy-MT3' }),
    makeEl('script-file-tab', { textContent: 'Chọn Model xử lý ảnh' }),
    makeEl('script-free-tab', { textContent: 'Google Dịch' }),
  ];
  makeEl('raw-translation-provider', { value: 'local' });
  makeEl('raw-local-model', { value: 'index-translate-9b' });
  makeEl('raw-local-note', { textContent: '' });
  makeEl('raw-target', { value: 'vi' });
  makeEl('raw-translation-guide', { value: '' });
  makeEl('local-model', { value: 'index-translate-9b' });
  makeEl('local-target', { value: 'vi' });
  makeEl('local-guide', { value: '' });
  makeEl('free-target', { value: 'vi' });
  makeEl('free-guide', { value: '' });
  makeEl('hy-mt3-note', { hidden: true });
  makeEl('index-model-note', { hidden: false });
  makeEl('translate-submit-btn', { disabled: false, textContent: '' });
  makeEl('export-ocr-project', { disabled: false });
  makeEl('backend-badge', { textContent: '' });
  makeEl('local-download-text', { hidden: true });
  makeEl('clean-submit-btn', { textContent: '' });
  makeEl('file-target', { disabled: false });

  const { app } = loadFrontend({
    URL,
    Event: class Event { constructor(type) { this.type = type; } },
    document: {
      querySelectorAll: () => tabs,
      getElementById: id => domFields.get(id) ?? makeEl(id),
      addEventListener() {},
      dispatchEvent() {},
    },
  });

  app.editorState.translationMode = 'local';
  app.setupSharedTranslationSettings();
  assert.equal(domFields.get('raw-local-model').value, 'index-translate-9b');
  assert.match(domFields.get('raw-local-note').textContent, /Index-Translate 9B/);

  domFields.get('raw-local-model').value = 'hy-mt3-vi';
  domFields.get('raw-local-model').dispatchEvent({ type: 'change' });
  assert.equal(domFields.get('local-model').value, 'hy-mt3-vi');
  assert.equal(domFields.get('local-target').value, 'vi');
  assert.equal(domFields.get('raw-target').value, 'vi');
  assert.equal(domFields.get('raw-target').disabled, true);
  assert.equal(domFields.get('hy-mt3-vi-note').hidden, false);
  assert.equal(domFields.get('hy-mt3-note').hidden, true);
  assert.equal(domFields.get('index-model-note').hidden, true);
  assert.match(domFields.get('raw-local-note').textContent, /Bergamot EN→VI/);

  domFields.get('raw-local-model').value = 'index-translate-9b';
  domFields.get('raw-local-model').dispatchEvent({ type: 'change' });
  assert.equal(domFields.get('raw-target').disabled, false);
  assert.equal(domFields.get('index-model-note').hidden, false);

  domFields.get('raw-local-model').value = 'hy-mt3';
  domFields.get('raw-local-model').dispatchEvent({ type: 'change' });
  assert.equal(domFields.get('local-model').value, 'hy-mt3');
  assert.equal(domFields.get('local-target').value, 'en');
  assert.equal(domFields.get('raw-target').value, 'en');
  assert.equal(domFields.get('raw-target').disabled, true);
  assert.equal(domFields.get('hy-mt3-note').hidden, false);
  assert.equal(domFields.get('index-model-note').hidden, true);
  assert.match(domFields.get('raw-local-note').textContent, /Hy-MT3 1\.8B · Nhật → English/);

  domFields.get('raw-local-model').value = 'jvr';
  domFields.get('raw-local-model').dispatchEvent({ type: 'change' });
  assert.equal(domFields.get('local-model').value, 'jvr');
  assert.equal(domFields.get('local-target').value, 'vi');
  assert.equal(domFields.get('raw-target').value, 'vi');
  assert.equal(domFields.get('raw-target').disabled, true);
  assert.equal(domFields.get('index-model-note').hidden, true);
  assert.equal(domFields.get('hy-mt3-note').hidden, true);
  assert.match(domFields.get('raw-local-note').textContent, /JVR 7/);
  assert.ok(dispatched.length > 0);
});

test('JVR 7 loads the verified Gemma 4 26B A4B GGUF revision and translates directly into Vietnamese', async () => {
  const loads = [];
  const requests = [];
  const { app } = loadFrontend({
    browserLoad(url, options) { loads.push({ url, context: options.n_ctx }); },
    async browserCompletion(request) {
      requests.push(request);
      return { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ B001: 'Cảm ơn chị!' }) } }] };
    },
  });
  const entries = [{ ja: 'ありがとう' }];
  const options = { language: 'vi', translationModel: 'jvr', pages: [], progress() {} };
  await assert.rejects(app.translateIndexPage(entries, { ...options, language: 'en' }), /chỉ dịch Nhật sang tiếng Việt/);
  assert.equal(loads.length, 0);

  const result = await app.translateIndexPage(entries, options);
  assert.equal(result.entries[0].translation, 'Cảm ơn chị!');
  assert.deepEqual(loads, [{
    url: 'https://huggingface.co/surinatheworld/JVR/resolve/e5167e5aec341e13883a89b2c84c8891be22680c/gemma-4-26B-A4B-it-UD-Q4_K_M.gguf',
    context: 4096,
  }]);
  assert.equal(requests[0].chat_template_kwargs?.enable_thinking, false);
  assert.match(requests[0].messages[0].content, /dịch giả manga Nhật → Việt/);
  assert.deepEqual(Array.from(requests[0].response_format.json_schema.schema.required), ['B001']);
});

test('hy-mt3-vi translates JA->EN via Hy-MT3 then EN->VI locally and preserves English chapter history', async () => {
  const requests = [];
  const enToViCalls = [];
  const { app } = loadFrontend({
    async browserCompletion(request) {
      requests.push(request);
      if (requests.length === 1) {
        return { model: 'hy-mt3', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ B001: 'Good morning!', B002: 'BOOM' }) } }] };
      }
      return { model: 'hy-mt3', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ B001: 'See you tomorrow.' }) } }] };
    },
  });
  const enToVi = async lines => {
    enToViCalls.push(Array.from(lines));
    return lines.map(line => line === 'Good morning!' ? 'Chào buổi sáng!' : line === 'BOOM' ? 'ẦM' : 'Hẹn ngày mai.');
  };

  const page1Entries = [{ ja: 'おはよう', kind: 'dialogue' }, { ja: 'ドーン', kind: 'free_text' }];
  const page1 = await app.translateIndexPage(page1Entries, {
    language: 'vi',
    translationModel: 'hy-mt3-vi',
    pages: [],
    enToVi,
    progress() {},
  });
  assert.deepEqual(Array.from(page1.entries, e => e.translation), ['Chào buổi sáng!', 'ẦM']);
  assert.match(requests[0].messages[0].content, /Off-bubble sound effects or scene text keys: B002/);
  assert.deepEqual(enToViCalls[0], ['Good morning!', 'BOOM']);

  // Simulate session copying styled entries on page1 before calling page2
  const styledCopy = page1.entries.map(e => ({ ...e, fontRole: 'dialogue' }));
  const page2 = await app.translateIndexPage([{ ja: 'また明日', kind: 'dialogue' }], {
    language: 'vi',
    translationModel: 'hy-mt3-vi',
    pages: [{ entries: styledCopy }],
    enToVi,
    progress() {},
  });
  assert.equal(page2.entries[0].translation, 'Hẹn ngày mai.');
  assert.match(requests[1].messages[0].content, /Good morning!/);
  assert.doesNotMatch(requests[1].messages[0].content, /Chào buổi sáng!/);
});

test('inspectBrowserModels recommends hy-mt3-vi on <=8GB devices and clearBrowserModelCache frees cached models', async () => {
  let clearedWllama = false;
  let clearedBergamot = false;
  let exits = 0;
  class FakeCache {
    async list() {
      return [{ name: 'abc_Hy-MT3-1.8B-Q4_K_M.gguf', size: 1_350_000_000, metadata: { originalURL: 'https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF/resolve/02969629feae5b30a9c084179517a5de188f8862/Hy-MT3-1.8B-Q4_K_M.gguf' } }];
    }
    async clear() { clearedWllama = true; }
  }
  const { app } = loadFrontend({
    CacheManager: FakeCache,
    caches: { async delete() { clearedBergamot = true; return true; } },
    navigator: {
      deviceMemory: 8,
      gpu: {},
      hardwareConcurrency: 4,
      storage: { getDirectory() {}, async estimate() { return { quota: 10e9, usage: 2e9 }; } },
    },
    browserLoad(_url, options) {
      return new Promise((_res, rej) => {
        options.signal.addEventListener('abort', () => rej(new Error('Aborted')));
        app.abortBrowserModelDownload();
      });
    },
    browserExit() { exits++; },
  });

  const info = await app.inspectBrowserModels();
  assert.equal(info.recommended, 'hy-mt3-vi');
  assert.equal(info.hasWebGpu, true);
  assert.equal(info.totalBytes, 1_350_000_000);
  assert.deepEqual(Array.from(info.cachedModels), ['hy-mt3']);

  await assert.rejects(app.browserChat('hy-mt3', { messages: [] }, () => {}), /Đã hủy tải/);
  await app.clearBrowserModelCache();
  assert.equal(clearedWllama, true);
  assert.equal(clearedBergamot, true);
  assert.ok(exits >= 0);
});

test('JVR and Lite reject images before loading and send only numbered text to inference', async () => {
  const requests = [];
  const { app } = loadFrontend({
    async browserCompletion(request) {
      requests.push(request);
      return { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ B002: 'Chào chị!' }) } }] };
    },
  });
  for (const translationModel of ['jvr', 'jvr-lite']) {
    await assert.rejects(app.browserChat(translationModel, {
      messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }] }],
    }, () => assert.fail('must not start loading')), /chỉ dịch văn bản/);
    const options = { translationModel, language: 'vi', pages: [], progress() {} };
    const count = requests.length;
    await app.translateIndexPage([{ ja: ' ' }], options);
    assert.equal(requests.length, count);
    const entries = [{ ja: '' }, { ja: 'お姉ちゃんおはよう', kind: 'dialogue', image: 'private-pixels' }];
    const result = await app.translateIndexPage(entries, options);
    assert.equal(result.entries[1].translation, 'Chào chị!');
    assert.equal(requests.length, count + 1);
    const request = requests.at(-1);
    assert.ok(request.messages.every(m => typeof m.content === 'string'));
    assert.deepEqual(JSON.parse(request.messages.at(-1).content), { B002: entries[1].ja });
    assert.doesNotMatch(JSON.stringify(request), /private-pixels/);
  }
});

test('JVR 7 mode uses Gemma 4 non-thinking JSON sampling, Japanese cues, 15-register pronoun lock, drift corrective retry, and blocks romaji SFX & repetition loops', async () => {
  const requests = [];
  const { app } = loadFrontend({
    async browserCompletion(request) {
      requests.push(request);
      if (requests.length === 1) {
        return { model: 'jvr', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ B001: 'Chào chị!', B002: 'Doki' }) } }] };
      }
      if (requests.length === 2) {
        return { model: 'jvr', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ B001: 'Chào chị!', B002: 'THÌNH THỊCH' }) } }] };
      }
      if (requests.length === 3) {
        return { model: 'jvr', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ B001: 'Bên đó sao rồi?' }) } }] };
      }
      return { model: 'jvr', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ B001: 'Em sao rồi?' }) } }] };
    },
  });

  assert.equal(app.isJvrRomajiSfxLeak('Doki'), true);
  assert.equal(app.isJvrRomajiSfxLeak('Shiiin!!'), true);
  assert.equal(app.isJvrRomajiSfxLeak('THÌNH THỊCH'), false);
  const hints = app.lookupJvrSfxHints({ B001: 'おはよう', B002: 'ドキッ' }, ['B002']);
  assert.equal(hints.length, 1);
  assert.match(hints[0], /THÌNH THỊCH/);

  assert.equal(app.hasJvrRepetitionDefect('Tôi tôi tôi không biết'), true);
  assert.equal(app.hasJvrRepetitionDefect('Không, không, không thể nào'), true);
  assert.equal(app.hasJvrRepetitionDefect('Anh ơi anh ơi anh ơi'), true);
  assert.equal(app.hasJvrRepetitionDefect('Tôi không biết tôi không biết'), true);
  assert.equal(app.hasJvrRepetitionDefect('Ààààààà!'), true);
  assert.equal(app.hasJvrRepetitionDefect('tôitôitôitôi'), true);
  assert.equal(app.hasJvrRepetitionDefect('Cái gì cái gì cái gì cái gì cái gì cái gì'), true);
  assert.equal(app.hasJvrRepetitionDefect('Từ từ thôi!'), false);
  assert.equal(app.hasJvrRepetitionDefect('RÀO RÀO'), false);
  assert.equal(app.hasJvrRepetitionDefect('ẦM ẦM ẦM'), false);
  assert.equal(app.hasJvrRepetitionDefect('Đi đi!'), false);
  assert.equal(
    app.hasJvrPageRepetitionDefect(
      { B001: 'Tôi không hiểu đâu', B002: 'Tôi không hiểu đâu', B003: 'Tôi không hiểu đâu' },
      { B001: 'あ', B002: 'い', B003: 'う' },
    ),
    true,
  );
  assert.equal(app.cleanJvrTranslationText('  "Xin chào......"  '), 'Xin chào…');

  const jaCues = app.detectJvrJaPronounCues({
    B001: 'お姉ちゃん、そっちは大丈夫？',
    B002: 'お前も先輩に挨拶しろ',
    B003: '陛下のお通りだ',
  });
  assert.ok(jaCues.some(c => c.includes('chị – em')));
  assert.ok(jaCues.some(c => c.includes('そっち/こっち')));
  assert.ok(jaCues.some(c => c.includes('お前')));
  assert.ok(jaCues.some(c => c.includes('陛下')));

  const page1Entries = [{ ja: 'お姉ちゃんおはよう', kind: 'dialogue' }, { ja: 'ドキッ', kind: 'free_text' }];
  await assert.rejects(app.translateIndexPage(page1Entries, {
    language: 'en',
    translationModel: 'jvr',
    pages: [],
    progress() {},
  }), /tiếng Việt/);
  assert.equal(requests.length, 0);

  const page1 = await app.translateIndexPage(page1Entries, {
    language: 'vi',
    translationModel: 'jvr',
    instructions: '先輩 → chị',
    pages: [],
    progress() {},
  });
  assert.equal(requests.length, 2);
  assert.deepEqual(Array.from(page1.entries, e => e.translation), ['Chào chị!', 'THÌNH THỊCH']);
  assert.equal(requests[0].temperature, 0.0);
  assert.equal(requests[0].top_p, 0.9);
  assert.equal(requests[0].top_k, 64);
  assert.equal(requests[0].penalty_repeat, 1.0);
  assert.equal(requests[0].chat_template_kwargs?.enable_thinking, false);
  assert.equal(requests[1].temperature, 0.15);
  assert.equal(requests[1].penalty_repeat, 1.05);
  assert.equal(requests[1].penalty_last_n, 96);
  assert.equal(requests[1].chat_template_kwargs?.enable_thinking, false);
  assert.equal(requests[1].messages[0].role, 'system');
  assert.match(requests[1].messages[0].content, /Vietnamese/);
  assert.match(requests[1].messages[0].content, /\[JVR SFX Lexicon Hints\]/);
  assert.match(requests[1].messages[0].content, /\[Japanese Pronoun & Address Cues\]/);
  assert.match(requests[1].messages[0].content, /THÌNH THỊCH/);

  const prevPage = {
    entries: [
      { ja: '姉さん', translation: 'Chị ơi đợi em với!' },
    ],
  };
  assert.ok(app.detectJvrPronounDrift([prevPage], { B001: 'Bạn sao thế?' }, { B001: 'どうした？' }));
  const page2 = await app.translateIndexPage([{ ja: 'そっちは？', kind: 'dialogue' }], {
    language: 'vi',
    translationModel: 'jvr',
    pages: [prevPage],
    progress() {},
  });
  assert.equal(page2.entries[0].translation, 'Em sao rồi?');
  assert.equal(requests.length, 4);
  assert.match(requests[2].messages[0].content, /\[Active Pronoun Lock\]/);
  assert.match(requests[2].messages[0].content, /chị – em/);
  assert.match(requests[3].messages[0].content, /\[Correction\]/);
  assert.equal(requests[2].messages.some(m => m.role === 'assistant'), true);
});

test('JVR v2.5 classifies SelfName, catches hyphenated stutters & tai-ha/ta-nguoi drift, and salvages repaired outputs', async () => {
  let calls = 0;
  const { app } = loadFrontend({
    async browserCompletion() {
      calls++;
      return {
        model: 'jvr',
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ B001: 'Tôi tôi tôi không biết' }) } }],
      };
    },
  });

  assert.equal(
    app.classifyJvrPronounRegisters(['Mẹ ơi, hôm nay bé Hana được giải nhất!']).includes('self-name'),
    true,
  );
  assert.equal(
    app.classifyJvrPronounRegisters(['Cậu bé chạy nhanh quá!', 'Cô bé đó giỏi lắm!']).includes('self-name'),
    false,
  );

  const cues = app.detectJvrJaPronounCues({
    B001: 'お嬢様、お義兄さんが来ました',
    B002: 'あいつは逃げたぞ',
  });
  assert.ok(cues.some(c => c.includes('tiểu thư')));
  assert.ok(cues.some(c => c.includes('anh rể')));
  assert.ok(cues.some(c => c.includes('thằng đó')));

  assert.ok(app.detectJvrPronounDrift(
    [{ entries: [{ ja: '諸君', translation: 'Tại hạ đa tạ các hạ đã chỉ điểm.' }] }],
    { B001: 'Bạn sao thế?' },
    { B001: 'どうした？' },
  ));
  assert.ok(app.detectJvrPronounDrift(
    [{ entries: [{ ja: '我', translation: 'Ta cho ngươi một cơ hội.' }] }],
    { B001: 'Bạn đi đi!' },
    { B001: '行け！' },
  ));

  assert.equal(app.hasJvrRepetitionDefect('đ-đ-đ-đợi đã!'), true);
  assert.equal(app.hasJvrRepetitionDefect('k-k-k-không phải!'), true);
  assert.equal(app.hasJvrRepetitionDefect('Đ-Đâu phải!'), false);
  assert.equal(app.hasJvrRepetitionDefect('Ha ha ha!', 'わはは！'), false);

  assert.equal(app.repairJvrTranslationText('Tôi tôi tôi không biết'), 'Tôi không biết');
  assert.equal(app.repairJvrTranslationText('Không, không, không thể nào'), 'Không thể nào');
  assert.equal(app.repairJvrTranslationText('Àààààà!'), 'Ààà!');
  assert.equal(app.repairJvrTranslationText('tôitôitôitôi'), 'tôi');
  assert.equal(app.repairJvrTranslationText('Chị ở đây với em, chị ở đây với em'), 'Chị ở đây với em');
  assert.equal(app.repairJvrTranslationText('Từ từ thôi!'), 'Từ từ thôi!');
  assert.equal(app.repairJvrTranslationText('Đ-Đâu phải!'), 'Đ-Đâu phải!');
  assert.equal(app.repairJvrTranslationText('Ha ha ha!', 'ハハハ'), 'Ha ha ha!');

  const salvaged = await app.translateIndexPage([{ ja: 'わからない', kind: 'dialogue' }], {
    language: 'vi',
    translationModel: 'jvr',
    pages: [],
    progress() {},
  });
  assert.equal(calls, 3);
  assert.equal(salvaged.entries[0].translation, 'Tôi không biết');

  assert.equal(
    app.checkedLines({ B001: "Cậu đến rồi chứ?','B003':'Ừ." }, ['B001'], true, { B001: '来たの？' }),
    undefined,
  );
  assert.equal(
    app.checkedLines({ B001: 'Là 蒼穹石 đấy' }, ['B001'], true, { B001: '蒼穹石だ' }),
    undefined,
  );
});

test('JVR v3 blocks English leaks, romaji interjections, bridged near-repeats, and enforces direct honorific/toi drift checks', () => {
  const { app } = loadFrontend({});

  assert.equal(
    app.hasJvrEnglishLeak('Sera, the Lam Khung Thạch should be sleeping deep inside this ruin.'),
    true,
  );
  assert.equal(
    app.hasJvrEnglishLeak('Sera, Lam Khung Thạch hẳn đang ngủ sâu trong phế tích này.'),
    false,
  );
  assert.equal(app.hasJvrRomajiDialogueLeak('Yaba, phải chạy nhanh lên!'), true);
  assert.equal(app.hasJvrRomajiDialogueLeak('Nguy rồi, phải chạy nhanh lên!'), false);

  assert.equal(
    app.hasJvrRepetitionDefect('Thầy ơi, kiểu kiếm hôm nay của hôm nay thế nào vậy!'),
    true,
  );
  assert.equal(
    app.repairJvrTranslationText('Thầy ơi, kiểu kiếm hôm nay của hôm nay thế nào vậy!'),
    'Thầy ơi, kiểu kiếm hôm nay thế nào vậy!',
  );

  // Single-anchor Chị ơi + そっち literal 'bên đó' drift (eval-hospital/p3 pattern)
  assert.ok(app.detectJvrPronounDrift(
    [{ entries: [{ ja: 'お姉ちゃん', translation: 'Chị ơi, ở đây nhé.' }] }],
    { B001: 'Cảm thấy đau à, có lẽ là bên đó chứ?' },
    { B001: '痛かったの、もしかしてそっち？' },
  ));
  // Standalone "tôi" in anh-em / chau-chu-bac-co scenes
  assert.ok(app.detectJvrPronounDrift(
    [{ entries: [{ ja: '兄ちゃん', translation: 'Em xin lỗi anh nhé.' }] }],
    { B001: 'Tôi không sao đâu.' },
    { B001: '大丈夫だから。' },
  ));
  // Direct Japanese honorific anchors & sibling clash
  assert.ok(app.detectJvrPronounDrift(
    [],
    { B001: 'Ngài ơi, sứ giả đến rồi.' },
    { B001: '陛下、使者が参りました。' },
  ));
  assert.ok(app.detectJvrPronounDrift(
    [],
    { B001: 'Thầy ơi, con tập xong rồi.' },
    { B001: '師匠、終わりました！' },
  ));
  assert.ok(app.detectJvrPronounDrift(
    [],
    { B001: 'Chị ơi đợi nhé!', B002: 'Ừ, tớ sẽ đợi ở đây.' },
    { B001: 'お姉ちゃん待って！', B002: 'うん、ここで待ってるよ。' },
  ));
});

test('installBrowserModel downloads pinned JVR 7 weights (~15.8 GB) to OPFS without WASM load, and browserChat loads with n_ctx 4096', async () => {
  const downloadedUrls = [];
  const loadedUrls = [];
  const loadOptions = [];
  const messages = [];
  let chatCalls = 0;
  class FakeModelManager {
    async getModelOrDownload(source, options) {
      downloadedUrls.push(source.url);
      options.progressCallback?.({ loaded: 8_500_000_000, total: 16_947_541_728 });
      return { url: source.url };
    }
  }
  const { app } = loadFrontend({
    ModelManager: FakeModelManager,
    browserLoad(url, options) {
      loadedUrls.push(url);
      loadOptions.push(options);
    },
    async browserCompletion() {
      chatCalls++;
      return { choices: [] };
    },
  });

  await app.installBrowserModel('jvr', msg => messages.push(msg));
  assert.equal(downloadedUrls.length, 1);
  assert.equal(loadedUrls.length, 0);
  assert.equal(downloadedUrls[0], 'https://huggingface.co/surinatheworld/JVR/resolve/e5167e5aec341e13883a89b2c84c8891be22680c/gemma-4-26B-A4B-it-UD-Q4_K_M.gguf');
  assert.ok(messages.some(m => m.includes('JVR')));

  await app.browserChat('jvr', { messages: [] }, () => {});
  assert.equal(loadedUrls.length, 1);
  assert.equal(loadOptions[0].n_ctx, 4096);
  assert.equal(chatCalls, 1);
});

test('setupSharedTranslationSettings syncs JVR tab, locks Vietnamese, and toggles Install/Clear buttons by cache state', async () => {
  const domFields = new Map();
  let tabClicks = 0;
  let cachedList = [];
  class FakeCache {
    async list() { return cachedList; }
    async clear() { cachedList = []; }
  }
  class FakeModelManager {
    async getModelOrDownload(source) {
      cachedList = [{ name: 'abc_gemma-4-26B-A4B-it-UD-Q4_K_M.gguf', size: 16_947_541_728, metadata: { originalURL: source.url } }];
      return { url: source.url };
    }
  }
  const makeEl = (id, init = {}) => {
    const handlers = {};
    const el = {
      id,
      value: '',
      hidden: false,
      disabled: false,
      textContent: '',
      options: [],
      addEventListener(type, fn) { (handlers[type] ||= []).push(fn); },
      dispatchEvent(ev) { for (const fn of handlers[ev.type] || []) fn(ev); },
      click() { this.dispatchEvent({ type: 'click' }); },
      replaceChildren(...items) { this.options = items; this.value = items[0]?.value ?? ''; },
      ...init,
    };
    domFields.set(id, el);
    return el;
  };
  const tabs = [
    makeEl('script-local-tab', { textContent: 'Index / Hy-MT3' }),
    makeEl('script-file-tab', { textContent: 'Chọn Model xử lý ảnh' }),
    makeEl('script-free-tab', { textContent: 'Google Dịch' }),
    makeEl('script-jvr-tab', { textContent: 'JVR' }),
  ];
  for (const [id, init] of [
    ['raw-translation-provider', { value: 'local' }],
    ['raw-local-model', { value: 'index-translate-9b' }],
    ['raw-local-note', { textContent: '' }],
    ['raw-jvr-note', { textContent: '', hidden: true }],
    ['raw-target', { value: 'en' }],
    ['raw-translation-guide', { value: '' }],
    ['local-model', { value: 'index-translate-9b' }],
    ['local-target', { value: 'en' }],
    ['local-guide', { value: '' }],
    ['jvr-guide', { value: '' }],
    ['jvr-install-model', { hidden: false, disabled: false }],
    ['jvr-cancel-model', { hidden: true }],
    ['jvr-clear-models', { hidden: true }],
    ['jvr-model-storage', { textContent: '' }],
    ['free-target', { value: 'vi' }],
    ['free-guide', { value: '' }],
    ['hy-mt3-vi-note', { hidden: true }],
    ['hy-mt3-note', { hidden: true }],
    ['index-model-note', { hidden: false }],
  ]) makeEl(id, init);

  let docListeners = {};
  const { app } = loadFrontend({
    CacheManager: FakeCache,
    ModelManager: FakeModelManager,
    Event: class Event { constructor(type) { this.type = type; } },
    document: {
      querySelectorAll: () => tabs,
      getElementById: id => domFields.get(id) ?? makeEl(id),
      addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); },
      dispatchEvent(ev) { for (const fn of docListeners[ev.type] || []) fn(ev); },
    },
  });

  domFields.get('script-jvr-tab').addEventListener('click', () => {
    tabClicks++;
    app.editorState.translationMode = 'jvr';
    for (const fn of docListeners.translationmodechange || []) fn();
  });

  app.editorState.translationMode = 'local';
  app.setupSharedTranslationSettings();
  await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(domFields.get('raw-translation-provider').options.map(o => o.value), ['local', 'file', 'free', 'jvr']);

  domFields.get('raw-translation-provider').value = 'jvr';
  domFields.get('raw-translation-provider').dispatchEvent({ type: 'change' });
  assert.equal(tabClicks, 1);
  assert.match(domFields.get('raw-jvr-note').textContent, /JVR 7/);
  assert.equal(domFields.get('raw-target').value, 'vi');
  assert.equal(domFields.get('raw-target').disabled, true);
  assert.equal(domFields.get('jvr-install-model').hidden, false);
  assert.equal(domFields.get('jvr-clear-models').hidden, true);
  assert.match(domFields.get('jvr-model-storage').textContent, /Chưa cài/);

  domFields.get('jvr-guide').value = '先輩 → chị';
  domFields.get('jvr-guide').dispatchEvent({ type: 'input' });
  assert.equal(domFields.get('raw-translation-guide').value, '先輩 → chị');

  domFields.get('jvr-install-model').click();
  await new Promise(r => setTimeout(r, 15));
  assert.equal(domFields.get('jvr-install-model').hidden, true);
  assert.equal(domFields.get('jvr-clear-models').hidden, false);
  assert.match(domFields.get('jvr-model-storage').textContent, /Đã cài sẵn/);
});

test('JVR 7 Lite (~4.2 GB E4B QAT) loads pinned GGUF, translates with non-thinking schema, and syncs version picker', async () => {
  const downloadedUrls = [];
  const loadedUrls = [];
  const loadOptions = [];
  const requests = [];
  class FakeModelManager {
    async getModelOrDownload(source, options) {
      downloadedUrls.push(source.url);
      options.progressCallback?.({ loaded: 2_100_000_000, total: 4_215_695_776 });
      return { url: source.url };
    }
  }
  const { app } = loadFrontend({
    ModelManager: FakeModelManager,
    browserLoad(url, options) {
      loadedUrls.push(url);
      loadOptions.push(options);
    },
    async browserCompletion(request) {
      requests.push(request);
      return { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ B001: 'Cảm ơn chị!' }) } }] };
    },
  });

  await app.installBrowserModel('jvr-lite', () => {});
  assert.equal(
    downloadedUrls[0],
    'https://huggingface.co/surinatheworld/JVR/resolve/92f7a49bcf7a7faa40a236ff6437900aad655590/gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf',
  );
  assert.equal(loadedUrls.length, 0);

  const entries = [{ ja: 'ありがとう' }];
  await assert.rejects(
    app.translateIndexPage(entries, { language: 'en', translationModel: 'jvr-lite', pages: [], progress() {} }),
    /JVR 7 Lite chỉ dịch Nhật sang tiếng Việt/,
  );
  await assert.rejects(
    app.translateIndexPage(entries, { language: 'vi', sourceLang: 'ko', translationModel: 'jvr-lite', pages: [], progress() {} }),
    /JVR 7 Lite chỉ hỗ trợ truyện tiếng Nhật/,
  );

  const result = await app.translateIndexPage(entries, { language: 'vi', translationModel: 'jvr-lite', pages: [], progress() {} });
  assert.equal(result.entries[0].translation, 'Cảm ơn chị!');
  assert.deepEqual(loadedUrls, [
    'https://huggingface.co/surinatheworld/JVR/resolve/92f7a49bcf7a7faa40a236ff6437900aad655590/gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf',
  ]);
  assert.equal(loadOptions[0].n_ctx, 4096);
  assert.equal(requests[0].chat_template_kwargs?.enable_thinking, false);

  const domFields = new Map();
  let cachedList = [];
  class FakeCache {
    async list() { return cachedList; }
    async clear() { cachedList = []; }
  }
  const makeEl = (id, init = {}) => {
    const handlers = {};
    const el = {
      id,
      value: '',
      hidden: false,
      disabled: false,
      textContent: '',
      options: [],
      addEventListener(type, fn) { (handlers[type] ||= []).push(fn); },
      dispatchEvent(ev) { for (const fn of handlers[ev.type] || []) fn(ev); },
      click() { this.dispatchEvent({ type: 'click' }); },
      replaceChildren(...items) { this.options = items; this.value = items[0]?.value ?? ''; },
      ...init,
    };
    domFields.set(id, el);
    return el;
  };
  const tabs = [
    makeEl('script-local-tab', { textContent: 'Index / Hy-MT3' }),
    makeEl('script-free-tab', { textContent: 'Google Dịch' }),
    makeEl('script-jvr-tab', { textContent: 'JVR' }),
  ];
  for (const [id, init] of [
    ['raw-translation-provider', { value: 'jvr' }],
    ['raw-local-model', { value: 'index-translate-9b' }],
    ['raw-jvr-model', { value: 'jvr-lite' }],
    ['raw-jvr-model-field', { hidden: true }],
    ['raw-jvr-note', { textContent: '', hidden: false }],
    ['raw-target', { value: 'vi' }],
    ['raw-translation-guide', { value: '' }],
    ['local-model', { value: 'index-translate-9b' }],
    ['local-target', { value: 'vi' }],
    ['local-guide', { value: '' }],
    ['jvr-model', { value: 'jvr-lite' }],
    ['jvr-model-note', { textContent: '' }],
    ['jvr-guide', { value: '' }],
    ['jvr-install-model', { hidden: false, disabled: false }],
    ['jvr-cancel-model', { hidden: true }],
    ['jvr-clear-models', { hidden: true }],
    ['jvr-model-storage', { textContent: '' }],
    ['free-target', { value: 'vi' }],
    ['free-guide', { value: '' }],
    ['hy-mt3-vi-note', { hidden: true }],
    ['hy-mt3-note', { hidden: true }],
    ['index-model-note', { hidden: false }],
  ]) makeEl(id, init);

  const ui = loadFrontend({
    CacheManager: FakeCache,
    Event: class Event { constructor(type) { this.type = type; } },
    document: {
      querySelectorAll: () => tabs,
      getElementById: id => domFields.get(id) ?? makeEl(id),
      addEventListener() {},
      dispatchEvent() {},
    },
  });
  ui.app.editorState.translationMode = 'jvr';
  ui.app.setupSharedTranslationSettings();
  await new Promise(r => setTimeout(r, 10));

  assert.equal(domFields.get('raw-jvr-model-field').hidden, false);
  assert.match(domFields.get('jvr-model-note').textContent, /4,2 GB/);
  assert.match(domFields.get('raw-jvr-note').textContent, /4,2 GB/);
  assert.match(domFields.get('jvr-model-storage').textContent, /4,2 GB/);

  domFields.get('raw-jvr-model').value = 'jvr';
  domFields.get('raw-jvr-model').dispatchEvent({ type: 'change' });
  assert.equal(domFields.get('jvr-model').value, 'jvr');
  assert.match(domFields.get('jvr-model-note').textContent, /15,8 GB/);
  assert.match(domFields.get('raw-jvr-note').textContent, /15,8 GB/);
  assert.match(domFields.get('jvr-model-storage').textContent, /15,8 GB/);
});

test('translateWithApiKey supports Gemini with x-goog-api-key header, AQ AI Studio vs Vertex routing, deprecated 404 fallback, 503 retry, thought filtering, and detailed 403 errors', async () => {
  const calls = [];
  const { app } = loadFrontend({
    setTimeout: fn => fn(),
    async fetch(url, init) {
      calls.push({ url, init });
      const idx = calls.length;
      if (idx === 1) {
        return new Response(JSON.stringify({
          candidates: [{ content: { parts: [{ text: '```json\n{"B001":"Chào chị!","B002":"Doki"}\n```' }] } }],
        }));
      }
      if (idx === 2) {
        return new Response(JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ B001: 'Chào chị!', B002: 'THÌNH THỊCH' }) }] } }],
        }));
      }
      if (idx === 3) {
        return new Response(JSON.stringify({
          candidates: [{ content: { parts: [{ thought: true, text: '{"B001":"wrong"}' }, { text: JSON.stringify({ B001: 'Em đây ạ.' }) }] } }],
        }));
      }
      if (idx === 4) {
        return new Response(JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ B001: 'Cảm ơn nhé!' }) }] } }],
        }));
      }
      if (idx === 5) {
        return new Response(JSON.stringify({ error: { message: 'API key not valid' } }), { status: 400 });
      }
      if (idx === 6 || idx === 7) {
        return new Response(JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ B001: 'Được rồi!' }) }] } }],
        }));
      }
      if (idx === 8) {
        return new Response(JSON.stringify({
          error: {
            code: 404,
            message: 'This model models/gemini-2.5-flash is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite.',
          },
        }), { status: 404 });
      }
      if (idx === 9) {
        return new Response(JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ B001: 'Đúng rồi!' }) }] } }],
        }));
      }
      if (idx === 10) {
        return new Response(JSON.stringify({ error: { message: 'Temporary overload' } }), { status: 503 });
      }
      if (idx === 11) {
        return new Response(JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ B001: 'Ổn rồi!' }) }] } }],
        }));
      }
      if (idx === 12) {
        return new Response(JSON.stringify({ error: { message: 'API key restricted' } }), { status: 403 });
      }
      return new Response(JSON.stringify({ error: { message: 'API key restricted' } }), { status: 403 });
    },
  });

  const config = { provider: 'gemini', apiKey: 'AIzaTestKey123', model: 'gemini-3.5-flash-lite' };
  const page1Entries = [{ ja: 'お姉ちゃんおはよう', kind: 'dialogue' }, { ja: 'ドキッ', kind: 'free_text' }];
  const page1 = await app.translateWithApiKey(page1Entries, {
    language: 'vi',
    instructions: '先輩 → chị',
    pages: [],
    config,
    progress() {},
  });

  assert.equal(calls.length, 2);
  assert.deepEqual(Array.from(page1.entries, e => e.translation), ['Chào chị!', 'THÌNH THỊCH']);
  assert.equal(calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
  assert.equal(calls[0].init.headers['x-goog-api-key'], 'AIzaTestKey123');
  assert.equal(calls[0].init.credentials, 'omit');
  const body1 = JSON.parse(calls[0].init.body);
  assert.match(body1.systemInstruction.parts[0].text, /THÌNH THỊCH/);

  const page2 = await app.translateWithApiKey([{ ja: 'こっちだ', kind: 'dialogue' }], {
    language: 'vi',
    pages: [{ entries: [{ ja: '姉さん', translation: 'Chị ơi đợi em với!' }] }],
    config,
    progress() {},
  });
  assert.equal(page2.entries[0].translation, 'Em đây ạ.');
  const body2 = JSON.parse(calls[2].init.body);
  assert.match(body2.systemInstruction.parts[0].text, /\[Active Pronoun Lock\]/);
  assert.match(body2.systemInstruction.parts[0].text, /chị – em/);
  assert.equal(body2.contents.length, 3);

  const aiStudioAqPage = await app.translateWithApiKey([{ ja: 'ありがとう', kind: 'dialogue' }], {
    language: 'vi',
    pages: [],
    config: { provider: 'gemini', apiKey: 'AQ.AiStudioTestKey123', model: 'gemini-3.5-flash-lite' },
    progress() {},
  });
  assert.equal(aiStudioAqPage.entries[0].translation, 'Cảm ơn nhé!');
  assert.equal(calls.length, 4);
  assert.equal(calls[3].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
  assert.equal(calls[3].init.headers['x-goog-api-key'], 'AQ.AiStudioTestKey123');

  const vertexPage1 = await app.translateWithApiKey([{ ja: 'いいよ', kind: 'dialogue' }], {
    language: 'vi',
    pages: [],
    config: { provider: 'gemini', apiKey: 'AQ.VertexTestKey123', model: 'gemini-3.5-flash-lite' },
    progress() {},
  });
  assert.equal(vertexPage1.entries[0].translation, 'Được rồi!');
  assert.equal(calls[4].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
  assert.equal(calls[5].url, 'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.5-flash-lite:generateContent');
  assert.equal(calls[5].init.headers['x-goog-api-key'], 'AQ.VertexTestKey123');

  const vertexPage2 = await app.translateWithApiKey([{ ja: 'いいよ', kind: 'dialogue' }], {
    language: 'vi',
    pages: [],
    config: { provider: 'gemini', apiKey: 'AQ.VertexTestKey123', model: 'gemini-3.5-flash-lite' },
    progress() {},
  });
  assert.equal(vertexPage2.entries[0].translation, 'Được rồi!');
  assert.equal(calls.length, 7);
  assert.equal(calls[6].url, 'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.5-flash-lite:generateContent');

  const deprecatedFallbackPage = await app.translateWithApiKey([{ ja: '本当？', kind: 'dialogue' }], {
    language: 'vi',
    pages: [],
    config: { provider: 'gemini', apiKey: 'AQ.AiStudioTestKey123', model: 'gemini-2.5-flash' },
    progress() {},
  });
  assert.equal(deprecatedFallbackPage.entries[0].translation, 'Đúng rồi!');
  assert.equal(calls[7].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
  assert.equal(calls[8].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');

  const retry503Page = await app.translateWithApiKey([{ ja: '大丈夫', kind: 'dialogue' }], {
    language: 'vi',
    pages: [],
    config: { provider: 'gemini', apiKey: 'AQ.AiStudioTestKey123', model: 'gemini-3.5-flash-lite' },
    progress() {},
  });
  assert.equal(retry503Page.entries[0].translation, 'Ổn rồi!');
  assert.equal(calls.length, 11);

  await assert.rejects(app.translateWithApiKey([{ ja: 'だめ', kind: 'dialogue' }], {
    language: 'vi',
    pages: [],
    config: { provider: 'gemini', apiKey: 'AIzaRestrictedKey', model: 'gemini-3.5-flash-lite' },
    progress() {},
  }), /403.*API key restricted/);
});

test('translateWithApiKey supports OpenAI-compatible 400 fallback, Claude direct browser header, and HTTP 401/429/missing-key errors', async () => {
  const { app } = loadFrontend({
    URL,
    async fetch(url, init) {
      if (url.includes('/chat/completions')) {
        const parsed = JSON.parse(init.body);
        if (parsed.response_format) {
          return new Response(JSON.stringify({ error: { message: 'response_format unsupported' } }), { status: 400 });
        }
        return new Response(JSON.stringify({
          choices: [{ message: { content: 'Here is the translation:\n{"B001":"Xin chào!"}' } }],
        }));
      }
      if (url === 'https://api.anthropic.com/v1/messages') {
        assert.equal(init.headers['x-api-key'], 'sk-ant-123');
        assert.equal(init.headers['anthropic-dangerous-direct-browser-access'], 'true');
        if (init.headers['x-api-key'] === 'sk-ant-123' && JSON.parse(init.body).model === 'rate-limit-test') {
          return new Response('{}', { status: 429 });
        }
        if (JSON.parse(init.body).model === 'bad-key-test') {
          return new Response('{}', { status: 401 });
        }
        return new Response(JSON.stringify({ content: [{ type: 'text', text: '{"B001":"Hello!"}' }] }));
      }
      throw new Error('Unexpected URL ' + url);
    },
  });

  assert.throws(() => app.validateApiKeyConfig({ provider: 'openai', apiKey: '   ', model: 'gpt-4o-mini' }), /Chưa nhập API Key/);
  assert.throws(() => app.validateApiKeyConfig({ provider: 'custom', apiKey: 'sk-1', model: 'm', baseUrl: 'http://evil.example/v1' }), /https:\/\//);

  const customResult = await app.translateWithApiKey([{ ja: 'こんにちは', kind: 'dialogue' }], {
    language: 'vi',
    pages: [],
    config: { provider: 'custom', apiKey: 'sk-local', model: 'my-model', baseUrl: 'http://127.0.0.1:8080/v1' },
    progress() {},
  });
  assert.equal(customResult.entries[0].translation, 'Xin chào!');

  const claudeResult = await app.translateWithApiKey([{ ja: 'こんにちは', kind: 'dialogue' }], {
    language: 'en',
    pages: [],
    config: { provider: 'claude', apiKey: 'sk-ant-123', model: 'claude-sonnet-4-20250514' },
    progress() {},
  });
  assert.equal(claudeResult.entries[0].translation, 'Hello!');

  await assert.rejects(app.translateWithApiKey([{ ja: 'こんにちは', kind: 'dialogue' }], {
    language: 'en',
    pages: [],
    config: { provider: 'claude', apiKey: 'sk-ant-123', model: 'rate-limit-test' },
    progress() {},
  }), /429/);

  await assert.rejects(app.translateWithApiKey([{ ja: 'こんにちは', kind: 'dialogue' }], {
    language: 'en',
    pages: [],
    config: { provider: 'claude', apiKey: 'sk-ant-123', model: 'bad-key-test' },
    progress() {},
  }), /401/);
});

test('translateWithApiKey retries transient 429/529 with Retry-After and inferenceWeights validates downloads', async () => {
  let claudeAttempts = 0;
  let openaiAttempts = 0;
  let badKeyAttempts = 0;
  const { app: apiApp } = loadFrontend({
    URL,
    async fetch(url, init) {
      const parsed = JSON.parse(init.body);
      if (url === 'https://api.anthropic.com/v1/messages') {
        if (parsed.model === 'bad-key') {
          badKeyAttempts++;
          return new Response('{}', { status: 401 });
        }
        claudeAttempts++;
        if (claudeAttempts === 1) {
          return new Response(JSON.stringify({ error: { message: 'overloaded' } }), {
            status: 529,
            headers: { 'Retry-After': '0' },
          });
        }
        return new Response(JSON.stringify({ content: [{ type: 'text', text: '{"B001":"Xin chào!"}' }] }));
      }
      if (url.includes('/chat/completions')) {
        openaiAttempts++;
        if (openaiAttempts === 1) {
          return new Response('{}', { status: 429, headers: { 'Retry-After': '0' } });
        }
        return new Response(JSON.stringify({ choices: [{ message: { content: '{"B001":"Chào!"}' } }] }));
      }
      throw new Error('Unexpected URL ' + url);
    },
  });

  const claudeRecovered = await apiApp.translateWithApiKey([{ ja: 'おはよう', kind: 'dialogue' }], {
    language: 'vi',
    pages: [],
    config: { provider: 'claude', apiKey: 'sk-ant-123', model: 'claude-sonnet-4-20250514' },
    progress() {},
  });
  assert.equal(claudeRecovered.entries[0].translation, 'Xin chào!');
  assert.equal(claudeAttempts, 2);

  const openaiRecovered = await apiApp.translateWithApiKey([{ ja: 'おはよう', kind: 'dialogue' }], {
    language: 'vi',
    pages: [],
    config: { provider: 'openai', apiKey: 'sk-test', model: 'gpt-4o-mini' },
    progress() {},
  });
  assert.equal(openaiRecovered.entries[0].translation, 'Chào!');
  assert.equal(openaiAttempts, 2);

  await assert.rejects(apiApp.translateWithApiKey([{ ja: 'おはよう', kind: 'dialogue' }], {
    language: 'vi',
    pages: [],
    config: { provider: 'claude', apiKey: 'sk-ant-123', model: 'bad-key' },
    progress() {},
  }), /401/);
  assert.equal(badKeyAttempts, 1);

  assert.equal(apiApp.BROWSER_MODELS['index-translate-9b'].sizeLabel, '~5,8 GB');

  // inferenceWeights: retry 503 with Retry-After, reject truncated Content-Length, serve verified cache
  const cacheStore = new Map();
  let weightAttempt = 0;
  const validPayload = Uint8Array.from([1, 2, 3, 4]);
  const { app: weightsApp } = loadFrontend({
    Response,
    caches: {
      open: async () => ({
        match: async key => cacheStore.get(key) ?? null,
        put: async (key, response) => cacheStore.set(key, response),
        delete: async key => cacheStore.delete(key),
      }),
    },
    async fetch() {
      weightAttempt++;
      if (weightAttempt === 1) {
        return new Response('busy', { status: 503, headers: { 'Retry-After': '0' } });
      }
      if (weightAttempt === 2) {
        return new Response(new Uint8Array([1, 2]), { status: 200, headers: { 'Content-Length': '4' } });
      }
      return new Response(validPayload, { status: 200, headers: { 'Content-Length': '4' } });
    },
  });

  const downloaded = await weightsApp.inferenceWeights('https://huggingface.co/example/model.onnx');
  assert.deepEqual(Array.from(new Uint8Array(downloaded)), [1, 2, 3, 4]);
  assert.equal(weightAttempt, 3);
  const fromCache = await weightsApp.inferenceWeights('https://huggingface.co/example/model.onnx');
  assert.deepEqual(Array.from(new Uint8Array(fromCache)), [1, 2, 3, 4]);
  assert.equal(weightAttempt, 3);
});

test('custom API: manual model skips blocked discovery, and diagnostics separate CORS from HTTP errors', async () => {
  const calls = [];
  const base = 'https://router.example.invalid/v1';
  const config = { provider: 'custom', baseUrl: `${base}/chat/completions/`, model: 'example/model', apiKey: 'fake-test-only' };
  let mode = 'blocked-list';
  const { app } = loadFrontend({
    URL, location: { origin: 'https://web.example.invalid' },
    async fetch(url, init) {
      calls.push([url, init.method]);
      assert.equal(init.credentials, 'omit');
      assert.equal(init.headers.Authorization, `Bearer ${config.apiKey}`);
      if (mode === 'denied') return new Response('{}', { status: 401 });
      if (mode === 'timeout') throw new DOMException('Timed out', 'TimeoutError');
      if (mode === 'blocked-chat' || (url.endsWith('/models') && mode === 'blocked-list')) throw new TypeError('Failed to fetch');
      if (url.endsWith('/models')) return Response.json({ data: [{ id: config.model }] });
      assert.equal(JSON.parse(init.body).model, config.model);
      return Response.json({ choices: [{ message: { content: 'OK' } }] });
    },
  });
  const discover = () => app.testApiKeyConnection({ ...config, model: '' });
  const failed = await discover();
  assert.equal(failed.ok, false);
  assert.match(failed.error, /\/models.*CORS.*web\.example\.invalid.*Nhập tên model/);
  assert.ok(!failed.error.includes(config.apiKey));
  assert.equal((await app.testApiKeyConnection(config)).ok, true);
  assert.deepEqual(calls, [[`${base}/models`, 'GET'], [`${base}/chat/completions`, 'POST']]);
  mode = 'blocked-chat';
  assert.match((await app.testApiKeyConnection(config)).error, /\/chat\/completions.*CORS/);
  await assert.rejects(app.translateWithApiKey([{ ja: 'こんにちは', kind: 'dialogue' }], {
    language: 'vi', pages: [], config, progress() {},
  }), /\/chat\/completions.*CORS/);
  mode = 'denied';
  assert.match((await app.testApiKeyConnection(config)).error, /401/);
  assert.match((await discover()).error, /401/);
  mode = 'timeout';
  assert.match((await discover()).error, /Hết thời gian/);
  mode = 'allow';
  assert.equal((await discover()).model, config.model);
});

test('custom API: reasoning models drop unsupported temperature/max_tokens and local Ollama allows empty API key', async () => {
  const seen = [];
  const { app } = loadFrontend({
    URL,
    async fetch(url, init) {
      const body = init.body ? JSON.parse(init.body) : null;
      seen.push({ url, auth: init.headers?.Authorization, body });
      if (url === 'http://127.0.0.1:11434/v1/chat/completions') {
        assert.equal(init.headers?.Authorization, undefined, 'Local Ollama without key must omit Authorization header');
        return Response.json({ choices: [{ message: { content: '{"B001":"Chào!"}' } }] });
      }
      if (url === 'https://vps.example.invalid/v1/chat/completions') {
        if ('temperature' in body) {
          return new Response(JSON.stringify({ error: { message: 'Unsupported value: temperature does not support 0.2' } }), { status: 400 });
        }
        if ('max_tokens' in body) {
          return new Response(JSON.stringify({ error: { message: 'Use max_completion_tokens instead of max_tokens' } }), { status: 400 });
        }
        return Response.json({ choices: [{ message: { content: '{"B001":"Xin chào!"}' } }] });
      }
      throw new Error('Unexpected fetch ' + url);
    },
  });

  // Remote custom endpoint still requires an API key.
  assert.throws(() => app.validateApiKeyConfig({ provider: 'custom', apiKey: '', model: 'm', baseUrl: 'https://vps.example.invalid/v1' }), /Chưa nhập API Key/);

  // Local 127.0.0.1 endpoint works with empty API key.
  const localCfg = { provider: 'custom', apiKey: '', model: 'qwen2.5:7b', baseUrl: 'http://127.0.0.1:11434/v1' };
  const localPing = await app.testApiKeyConnection(localCfg);
  assert.equal(localPing.ok, true);
  const localTr = await app.translateWithApiKey([{ ja: 'こんにちは', kind: 'dialogue' }], {
    language: 'vi', pages: [], config: localCfg, progress() {},
  });
  assert.equal(localTr.entries[0].translation, 'Chào!');

  // Reasoning/strict proxy rejecting temperature & max_tokens succeeds automatically.
  const strictCfg = { provider: 'custom', apiKey: 'sk-vps', model: 'strict-proxy-model', baseUrl: 'https://vps.example.invalid/v1' };
  const strictPing = await app.testApiKeyConnection(strictCfg);
  assert.equal(strictPing.ok, true);
  const strictTr = await app.translateWithApiKey([{ ja: 'こんにちは', kind: 'dialogue' }], {
    language: 'vi', pages: [], config: strictCfg, progress() {},
  });
  assert.equal(strictTr.entries[0].translation, 'Xin chào!');
  assert.ok(seen.some(call => call.url.includes('vps.example.invalid') && !('temperature' in call.body)));
});

test('per-provider API profiles keep separate keys/models/baseUrls and respect sessionOnly + reader inline toggles', () => {
  const storage = new Map();
  const session = new Map();
  const domFields = new Map();
  const makeEl = (id, init = {}) => {
    const listeners = {};
    const el = {
      id, value: '', hidden: false, disabled: false, checked: false, type: 'text', textContent: '', options: [], dataset: {},
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
      dispatchEvent(ev) { for (const fn of listeners[ev.type] || []) fn(ev); },
      click() { this.dispatchEvent({ type: 'click' }); },
      replaceChildren(...items) { this.options = items; },
      ...init,
    };
    domFields.set(id, el);
    return el;
  };
  const tabs = ['local', 'file', 'free', 'jvr', 'api'].map(m => makeEl(`script-${m}-tab`, { textContent: m }));
  for (const [id, init] of [
    ['raw-translation-provider', { value: 'api' }], ['raw-target', { value: 'vi' }], ['raw-translation-guide', { value: '' }],
    ['local-model', { value: 'index-translate-9b' }], ['local-target', { value: 'vi' }], ['local-guide', { value: '' }],
    ['free-target', { value: 'vi' }], ['free-guide', { value: '' }], ['api-target', { value: 'vi' }], ['api-guide', { value: '' }],
    ['hy-mt3-vi-note', { hidden: true }], ['hy-mt3-note', { hidden: true }], ['index-model-note', { hidden: false }],
    ['api-provider', { value: 'gemini' }], ['api-key', { value: '', type: 'password' }], ['api-key-toggle', { textContent: 'Hiện' }],
    ['api-key-clear', { hidden: true }], ['api-key-session-only', { checked: false }], ['api-send-image', { checked: true }],
    ['api-model', { value: 'gemini-3.5-flash-lite' }], ['api-model-custom-field', { hidden: true }], ['api-model-custom', { value: '' }],
    ['api-base-url-field', { hidden: true }], ['api-base-url', { value: '' }],
    ['reader-api-provider', { value: 'gemini' }], ['reader-api-key', { value: '', type: 'password' }],
    ['reader-api-key-toggle', { textContent: 'Hiện' }], ['reader-api-key-clear', { hidden: true }],
    ['reader-api-session-only', { checked: false }], ['reader-api-send-image', { checked: true }],
    ['reader-api-model', { value: 'gemini-3.5-flash-lite' }], ['reader-api-model-custom', { value: '' }], ['reader-api-base-url', { value: '' }],
  ]) makeEl(id, init);

  const { app } = loadFrontend({
    localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) },
    sessionStorage: { getItem: k => session.get(k) ?? null, setItem: (k, v) => session.set(k, v), removeItem: k => session.delete(k) },
    Event: class Event { constructor(type) { this.type = type; } },
    document: { querySelectorAll: () => tabs, getElementById: id => domFields.get(id) ?? makeEl(id), addEventListener() {} },
  });
  app.setupSharedTranslationSettings();

  // Save Gemini key, then switch to VPS/custom and enter separate key + model + baseUrl.
  domFields.get('api-key').value = 'AQ.gemini-key';
  domFields.get('api-key').dispatchEvent({ type: 'input' });
  domFields.get('api-provider').value = 'custom';
  domFields.get('api-provider').dispatchEvent({ type: 'change' });
  assert.equal(domFields.get('api-key').value, '');
  domFields.get('reader-api-key').value = 'sk-vps-key';
  domFields.get('reader-api-key').dispatchEvent({ type: 'input' });
  domFields.get('reader-api-model-custom').value = 'vps/model-a';
  domFields.get('reader-api-model-custom').dispatchEvent({ type: 'input' });
  domFields.get('reader-api-base-url').value = 'https://my-vps.example.invalid/v1';
  domFields.get('reader-api-base-url').dispatchEvent({ type: 'input' });

  // Switch back to Gemini: Gemini key is restored without losing VPS profile.
  domFields.get('api-provider').value = 'gemini';
  domFields.get('api-provider').dispatchEvent({ type: 'change' });
  assert.equal(domFields.get('api-key').value, 'AQ.gemini-key');
  assert.equal(domFields.get('reader-api-key').value, 'AQ.gemini-key');

  // Switch back to VPS/custom: VPS key, custom model and Base URL are restored.
  domFields.get('api-provider').value = 'custom';
  domFields.get('api-provider').dispatchEvent({ type: 'change' });
  assert.equal(domFields.get('api-key').value, 'sk-vps-key');
  assert.equal(domFields.get('api-model-custom').value, 'vps/model-a');
  assert.equal(domFields.get('api-base-url').value, 'https://my-vps.example.invalid/v1');

  // Reader inline controls sync with Studio and sessionOnly strips all keys from localStorage.
  domFields.get('reader-api-key-toggle').click();
  assert.equal(domFields.get('api-key').type, 'text');
  assert.equal(domFields.get('reader-api-key').type, 'text');
  domFields.get('reader-api-send-image').checked = false;
  domFields.get('reader-api-send-image').dispatchEvent({ type: 'change' });
  assert.equal(domFields.get('api-send-image').checked, false);
  domFields.get('reader-api-session-only').checked = true;
  domFields.get('reader-api-session-only').dispatchEvent({ type: 'change' });
  const persisted = storage.get('lilyzono.api.config') ?? '';
  assert.ok(!persisted.includes('AQ.gemini-key') && !persisted.includes('sk-vps-key'), 'sessionOnly must strip all keys from localStorage');
  assert.ok((session.get('lilyzono.api.key') ?? '').includes('sk-vps-key'));
});

test('testApiKeyConnection discovers filtered models and verifies live connection for Gemini, Vertex AQ, OpenAI-compatible, and 403 errors', async () => {
  const { app } = loadFrontend({
    URL,
    async fetch(url, init) {
      const apiKey = init.headers['x-goog-api-key'];
      if (url === 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100') {
        if (apiKey === 'AQ.VertexConnKey') {
          return new Response(JSON.stringify({ error: { message: 'API key not valid' } }), { status: 400 });
        }
        return new Response(JSON.stringify({
          models: [
            { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-3.5-flash-lite', displayName: 'Gemini 3.5 Flash Lite', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-3-flash-preview', displayName: 'Gemini 3 Flash Preview', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash-preview-tts', displayName: 'TTS', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/embedding-001', displayName: 'Emb', supportedGenerationMethods: ['embedContent'] },
          ],
        }));
      }
      if (url === 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent') {
        if (apiKey === 'AQ.VertexConnKey') {
          return new Response(JSON.stringify({ error: { message: 'API key not valid' } }), { status: 400 });
        }
        return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'OK' }] } }] }));
      }
      if (url === 'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.5-flash-lite:generateContent') {
        return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'OK' }] } }] }));
      }
      if (url === 'https://api.openai.com/v1/models') {
        if (init.headers.Authorization === 'Bearer sk-bad') {
          return new Response(JSON.stringify({ error: { message: 'Incorrect API key provided' } }), { status: 401 });
        }
        return new Response(JSON.stringify({
          data: [
            { id: 'whisper-1' },
            { id: 'gpt-4o-mini' },
            { id: 'gpt-4.1-mini' },
          ],
        }));
      }
      if (url === 'https://api.openai.com/v1/chat/completions') {
        return new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }));
      }
      throw new Error('Unexpected fetch ' + url);
    },
  });

  const aiStudioOk = await app.testApiKeyConnection({
    provider: 'gemini',
    apiKey: 'AQ.AiStudioConnKey',
    model: 'gemini-3.5-flash-lite',
  });
  assert.equal(aiStudioOk.ok, true);
  assert.equal(aiStudioOk.model, 'gemini-3.5-flash-lite');
  assert.deepEqual(Array.from(aiStudioOk.models, m => m.id), ['gemini-3.5-flash-lite', 'gemini-3-flash-preview']);

  const vertexOk = await app.testApiKeyConnection({
    provider: 'gemini',
    apiKey: 'AQ.VertexConnKey',
    model: 'gemini-3.5-flash-lite',
  });
  assert.equal(vertexOk.ok, true);
  assert.equal(vertexOk.model, 'gemini-3.5-flash-lite');

  const openaiOk = await app.testApiKeyConnection({
    provider: 'openai',
    apiKey: 'sk-good',
    model: 'gpt-4o-mini',
  });
  assert.equal(openaiOk.ok, true);
  assert.deepEqual(Array.from(openaiOk.models, m => m.id), ['gpt-4o-mini', 'gpt-4.1-mini']);

  const openaiFail = await app.testApiKeyConnection({
    provider: 'openai',
    apiKey: 'sk-bad',
    model: 'gpt-4o-mini',
  });
  assert.equal(openaiFail.ok, false);
  assert.match(openaiFail.error, /401.*Incorrect API key/);
});

test('setupSharedTranslationSettings syncs 5th API Key tab, model selector, connection test status, custom Base URL, and raw guide/target', async () => {
  const domFields = new Map();
  let tabClicks = 0;
  const storage = new Map();
  const makeEl = (id, init = {}) => {
    const handlers = {};
    const el = {
      getAttribute() { return null; },
      id,
      value: '',
      type: 'text',
      hidden: false,
      disabled: false,
      textContent: '',
      placeholder: '',
      options: [],
      dataset: {},
      setAttribute(name, val) {
        if (name.startsWith('data-')) this.dataset[name.slice(5)] = val;
      },
      addEventListener(type, fn) { (handlers[type] ||= []).push(fn); },
      dispatchEvent(ev) { for (const fn of handlers[ev.type] || []) fn(ev); },
      click() { this.dispatchEvent({ type: 'click' }); },
      replaceChildren(...items) { this.options = items; this.value = items[0]?.value ?? ''; },
      ...init,
    };
    domFields.set(id, el);
    return el;
  };
  const tabs = [
    makeEl('script-local-tab', { textContent: 'Index / Hy-MT3' }),
    makeEl('script-file-tab', { textContent: 'Chọn Model xử lý ảnh' }),
    makeEl('script-free-tab', { textContent: 'Google Dịch' }),
    makeEl('script-jvr-tab', { textContent: 'JVR' }),
    makeEl('script-api-tab', { textContent: 'API Key' }),
  ];
  for (const [id, init] of [
    ['raw-translation-provider', { value: 'local' }],
    ['raw-local-model', { value: 'index-translate-9b' }],
    ['raw-local-note', { textContent: '' }],
    ['raw-jvr-note', { textContent: '', hidden: true }],
    ['raw-api-note', { textContent: '', hidden: true }],
    ['raw-target', { value: 'vi' }],
    ['raw-translation-guide', { value: '' }],
    ['local-model', { value: 'index-translate-9b' }],
    ['local-target', { value: 'vi' }],
    ['local-guide', { value: '' }],
    ['api-provider', { value: 'gemini' }],
    ['api-key', { value: '', type: 'password' }],
    ['api-key-toggle', { textContent: 'Hiện' }],
    ['api-key-clear', { hidden: true }],
    ['api-test-connection', { disabled: false }],
    ['api-get-key', { href: 'https://aistudio.google.com/apikey', hidden: false, title: '' }],
    ['api-connection-status', { hidden: true, textContent: '' }],
    ['api-model', { value: 'gemini-3.5-flash-lite' }],
    ['api-model-custom-field', { hidden: true }],
    ['api-model-custom', { value: '' }],
    ['api-base-url-field', { hidden: true }],
    ['api-base-url', { value: '' }],
    ['api-target', { value: 'vi' }],
    ['api-guide', { value: '' }],
    ['free-target', { value: 'vi' }],
    ['free-guide', { value: '' }],
    ['hy-mt3-vi-note', { hidden: true }],
    ['hy-mt3-note', { hidden: true }],
    ['index-model-note', { hidden: false }],
  ]) makeEl(id, init);

  let failNextConn = false;
  let docListeners = {};
  const { app } = loadFrontend({
    async fetch(url) {
      if (url === 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100') {
        if (failNextConn) return new Response('{}', { status: 403 });
        return new Response(JSON.stringify({
          models: [
            { name: 'models/gemini-3.5-flash-lite', displayName: 'Gemini 3.5 Flash Lite', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-3-flash-preview', displayName: 'Gemini 3 Flash Preview', supportedGenerationMethods: ['generateContent'] },
          ],
        }));
      }
      if (url.endsWith(':generateContent')) {
        if (failNextConn) return new Response(JSON.stringify({ error: { message: 'Key denied' } }), { status: 403 });
        return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'OK' }] } }] }));
      }
      throw new Error('Unexpected fetch ' + url);
    },
    localStorage: {
      getItem: k => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
      removeItem: k => storage.delete(k),
    },
    Event: class Event { constructor(type) { this.type = type; } },
    document: {
      querySelectorAll: () => tabs,
      getElementById: id => domFields.get(id) ?? makeEl(id),
      addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); },
      dispatchEvent(ev) { for (const fn of docListeners[ev.type] || []) fn(ev); },
    },
  });

  domFields.get('script-api-tab').addEventListener('click', () => {
    tabClicks++;
    app.editorState.translationMode = 'api';
    for (const fn of docListeners.translationmodechange || []) fn();
  });

  app.editorState.translationMode = 'local';
  app.setupSharedTranslationSettings();
  assert.deepEqual(domFields.get('raw-translation-provider').options.map(o => o.value), ['local', 'file', 'free', 'jvr', 'api']);

  domFields.get('raw-translation-provider').value = 'api';
  domFields.get('raw-translation-provider').dispatchEvent({ type: 'change' });
  assert.equal(tabClicks, 1);
  assert.equal(domFields.get('raw-target').disabled, false);
  assert.match(domFields.get('raw-api-note').textContent, /Chưa nhập key/);

  domFields.get('api-provider').value = 'deepseek';
  domFields.get('api-provider').dispatchEvent({ type: 'change' });
  assert.equal(domFields.get('api-model').value, 'deepseek-chat');
  assert.equal(domFields.get('api-model-custom-field').hidden, true);
  assert.equal(domFields.get('api-base-url-field').hidden, true);
  assert.equal(domFields.get('api-get-key').href, 'https://platform.deepseek.com/api_keys');
  assert.equal(domFields.get('api-get-key').hidden, false);

  domFields.get('api-provider').value = 'custom';
  domFields.get('api-provider').dispatchEvent({ type: 'change' });
  assert.equal(domFields.get('api-base-url-field').hidden, false);
  assert.equal(domFields.get('api-model').value, '__custom__');
  assert.equal(domFields.get('api-model-custom-field').hidden, false);
  assert.equal(domFields.get('api-get-key').hidden, true);
  assert.equal(domFields.get('reader-api-custom-grid').hidden, false);
  assert.equal(domFields.get('reader-api-model').value, '__custom__');
  assert.equal(domFields.get('reader-api-model-custom-field').hidden, false);
  assert.equal(domFields.get('reader-api-base-url-field').hidden, false);

  domFields.get('reader-api-model-custom').value = 'custom/9router-model';
  domFields.get('reader-api-model-custom').dispatchEvent({ type: 'input' });
  assert.equal(domFields.get('api-model-custom').value, 'custom/9router-model');

  domFields.get('reader-api-base-url').value = 'https://vps.example.invalid/v1';
  domFields.get('reader-api-base-url').dispatchEvent({ type: 'input' });
  assert.equal(domFields.get('api-base-url').value, 'https://vps.example.invalid/v1');

  domFields.get('api-key').value = 'sk-secret';
  domFields.get('api-key').dispatchEvent({ type: 'input' });
  assert.equal(domFields.get('api-key-clear').hidden, false);
  assert.match(domFields.get('raw-api-note').textContent, /Tùy chỉnh/);

  domFields.get('api-key-toggle').click();
  assert.equal(domFields.get('api-key').type, 'text');
  assert.equal(domFields.get('api-key-toggle').textContent, 'Ẩn');

  domFields.get('api-guide').value = '凪 → Nagi';
  domFields.get('api-guide').dispatchEvent({ type: 'input' });
  assert.equal(domFields.get('raw-translation-guide').value, '凪 → Nagi');

  domFields.get('api-key-clear').click();
  assert.equal(domFields.get('api-key').value, '');
  assert.equal(domFields.get('api-key-clear').hidden, true);

  domFields.get('api-provider').value = 'gemini';
  domFields.get('api-provider').dispatchEvent({ type: 'change' });
  assert.equal(domFields.get('api-get-key').href, 'https://aistudio.google.com/apikey');
  assert.equal(domFields.get('api-get-key').hidden, false);
  domFields.get('api-key').value = 'AQ.LiveUiTestKey123';
  domFields.get('api-test-connection').click();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(domFields.get('api-connection-status').hidden, false);
  assert.equal(domFields.get('api-connection-status').dataset.status, 'ok');
  assert.equal(domFields.get('reader-api-connection-status').hidden, false);
  assert.equal(domFields.get('reader-api-connection-status').dataset.status, 'ok');
  assert.match(domFields.get('api-connection-status').textContent, /Kết nối OK · gemini-3\.5-flash-lite \(2 model\)/);
  assert.deepEqual(
    domFields.get('api-model').options.map(o => o.value),
    ['gemini-3.5-flash-lite', 'gemini-3-flash-preview', '__custom__'],
  );
  assert.deepEqual(
    domFields.get('reader-api-model').options.map(o => o.value),
    ['gemini-3.5-flash-lite', 'gemini-3-flash-preview', '__custom__'],
  );

  failNextConn = true;
  domFields.get('api-test-connection').click();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(domFields.get('api-connection-status').dataset.status, 'error');
  assert.match(domFields.get('api-connection-status').textContent, /403.*Key denied/);

  storage.set('lilyzono.api.config', JSON.stringify({
    provider: 'gemini',
    apiKey: 'AQ.test',
    model: 'gemini-2.5-flash',
  }));
  app.setupSharedTranslationSettings();
  assert.equal(domFields.get('api-model').value, 'gemini-3.5-flash-lite');
  assert.equal(JSON.parse(storage.get('lilyzono.api.config')).model, 'gemini-3.5-flash-lite');
});

test('local reader processes multi-page chapter cleanly without duplicate worker runs or network fetches', async () => {
  const png = new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' });
  let ocrCalls = 0;

  const { app, fields } = loadFrontend({
    File,
    URL: { createObjectURL: () => 'blob:page', revokeObjectURL() {} },
    Worker: mockTranslationWorker(() => {
      ocrCalls++;
      return [];
    }),
    createImageBitmap: async () => ({ width: 30, height: 30, close() {} }),
    document: {
      createElement(tag) {
        if (tag === 'canvas') return mockCanvas(png);
        return Object.assign(mockElement(), { dataset: {} });
      },
    },
    async fetch(url) {
      throw new Error('Unexpected fetch ' + url);
    },
  }, 'lilyzono.pages.dev');

  const readerCtl = app.setupLocalReader();
  const get = id => fields.get(id);
  get('raw-translation-provider').value = 'free';
  get('raw-target').value = 'vi';
  await readerCtl.openLocalFiles([
    new File([png], '1.png', { type: 'image/png' }),
    new File([png], '2.png', { type: 'image/png' }),
  ], false);

  await get('raw-translate').click();
  assert.equal(ocrCalls, 2);
  assert.equal(get('chapter-reader-pages').children.length, 2);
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

test('translateIndexPage emits panel grouping and auto-extracted chapter glossary across pages', async () => {
  const requests = [];
  const { app } = loadFrontend({
    async browserCompletion(request) {
      requests.push(request);
      return {
        model: 'index-translate-9b',
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ B001: 'Này Frieren!', B002: 'Đi thôi.' }) } }],
      };
    },
  });
  const panelA = { left: 0.5, top: 0.05, right: 0.95, bottom: 0.45 };
  const panelB = { left: 0.05, top: 0.5, right: 0.95, bottom: 0.95 };
  const pages = [
    { entries: [{ ja: 'フリーレンが来た', translation: 'Frieren đã tới rồi' }] },
    { entries: [{ ja: 'フリーレン、気をつけて', translation: 'Frieren, cẩn thận đấy' }] },
    { entries: [{ ja: 'p3', translation: 't3' }] },
    { entries: [{ ja: 'p4', translation: 't4' }] },
    { entries: [{ ja: 'p5', translation: 't5' }] },
    { entries: [{ ja: 'p6', translation: 't6' }] },
  ];
  await app.translateIndexPage(
    [
      { ja: 'おいフリーレン！', kind: 'dialogue', panel: panelA },
      { ja: '行くぞ。', kind: 'dialogue', panel: panelB },
    ],
    { language: 'vi', pages, progress() {} },
  );
  const sys = requests[0].messages[0].content;
  assert.match(sys, /Panel grouping \(reading order\): Panel 1: B001; Panel 2: B002/);
  assert.match(sys, /\[Chapter recurring terms\]/);
  assert.match(sys, /フリーレン → Frieren/);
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

test('createChapterReader supports horizontal RTL/LTR & 2-page spread reading, prev/next & Arrow keys, and localStorage persistence', () => {
  const domFields = new Map();
  const storage = new Map();
  const docHandlers = {};
  const makeNode = (id = '') => {
    const handlers = {};
    const node = {
      id,
      value: '',
      hidden: false,
      disabled: false,
      textContent: '',
      children: [],
      options: [],
      dataset: {},
      attributes: {},
      classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } },
      clientWidth: 1000,
      style: {
        vars: {},
        setProperty(k, v) { this.vars[k] = v; },
        getPropertyValue(k) { return this.vars[k] || ''; },
        removeProperty(k) { delete this.vars[k]; },
      },
      setAttribute(k, v) { this.attributes[k] = String(v); },
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) {
        this.children = items;
        this.options = items;
        if (items[0]?.value !== undefined) this.value = items[0].value;
      },
      addEventListener(type, fn) { (handlers[type] ||= []).push(fn); },
      dispatchEvent(ev) { for (const fn of handlers[ev.type] || []) fn(ev); },
      click() { this.dispatchEvent({ type: 'click', target: this }); },
      focus() {},
      scrollIntoView() {},
      contains(target) { return target === this || this.children.some(c => c.contains?.(target)); },
      getBoundingClientRect() { return { left: 0, width: 1000, top: 0, bottom: 900 }; },
    };
    if (id) domFields.set(id, node);
    return node;
  };
  for (const id of [
    'chapter-reader',
    'chapter-reader-heading',
    'chapter-reader-status',
    'chapter-reader-jump',
    'chapter-reader-layout',
    'chapter-reader-pages',
    'chapter-reader-nav',
    'chapter-reader-prev',
    'chapter-reader-next',
    'chapter-reader-counter',
    'chapter-reader-version',
    'chapter-reader-retry',
    'chapter-reader-fit',
  ]) {
    makeNode(id);
  }
  domFields.get('chapter-reader-layout').value = 'vertical';

  const { app } = loadFrontend({
    URL: { createObjectURL: () => `blob:p-${Math.random()}`, revokeObjectURL() {} },
    localStorage: {
      getItem: k => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
    },
    innerWidth: 1280,
    innerHeight: 900,
    Image: function MockImg() {
      return Object.assign(makeNode(), { naturalWidth: 800, naturalHeight: 1200, complete: true });
    },
    document: {
      getElementById: id => domFields.get(id) ?? makeNode(id),
      createElement: () => makeNode(),
      addEventListener(type, fn) { (docHandlers[type] ||= []).push(fn); },
    },
  });

  const reader = app.createChapterReader();
  const png = new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' });
  reader.open(3, { id: 'm/1', manga: 'm', chapter: '1', title: 'Manga' });
  reader.setOriginals([
    { filename: '001.png', image: png },
    { filename: '002.png', image: png },
    { filename: '003.png', image: png },
  ]);
  reader.show(false);

  const list = domFields.get('chapter-reader-pages');
  const layoutEl = domFields.get('chapter-reader-layout');
  const nav = domFields.get('chapter-reader-nav');
  const prev = domFields.get('chapter-reader-prev');
  const next = domFields.get('chapter-reader-next');
  const counter = domFields.get('chapter-reader-counter');
  const jump = domFields.get('chapter-reader-jump');

  assert.equal(nav.hidden, true);
  assert.deepEqual(list.children.map(fig => fig.hidden), [false, false, false]);

  layoutEl.value = 'horizontal-rtl';
  layoutEl.dispatchEvent({ type: 'change' });
  assert.equal(storage.get('lilyzono.reader.layout'), 'horizontal-rtl');
  assert.equal(list.attributes['data-layout'], 'horizontal-rtl');
  assert.equal(nav.hidden, false);
  assert.deepEqual(list.children.map(fig => fig.hidden), [false, true, true]);
  assert.equal(counter.textContent, 'Trang 1 / 3');
  assert.equal(prev.disabled, true);
  assert.equal(next.disabled, false);

  next.click();
  assert.deepEqual(list.children.map(fig => fig.hidden), [true, false, true]);
  assert.equal(counter.textContent, 'Trang 2 / 3');
  assert.equal(jump.value, '1');

  for (const fn of docHandlers.keydown || []) {
    fn({ key: 'ArrowRight', altKey: false, ctrlKey: false, metaKey: false, target: {}, preventDefault() {} });
  }
  assert.deepEqual(list.children.map(fig => fig.hidden), [true, true, false]);
  assert.equal(counter.textContent, 'Trang 3 / 3');
  assert.equal(next.disabled, true);

  for (const fn of docHandlers.keydown || []) {
    fn({ key: 'ArrowLeft', altKey: false, ctrlKey: false, metaKey: false, target: {}, preventDefault() {} });
  }
  assert.deepEqual(list.children.map(fig => fig.hidden), [true, false, true]);

  layoutEl.value = 'spread-rtl';
  layoutEl.dispatchEvent({ type: 'change' });
  assert.deepEqual(list.children.map(fig => fig.hidden), [false, false, true]);
  assert.equal(counter.textContent, 'Trang 1–2 / 3');

  next.click();
  assert.deepEqual(list.children.map(fig => fig.hidden), [true, true, false]);
  assert.equal(counter.textContent, 'Trang 3 / 3');

  layoutEl.value = 'vertical';
  layoutEl.dispatchEvent({ type: 'change' });
  assert.equal(nav.hidden, true);
  assert.deepEqual(list.children.map(fig => fig.hidden), [false, false, false]);
});

test('readImageArchive unpacks sorted PNG/JPG entries while skipping macOS junk, and moveEditorPage reorders pre-run pages', async () => {
  const { app } = loadFrontend({ File });
  const archive = await app.createRawChapterArchive([
    { filename: '__MACOSX/._001.png', image: new Blob([Buffer.from([1, 2])], { type: 'image/png' }) },
    { filename: 'ch1/10.png', image: new Blob([Buffer.from([10, 10])], { type: 'image/png' }) },
    { filename: 'ch1/notes.txt', image: new Blob(['ignore'], { type: 'text/plain' }) },
    { filename: 'ch1/2.jpg', image: new Blob([Buffer.from([2, 2, 2])], { type: 'image/jpeg' }) },
    { filename: 'ch1/.DS_Store', image: new Blob([Buffer.from([0])], { type: 'application/octet-stream' }) },
  ]);
  const files = await app.readImageArchive(new File([archive], 'chap.cbz', { type: 'application/zip' }), 10);
  assert.deepEqual(Array.from(files, f => [f.name, f.type]), [
    ['2.jpg', 'image/jpeg'],
    ['10.png', 'image/png'],
  ]);
  assert.deepEqual(Array.from(new Uint8Array(await files[0].arrayBuffer())), [2, 2, 2]);
  assert.deepEqual(Array.from(new Uint8Array(await files[1].arrayBuffer())), [10, 10]);

  app.editorState.files = files;
  assert.equal(app.moveEditorPage(files, 1, 0), true);
  assert.deepEqual(Array.from(files, f => f.name), ['10.png', '2.jpg']);
  assert.equal(app.moveEditorPage(files, 0, 5), false);
});

test('requestStopProcessing pauses multi-page jobs cleanly and setupTranslationTabs applies smart defaults & persistence', async () => {
  // 1. Pause/Stop batch processing mid-chapter
  let stopTriggered = false;
  let calls = 0;
  let appRef;
  const { app, fields } = loadFrontend({
    Worker: mockTranslationWorker(image => {
      calls++;
      if (calls === 1 && !stopTriggered) {
        stopTriggered = true;
        assert.equal(fields.get('process-all-pages').disabled, true);
        appRef.requestStopProcessing();
      }
      return [];
    }),
    URL: { createObjectURL: file => `blob:${file.name}`, revokeObjectURL() {} },
  });
  appRef = app;
  const pages = ['p1.png', 'p2.png', 'p3.png'].map(name => new File(['pic'], name, { type: 'image/png' }));
  Object.assign(app.editorState, { translationMode: 'local', files: pages });
  fields.set('process-all-pages', mockElement());
  fields.get('process-all-pages').setAttribute('aria-pressed', 'true');
  await app.handleProcessSubmit({ preventDefault() {}, submitter: { id: 'translate-submit-btn' } });
  assert.equal(calls, 1);
  assert.match(fields.get('status-banner').textContent, /Đã tạm dừng sau 1\/3 trang/);
  assert.equal(fields.get('translate-submit-btn').textContent, 'Dịch tiếp');
  assert.equal(fields.get('local-typeset-exports').hidden, false);

  await app.handleProcessSubmit({ preventDefault() {}, submitter: { id: 'translate-submit-btn' } });
  assert.equal(calls, 3, 'resume must only process the remaining two pages');
  assert.equal(app.uploadTypeset.completed, 3);

  // 2. Smart default tab: Google Dịch on fresh visit, API Key when key exists, and prefs persistence
  const store = new Map();
  const storage = {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
  };
  const tabEnv = loadFrontend({ localStorage: storage, Event: class Event { constructor(t) { this.type = t; } } });
  tabEnv.app.setupTranslationTabs();
  assert.equal(tabEnv.app.editorState.translationMode, 'free');

  store.set('lilyzono.api.config', JSON.stringify({ provider: 'gemini', apiKey: 'AIzaValidTestKey' }));
  const apiEnv = loadFrontend({ localStorage: storage, Event: class Event { constructor(t) { this.type = t; } } });
  apiEnv.app.setupTranslationTabs();
  assert.equal(apiEnv.app.editorState.translationMode, 'api');

  apiEnv.fields.get('script-jvr-tab').click();
  assert.equal(JSON.parse(store.get('lilyzono.web.prefs')).mode, 'jvr');
  const reloadEnv = loadFrontend({ localStorage: storage, Event: class Event { constructor(t) { this.type = t; } } });
  reloadEnv.app.setupTranslationTabs();
  assert.equal(reloadEnv.app.editorState.translationMode, 'jvr');
});

test('dialogue inspector steppers adjust font size, apply page style to all bubbles, and undo in one step', () => {
  const created = [];
  const makeNode = tag => {
    const handlers = {};
    const node = {
      tagName: String(tag).toUpperCase(),
      className: '',
      textContent: '',
      type: 'text',
      value: '',
      checked: false,
      disabled: false,
      hidden: false,
      open: false,
      dataset: {},
      children: [],
      classList: { toggle() {} },
      parentElement: { classList: { toggle() {} } },
      setAttribute() {},
      getAttribute() { return null; },
      checkValidity: () => true,
      focus() {},
      scrollIntoView() {},
      append(...items) { this.children.push(...items); },
      prepend(...items) { this.children.unshift(...items); },
      appendChild(item) { this.children.push(item); return item; },
      replaceChildren(...items) { this.children = [...items]; },
      addEventListener(type, fn) { handlers[type] = fn; if (type === 'click') this.click = fn; },
      click() { return handlers.click?.(); },
    };
    created.push(node);
    return node;
  };
  const { app } = loadFrontend({
    document: {
      addEventListener() {},
      getElementById: () => null,
      createElement: makeNode,
    },
  });
  let changes = 0;
  const page = {
    font: 'Anime Ace',
    entries: [
      { kind: 'dialogue', ja: 'A', translation: 'Một', style: { size: 20, font: 'Comic Sans', fill: '#112233', bold: true } },
      { kind: 'dialogue', ja: 'B', translation: 'Hai', style: { size: 28, font: 'Arial', fill: '#000000' } },
    ],
    unplaced: [],
  };
  const inspector = app.createDialogueInspector(page, {
    onChange: () => { changes += 1; },
    onSelect: () => {},
    notify: () => {},
  });
  assert.equal(inspector.entries.length, 2);

  const plus = created.find(n => n.tagName === 'BUTTON' && n.textContent === '+');
  const minus = created.find(n => n.tagName === 'BUTTON' && n.textContent === '−');
  const applyAll = created.find(n => n.tagName === 'BUTTON' && n.textContent === 'Áp dụng kiểu cho cả trang');
  assert.ok(plus && minus && applyAll);

  plus.click();
  assert.equal(inspector.entries[0].style.size, 22);
  minus.click();
  assert.equal(inspector.entries[0].style.size, 20);

  applyAll.click();
  assert.equal(inspector.entries[1].style.font, 'Comic Sans');
  assert.equal(inspector.entries[1].style.fill, '#112233');
  assert.equal(inspector.entries[1].style.bold, true);
  assert.equal(inspector.entries[1].style.size, 28);

  assert.equal(inspector.action('undo'), true);
  assert.equal(inspector.entries[1].style.font, 'Arial');
  assert.equal(inspector.entries[1].style.fill, '#000000');
  assert.equal(inspector.entries[1].style.bold, undefined);
  assert.ok(changes >= 3);
});

test('custom font upload registers any TTF/WOFF2, lists built-in Vietnamese fonts, and supports removal', async () => {
  const fontStore = new Map();
  const makeRequest = run => {
    const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      try {
        req.result = run(req);
        req.onsuccess?.();
      } catch (err) {
        req.error = err;
        req.onerror?.();
      }
    });
    return req;
  };
  const fakeDb = {
    createObjectStore() {},
    transaction() {
      const tx = {
        oncomplete: null,
        onabort: null,
        onerror: null,
        objectStore: () => ({
          getAll: () => makeRequest(() => Array.from(fontStore.values())),
          put: (val, key) => { fontStore.set(key, val); },
          delete: key => { fontStore.delete(key); },
        }),
      };
      queueMicrotask(() => tx.oncomplete?.());
      return tx;
    },
  };
  const fakeIndexedDb = {
    open() {
      return makeRequest(req => {
        req.result = fakeDb;
        req.onupgradeneeded?.();
        return fakeDb;
      });
    },
  };
  const addedFaces = new Set();
  class FakeFontFace {
    constructor(family) { this.family = family; }
    async load() { return this; }
  }
  const { app } = loadFrontend({
    indexedDB: fakeIndexedDb,
    FontFace: FakeFontFace,
    Event: class Event { constructor(t) { this.type = t; } },
    document: {
      fonts: {
        add(f) { addedFaces.add(f.family); },
        delete(f) { addedFaces.delete(f.family); },
      },
      dispatchEvent() {},
    },
  });
  const fontBytes = new File([new Uint8Array([0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])], 'My_Comic_Font.ttf', { type: 'font/ttf' });
  const res = await app.importUserFonts([fontBytes]);
  assert.deepEqual(Array.from(res.imported), ['My Comic Font']);
  assert.ok(addedFaces.has('My Comic Font'));

  const available = Array.from(app.listAvailableFonts(), x => [x.family, x.category]);
  assert.deepEqual(available[0], ['My Comic Font', 'custom']);
  assert.ok(available.some(([f, c]) => f === 'Patrick Hand' && c === 'builtin'));
  assert.equal(app.vietnameseFallbackFont('sfx'), 'Bangers');
  assert.equal(app.vietnameseFallbackFont('square'), 'Be Vietnam Pro');
  assert.equal(app.vietnameseFallbackFont('normal'), 'Patrick Hand');

  await app.removeCustomFont('My Comic Font');
  assert.equal(addedFaces.has('My Comic Font'), false);
  assert.equal(fontStore.has('My Comic Font'), false);
});

test('draft-store saves, peeks, loads, clears, debounces, and rejects oversized drafts', async () => {
  const store = new Map();
  const makeRequest = run => {
    const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      try {
        req.result = run(req);
        req.onsuccess?.();
      } catch (err) {
        req.error = err;
        req.onerror?.();
      }
    });
    return req;
  };
  const fakeDb = {
    close() {},
    objectStoreNames: { contains: () => false },
    createObjectStore() {},
    transaction() {
      const tx = {
        oncomplete: null,
        onabort: null,
        onerror: null,
        objectStore: () => ({
          get: key => makeRequest(() => store.get(key)),
          put: (val, key) => { store.set(key, val); },
          delete: key => { store.delete(key); },
        }),
      };
      queueMicrotask(() => tx.oncomplete?.());
      return tx;
    },
  };
  const fakeIndexedDb = {
    open() {
      return makeRequest(req => {
        req.result = fakeDb;
        req.onupgradeneeded?.();
        return fakeDb;
      });
    },
  };
  const { app } = loadFrontend({ indexedDB: fakeIndexedDb });
  assert.equal(await app.peekDraft(), null);

  const oversized = {
    blob: { size: 121 * 1024 * 1024 },
    pageCount: 2,
    firstPageName: '001.png',
    updatedAt: 1000,
    size: 121 * 1024 * 1024,
  };
  assert.equal(await app.saveDraftRecord(oversized), false);

  const blob = new Blob(['lzp-data'], { type: 'application/zip' });
  assert.equal(
    await app.saveDraftRecord({ blob, pageCount: 3, firstPageName: 'p01.png', updatedAt: 123456, size: blob.size }),
    true,
  );
  const summary = await app.peekDraft();
  assert.deepEqual(
    { pageCount: summary.pageCount, firstPageName: summary.firstPageName, updatedAt: summary.updatedAt, size: summary.size },
    { pageCount: 3, firstPageName: 'p01.png', updatedAt: 123456, size: blob.size },
  );
  const loaded = await app.loadDraft();
  assert.equal(loaded.pageCount, 3);
  assert.equal(await loaded.blob.text(), 'lzp-data');

  await app.clearDraft();
  assert.equal(await app.peekDraft(), null);

  let calls = 0;
  app.scheduleDraftSave(async () => {
    calls += 1;
    return { blob, pageCount: 4, firstPageName: 'debounced.png', updatedAt: 789, size: blob.size };
  }, 20);
  app.cancelScheduledDraftSave();
  await new Promise(r => setTimeout(r, 40));
  assert.equal(calls, 0);

  app.scheduleDraftSave(async () => {
    calls += 1;
    return { blob, pageCount: 4, firstPageName: 'debounced.png', updatedAt: 789, size: blob.size };
  }, 15);
  await new Promise(r => setTimeout(r, 50));
  assert.equal(calls, 1);
  assert.equal((await app.peekDraft()).firstPageName, 'debounced.png');
});

test('glossary presets CRUD persists per-series guides, and dialogue inspector supports per-bubble and whole-page retranslation with undo', async () => {
  const store = new Map();
  const storage = {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, val) => { store.set(key, String(val)); },
  };
  const created = [];
  const makeNode = tag => {
    const handlers = {};
    const node = {
      tagName: String(tag).toUpperCase(),
      className: '',
      textContent: '',
      type: 'text',
      value: '',
      checked: false,
      disabled: false,
      hidden: false,
      open: false,
      dataset: {},
      children: [],
      classList: { toggle() {} },
      parentElement: { classList: { toggle() {} } },
      setAttribute() {},
      getAttribute() { return null; },
      checkValidity: () => true,
      focus() {},
      scrollIntoView() {},
      append(...items) { this.children.push(...items); },
      prepend(...items) { this.children.unshift(...items); },
      appendChild(item) { this.children.push(item); return item; },
      replaceChildren(...items) { this.children = [...items]; },
      addEventListener(type, fn) { handlers[type] = fn; if (type === 'click') this.click = fn; },
      click() { return handlers.click?.(); },
    };
    created.push(node);
    return node;
  };
  const { app } = loadFrontend({
    localStorage: storage,
    document: {
      addEventListener() {},
      getElementById: () => null,
      createElement: makeNode,
    },
  });

  const saved = app.saveGlossaryPreset('Frieren', 'フェルン → Fern\n凪 → Nagi');
  assert.equal(app.loadGlossaryPresets().length, 1);
  const updated = app.saveGlossaryPreset('frieren', 'ヒンメル → Himmel');
  assert.equal(updated.id, saved.id);
  assert.equal(app.loadGlossaryPresets().length, 1);
  assert.equal(app.loadGlossaryPresets()[0].content, 'ヒンメル → Himmel');
  app.deleteGlossaryPreset(saved.id);
  assert.equal(app.loadGlossaryPresets().length, 0);

  const page = {
    font: 'Arial',
    entries: [
      { kind: 'dialogue', ja: 'おはよう', translation: 'Chào cũ 1', style: {} },
      { kind: 'dialogue', ja: '元気？', translation: 'Chào cũ 2', style: {} },
    ],
    unplaced: [],
  };
  const inspector = app.createDialogueInspector(page, {
    onChange: () => {},
    onSelect: () => {},
    notify: () => {},
    onRetranslateEntry: async entry => `Dịch mới: ${entry.ja}`,
  });

  const retranslateBtn = created.find(n => n.tagName === 'BUTTON' && n.textContent === 'Dịch lại');
  assert.ok(retranslateBtn);
  retranslateBtn.click();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(inspector.entries[0].translation, 'Dịch mới: おはよう');

  inspector.applyTranslations(['Toàn trang 1', 'Toàn trang 2'], 'Dịch lại trang');
  assert.equal(inspector.entries[0].translation, 'Toàn trang 1');
  assert.equal(inspector.entries[1].translation, 'Toàn trang 2');
  assert.equal(inspector.action('undo'), true);
  assert.equal(inspector.entries[1].translation, 'Chào cũ 2');
});

test('setupAppMode defaults to read mode, switches to edit on tab click, and respects #workspace hash', () => {
  const { app, fields, events, dataLayer } = loadFrontend({
    document: { body: { dataset: { appMode: 'read' } }, referrer: 'https://example.test/from?secret=1' },
  }, 'lilyzono.pages.dev', 'https://lilyzono.pages.dev/?secret#private');
  fields.set('chapter-reader', Object.assign(mockElement(), { hidden: true }));
  app.setupAppMode();
  const readerView = fields.get('reader-view');
  const workspace = fields.get('workspace');
  const readTab = fields.get('mode-read-tab');
  const editTab = fields.get('mode-edit-tab');

  assert.equal(app.getAppMode(), 'read');
  assert.equal(readerView.hidden, false);
  assert.equal(workspace.hidden, true);
  assert.equal(readTab.tabIndex, 0);
  assert.equal(editTab.tabIndex, -1);

  editTab.click();
  assert.equal(app.getAppMode(), 'edit');
  assert.equal(readerView.hidden, true);
  assert.equal(workspace.hidden, false);
  assert.equal(editTab.tabIndex, 0);
  editTab.click();
  app.trackFeatureUse('test_studio');
  assert.deepEqual(Array.from(dataLayer[0]), ['set', 'send_page_view', false]);
  assert.equal(dataLayer.find(([command]) => command === 'config')[2].send_page_view, false);
  assert.deepEqual(events('page_view'), [
    { page_title: 'Lilyzono – Thư viện', page_location: 'https://lilyzono.pages.dev/',
      page_referrer: 'https://example.test/from', transport_type: 'beacon' },
    { page_title: 'Lilyzono – Studio', page_location: 'https://lilyzono.pages.dev/studio',
      page_referrer: 'https://lilyzono.pages.dev/', transport_type: 'beacon' },
  ]);
  assert.deepEqual(events('lilyzono_feature_test_studio'), [events('page_view')[1]]);

  const hashEnv = loadFrontend({}, 'lilyzono.pages.dev', 'https://lilyzono.pages.dev/#workspace');
  hashEnv.app.setupAppMode();
  assert.equal(hashEnv.app.getAppMode(), 'edit');
  assert.equal(hashEnv.fields.get('workspace').hidden, false);
  assert.equal(hashEnv.fields.get('reader-view').hidden, true);
  assert.equal(hashEnv.events('page_view')[0].page_title, 'Lilyzono – Studio');
});

test('Studio and sample deep links open the editor without claiming unrelated hash routes', () => {
  for (const [hash, mode] of [['#studio', 'edit'], ['#studio-demo', 'edit'], ['#studio-not-a-route', 'read']]) {
    const env = loadFrontend({}, 'localhost', `http://localhost/${hash}`);
    env.app.setupAppMode();
    assert.equal(env.app.getAppMode(), mode, hash);
    assert.equal(env.fields.get('workspace').hidden, mode !== 'edit', hash);
  }
});

test('api-key-session-only stores API key only in sessionStorage and restores on reload', () => {
  const local = new Map();
  const session = new Map();
  const makeStorage = map => ({
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k),
  });
  function setupMocked(localMap, sessionMap) {
    const domFields = new Map();
    const makeEl = id => {
      const listeners = new Map();
      const el = {
        value: '',
        checked: false,
        hidden: false,
        disabled: false,
        options: [],
        dataset: {},
        replaceChildren(...opts) { el.options = opts; },
        addEventListener(type, fn) { (listeners.get(type) ?? listeners.set(type, []).get(type)).push(fn); },
        dispatchEvent(ev) { for (const fn of listeners.get(ev.type) ?? []) fn(ev); },
        click() { el.dispatchEvent({ type: 'click' }); },
        querySelector: () => null,
      };
      domFields.set(id, el);
      return el;
    };
    const env = loadFrontend({
      document: { querySelectorAll: () => [], getElementById: id => domFields.get(id) ?? makeEl(id) },
      localStorage: makeStorage(localMap),
      sessionStorage: makeStorage(sessionMap),
      Event: class Event { constructor(t) { this.type = t; } },
    });
    env.app.setupSharedTranslationSettings();
    return domFields;
  }

  const dom = setupMocked(local, session);
  dom.get('api-key').value = 'AIzaSessionOnlySecret';
  dom.get('api-key-session-only').checked = true;
  dom.get('api-key-session-only').dispatchEvent({ type: 'change' });

  assert.equal(session.get('lilyzono.api.key'), 'AIzaSessionOnlySecret');
  const savedMeta = JSON.parse(local.get('lilyzono.api.config'));
  assert.equal(savedMeta.sessionOnly, true);
  assert.equal(savedMeta.apiKey, undefined);

  const reloaded = setupMocked(local, session);
  assert.equal(reloaded.get('api-key-session-only').checked, true);
  assert.equal(reloaded.get('api-key').value, 'AIzaSessionOnlySecret');
});

test('formatChapterTitle avoids duplicate series and chapter names', () => {
  const { app } = loadFrontend();
  assert.equal(app.formatChapterTitle('sample-manga-01', 'sample-manga-01'), 'sample-manga-01');
  assert.equal(app.formatChapterTitle('Frieren', 'Chap 12'), 'Frieren · Chap 12');
  assert.equal(app.formatChapterTitle('Frieren', 'Chương 5'), 'Frieren · Chương 5');
  assert.equal(app.formatChapterTitle('Frieren', '12'), 'Frieren · Chap 12');
  assert.equal(app.formatChapterTitle('Oshi no Ko', ''), 'Oshi no Ko');
});

test('clicking ← Chọn chap mid-translation immediately cancels pending work and re-enables UI', async () => {
  const png = new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' });
  let releaseWorker;
  const workerBlocked = new Promise(resolve => {
    releaseWorker = resolve;
  });

  class DeferredWorker {
    constructor() {}
    postMessage() {
      workerBlocked.then(() => {
        this.onmessage?.({ data: { result: [] } });
      });
    }
    terminate() {}
  }

  const { app, fields } = loadFrontend({
    File,
    URL: { createObjectURL: () => 'blob:page', revokeObjectURL() {} },
    Worker: DeferredWorker,
    setTimeout() {},
  }, 'lilyzono.pages.dev');

  const readerCtl = app.setupLocalReader();
  const get = id => fields.get(id);
  get('raw-translation-provider').value = 'local';
  await readerCtl.openLocalFiles([new File([png], '001.png', { type: 'image/png' })], false);

  const pendingRead = get('raw-translate').click();
  await new Promise(resolve => setTimeout(resolve, 10));

  assert.equal(get('reader-open-files').disabled, true);
  assert.equal(get('raw-translate').disabled, true);

  get('chapter-reader-back').click();

  assert.equal(get('reader-open-files').disabled, false);
  assert.equal(get('raw-translate').disabled, false);
  assert.equal(get('chapter-reader').hidden, true);

  releaseWorker();
  await pendingRead;

  assert.equal(get('reader-open-files').disabled, false);
  assert.equal(get('chapter-reader').hidden, true);
});

test('auto-glossary loads matching series preset on local open and saves edits from reader home', async () => {
  const store = new Map();
  const storage = {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, val) => { store.set(key, String(val)); },
  };
  const png = new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' });
  const { app, fields } = loadFrontend({
    File,
    localStorage: storage,
    URL: { createObjectURL: () => 'blob:page', revokeObjectURL() {} },
    setTimeout() {},
  });

  app.saveGlossaryPreset('Frieren', 'ヒンメル → Himmel');
  const readerCtl = app.setupLocalReader();
  const get = id => fields.get(id);

  const frierenPage = new File([png], '001.png', { type: 'image/png' });
  Object.defineProperty(frierenPage, 'webkitRelativePath', { value: 'Frieren/Chap 1/001.png' });
  await readerCtl.openLocalFiles([frierenPage], false);

  assert.equal(get('raw-translation-guide').value, 'ヒンメル → Himmel');
  assert.match(get('reader-glossary-hint').textContent, /Frieren/);
  assert.equal(get('reader-glossary-hint').hidden, false);

  get('raw-translation-guide').value = 'ヒンメル → Himmel\nフェルン → Fern';
  get('reader-save-glossary').click();
  assert.equal(app.findGlossaryPresetByName('Frieren')?.content, 'ヒンメル → Himmel\nフェルン → Fern');

  const bocchiPage = new File([png], '001.png', { type: 'image/png' });
  Object.defineProperty(bocchiPage, 'webkitRelativePath', { value: 'Bocchi/Chap 1/001.png' });
  await readerCtl.openLocalFiles([bocchiPage], false);

  assert.equal(get('raw-translation-guide').value, '');
  assert.equal(get('reader-glossary-hint').hidden, true);
});

test('backup payload exports history metadata and glossaries, rejects invalid JSON, and merges last-write-wins', async () => {
  const storageMap = new Map();
  const historyRecords = new Map();
  const storage = {
    getItem: key => (storageMap.has(key) ? storageMap.get(key) : null),
    setItem: (key, val) => { storageMap.set(key, String(val)); },
  };

  function makeReq(executor) {
    const req = {};
    queueMicrotask(() => {
      try {
        req.result = executor();
        req.onsuccess?.();
      } catch (err) {
        req.error = err;
        req.onerror?.();
      }
    });
    return req;
  }

  const fakeDb = {
    objectStoreNames: { contains: () => true },
    transaction(stores) {
      const tx = {
        oncomplete: null,
        onabort: null,
        objectStore(name) {
          assert.equal(name, 'chapters');
          return {
            getAll: () => makeReq(() => Array.from(historyRecords.values())),
            put: rec => makeReq(() => {
              historyRecords.set(rec.id, rec);
              queueMicrotask(() => tx.oncomplete?.());
              return rec.id;
            }),
          };
        },
      };
      if (stores === 'chapters') {
        queueMicrotask(() => tx.oncomplete?.());
      }
      return {
        ...tx,
        set oncomplete(fn) { tx.oncomplete = fn; },
        get oncomplete() { return tx.oncomplete; },
        objectStore(name) {
          assert.equal(name, 'chapters');
          return {
            getAll() {
              const req = { result: Array.from(historyRecords.values()) };
              queueMicrotask(() => tx.oncomplete?.());
              return req;
            },
            put(rec) {
              historyRecords.set(rec.id, rec);
              const req = { result: rec.id };
              queueMicrotask(() => tx.oncomplete?.());
              return req;
            },
          };
        },
      };
    },
  };

  const indexedDB = {
    open() {
      const req = { result: fakeDb };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    },
  };

  const { app } = loadFrontend({ localStorage: storage, indexedDB });
  historyRecords.set('["local:Frieren","1"]', {
    id: '["local:Frieren","1"]',
    manga: 'local:Frieren',
    chapter: '1',
    title: 'Frieren',
    position: 8,
    time: 2000,
  });
  app.saveGlossaryPreset('Frieren', 'フェルン → Fern');

  const exported = await app.buildBackupPayload();
  assert.equal(exported.app, 'lilyzono');
  assert.equal(exported.version, 1);
  assert.equal(exported.history.length, 1);
  assert.equal(exported.glossaries.length, 1);

  assert.throws(() => app.parseBackupPayload('{bad json'), /JSON hợp lệ/);
  assert.throws(() => app.parseBackupPayload(JSON.stringify({ app: 'other', version: 1 })), /không tương thích/);

  const parsed = app.parseBackupPayload(JSON.stringify({
    app: 'lilyzono',
    version: 1,
    exportedAt: 3000,
    history: [
      { id: 'ignored', manga: 'local:Frieren', chapter: '1', title: 'Frieren', position: 2, time: 1000 },
      { id: 'ignored', manga: 'local:Frieren', chapter: '2', title: 'Frieren', position: 4, time: 3000 },
    ],
    glossaries: [
      { id: 'g1', name: 'Bocchi', content: 'ひとり → Hitori', updatedAt: 3000 },
    ],
  }));

  const merged = await app.importBackupPayload(parsed);
  assert.equal(merged.historyMerged, 1);
  assert.equal(merged.glossariesMerged, 1);
  assert.equal(historyRecords.get('["local:Frieren","1"]').position, 8);
  assert.equal(historyRecords.get('["local:Frieren","2"]').position, 4);
  assert.equal(app.findGlossaryPresetByName('Bocchi')?.content, 'ひとり → Hitori');
});

test('reader width pills persist selection and hide automatically in horizontal layouts', () => {
  const storage = new Map();
  const domFields = new Map();
  const makeNode = (id, tag = 'div', attrs = {}) => {
    const handlers = {};
    const node = {
      tagName: tag.toUpperCase(),
      hidden: false,
      disabled: false,
      value: '',
      children: [],
      options: [],
      textContent: '',
      attributes: {},
      dataset: { ...attrs },
      style: { setProperty() {}, removeProperty() {}, getPropertyValue: () => '' },
      classList: { toggle() {} },
      setAttribute(name, val) {
        this.attributes[name] = String(val);
      },
      getAttribute(name) {
        return this.attributes[name] ?? null;
      },
      append(...items) { this.children.push(...items); },
      prepend(...items) { this.children.unshift(...items); },
      replaceChildren(...items) { this.children = [...items]; },
      addEventListener(type, fn) { (handlers[type] ||= []).push(fn); },
      dispatchEvent(ev) { for (const fn of handlers[ev.type] || []) fn(ev); },
      click() { this.dispatchEvent({ type: 'click' }); },
      focus() {},
      scrollIntoView() {},
      querySelectorAll(selector) {
        if (selector === '[data-reader-width]') return widthBtns;
        if (selector === '[data-layout]') return [];
        return [];
      },
    };
    if (id) domFields.set(id, node);
    return node;
  };

  const widthBtns = [
    makeNode('', 'button', { readerWidth: 'narrow' }),
    makeNode('', 'button', { readerWidth: 'medium' }),
    makeNode('', 'button', { readerWidth: 'wide' }),
  ];

  for (const id of [
    'chapter-reader',
    'chapter-reader-heading',
    'chapter-reader-status',
    'chapter-reader-jump',
    'chapter-reader-layout',
    'chapter-reader-width-pills',
    'chapter-reader-pages',
    'chapter-reader-nav',
    'chapter-reader-prev',
    'chapter-reader-next',
    'chapter-reader-counter',
    'chapter-reader-version',
    'chapter-reader-retry',
    'chapter-reader-fit',
  ]) {
    makeNode(id);
  }
  domFields.get('chapter-reader-layout').value = 'vertical';

  const { app } = loadFrontend({
    Event,
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => { storage.set(k, v); },
    },
    URL: { createObjectURL: () => 'blob:p', revokeObjectURL() {} },
    document: {
      getElementById: id => domFields.get(id) ?? makeNode(id),
      createElement: () => makeNode(),
      addEventListener() {},
    },
  });

  app.createChapterReader();
  const list = domFields.get('chapter-reader-pages');
  const widthGroup = domFields.get('chapter-reader-width-pills');
  const layoutEl = domFields.get('chapter-reader-layout');

  assert.equal(list.attributes['data-reader-width'], 'medium');
  assert.equal(widthGroup.hidden, false);

  widthBtns[0].click();
  assert.equal(storage.get('lilyzono.reader.width'), 'narrow');
  assert.equal(list.attributes['data-reader-width'], 'narrow');
  assert.equal(widthBtns[0].attributes['aria-pressed'], 'true');
  assert.equal(widthBtns[1].attributes['aria-pressed'], 'false');

  layoutEl.value = 'horizontal-rtl';
  layoutEl.dispatchEvent({ type: 'change' });
  assert.equal(widthGroup.hidden, true);

  layoutEl.value = 'vertical';
  layoutEl.dispatchEvent({ type: 'change' });
  assert.equal(widthGroup.hidden, false);
});

test('docs/_headers limits immutable caching to hashed bundles/chunks/versioned paths and docs/index.html links live hashed bundles', () => {
  const { existsSync } = require('node:fs');
  const headersRaw = readFileSync(join(__dirname, '../dist/site/_headers'), 'utf8');
  const blocks = headersRaw.trim().split(/\r?\n\r?\n/);
  const allowedImmutable = new Set(['/assets/bundles/*', '/assets/chunks/*', '/assets/wllama/4.0.0/*']);
  for (const block of blocks) {
    const lines = block.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const route = lines[0];
    if (lines.some(line => /\bimmutable\b/i.test(line))) {
      assert.ok(allowedImmutable.has(route), `Disallowed immutable cache header on mutable route: ${route}`);
    }
  }

  const indexHtml = readFileSync(join(__dirname, '../dist/site/index.html'), 'utf8');
  const cssMatch = indexHtml.match(/href="(assets\/bundles\/app-[^"]+\.min\.css)"/);
  const jsMatch = indexHtml.match(/src="(assets\/bundles\/lilyzono-[^"]+\.js)"/);
  assert.ok(cssMatch, 'docs/index.html must reference content-hashed CSS bundle');
  assert.ok(jsMatch, 'docs/index.html must reference content-hashed JS bundle');
  assert.equal(existsSync(join(__dirname, '../dist/site', cssMatch[1])), true);
  assert.equal(existsSync(join(__dirname, '../dist/site', jsMatch[1])), true);
});

test('downloadCbz packages translated pages into a portable .cbz archive with sanitized filenames', async () => {
  const png = new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' });
  const blobByUrl = new Map();
  let seq = 0;
  const anchors = [];
  const { app, events } = loadFrontend({
    Blob,
    URL: {
      createObjectURL(blob) {
        const url = `blob:cbz-${++seq}`;
        blobByUrl.set(url, blob);
        return url;
      },
      revokeObjectURL() {},
    },
    document: {
      addEventListener() {},
      getElementById: () => mockElement(),
      createElement(tag) {
        if (tag === 'canvas') return mockCanvas(new Blob(['cbz-png'], { type: 'image/png' }));
        const el = Object.assign(mockElement(), {
          dataset: {},
          click() { anchors.push({ href: el.href, download: el.download }); },
          remove() {},
        });
        return el;
      },
      body: { append() {} },
    },
  });

  const session = app.createTypesetSession();
  const container = mockElement();
  const fileA = new File([png], '001.png', { type: 'image/png' });
  const fileB = new File([png], '002.png', { type: 'image/png' });
  await session.appendSaved(fileA, { version: 1, font: 'Arial', entries: [] }, container, () => {});
  await session.appendSaved(fileB, { version: 1, font: 'Arial', entries: [] }, container, () => {});

  const count = await session.downloadCbz('Frieren: Beyond/End? · Chap 1', () => {});
  assert.equal(count, 2);
  assert.equal(anchors.length, 1);
  assert.equal(anchors[0].download, 'Frieren_ Beyond_End_ · Chap 1.cbz');

  const cbzBlob = blobByUrl.get(anchors[0].href);
  assert.ok(cbzBlob);
  const extracted = await app.readChapterArchive(cbzBlob);
  assert.deepEqual(Array.from(extracted, entry => entry.filename), ['001.png', '002.png']);
  assert.equal(events('lilyzono_feature_reader_export_cbz').length, 1);
});

test('reader shortcuts handle width (1/2/3), fullscreen (F), chapter nav ([/]), Esc exit, and progress bar updates', async () => {
  const storage = new Map();
  const domFields = new Map();
  const docHandlers = {};
  let fullscreenCalls = 0;

  const makeNode = (id, tag = 'div', attrs = {}) => {
    const handlers = {};
    const classes = new Set();
    const styleProps = {};
    const node = {
      tagName: tag.toUpperCase(),
      hidden: false,
      disabled: false,
      open: false,
      value: '',
      children: [],
      options: [],
      textContent: '',
      attributes: {},
      dataset: { ...attrs },
      style: {
        setProperty(name, val) { styleProps[name] = String(val); },
        getPropertyValue(name) { return styleProps[name] ?? ''; },
        removeProperty(name) { delete styleProps[name]; },
      },
      classList: {
        toggle(cls, force) {
          if (force === undefined) {
            if (classes.has(cls)) classes.delete(cls);
            else classes.add(cls);
          } else if (force) classes.add(cls);
          else classes.delete(cls);
        },
        contains(cls) { return classes.has(cls); },
      },
      setAttribute(name, val) { this.attributes[name] = String(val); },
      getAttribute(name) { return this.attributes[name] ?? null; },
      append(...items) { this.children.push(...items); },
      prepend(...items) { this.children.unshift(...items); },
      replaceChildren(...items) { this.children = [...items]; },
      addEventListener(type, fn) { (handlers[type] ||= []).push(fn); },
      dispatchEvent(ev) { for (const fn of handlers[ev.type] || []) fn(ev); },
      click() { this.dispatchEvent({ type: 'click' }); },
      focus() {},
      scrollIntoView() {},
      querySelectorAll(selector) {
        if (selector === '[data-reader-width]') return widthBtns;
        if (selector === '[data-layout]') return [];
        return [];
      },
    };
    if (id) domFields.set(id, node);
    return node;
  };

  const widthBtns = [
    makeNode('', 'button', { readerWidth: 'narrow' }),
    makeNode('', 'button', { readerWidth: 'medium' }),
    makeNode('', 'button', { readerWidth: 'wide' }),
  ];

  for (const id of [
    'reader-view',
    'chapter-reader',
    'chapter-reader-heading',
    'chapter-reader-status',
    'chapter-reader-jump',
    'chapter-reader-layout',
    'chapter-reader-width-pills',
    'chapter-reader-pages',
    'chapter-reader-nav',
    'chapter-reader-prev',
    'chapter-reader-next',
    'chapter-reader-prev-chap',
    'chapter-reader-next-chap',
    'chapter-reader-back',
    'chapter-reader-counter',
    'chapter-reader-version',
    'chapter-reader-export-cbz',
    'chapter-reader-fullscreen',
    'chapter-reader-progress',
    'chapter-reader-retry',
    'chapter-reader-fit',
    'shortcuts-dialog',
    'layer-dialog',
  ]) {
    makeNode(id);
  }
  domFields.get('chapter-reader-layout').value = 'vertical';

  let backClicks = 0;
  let nextChapClicks = 0;
  domFields.get('chapter-reader-back').addEventListener('click', () => { backClicks++; });
  domFields.get('chapter-reader-next-chap').addEventListener('click', () => { nextChapClicks++; });

  const { app } = loadFrontend({
    Event,
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => { storage.set(k, v); },
    },
    URL: { createObjectURL: () => 'blob:p', revokeObjectURL() {} },
    Image: function MockImg() {
      return Object.assign(makeNode(), { naturalWidth: 800, naturalHeight: 1200, complete: true });
    },
    document: {
      fullscreenElement: null,
      documentElement: {
        requestFullscreen: () => {
          fullscreenCalls++;
          return new Promise(() => {});
        },
      },
      getElementById: id => domFields.get(id) ?? makeNode(id),
      createElement: () => makeNode(),
      addEventListener(type, fn) { (docHandlers[type] ||= []).push(fn); },
    },
  });

  const reader = app.createChapterReader();
  const png = new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' });
  reader.open(3, { id: 'm/1', manga: 'm', chapter: '1', title: 'Manga' });
  reader.setOriginals([
    { filename: '001.png', image: png },
    { filename: '002.png', image: png },
    { filename: '003.png', image: png },
  ]);
  reader.show(false);

  const list = domFields.get('chapter-reader-pages');
  const progress = domFields.get('chapter-reader-progress');
  const jump = domFields.get('chapter-reader-jump');
  const readerView = domFields.get('reader-view');
  const fireKey = key => {
    for (const fn of docHandlers.keydown || []) {
      fn({ key, defaultPrevented: false, altKey: false, ctrlKey: false, metaKey: false, target: {}, preventDefault() {} });
    }
  };

  assert.equal(progress.style.getPropertyValue('width'), '33%');
  jump.value = '2';
  jump.dispatchEvent({ type: 'change' });
  assert.equal(progress.style.getPropertyValue('width'), '100%');

  fireKey('1');
  assert.equal(list.attributes['data-reader-width'], 'narrow');
  fireKey('3');
  assert.equal(list.attributes['data-reader-width'], 'wide');

  fireKey(']');
  assert.equal(nextChapClicks, 1);

  const fsBtn = domFields.get('chapter-reader-fullscreen');
  fireKey('f');
  assert.equal(fullscreenCalls, 1);
  assert.equal(readerView.classList.contains('is-immersive'), true);
  assert.equal(fsBtn.attributes['aria-pressed'], 'true');

  // Guard: shortcuts do not fire while shortcuts dialog is open.
  domFields.get('shortcuts-dialog').open = true;
  fireKey('Escape');
  assert.equal(readerView.classList.contains('is-immersive'), true);
  domFields.get('shortcuts-dialog').open = false;

  // Esc exits immersive mode first, then exits chapter on second press.
  fireKey('Escape');
  assert.equal(readerView.classList.contains('is-immersive'), false);
  assert.equal(fsBtn.attributes['aria-pressed'], 'false');
  assert.equal(backClicks, 0);

  fireKey('Escape');
  assert.equal(backClicks, 1);
});

test('backup preserves total page count and clearAllChapterHistory clears chapters and sources', async () => {
  const storageMap = new Map();
  const historyRecords = new Map();
  const sourceRecords = new Map();
  const storage = {
    getItem: key => (storageMap.has(key) ? storageMap.get(key) : null),
    setItem: (key, val) => { storageMap.set(key, String(val)); },
  };

  const fakeDb = {
    objectStoreNames: { contains: () => true },
    transaction() {
      const tx = { oncomplete: null, onabort: null };
      return {
        ...tx,
        set oncomplete(fn) { tx.oncomplete = fn; },
        get oncomplete() { return tx.oncomplete; },
        objectStore(name) {
          const map = name === 'sources' ? sourceRecords : historyRecords;
          return {
            getAll() {
              const req = { result: Array.from(map.values()) };
              queueMicrotask(() => tx.oncomplete?.());
              return req;
            },
            put(rec) {
              map.set(rec.id, rec);
              const req = { result: rec.id };
              queueMicrotask(() => tx.oncomplete?.());
              return req;
            },
            clear() {
              map.clear();
              const req = { result: undefined };
              queueMicrotask(() => tx.oncomplete?.());
              return req;
            },
          };
        },
      };
    },
  };

  const { app } = loadFrontend({
    localStorage: storage,
    indexedDB: {
      open() {
        const req = { result: fakeDb };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
    },
  });

  historyRecords.set('["local:Frieren","1"]', {
    id: '["local:Frieren","1"]',
    manga: 'local:Frieren',
    chapter: '1',
    title: 'Frieren',
    position: 5,
    total: 24,
    time: 5000,
  });
  sourceRecords.set('["local:Frieren","1"]', [{ filename: '001.png', image: new Blob(['a']) }]);

  const exported = await app.buildBackupPayload();
  assert.equal(exported.history[0].total, 24);
  const parsed = app.parseBackupPayload(JSON.stringify(exported));
  assert.equal(parsed.history[0].total, 24);

  await app.clearAllChapterHistory();
  assert.equal(historyRecords.size, 0);
  assert.equal(sourceRecords.size, 0);
});

test('official-directory strictly allowlists licensed publisher links and searches AniList without unofficial domains', async () => {
  const seenRequests = [];
  const { app } = loadFrontend({
    URL,
    async fetch(url, init) {
      seenRequests.push({ url, body: JSON.parse(init.body) });
      return new Response(
        JSON.stringify({
          data: {
            Page: {
              media: [
                {
                  id: 118586,
                  title: {
                    english: 'Frieren: Beyond Journey’s End',
                    romaji: 'Sousou no Frieren',
                    native: '葬送のフリーレン',
                  },
                  coverImage: { large: 'https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/bx118586.jpg' },
                  status: 'RELEASING',
                  chapters: 140,
                  averageScore: 88,
                  genres: ['Adventure', 'Drama', 'Fantasy'],
                  description: '<p>Elf mage <b>Frieren</b> journeys onward.&nbsp;New line</p>',
                  externalLinks: [
                    { url: 'https://www.viz.com/vizmanga/chapters/frieren', site: 'Viz' },
                    { url: 'https://www.sunday-webry.com/episode/13933686331667028198', site: 'Sunday Webry' },
                    { url: 'http://sunday-webry.com/insecure', site: 'Insecure' },
                    { url: 'https://unofficial-pirate.example/frieren', site: 'Pirate' },
                    { url: 'javascript:alert(1)', site: 'XSS' },
                  ],
                },
              ],
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    },
  });

  assert.equal(app.sanitizeOfficialUrl('https://shonenjumpplus.com/episode/123')?.label, 'Shonen Jump+');
  assert.equal(app.sanitizeOfficialUrl('https://sketchy-raws.invalid/manga'), null);
  assert.equal(app.sanitizeOfficialUrl('http://shonenjumpplus.com/episode/123'), null);
  for (const host of ['mangapark.jp', 'www.kadocomi.jp', 'mangacross.jp', 'global.bookwalker.jp', 'unlisted.pixiv.net']) {
    assert.equal(app.sanitizeOfficialUrl(`https://${host}/series/123`), null, host);
  }
  assert.equal(app.sanitizeOfficialUrl('https://comic.pixiv.net/works/123')?.label, 'Pixiv Comic');
  assert.equal(app.sanitizeOfficialUrl('https://manga-park.com/title/123')?.label, 'Manga Park');
  assert.equal(app.sanitizeOfficialUrl('https://comic-days.com/rss/series/123'), null);
  assert.equal(app.sanitizeOfficialUrl('https://www.viz.com/cover%2Ejpg?ref=1'), null);

  const items = await app.searchOfficialManga('Frieren');
  assert.equal(seenRequests.length, 1);
  assert.equal(seenRequests[0].url, 'https://graphql.anilist.co');
  assert.match(seenRequests[0].body.query, /isAdult:\s*false/);
  assert.equal(items.length, 1);
  assert.equal(items[0].status, 'Đang ra');
  assert.equal(items[0].synopsis, 'Elf mage Frieren journeys onward. New line');
  assert.deepEqual(
    Array.from(items[0].directLinks, l => l.label),
    ['Sunday Webry', 'VIZ'],
  );
  assert.equal(items[0].searchLinks.length, 4);
  assert.match(items[0].searchLinks[0].url, /^https:\/\/shonenjumpplus\.com\/search\?q=/);

  // Repeat query uses in-memory TTL cache instead of hitting network again.
  const cached = await app.searchOfficialManga('frieren');
  assert.equal(cached.length, 1);
  assert.equal(seenRequests.length, 1);
});

test('official-search-intel resolves Vietnamese aliases, acronyms, and Damerau-Levenshtein typos', () => {
  const { app } = loadFrontend();
  assert.equal(app.normalizeSearchText('Pháp Sư Tiễn Táng!'), 'phap su tien tang');
  assert.equal(app.damerauLevenshtein('frieren', 'freren'), 1);
  assert.equal(app.damerauLevenshtein('piece', 'peice'), 1);

  const vnFrieren = app.resolveLocalTitleSuggestions('Pháp sư tiễn táng');
  assert.equal(vnFrieren.exactAlias?.query, 'Sousou no Frieren');

  const vnJjk = app.resolveLocalTitleSuggestions('Chú thuật hồi chiến');
  assert.equal(vnJjk.exactAlias?.query, 'Jujutsu Kaisen');

  const acroJjk = app.resolveLocalTitleSuggestions('JJK');
  assert.equal(acroJjk.exactAlias?.query, 'Jujutsu Kaisen');

  const vnOp = app.resolveLocalTitleSuggestions('Đảo hải tặc');
  assert.equal(vnOp.exactAlias?.query, 'One Piece');

  const acroKny = app.resolveLocalTitleSuggestions('KNY');
  assert.equal(acroKny.exactAlias?.query, 'Kimetsu no Yaiba');

  assert.equal(app.suggestCorrectedQuery('Freren')?.query, 'Sousou no Frieren');
  assert.equal(app.suggestCorrectedQuery('Jujustu Kaisen')?.query, 'Jujutsu Kaisen');
  assert.equal(app.suggestCorrectedQuery('One Peice')?.query, 'One Piece');
  assert.equal(app.suggestCorrectedQuery('Dandadn')?.query, 'Dandadan');
});

test('searchOfficialMangaAdvanced auto-corrects Vietnamese aliases, forwards filters/pagination, and recovers typos using only AniList', async () => {
  const calls = [];
  const { app } = loadFrontend({
    URL,
    async fetch(url, init) {
      if (String(url).startsWith('https://graphql.anilist.co')) {
        const body = JSON.parse(init.body);
        calls.push({ kind: 'anilist', variables: body.variables });
        const q = String(body.variables.search || '').toLowerCase();
        if (q.includes('frieren')) {
          return new Response(
            JSON.stringify({
              data: {
                Page: {
                  pageInfo: { currentPage: 1, hasNextPage: true },
                  media: [
                    {
                      id: 118586,
                      title: { english: 'Frieren: Beyond Journey’s End', romaji: 'Sousou no Frieren', native: '葬送のフリーレン' },
                      synonyms: ['Phap su tien tang'],
                      coverImage: { large: 'https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/bx118586.jpg' },
                      status: 'RELEASING',
                      chapters: 140,
                      averageScore: 88,
                      genres: ['Adventure', 'Drama', 'Fantasy'],
                      externalLinks: [{ url: 'https://www.viz.com/vizmanga/chapters/frieren', site: 'Viz' }],
                    },
                  ],
                },
              },
            }),
            { status: 200 },
          );
        }
        if (q === 'mokushiroku yonkishii' || q === 'four knights of the apocalypse') {
          return new Response(
            JSON.stringify({
              data: {
                Page: {
                  pageInfo: { currentPage: 1, hasNextPage: false },
                  media: [
                    {
                      id: 128000,
                      title: { english: 'Four Knights of the Apocalypse', romaji: 'Mokushiroku no Yonkishi', native: '黙示録の四騎士' },
                      coverImage: { large: 'https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/bx128000.jpg' },
                      status: 'RELEASING',
                      chapters: 160,
                      averageScore: 79,
                      genres: ['Action', 'Adventure', 'Fantasy'],
                      externalLinks: [{ url: 'https://kmanga.kodansha.com/title/10002/episode/319950', site: 'K MANGA' }],
                    },
                  ],
                },
              },
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({ data: { Page: { pageInfo: { currentPage: 1, hasNextPage: false }, media: [] } } }),
          { status: 200 },
        );
      }

      calls.push({ kind: 'unexpected', url: String(url) });
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  const vnResult = await app.searchOfficialMangaAdvanced({
    query: 'Pháp sư tiễn táng',
    genre: 'Fantasy',
    status: 'RELEASING',
    sort: 'POPULARITY_DESC',
    page: 2,
  });
  assert.equal(vnResult.autoCorrectedFrom, 'Pháp sư tiễn táng');
  assert.equal(vnResult.resolvedQuery, 'Sousou no Frieren');
  assert.equal(vnResult.hasNextPage, true);
  assert.equal(vnResult.items[0].title, 'Frieren: Beyond Journey’s End');
  assert.equal(calls[0].kind, 'anilist');
  assert.equal(calls[0].variables.search, 'Sousou no Frieren');
  assert.equal(calls[0].variables.genre, 'Fantasy');
  assert.equal(calls[0].variables.status, 'RELEASING');
  assert.equal(calls[0].variables.page, 2);
  assert.equal(calls[0].variables.sort[0], 'POPULARITY_DESC');

  const recovered = await app.searchOfficialMangaAdvanced({ query: 'Mokushiroku no Yonkishii' });
  assert.ok(calls.every(c => c.kind === 'anilist'));
  assert.equal(recovered.resolvedQuery, 'Four Knights of the Apocalypse');
  assert.equal(recovered.autoCorrectedFrom, 'Mokushiroku no Yonkishii');
  assert.equal(recovered.items.length, 1);
  assert.equal(recovered.items[0].title, 'Four Knights of the Apocalypse');
});

test('fetchOfficialAutocomplete merges Vietnamese alias suggestions with live AniList results without duplicates', async () => {
  const { app } = loadFrontend({
    URL,
    async fetch() {
      return new Response(
        JSON.stringify({
          data: {
            Page: {
              media: [
                {
                  id: 118586,
                  title: { english: 'Frieren: Beyond Journey’s End', romaji: 'Sousou no Frieren' },
                  coverImage: { medium: 'https://s4.anilist.co/file/anilistcdn/media/manga/cover/medium/bx118586.jpg' },
                  averageScore: 88,
                  popularity: 120000,
                },
                {
                  id: 145000,
                  title: { english: 'Sousou no Frieren Anthology', romaji: 'Sousou no Frieren Anthology' },
                  coverImage: { medium: 'https://s4.anilist.co/file/anilistcdn/media/manga/cover/medium/bx145000.jpg' },
                  averageScore: 76,
                  popularity: 8000,
                },
              ],
            },
          },
        }),
        { status: 200 },
      );
    },
  });

  const suggestions = await app.fetchOfficialAutocomplete('Pháp sư tiễn');
  assert.equal(suggestions.length >= 2, true);
  const queries = Array.from(suggestions, s => s.query.toLowerCase());
  assert.equal(queries.includes('sousou no frieren'), true);
  assert.equal(new Set(Array.from(suggestions, s => s.label.toLowerCase())).size, suggestions.length);
  const frierenItem = Array.from(suggestions).find(s => s.query === 'Sousou no Frieren');
  assert.match(String(frierenItem?.coverUrl || ''), /^https:\/\/s4\.anilist\.co\//);
});

test('classifyOfficialLinks prefers series URLs over individual chapters from the same publisher, plus cleanFullSynopsis and monogram', () => {
  const { app } = loadFrontend({ URL });
  const deduped = app.classifyOfficialLinks([
    { url: 'https://www.viz.com/series/frieren-beyond-journeys-end' },
    { url: 'https://www.viz.com/vizmanga/chapters/frieren' },
    { url: 'https://www.sunday-webry.com/detail.php?title_id=1093' },
  ]);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].label, 'Sunday Webry');
  assert.equal(deduped[1].label, 'VIZ');
  assert.equal(deduped[1].url, 'https://www.viz.com/series/frieren-beyond-journeys-end');

  assert.equal(app.getTitleMonogram('Gokurakugai'), 'GO');
  assert.equal(app.getTitleMonogram('One Piece'), 'OP');
  assert.match(app.cleanFullSynopsis('<b>Line 1</b> &amp; Line 2', 12), /…$/);
});

test('official-library manages followed manga CRUD, chapter increment, URL sanitization, and backup v1 round-trip', async () => {
  const storage = new Map();
  const { app } = loadFrontend({
    URL,
    localStorage: {
      getItem: key => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: key => storage.delete(key),
    },
    indexedDB: undefined,
  });

  assert.equal(app.incrementChapterLabel(''), '1');
  assert.equal(app.incrementChapterLabel('42'), '43');
  assert.equal(app.incrementChapterLabel('Chap 12'), 'Chap 13');
  assert.equal(app.incrementChapterLabel('Ch. 9.5'), 'Ch. 10');

  const toggled = app.toggleFollowManga({
    id: 118586,
    title: 'Frieren',
    nativeTitle: '葬送のフリーレン',
    subtitle: 'Sousou no Frieren',
    synonyms: [],
    coverUrl: 'https://s4.anilist.co/frieren.jpg',
    status: 'Đang ra',
    chapters: 140,
    score: 88,
    genres: ['Fantasy'],
    synopsis: 'Short',
    fullSynopsis: 'Full',
    directLinks: [{ label: 'Sunday Webry', url: 'https://www.sunday-webry.com/episode/1', region: 'jp', kind: 'direct' }],
    searchLinks: [],
  });
  assert.equal(toggled.followed, true);
  assert.equal(app.loadFollowedManga().length, 1);

  const updated = app.updateFollowedChapter(118586, { currentChapter: 'Chap 138' });
  assert.equal(updated?.currentChapter, 'Chap 138');

  const exported = await app.buildBackupPayload();
  assert.equal(exported.library?.length, 1);
  assert.equal(exported.library?.[0].currentChapter, 'Chap 138');

  app.removeFollowedManga(118586);
  assert.equal(app.loadFollowedManga().length, 0);

  const parsed = app.parseBackupPayload(JSON.stringify({
    ...exported,
    library: [
      ...exported.library,
      { id: 999, title: 'Unsafe', preferredUrl: 'https://mangapark.jp/1', currentChapter: 'Chap 2', note: 'Keep',
        coverUrl: 'https://cdn.myanimelist.net/cover.jpg', links: [{ url: 'https://pirate.invalid/1' }, { url: 'https://global.bookwalker.jp/2' }] },
    ],
  }));
  const imported = await app.importBackupPayload(parsed);
  assert.equal(imported.libraryMerged, 2);
  const restored = app.loadFollowedManga();
  const unsafe = Array.from(restored).find(e => e.id === 999);
  assert.equal(unsafe?.preferredUrl, '');
  assert.equal(unsafe?.links.length, 0);
  assert.equal(unsafe?.coverUrl, '');
  assert.equal(unsafe?.currentChapter, 'Chap 2');
  assert.equal(unsafe?.note, 'Keep');
});

test('createChapterReader supports surface theme persistence, hold-to-peek (V), and bottom page scrubber', () => {
  const storage = new Map();
  const nodes = new Map();
  const docHandlers = {};
  const makeEl = (id, tag = 'div', dataset = {}) => {
    const handlers = {};
    const attrs = {};
    const node = {
      id,
      tagName: tag.toUpperCase(),
      hidden: false,
      disabled: false,
      value: '',
      max: '',
      textContent: '',
      dataset: { ...dataset },
      attributes: attrs,
      children: [],
      options: [],
      style: {
        props: {},
        setProperty(k, v) { this.props[k] = v; },
        removeProperty(k) { delete this.props[k]; },
      },
      classList: {
        set: new Set(),
        add(c) { this.set.add(c); },
        remove(c) { this.set.delete(c); },
        toggle(c, force) { force ? this.set.add(c) : this.set.delete(c); },
      },
      setAttribute(k, v) { attrs[k] = String(v); },
      getAttribute(k) { return attrs[k]; },
      replaceChildren(...items) { this.children = items; this.options = items; },
      append(...items) { this.children.push(...items); },
      addEventListener(type, fn) { (handlers[type] ||= []).push(fn); },
      dispatchEvent(ev) { for (const fn of handlers[ev.type] || []) fn(ev); },
      click() { this.dispatchEvent({ type: 'click', preventDefault() {} }); },
      scrollIntoView() {},
      focus() {},
      contains() { return false; },
      querySelectorAll() { return []; },
    };
    if (id) nodes.set(id, node);
    return node;
  };

  makeEl('chapter-reader', 'section');
  makeEl('chapter-reader-heading', 'h2');
  makeEl('chapter-reader-status', 'p');
  makeEl('chapter-reader-jump', 'select');
  const surfaceGroup = makeEl('chapter-reader-surface-pills', 'div');
  const autoPill = makeEl('', 'button', { readerSurface: 'auto' });
  const sepiaPill = makeEl('', 'button', { readerSurface: 'sepia' });
  surfaceGroup.querySelectorAll = () => [autoPill, sepiaPill];
  makeEl('chapter-reader-pages', 'div');
  makeEl('chapter-reader-version', 'button');
  makeEl('chapter-reader-peek', 'button');
  makeEl('chapter-reader-peek-badge', 'div');
  makeEl('chapter-reader-fit', 'button');
  makeEl('chapter-reader-retry', 'button');
  makeEl('chapter-reader-scrubber', 'div');
  makeEl('chapter-reader-range', 'input');
  makeEl('chapter-reader-scrub-label', 'span');
  makeEl('chapter-reader-scrub-pct', 'span');
  makeEl('reader-view', 'div');

  const { app } = loadFrontend({
    Event,
    localStorage: {
      getItem: key => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
    },
    document: {
      getElementById: id => nodes.get(id) ?? null,
      createElement: tag => makeEl('', tag),
      addEventListener: (type, fn) => { (docHandlers[type] ||= []).push(fn); },
    },
    Image: class {
      addEventListener() {}
    },
  });

  const reader = app.createChapterReader();
  sepiaPill.click();
  assert.equal(storage.get('lilyzono.reader.surface'), 'sepia');
  assert.equal(nodes.get('chapter-reader').getAttribute('data-reader-surface'), 'sepia');
  assert.equal(nodes.get('reader-view').getAttribute('data-reader-surface'), 'sepia');
  assert.equal(sepiaPill.getAttribute('aria-pressed'), 'true');

  reader.open(1, { id: '["s","1"]', manga: 's', chapter: '1', title: 'Series' });
  assert.equal(nodes.get('chapter-reader-range').disabled, true);

  reader.open(4, { id: '["s","1"]', manga: 's', chapter: '1', title: 'Series' });
  assert.equal(nodes.get('chapter-reader-range').disabled, false);
  assert.equal(nodes.get('chapter-reader-range').max, '4');
  assert.equal(nodes.get('chapter-reader-scrub-label').textContent, 'Trang 1 / 4');

  nodes.get('chapter-reader').hidden = false;
  for (const fn of docHandlers.keydown || []) {
    fn({ key: 't', defaultPrevented: false, altKey: false, ctrlKey: false, metaKey: false, target: null, preventDefault() {} });
  }
  assert.equal(storage.get('lilyzono.reader.surface'), 'dark');
  assert.equal(nodes.get('chapter-reader').getAttribute('data-reader-surface'), 'dark');
});

test('official-library retains notes without restoring remote covers or publisher URLs across backup round-trip', async () => {
  const storage = new Map();
  const { app } = loadFrontend({
    URL,
    localStorage: {
      getItem: key => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: key => storage.delete(key),
    },
    indexedDB: undefined,
  });

  app.toggleFollowManga({
    id: 105778,
    title: 'Chainsaw Man',
    nativeTitle: 'チェンソーマン',
    subtitle: 'Chainsaw Man',
    synonyms: [],
    coverUrl: 'https://s4.anilist.co/csm.jpg',
    status: 'Đang ra',
    chapters: 180,
    score: 87,
    genres: ['Action'],
    synopsis: 'Short',
    fullSynopsis: 'Full',
    directLinks: [
      { label: 'Shonen Jump+', url: 'https://shonenjumpplus.com/episode/1', region: 'jp', kind: 'direct' },
      { label: 'MANGA Plus', url: 'https://mangaplus.shueisha.co.jp/titles/100037', region: 'global', kind: 'direct' },
    ],
    searchLinks: [],
  });
  const updated = app.updateFollowedChapter(105778, {
    note: 'Arc Public Safety · Ra thứ 3',
    preferredUrl: 'https://mangaplus.shueisha.co.jp/titles/100037',
    preferredLabel: 'MANGA Plus',
  });
  assert.equal(updated?.note, 'Arc Public Safety · Ra thứ 3');
  assert.equal(updated?.preferredLabel, '');
  assert.equal(updated?.coverUrl, '');

  const payload = await app.buildBackupPayload();
  app.removeFollowedManga(105778);
  const parsed = app.parseBackupPayload(JSON.stringify(payload));
  await app.importBackupPayload(parsed);

  const restored = app.loadFollowedManga().find(e => e.id === 105778);
  assert.equal(restored?.note, 'Arc Public Safety · Ra thứ 3');
  assert.equal(restored?.preferredUrl, '');
  assert.equal(restored?.preferredLabel, '');
  assert.equal(restored?.links.length, 0);
  assert.doesNotMatch(JSON.stringify(payload.library), /anilist\.co|shonenjumpplus\.com|mangaplus\.shueisha\.co\.jp/);
});

test('disclaimer presents the six Vietnamese sections without technical or license lists', () => {
  const disclaimer = readFileSync(join(__dirname, '../dist/site/disclaimer.html'), 'utf8');
  assert.match(disclaimer, /<h1>Miễn trừ trách nhiệm và bản quyền<\/h1>/);
  assert.deepEqual(Array.from(disclaimer.matchAll(/<h2\b[^>]*>([^<]+)<\/h2>/g), match => match[1]), [
    '1. Quyền sở hữu trí tuệ',
    '2. Trách nhiệm của người dùng',
    '3. Quyền riêng tư và dữ liệu',
    '4. Độ chính xác của nội dung',
    '5. Giới hạn trách nhiệm',
    '6. Tôn trọng tác giả và tác phẩm',
  ]);
  assert.match(disclaimer, /© 2026 Lilyzono\. Bảo lưu mọi quyền\./);
  assert.doesNotMatch(disclaimer, /BYO Files|id="licenses"|href="licenses\/|giấy phép của bên thứ ba|AniList|Jikan|getDisplayMedia|localStorage/i);
});

test('header links to the public Lilyzono guide and feedback repo in a separate tab', () => {
  const html = readFileSync(join(__dirname, '../dist/site/index.html'), 'utf8');
  const actions = html.match(/<div class="header-actions">([\s\S]*?)<\/div>/)?.[1] ?? '';
  const link = actions.match(/<a id="about-feedback"[\s\S]*?<\/a>/)?.[0] ?? '';
  assert.ok(link.includes('href="https://github.com/lilyzono-rs/helloworld"'));
  assert.match(link, /target="_blank" rel="noopener noreferrer"/);
  assert.match(link, /data-i18n-aria="header.feedbackTitle"/);
  assert.match(link, /<svg class="github-mark"[^>]*fill="currentColor"/);
  assert.match(link, /<span>Feedback<\/span>/);
});

test('footer links only to the disclaimer and retired notices still redirect', () => {
  const docs = join(__dirname, '../dist/site');
  const index = readFileSync(join(docs, 'index.html'), 'utf8');
  const footer = index.match(/<footer class="site-footer">[\s\S]*?<\/footer>/)?.[0] ?? '';
  assert.deepEqual(Array.from(footer.matchAll(/href="([^"]+)"/g), match => match[1]), ['disclaimer.html']);
  assert.doesNotMatch(index, /dmca\.com|dmca-badge/i);
  assert.ok(!readdirSync(docs).includes('dmca-validation.html'));
  assert.doesNotMatch(index, /footer_notices|footer\.notices|Thông tin kỹ thuật|notices\.html/);
  assert.ok(!readdirSync(docs).includes('notices.html'));
  const redirects = readFileSync(join(docs, '_redirects'), 'utf8').split(/\r?\n/);
  for (const path of ['/notices', '/notices.html', '/notices/']) {
    assert.ok(redirects.includes(`${path} /disclaimer 301`), `Missing redirect for ${path}`);
  }
});

test('Studio license page preserves all licenses without the technical overview', () => {
  const docs = join(__dirname, '../dist/site');
  const licenses = readFileSync(join(docs, 'software-licenses.html'), 'utf8');
  assert.doesNotMatch(licenses, /Thông tin kỹ thuật|Xử lý dữ liệu|getDisplayMedia|localStorage/);
  const linked = Array.from(licenses.matchAll(/href="licenses\/([^"]+)"/g), match => match[1]);
  assert.deepEqual(linked.sort(), readdirSync(join(docs, 'licenses')).filter(file => file.endsWith('.txt')).sort());
});

test('reader-home.css overrides full surface tokens', () => {
  const css = readFileSync(join(__dirname, '../dist/site/assets/reader-home.css'), 'utf8');
  assert.match(css, /\.reader-view\.is-reading\[data-reader-surface="sepia"\][\s\S]*--surface:\s*#fbf6ea/);
  assert.match(css, /\.reader-view\.is-reading\[data-reader-surface="dark"\][\s\S]*--surface:\s*#141925/);
  assert.equal(/\.reader-view\[data-reader-surface=/.test(css), false);
});

test('buildPdfFromJpegs generates valid PDF 1.4 binary and multi-CBZ helper groups chapters cleanly', async () => {
  const { app } = loadFrontend();
  const dummyJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
  const pdfBlob = app.buildPdfFromJpegs([
    { jpeg: dummyJpeg, width: 800, height: 1200 },
    { jpeg: dummyJpeg, width: 1000, height: 1400 },
  ]);
  assert.equal(pdfBlob.type, 'application/pdf');
  const bytes = new Uint8Array(await pdfBlob.arrayBuffer());
  const text = Buffer.from(bytes).toString('latin1');
  assert.equal(text.startsWith('%PDF-1.4\n'), true);
  assert.match(text, /\/Type \/Catalog/);
  assert.match(text, /\/Count 2/);
  assert.match(text, /\/Filter \/DCTDecode/);
  assert.match(text, /xref\n0 /);
  assert.match(text, /%%EOF\n$/);

  assert.equal(
    app.inferSharedSeriesTitle(['Frieren Chap 01.cbz', 'Frieren Chap 02.cbz']),
    'Frieren',
  );
  const grouped = app.groupArchiveSeriesName([
    { name: 'Solo Leveling Chapter 1.cbz' },
    { name: 'Solo Leveling Chapter 2.cbz' },
  ]);
  assert.equal(grouped.get(0), 'Solo Leveling');
  assert.equal(grouped.get(1), 'Solo Leveling');

  const folderGrouped = app.groupArchiveSeriesName([
    { name: '01.cbz', relPath: 'MySeries/01.cbz' },
    { name: '02.cbz', relPath: 'MySeries/02.cbz' },
  ]);
  assert.equal(folderGrouped.get(0), 'MySeries');
  assert.equal(folderGrouped.get(1), 'MySeries');
});

test('i18n switcher toggles DOM text/placeholders cleanly between VI and EN with localStorage persistence', () => {
  const storage = new Map();
  const htmlEl = { lang: 'vi', dataset: {} };
  const tabRead = { dataset: { i18n: 'nav.read' }, textContent: 'Đọc truyện' };
  const searchInput = { dataset: { i18nPlaceholder: 'home.searchPlaceholder' }, placeholder: 'Tìm manga…' };
  const toggleBtn = {
    textContent: 'EN',
    title: '',
    attrs: new Map(),
    setAttribute(k, v) { this.attrs.set(k, String(v)); },
  };
  const fakeDoc = {
    documentElement: htmlEl,
    title: 'Lilyzono – Đọc & Dịch Truyện Tranh',
    getElementById: id => (id === 'ui-lang-toggle' ? toggleBtn : null),
    querySelectorAll: selector => {
      if (selector === '[data-i18n]') return [tabRead];
      if (selector === '[data-i18n-placeholder]') return [searchInput];
      return [];
    },
  };
  const { app } = loadFrontend({
    Event,
    localStorage: {
      getItem: key => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: key => storage.delete(key),
    },
  });

  app.setUiLanguage('en', fakeDoc);
  assert.equal(app.getUiLanguage(), 'en');
  assert.equal(storage.get('lilyzono.ui.lang'), 'en');
  assert.equal(htmlEl.lang, 'en');
  assert.equal(tabRead.textContent, app.EN_UI_STRINGS['nav.read']);
  assert.equal(searchInput.placeholder, app.EN_UI_STRINGS['home.searchPlaceholder']);
  assert.equal(toggleBtn.textContent, 'VI');

  app.toggleUiLanguage(fakeDoc);
  assert.equal(app.getUiLanguage(), 'vi');
  assert.equal(storage.get('lilyzono.ui.lang'), 'vi');
  assert.equal(htmlEl.lang, 'vi');
  assert.equal(tabRead.textContent, 'Đọc truyện');
  assert.equal(searchInput.placeholder, 'Tìm manga…');
  assert.equal(toggleBtn.textContent, 'EN');
});

test('Reader defaults to lightweight layout and routes cleanup models independently of Studio and SFX', async () => {
  const png = new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' });
  const workerCalls = [];
  const { app, events, fields } = loadFrontend({
    File,
    URL: { createObjectURL: () => 'blob:page', revokeObjectURL() {} },
    Worker: class {
      postMessage({ type, input }) {
        workerCalls.push({ type, input });
        queueMicrotask(() => {
          if (type === 'clean') {
            this.onmessage({ data: { result: { overlay: null, added: [], rejected: [], skipped: [] } } });
            return;
          }
          this.onmessage({ data: { result: [] } });
        });
      }
      terminate() {}
    },
    createImageBitmap: async () => ({ width: 30, height: 30, close() {} }),
    document: {
      createElement(tag) {
        if (tag === 'canvas') return mockCanvas(png);
        return Object.assign(mockElement(), { dataset: {} });
      },
    },
  }, 'lilyzono.pages.dev');

  fields.set('cleanup-strategy', Object.assign(mockElement(), { value: 'medium' }));
  const readerCtl = app.setupLocalReader();
  const get = id => fields.get(id);
  get('raw-translation-provider').value = 'free';
  get('raw-target').value = 'vi';
  await readerCtl.openLocalFiles([new File([png], '001.png', { type: 'image/png' })], false);

  await get('raw-translate').click();
  assert.equal(workerCalls.length, 1);
  assert.equal(workerCalls[0].type, 'layout');
  assert.equal(workerCalls[0].input.sfxMode, 'keep');
  assert.equal(workerCalls[0].input.detector, 'legacy');
  assert.equal(workerCalls[0].input.cpuOnly, undefined);

  await get('raw-clean').click();
  assert.equal(workerCalls.length, 2);
  assert.equal(workerCalls[1].type, 'layout');
  assert.equal(workerCalls[1].input.sfxMode, 'keep');
  assert.equal(workerCalls[1].input.reviewStartedAt, undefined);
  assert.equal(workerCalls[1].input.detector, 'legacy');
  assert.equal(workerCalls[1].input.prepareCleanup, undefined);
  assert.equal(events('lilyzono_raw_cleanup').length, 1);

  get('sfx-mode').value = 'remove';
  get('sfx-mode').change();
  await get('raw-translate').click();
  assert.deepEqual(workerCalls.slice(2).map(call => call.type), ['layout', 'clean']);
  assert.equal(workerCalls[2].input.detector, 'legacy');
  assert.equal(workerCalls[2].input.recognize, true);
  assert.ok(workerCalls[3].input.reviewStartedAt, 'Light checks for unread SFX when removal is requested');
  for (const [value, cpuOnly] of [['medium', true], ['koharu', undefined]]) {
    const before = workerCalls.length;
    get('chapter-reader-cleanup-strategy').value = value;
    get('chapter-reader-cleanup-strategy').change();
    assert.equal(workerCalls.length, before, 'model change alone does not process any page');
    await get('raw-clean').click();
    const call = workerCalls[before];
    assert.equal(call.type, 'layout');
    assert.equal(call.input.prepareCleanup, true);
    assert.equal(call.input.detector, undefined);
    assert.equal(call.input.cpuOnly, cpuOnly);
    assert.equal(call.input.sfxMode, 'remove');
  }
  assert.equal(get('cleanup-strategy').value, 'medium');
});

test('googleProvider translates regions with bounded concurrency of 4 and preserves order', async () => {
  const source = { left: 0.1, top: 0.1, right: 0.2, bottom: 0.2 };
  const regions = ['一', '二', '三', '四', '五', '六'].map(ja => ({
    kind: 'dialogue',
    ja,
    source,
    room: source,
  }));
  let inFlight = 0;
  let maxInFlight = 0;
  const { app } = loadFrontend({
    URL,
    Worker: class {
      postMessage() {
        queueMicrotask(() => this.onmessage({ data: { result: regions } }));
      }
      terminate() {}
    },
    async fetch(url) {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise(resolve => setTimeout(resolve, 15));
      inFlight--;
      const q = new URL(url).searchParams.get('q');
      return {
        ok: true,
        async json() {
          return [[[`vi:${q}`]]];
        },
      };
    },
  });

  const provide = app.googleProvider({
    target: 'vi',
    guide: '',
    readingOrder: 'rtl',
    surface: 'chapter_reader',
    sfxMode: 'keep',
  });
  const output = await provide(new Blob(), () => {});
  assert.equal(maxInFlight, 4);
  assert.deepEqual(
    Array.from(output.entries, entry => entry.translation),
    ['vi:一', 'vi:二', 'vi:三', 'vi:四', 'vi:五', 'vi:六'],
  );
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

test('TypesetSession.reset drops stale in-flight appends and invalidates mismatched pending page state', async () => {
  const png = new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' });
  const fileA = new File([png], 'a.png', { type: 'image/png' });
  const fileB = new File([png], 'b.png', { type: 'image/png' });
  const region = { kind: 'dialogue', ja: 'はい', source: { left: 0.1, top: 0.1, right: 0.2, bottom: 0.2 }, room: { left: 0.1, top: 0.1, right: 0.2, bottom: 0.2 } };
  let releaseFirst;
  const firstGate = new Promise(resolve => { releaseFirst = resolve; });
  let providerCalls = 0;

  const canvasMock = () => {
    const ctx = {
      canvas: null,
      fillRect() {},
      clearRect() {},
      drawImage() {},
      save() {},
      restore() {},
      fillText() {},
      strokeText() {},
      measureText: text => ({
        width: String(text).length * 4,
        actualBoundingBoxAscent: 6,
        actualBoundingBoxDescent: 2,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: String(text).length * 4,
      }),
      getImageData: (_x, _y, w = 400, h = 400) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255) }),
    };
    const c = { width: 400, height: 400, setAttribute() {}, getContext() { ctx.canvas = c; return ctx; }, toBlob: callback => callback(png) };
    return c;
  };
  const { app } = loadFrontend({
    File,
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} },
    Worker: class {
      postMessage({ type }) {
        queueMicrotask(() => {
          this.onmessage({
            data: {
              result: type === 'clean' ? { overlay: null, added: [], rejected: [], skipped: [] } : [],
            },
          });
        });
      }
      terminate() {}
    },
    createImageBitmap: async () => ({ width: 30, height: 30, close() {} }),
    document: {
      createElement(tag) {
        if (tag === 'canvas') return canvasMock();
        return Object.assign(mockElement(), { dataset: {} });
      },
    },
  });

  const session = app.createTypesetSession();
  const results = Object.assign(mockElement(), { dataset: {} });
  const staleAppend = session.append(
    fileA,
    {
      language: 'vi',
      sfxMode: 'keep',
      provider: async () => {
        await firstGate;
        return { entries: [{ ...region, translation: 'Vâng' }], ocr: true };
      },
      reportFeature() {},
    },
    results,
    () => {},
  );

  session.reset();
  releaseFirst();
  await staleAppend;
  assert.equal(session.completed, 0);
  assert.equal(results.children.length, 0);

  let failOnce = true;
  await assert.rejects(
    session.append(
      fileA,
      {
        language: 'vi',
        sfxMode: 'keep',
        provider: async () => {
          providerCalls++;
          if (failOnce) {
            failOnce = false;
            throw new Error('Boom');
          }
          return { entries: [{ ...region, translation: 'Ổn' }], ocr: true };
        },
        reportFeature() {},
      },
      results,
      () => {},
    ),
    /Boom/,
  );

  await session.append(
    fileB,
    {
      language: 'vi',
      sfxMode: 'keep',
      provider: async img => {
        providerCalls++;
        assert.equal(img, fileB);
        return { entries: [{ ...region, translation: 'Trang B' }], ocr: true };
      },
      reportFeature() {},
    },
    results,
    () => {},
  );
  assert.equal(providerCalls, 2);
  assert.equal(session.completed, 1);
  assert.equal((await session.exportPages())[0].image, fileB);
});

test('translateGoogleText retries transient HTTP/network failures and googleProvider preserves partial translations across retry', async () => {
  const source = { left: 0.1, top: 0.1, right: 0.2, bottom: 0.2 };
  const regions = ['おはよう', 'ありがとう', 'さようなら'].map(ja => ({
    kind: 'dialogue',
    ja,
    source,
    room: source,
  }));

  let singleAttempts = 0;
  const fetchCallsByText = new Map();
  let failSecondBubbleOnce = true;
  const { app } = loadFrontend({
    URL,
    setTimeout: (fn, ms) => (ms < 10_000 ? (fn(), 0) : globalThis.setTimeout(fn, ms)),
    clearTimeout: id => globalThis.clearTimeout(id),
    Worker: class {
      postMessage() {
        queueMicrotask(() => this.onmessage({ data: { result: regions } }));
      }
      terminate() {}
    },
    async fetch(url) {
      const q = new URL(url).searchParams.get('q');
      if (q === 'SINGLE') {
        singleAttempts++;
        if (singleAttempts < 3) {
          return { ok: false, status: 429, headers: { get: () => '0' }, body: { cancel: async () => {} } };
        }
        return { ok: true, async json() { return [[['Đơn']]]; } };
      }
      fetchCallsByText.set(q, (fetchCallsByText.get(q) ?? 0) + 1);
      if (q === 'ありがとう' && failSecondBubbleOnce) {
        failSecondBubbleOnce = false;
        return { ok: false, status: 503, body: { cancel: async () => {} } };
      }
      return { ok: true, async json() { return [[[`vi:${q}`]]]; } };
    },
  });

  assert.equal(await app.translateGoogleText('SINGLE', 'vi'), 'Đơn');
  assert.equal(singleAttempts, 3);

  const file = new File([new Blob(['p'])], 'p1.png', { type: 'image/png' });
  const provide = app.googleProvider({
    target: 'vi',
    guide: '',
    readingOrder: 'rtl',
    surface: 'chapter_reader',
    sfxMode: 'keep',
  });

  // Simulate fatal bubble failure with maxRetries=0 via non-retryable 400 on first run,
  // or first verify retry handles 503 seamlessly!
  const firstRun = await provide(file, () => {});
  assert.deepEqual(
    Array.from(firstRun.entries, e => e.translation),
    ['vi:おはよう', 'vi:ありがとう', 'vi:さようなら'],
  );
  assert.equal(fetchCallsByText.get('ありがとう'), 2);
  assert.equal(fetchCallsByText.get('おはよう'), 1);

  // Now force a hard 400 error on region 2 to prove partial translations for region 1 & 3 are reused on retry!
  let failHard = true;
  const counts = new Map();
  const { app: app2 } = loadFrontend({
    URL,
    Worker: class {
      postMessage() {
        queueMicrotask(() => this.onmessage({ data: { result: regions } }));
      }
      terminate() {}
    },
    async fetch(url) {
      const q = new URL(url).searchParams.get('q');
      counts.set(q, (counts.get(q) ?? 0) + 1);
      if (q === 'ありがとう' && failHard) {
        failHard = false;
        return { ok: false, status: 400 };
      }
      return { ok: true, async json() { return [[[`vi:${q}`]]]; } };
    },
  });
  const provide2 = app2.googleProvider({
    target: 'vi',
    guide: '',
    readingOrder: 'rtl',
    surface: 'chapter_reader',
    sfxMode: 'keep',
  });
  await assert.rejects(provide2(file, () => {}), /HTTP 400/);
  const secondTry = await provide2(file, () => {});
  assert.deepEqual(
    Array.from(secondTry.entries, e => e.translation),
    ['vi:おはよう', 'vi:ありがとう', 'vi:さようなら'],
  );
  assert.equal(counts.get('おはよう'), 1);
  assert.equal(counts.get('ありがとう'), 2);
});

test('IndexedDB deleteChapterHistory, clearAllChapterHistory, and pruneOldLetteringPages remove stale pages entries', async () => {
  const chapters = new Map();
  const sources = new Map();
  const pages = new Map();
  const keyStr = key => (Array.isArray(key) ? JSON.stringify(key) : String(key));
  const storeFor = name => {
    if (name === 'chapters') {
      return {
        getAll: () => ({ result: Array.from(chapters.values()) }),
        put: v => { chapters.set(v.id, v); return { result: v.id }; },
        delete: k => { chapters.delete(k); return {}; },
        clear: () => { chapters.clear(); return {}; },
      };
    }
    if (name === 'sources') {
      return {
        delete: k => { sources.delete(k); return {}; },
        clear: () => { sources.clear(); return {}; },
      };
    }
    return {
      getAllKeys() {
        const req = { result: Array.from(pages.values(), item => item.key) };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
      put: (val, k) => { pages.set(keyStr(k), { key: k, val }); return { result: k }; },
      get: k => ({ result: pages.get(keyStr(k))?.val }),
      delete: k => { pages.delete(keyStr(k)); return {}; },
      clear: () => { pages.clear(); return {}; },
    };
  };
  const fakeDb = {
    transaction() {
      const tx = {};
      queueMicrotask(() => tx.oncomplete?.());
      return {
        set oncomplete(fn) { tx.oncomplete = fn; },
        get oncomplete() { return tx.oncomplete; },
        objectStore: name => storeFor(name),
      };
    },
  };
  const { app } = loadFrontend({
    indexedDB: {
      open() {
        const req = { result: fakeDb };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
    },
  });

  const samplePage = { entries: [], font: 'Arial', clean: null, cleanupSkipped: [], language: 'vi', keepScreentone: true };
  await app.saveChapterHistory({ id: 'c1', manga: 'm', chapter: '1', title: 'M', position: 0, time: 10 });
  await app.saveLettering('c1', 'v1', 0, samplePage);
  await app.saveChapterHistory({ id: 'c2', manga: 'm', chapter: '2', title: 'M', position: 0, time: 20 });
  await app.saveLettering('c2', 'v1', 0, samplePage);

  await app.deleteChapterHistory('c1');
  assert.equal(await app.readLettering('c1', 'v1', 0), undefined);
  assert.ok(await app.readLettering('c2', 'v1', 0));

  for (let i = 0; i < 24; i++) {
    const id = `old-${i}`;
    chapters.set(id, { id, manga: 'm', chapter: String(i), title: 'M', position: 0, time: 100 + i });
    pages.set(keyStr([id, 'v1', 0]), { key: [id, 'v1', 0], val: samplePage });
  }
  await app.pruneOldLetteringPages();
  assert.equal(await app.readLettering('old-0', 'v1', 0), undefined);
  assert.ok(await app.readLettering('old-23', 'v1', 0));

  await app.clearAllChapterHistory();
  assert.equal(pages.size, 0);
  assert.equal(chapters.size, 0);
});

test('Reader SFX toggle syncs with Studio, target/guide changes invalidate translation, and Studio handoff preserves translated pages', async () => {
  const png = new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' });
  const region = { kind: 'dialogue', ja: 'こんにちは', source: { left: 0.1, top: 0.1, right: 0.3, bottom: 0.3 }, room: { left: 0.1, top: 0.1, right: 0.3, bottom: 0.3 } };
  let workerCalls = 0;
  let fetchCalls = 0;

  const dom = new Map();
  const makeDomEl = () => {
    const handlers = new Map();
    return Object.assign(mockElement(), {
      dataset: {},
      options: [],
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener(type, fn) {
        if (!handlers.has(type)) handlers.set(type, []);
        handlers.get(type).push(fn);
      },
      dispatchEvent(ev) {
        let last;
        for (const fn of handlers.get(ev.type) ?? []) last = fn(ev);
        return last;
      },
      click() {
        return this.dispatchEvent({ type: 'click', preventDefault() {} });
      },
      change() {
        return this.dispatchEvent({ type: 'change' });
      },
    });
  };
  const get = id => {
    if (!dom.has(id)) dom.set(id, makeDomEl());
    return dom.get(id);
  };

  const canvasMock = () => {
    const ctx = {
      canvas: null,
      fillRect() {},
      clearRect() {},
      drawImage() {},
      save() {},
      restore() {},
      fillText() {},
      strokeText() {},
      measureText: text => ({
        width: String(text).length * 4,
        actualBoundingBoxAscent: 6,
        actualBoundingBoxDescent: 2,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: String(text).length * 4,
      }),
      getImageData: (_x, _y, w = 400, h = 400) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255) }),
    };
    const c = { width: 400, height: 400, setAttribute() {}, getContext() { ctx.canvas = c; return ctx; }, toBlob: callback => callback(png) };
    return c;
  };
  class MockURL extends URL {
    static createObjectURL() { return 'blob:page'; }
    static revokeObjectURL() {}
  }

  const { app } = loadFrontend({
    File,
    URL: MockURL,
    Event: class Event { constructor(type) { this.type = type; } },
    FontFace: class { async load() { return this; } },
    Worker: class {
      postMessage({ type }) {
        workerCalls++;
        queueMicrotask(() => {
          if (type === 'clean') {
            this.onmessage({ data: { result: { overlay: null, added: [], rejected: [], skipped: [] } } });
            return;
          }
          this.onmessage({ data: { result: [region] } });
        });
      }
      terminate() {}
    },
    async fetch() {
      fetchCalls++;
      return { ok: true, async json() { return [[['Xin chào']]]; } };
    },
    createImageBitmap: async () => ({ width: 400, height: 400, close() {} }),
    document: {
      getElementById: get,
      createElement(tag) {
        if (tag === 'canvas') return canvasMock();
        return makeDomEl();
      },
      querySelectorAll: () => [],
      fonts: { add() {} },
    },
  }, 'lilyzono.pages.dev');

  app.editorState.translationMode = 'free';
  app.setupSharedTranslationSettings();
  const readerCtl = app.setupLocalReader();
  get('sfx-mode').value = 'keep';
  get('raw-sfx-mode').value = 'remove';
  get('raw-sfx-mode').change();
  assert.equal(get('sfx-mode').value, 'remove');

  get('sfx-mode').value = 'keep';
  get('sfx-mode').change();
  assert.equal(get('raw-sfx-mode').value, 'keep');

  get('raw-translation-provider').value = 'free';
  get('raw-target').value = 'vi';
  await readerCtl.openLocalFiles([
    new File([png], '001.png', { type: 'image/png' }),
    new File([png], '002.png', { type: 'image/png' }),
  ], false);

  await get('raw-translate').click();
  assert.equal(workerCalls, 4); // Each page uses layout and the full safe cleanup pipeline.
  assert.equal(fetchCalls, 2);

  // Changing target clears cached translation in Reader
  get('raw-target').value = 'en';
  get('raw-target').change();
  await get('chapter-reader-open-edit').click();
  // Since translation was cleared, Studio handoff opens raw files (no translated results populated yet)
  assert.equal(app.uploadTypeset.completed, 0);

  // Translate again, then hand off directly to Studio without extra OCR or cleanup worker calls
  await get('raw-translate').click();
  const callsBeforeHandoff = workerCalls;
  await get('chapter-reader-open-edit').click();
  assert.equal(workerCalls, callsBeforeHandoff, 'handoff to Studio must not re-run OCR or cleanup');
  assert.equal(app.uploadTypeset.completed, 2);
  assert.equal(get('local-typeset-results').children.length, 2);
});

test('local reader supports pause/resume, skipping failed page, and OCR prefetch for next page during network wait', async () => {
  const png = new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' });
  const region = { kind: 'dialogue', ja: 'こんにちは', source: { left: 0.1, top: 0.1, right: 0.3, bottom: 0.3 }, room: { left: 0.1, top: 0.1, right: 0.3, bottom: 0.3 } };
  const ocrOrder = [];
  let releaseFirstFetch;
  const firstFetchGate = new Promise(resolve => { releaseFirstFetch = resolve; });
  let failSecondOnce = true;

  const canvasMock = () => {
    const ctx = {
      canvas: null,
      fillRect() {},
      clearRect() {},
      drawImage() {},
      save() {},
      restore() {},
      fillText() {},
      strokeText() {},
      measureText: text => ({
        width: String(text).length * 4,
        actualBoundingBoxAscent: 6,
        actualBoundingBoxDescent: 2,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: String(text).length * 4,
      }),
      getImageData: (_x, _y, w = 400, h = 400) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255) }),
    };
    const c = { width: 400, height: 400, setAttribute() {}, getContext() { ctx.canvas = c; return ctx; }, toBlob: callback => callback(png) };
    return c;
  };
  class MockURL extends URL {
    static createObjectURL() { return 'blob:page'; }
    static revokeObjectURL() {}
  }

  const { app, fields } = loadFrontend({
    File,
    URL: MockURL,
    Worker: class {
      postMessage({ type, input }) {
        if (type === 'layout') ocrOrder.push(input.image.name);
        queueMicrotask(() => {
          if (type === 'clean') {
            this.onmessage({ data: { result: { overlay: null, added: [], rejected: [], skipped: [] } } });
            return;
          }
          this.onmessage({ data: { result: [region] } });
        });
      }
      terminate() {}
    },
    async fetch() {
      if (ocrOrder.length === 1 && firstFetchGate) {
        await firstFetchGate;
      }
      return { ok: true, async json() { return [[['Chào']]]; } };
    },
    createImageBitmap: async () => ({ width: 400, height: 400, close() {} }),
    document: {
      createElement(tag) {
        if (tag === 'canvas') return canvasMock();
        return Object.assign(mockElement(), { dataset: {} });
      },
      querySelectorAll: () => [],
      fonts: { add() {} },
    },
  }, 'lilyzono.pages.dev');

  const readerCtl = app.setupLocalReader();
  const get = id => fields.get(id);
  get('raw-translation-provider').value = 'free';
  get('raw-target').value = 'vi';
  await readerCtl.openLocalFiles([
    new File([png], 'p1.png', { type: 'image/png' }),
    new File([png], 'p2.png', { type: 'image/png' }),
    new File([png], 'p3.png', { type: 'image/png' }),
  ], false);

  const running = get('raw-translate').click();
  // Wait for p1 fetch to start -> p2 OCR should already be prefetched before p1 network finishes!
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.deepEqual(ocrOrder, ['p1.png', 'p2.png'], 'page 2 OCR must prefetch while page 1 waits on Google Translate');

  // Request pause while p1 is finishing
  get('chapter-reader-pause').click();
  releaseFirstFetch();
  await running;
  assert.match(get('chapter-reader-status').textContent, /Đã tạm dừng sau 1\/3 trang/);
  assert.equal(get('chapter-reader-retry').hidden, false);

  // Resume remaining pages (p2 consumes prefetched OCR without duplicating p2 OCR call)
  await get('chapter-reader-retry').click();
  assert.deepEqual(ocrOrder, ['p1.png', 'p2.png', 'p3.png']);

  // Verify skipFailedPage advances past failed page 2 onto page 3
  let callIndex = 0;
  const { app: appSkip, fields: fieldsSkip } = loadFrontend({
    File,
    URL: { createObjectURL: () => 'blob:skip', revokeObjectURL() {} },
    Worker: class {
      postMessage({ type }) {
        queueMicrotask(() => {
          if (type === 'clean') {
            this.onmessage({ data: { result: { overlay: null, added: [], rejected: [], skipped: [] } } });
            return;
          }
          if (++callIndex === 2 && failSecondOnce) {
            failSecondOnce = false;
            this.onmessage({ data: { error: 'Ảnh lỗi' } });
            return;
          }
          this.onmessage({ data: { result: [] } });
        });
      }
      terminate() {}
    },
    createImageBitmap: async () => ({ width: 30, height: 30, close() {} }),
    document: {
      createElement(tag) {
        if (tag === 'canvas') return mockCanvas(png);
        return Object.assign(mockElement(), { dataset: {} });
      },
    },
  }, 'lilyzono.pages.dev');
  const skipCtl = appSkip.setupLocalReader();
  const sget = id => fieldsSkip.get(id);
  sget('raw-translation-provider').value = 'local';
  await skipCtl.openLocalFiles([
    new File([png], '1.png', { type: 'image/png' }),
    new File([png], '2.png', { type: 'image/png' }),
    new File([png], '3.png', { type: 'image/png' }),
  ], false);
  await sget('raw-translate').click();
  assert.match(sget('chapter-reader-status').textContent, /1\/3.*Ảnh lỗi/);
  assert.equal(sget('chapter-reader-skip').hidden, false);
  await sget('chapter-reader-skip').click();
  for (let i = 0; i < 15; i++) await new Promise(r => setTimeout(r, 2));
  assert.equal(sget('chapter-reader-skip').hidden, true);
  assert.match(sget('chapter-reader-status').textContent, /3 trang/);
});

test('sourceLang 2-way syncs between Reader and Studio, auto-switches ltr/rtl, persists prefs, and syncs to Extension', () => {
  const storage = new Map();
  const posted = [];
  const winListeners = new Map();
  const winObj = {
    dataLayer: [],
    location: { origin: 'https://lilyzono.pages.dev', href: 'https://lilyzono.pages.dev/', pathname: '/' },
    addEventListener(type, fn) {
      const list = winListeners.get(type) || [];
      list.push(fn);
      winListeners.set(type, list);
    },
    dispatchEvent() {},
    postMessage(msg) { posted.push(msg); },
  };
  const customFields = new Map();
  const docHandlers = new Map();
  const makeNode = (id = '') => {
    const handlers = new Map();
    const node = {
      id,
      classList: { toggle() {} },
      parentElement: { classList: { toggle() {} } },
      children: [],
      options: [],
      selectedOptions: [],
      get childElementCount() { return this.children.length; },
      value: '',
      hidden: false,
      disabled: false,
      addEventListener(type, fn) {
        const list = handlers.get(type) || [];
        list.push(fn);
        handlers.set(type, list);
      },
      dispatchEvent(ev) {
        for (const fn of handlers.get(ev.type) || []) fn(ev);
      },
      click() { this.dispatchEvent({ type: 'click', preventDefault() {} }); },
      replaceChildren(...children) {
        this.children = children;
        this.options = children;
        this.selectedOptions = children.slice(0, 1);
        this.value = children[0]?.value ?? '';
      },
      append(...children) { this.children.push(...children); },
      prepend(...children) { this.children.unshift(...children); },
      appendChild(child) { this.children.push(child); },
      setAttribute() {},
      getAttribute() { return null; },
      focus() {},
      scrollIntoView() {},
      contains() { return false; },
      querySelectorAll: () => [],
    };
    if (id) customFields.set(id, node);
    return node;
  };
  const { app } = loadFrontend({
    Event,
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k),
    },
    window: winObj,
    document: {
      addEventListener(type, fn) {
        const list = docHandlers.get(type) || [];
        list.push(fn);
        docHandlers.set(type, list);
      },
      dispatchEvent(ev) {
        for (const fn of docHandlers.get(ev.type) || []) fn(ev);
      },
      getElementById: id => customFields.get(id) ?? makeNode(id),
      createElement: () => makeNode(),
      querySelectorAll: () => [],
    },
    fetch: undefined,
  });

  const get = id => customFields.get(id) ?? makeNode(id);
  const setupSelect = (id, vals, defVal) => {
    const el = get(id);
    el.options = vals.map(v => ({ value: v, textContent: v }));
    el.value = defVal;
    return el;
  };
  setupSelect('source-lang', ['ja', 'ko', 'zh', 'auto'], 'ja');
  setupSelect('raw-source-lang', ['ja', 'ko', 'zh', 'auto'], 'ja');
  setupSelect('reading-order', ['rtl', 'ltr'], 'rtl');
  setupSelect('sfx-mode', ['keep', 'remove'], 'keep');
  setupSelect('raw-sfx-mode', ['keep', 'remove'], 'keep');
  setupSelect('local-model', ['index-translate-9b', 'hy-mt3-vi', 'hy-mt3'], 'index-translate-9b');
  setupSelect('free-target', ['vi', 'en'], 'vi');
  setupSelect('local-target', ['vi', 'en'], 'vi');
  setupSelect('file-target', ['vi', 'en'], 'vi');
  setupSelect('api-target', ['vi', 'en'], 'vi');
  setupSelect('raw-target', ['vi', 'en'], 'vi');

  app.setupTranslationTabs();
  app.setupSharedTranslationSettings();
  app.setupLocalReader();

  // Switching raw-source-lang to Korean ('ko') syncs #source-lang, switches reading order to 'ltr', and saves WebPrefs.
  get('raw-source-lang').value = 'ko';
  get('raw-source-lang').dispatchEvent({ type: 'change' });
  assert.equal(get('source-lang').value, 'ko');
  assert.equal(get('reading-order').value, 'ltr');
  const savedKo = JSON.parse(storage.get('lilyzono.web.prefs') || '{}');
  assert.equal(savedKo.sourceLang, 'ko');
  assert.equal(savedKo.readingOrder, 'ltr');

  // Switching back to Japanese ('ja') on Studio side syncs #raw-source-lang and flips reading order back to 'rtl'.
  get('source-lang').value = 'ja';
  get('source-lang').dispatchEvent({ type: 'change' });
  assert.equal(get('raw-source-lang').value, 'ja');
  assert.equal(get('reading-order').value, 'rtl');

  // Chinese ('zh') switches to 'ltr' and persists.
  get('raw-source-lang').value = 'zh';
  get('raw-source-lang').dispatchEvent({ type: 'change' });
  assert.equal(get('source-lang').value, 'zh');
  assert.equal(get('reading-order').value, 'ltr');
  assert.equal(app.readSourceLangFromDom(), 'zh');
  assert.equal(app.EN_UI_STRINGS['local.sourceLabel'], 'From');
  assert.equal(app.EN_UI_STRINGS['local.sourceKo'], 'Korean');
  assert.equal(app.EN_UI_STRINGS['local.sourceZh'], 'Chinese');
  assert.equal(app.EN_UI_STRINGS['local.sourceAuto'], 'Auto');
});

test('translateGoogleText and googleProvider pass sl=ko, sl=zh-CN, and sl=auto with glossary substitution', async () => {
  const seenUrls = [];
  const png = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
  const { app } = loadFrontend({
    File,
    URL,
    Worker: mockTranslationWorker(() => [
      { kind: 'dialogue', ja: '성진우님 괜찮아요?', source: { left: 0.1, top: 0.1, right: 0.4, bottom: 0.3 }, room: { left: 0.1, top: 0.1, right: 0.4, bottom: 0.3 } },
    ]),
    async fetch(url) {
      seenUrls.push(String(url));
      return { ok: true, async json() { return [[['LZTERM0QZ ổn chứ?']]]; } };
    },
  });

  const koTr = await app.translateGoogleText('성진우가 왔다!', 'vi', '성진우 → Sung Jin-woo', 0, 'ko');
  assert.equal(koTr, 'Sung Jin-woo ổn chứ?');
  assert.match(seenUrls[0], /[?&]sl=ko(?:&|$)/);

  await app.translateGoogleText('萧炎来了', 'vi', '', 0, 'zh');
  assert.match(seenUrls[1], /[?&]sl=zh-CN(?:&|$)/);

  await app.translateGoogleText('안녕하세요', 'en', '', 0, 'auto');
  assert.match(seenUrls[2], /[?&]sl=auto(?:&|$)/);

  const gp = app.googleProvider({
    target: 'vi',
    guide: '성진우 → Sung Jin-woo',
    readingOrder: 'ltr',
    surface: 'chapter_reader',
    sfxMode: 'keep',
    sourceLang: 'ko',
  });
  const res = await gp(new File([png], 'manhwa-1.png', { type: 'image/png' }), () => {});
  assert.equal(res.entries[0].translation, 'Sung Jin-woo ổn chứ?');
  assert.match(seenUrls[3], /[?&]sl=ko(?:&|$)/);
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

test('Vision API translates Korean/Chinese across Gemini, Claude, OpenAI, falls back on VisionUnsupportedError, and guards JA-only local models', async () => {
  const { app } = loadFrontend();
  assert.equal(app.isVisionCapableApiConfig({ provider: 'gemini', model: 'gemini-3.5-flash-lite' }), true);
  assert.equal(app.isVisionCapableApiConfig({ provider: 'claude', model: 'claude-sonnet-4-20250514' }), true);
  assert.equal(app.isVisionCapableApiConfig({ provider: 'openai', model: 'gpt-4o-mini' }), true);
  assert.equal(app.isVisionCapableApiConfig({ provider: 'openrouter', model: 'deepseek/deepseek-chat-v3-0324' }), false);
  assert.equal(app.isVisionCapableApiConfig({ provider: 'deepseek', model: 'deepseek-chat' }), false);
  assert.equal(app.isVisionCapableApiConfig({ provider: 'groq', model: 'llama-3.3-70b-versatile' }), false);

  const visionImg = { mimeType: 'image/jpeg', base64: 'AAAA', width: 800, height: 1200 };
  const sampleBox = { left: 0.1, top: 0.2, right: 0.4, bottom: 0.35 };
  const dummyBlob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' });

  // 1. Gemini Hybrid Region-Guided mode (+ extra floating webtoon narration box)
  let capturedBody;
  const { app: gemApp } = loadFrontend({
    async fetch(_url, init) {
      capturedBody = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      B001: { src: '형! 조심해!', tr: 'Anh ơi! Cẩn thận!' },
                      extra: [{ box: [600, 150, 720, 850], src: '[시스템 각성]', tr: '[Hệ thống thức tỉnh]' }],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    },
  });
  const gemOut = await gemApp.translatePageWithVisionApi({
    image: dummyBlob,
    visionImage: visionImg,
    detectedRegions: [{ kind: 'dialogue', ja: '', source: sampleBox, room: sampleBox }],
    language: 'vi',
    sourceLang: 'ko',
    sfxMode: 'remove',
    instructions: '형 → anh',
    progress() {},
    pages: [],
    config: { provider: 'gemini', apiKey: 'AIzaVisionTest', model: 'gemini-3.5-flash-lite' },
  });
  assert.ok(capturedBody.contents[0].parts[0].inlineData.data === 'AAAA');
  assert.equal(gemOut.entries.length, 2);
  assert.equal(gemOut.entries[0].ja, '형! 조심해!');
  assert.equal(gemOut.entries[0].translation, 'Anh ơi! Cẩn thận!');
  assert.equal(gemOut.entries[1].translation, '[Hệ thống thức tỉnh]');

  // 2. Claude Full-Page Discovery mode (detectedRegions = [])
  let claudeReq;
  const { app: claudeApp } = loadFrontend({
    async fetch(url, init) {
      claudeReq = { url: String(url), body: JSON.parse(init.body) };
      return new Response(
        JSON.stringify({
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                bubbles: [{ box: [100, 200, 300, 700], ja: '师父！小心！', translation: 'Sư phụ! Cẩn thận!' }],
              }),
            },
          ],
        }),
        { status: 200 },
      );
    },
  });
  const claudeOut = await claudeApp.translatePageWithVisionApi({
    image: dummyBlob,
    visionImage: visionImg,
    detectedRegions: [],
    language: 'vi',
    sourceLang: 'zh',
    progress() {},
    pages: [],
    config: { provider: 'claude', apiKey: 'sk-ant-test', model: 'claude-sonnet-4-20250514' },
  });
  assert.equal(claudeReq.body.messages[0].content[0].type, 'image');
  assert.equal(claudeOut.entries.length, 1);
  assert.equal(claudeOut.entries[0].ja, '师父！小心！');
  assert.equal(claudeOut.entries[0].translation, 'Sư phụ! Cẩn thận!');

  // 3. OpenAI/Custom Vision rejection throws VisionUnsupportedError so session falls back cleanly
  const { app: oaiApp } = loadFrontend({
    URL,
    async fetch() {
      return new Response(
        JSON.stringify({ error: { message: 'This model does not support image inputs.' } }),
        { status: 400 },
      );
    },
  });
  await assert.rejects(
    () =>
      oaiApp.translatePageWithVisionApi({
        image: dummyBlob,
        visionImage: visionImg,
        detectedRegions: [],
        language: 'vi',
        sourceLang: 'ko',
        progress() {},
        pages: [],
        config: { provider: 'custom', apiKey: 'sk-cust', model: 'text-only-v1', baseUrl: 'https://api.example.com/v1' },
      }),
    err => err instanceof oaiApp.VisionUnsupportedError,
  );

  // 4. checkedLines rejects leaked Hangul/Hanzi while accepting non-JA names/terms
  assert.equal(
    app.checkedLines({ B001: '안녕하세요' }, ['B001'], true, { B001: '안녕하세요' }, false, 'ko'),
    undefined,
  );
  const checkedNonJa = app.checkedLines({ B001: 'Sung Jin-woo · Rank S!' }, ['B001'], true, { B001: '성진우 · S급!' }, false, 'ko');
  assert.equal(checkedNonJa?.B001, 'Sung Jin-woo · Rank S!');

  // 5. JA-only local models (JVR / Hy-MT3) show clear Vietnamese error on 'ko' / 'zh'
  await assert.rejects(
    () =>
      app.translateIndexPage(
        [{ kind: 'dialogue', ja: '안녕', source: sampleBox, room: sampleBox }],
        { language: 'vi', sourceLang: 'ko', progress() {}, pages: [], translationModel: 'jvr' },
      ),
    /JVR 7 chỉ hỗ trợ truyện tiếng Nhật/,
  );
  await assert.rejects(
    () =>
      app.translateIndexPage(
        [{ kind: 'dialogue', ja: '你好', source: sampleBox, room: sampleBox }],
        { language: 'vi', sourceLang: 'zh', progress() {}, pages: [], translationModel: 'hy-mt3-vi' },
      ),
    /Hy-MT3 chỉ hỗ trợ truyện tiếng Nhật/,
  );
});

test('i18n tf, onUiLanguageChange, all HTML data-i18n keys, and live DialogueInspector updates work cleanly', () => {
  const created = [];
  const docListeners = new Map();
  const makeNode = tag => {
    const listeners = new Map();
    const attrs = new Map();
    const node = {
      tagName: String(tag).toUpperCase(),
      style: { setProperty() {}, removeProperty() {} },
      dataset: {},
      children: [],
      options: [],
      hidden: false,
      disabled: false,
      textContent: '',
      value: '',
      lang: '',
      className: '',
      append(...items) {
        for (const item of items) {
          if (item && typeof item === 'object') {
            this.children.push(item);
            if (item.tagName === 'OPTION') this.options.push(item);
          }
        }
      },
      prepend(...items) {
        this.children.unshift(...items.filter(x => x && typeof x === 'object'));
      },
      replaceChildren(...items) {
        this.children = [];
        this.options = [];
        this.append(...items);
      },
      get firstElementChild() {
        return this.children[0] ?? null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.get(k) ?? null;
      },
      querySelectorAll() {
        return [];
      },
      querySelector() {
        return null;
      },
    };
    created.push(node);
    return node;
  };
  const htmlEl = { lang: 'vi', dataset: {} };
  const fakeDoc = {
    documentElement: htmlEl,
    title: 'Lilyzono – Test',
    getElementById: () => null,
    querySelectorAll: () => [],
    addEventListener(type, fn) {
      docListeners.set(type, fn);
    },
    createElement: makeNode,
    body: makeNode('body'),
  };
  const { app } = loadFrontend({
    Event,
    Option: function Option(text, value) {
      const opt = makeNode('option');
      opt.textContent = text;
      opt.value = value ?? '';
      return opt;
    },
    document: fakeDoc,
  });

  // 1. tf() interpolates Vietnamese default & English overrides without leaking placeholders
  app.setUiLanguage('vi', fakeDoc);
  assert.equal(app.tf('dyn.reader.scrubPage', 'Trang {current} / {total}', { current: 2, total: 5 }), 'Trang 2 / 5');
  app.setUiLanguage('en', fakeDoc);
  assert.equal(app.tf('dyn.reader.scrubPage', 'Trang {current} / {total}', { current: 2, total: 5 }), 'Page 2 / 5');
  assert.equal(app.t('dyn.btn.start', 'Dịch và dàn chữ'), 'Translate & Typeset');

  // 2. onUiLanguageChange notifies subscribers and unsubscribes cleanly
  app.setUiLanguage('vi', fakeDoc);
  const log = [];
  const off = app.onUiLanguageChange(lang => log.push(lang));
  app.setUiLanguage('en', fakeDoc);
  app.setUiLanguage('vi', fakeDoc);
  off();
  app.setUiLanguage('en', fakeDoc);
  assert.deepEqual(log, ['en', 'vi']);

  // 3. Every static data-i18n* attribute in docs/index.html must exist in EN_UI_STRINGS
  const builtHtml = readFileSync(join(__dirname, '../dist/site/index.html'), 'utf8');
  const attrRegex = /\bdata-i18n(?:-(?:placeholder|title|aria))?="([^"]+)"/g;
  const usedKeys = new Set();
  for (let m = attrRegex.exec(builtHtml); m; m = attrRegex.exec(builtHtml)) {
    usedKeys.add(m[1]);
  }
  assert.ok(usedKeys.size >= 80, `Expected >= 80 static data-i18n keys, found ${usedKeys.size}`);
  const missing = Array.from(usedKeys).filter(k => !Object.hasOwn(app.EN_UI_STRINGS, k));
  assert.deepEqual(missing, [], `Missing EN_UI_STRINGS keys: ${missing.join(', ')}`);
  assert.equal(
    /<label\b[^>]*\bdata-i18n=[^>]*>[^<]*<(?:input|select|textarea)\b/i.test(builtHtml),
    false,
    'data-i18n must not wrap a <label> containing child <input>/<select>/<textarea>',
  );

  // 4. DialogueInspector updates dynamic controls immediately on EN <-> VI switch
  app.setUiLanguage('vi', fakeDoc);
  const inspector = app.createDialogueInspector(
    { font: 'Arial', entries: [{ kind: 'dialogue', ja: 'こんにちは', translation: 'Xin chào' }], unplaced: [] },
    { onChange() {}, onSelect() {}, notify() {} },
  );
  assert.equal(created.find(n => n.tagName === 'BUTTON' && n.textContent === 'Thêm vùng chữ')?.dataset.gaButton, 'dialogue_add');
  app.setUiLanguage('en', fakeDoc);
  assert.equal(created.find(n => n.dataset?.gaButton === 'dialogue_add')?.textContent, 'Add box');
  assert.equal(created.find(n => n.dataset?.gaButton === 'dialogue_undo')?.textContent, 'Undo');
  assert.equal(created.find(n => n.dataset?.gaButton === 'dialogue_remove')?.textContent, 'Delete box');
  assert.ok(inspector.wrapper);
  app.setUiLanguage('vi', fakeDoc);
  assert.equal(created.find(n => n.dataset?.gaButton === 'dialogue_add')?.textContent, 'Thêm vùng chữ');
});

test('modularized raw/local-files helpers and SEO / offline PWA artifacts are complete', async () => {
  const { app } = loadFrontend({ atob: b64 => Buffer.from(b64, 'base64').toString('binary'), File, Blob });

  // 1. local-files helpers + catalog re-exports
  assert.equal(app.inferSharedSeriesTitle(['Solo Leveling Chap 1.cbz', 'Solo Leveling Chap 2.cbz']), 'Solo Leveling');
  const grouped = app.groupArchiveSeriesName([
    { name: 'Vol1_01.cbz', relPath: 'My Series/Vol1_01.cbz' },
    { name: 'Vol1_02.cbz', relPath: 'My Series/Vol1_02.cbz' },
  ]);
  assert.equal(grouped.get(0), 'My Series');
  assert.equal(grouped.get(1), 'My Series');
  assert.equal(app.dataUrlToImageFile('not-a-data-url', 'a.png'), null);
  const decodedImg = app.dataUrlToImageFile(
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'capture.png',
  );
  assert.ok(decodedImg instanceof File);
  assert.equal(decodedImg.name, 'capture.png');
  assert.equal(decodedImg.type, 'image/png');

  const pngBlob = new File([Buffer.from('89504e470d0a1a0a', 'hex')], 'page10.png', { type: 'image/png' });
  const pngBlob2 = new File([Buffer.from('89504e470d0a1a0a', 'hex')], 'page2.png', { type: 'image/png' });
  const unpacked = await app.unpackLocalFileBundles([pngBlob, pngBlob2], f => `Test Manga/Ch01/${f.name}`);
  assert.equal(unpacked.bundles.length, 1);
  assert.equal(unpacked.totalPages, 2);
  assert.equal(unpacked.bundles[0].entries[0].filename, 'page2.png');
  assert.equal(unpacked.bundles[0].entries[1].filename, 'page10.png');

  // 2. SEO + PWA generated files in docs/
  const robots = readFileSync(join(__dirname, '../dist/site/robots.txt'), 'utf8');
  assert.match(robots, /Sitemap:\s*https:\/\/lilyzono\.pages\.dev\/sitemap\.xml/);

  const sitemap = readFileSync(join(__dirname, '../dist/site/sitemap.xml'), 'utf8');
  assert.match(sitemap, /https:\/\/lilyzono\.pages\.dev\//);
  assert.match(sitemap, /https:\/\/lilyzono\.pages\.dev\/disclaimer\.html/);

  const manifest = JSON.parse(readFileSync(join(__dirname, '../dist/site/manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.id, './');
  assert.ok(Array.isArray(manifest.categories) && manifest.categories.includes('utilities'));
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 1);

  const ogPng = readFileSync(join(__dirname, '../dist/site/assets/og-preview.png'));
  assert.equal(ogPng.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(ogPng.subarray(12, 16).toString('ascii'), 'IHDR');
  assert.equal(ogPng.readUInt32BE(16), 1200);
  assert.equal(ogPng.readUInt32BE(20), 630);

  const indexHtml = readFileSync(join(__dirname, '../dist/site/index.html'), 'utf8');
  assert.match(indexHtml, /<link rel="canonical" href="https:\/\/lilyzono\.pages\.dev\/" \/>/);
  const ogVersion = createHash('sha256').update(ogPng).digest('hex').slice(0, 8);
  assert.ok(indexHtml.includes(`<meta property="og:image" content="https://lilyzono.pages.dev/assets/og-preview.png?v=${ogVersion}" />`));
  assert.match(indexHtml, /<meta name="twitter:card" content="summary_large_image" \/>/);

  const sw = readFileSync(join(__dirname, '../dist/site/sw.js'), 'utf8');
  assert.match(sw, /const CACHE_NAME = "lilyzono-shell-[a-f0-9]+"/);
  assert.match(sw, /PRECACHE_URLS = \[/);
  assert.match(sw, /url\.pathname\.startsWith\('\/api\/'\)/);
  assert.match(sw, /key\.startsWith\(SHELL_PREFIX\) && key !== CACHE_NAME/);

  // 3. Secondary HTML SEO tags
  for (const [fileName, expectedUrl] of [
    ['disclaimer.html', 'https://lilyzono.pages.dev/disclaimer.html'],
    ['software-licenses.html', 'https://lilyzono.pages.dev/software-licenses.html'],
    ['local-typeset.html', 'https://lilyzono.pages.dev/local-typeset.html'],
  ]) {
    const html = readFileSync(join(__dirname, '../dist/site', fileName), 'utf8');
    assert.ok(html.includes(`<link rel="canonical" href="${expectedUrl}" />`), `Missing canonical on ${fileName}`);
    assert.ok(html.includes('https://lilyzono.pages.dev/assets/og-preview.png'), `Missing og:image on ${fileName}`);
    assert.ok(html.includes('name="twitter:card"'), `Missing twitter:card on ${fileName}`);
  }
});

test('cross-device sync code roundtrip (gzip LZSYNC1, LZSYNC0, raw JSON) and EN error localization', async () => {
  const btoaPoly = str => Buffer.from(str, 'binary').toString('base64');
  const atobPoly = b64 => Buffer.from(b64, 'base64').toString('binary');
  const fakeDoc = {
    documentElement: { lang: 'vi', dataset: {} },
    title: 'Lilyzono',
    getElementById: () => null,
    querySelectorAll: () => [],
  };

  // Gzip path (LZSYNC1)
  const { app: gzipApp } = loadFrontend({
    atob: atobPoly,
    btoa: btoaPoly,
    document: fakeDoc,
    CompressionStream: globalThis.CompressionStream,
    DecompressionStream: globalThis.DecompressionStream,
    Response,
    TextEncoder,
    TextDecoder,
  });
  const samplePayload = {
    app: 'lilyzono',
    version: 1,
    exportedAt: 1700000000000,
    history: [{ id: 'm1:c1', manga: 'm1', chapter: 'c1', title: 'Manga Một', position: 4, total: 20, time: 1700000000000 }],
    glossaries: [{ id: 'g1', name: 'Manga Một', content: '太郎 → Taro', updatedAt: 1700000000000 }],
    library: [{ id: 99, title: 'Manga Một', nativeTitle: '漫画', subtitle: '', genres: ['Action'], status: 'Releasing', chapters: 20, score: 82, coverUrl: '', links: [], preferredUrl: '', preferredLabel: '', currentChapter: '4', note: 'hay', updatedAt: 1700000000000 }],
  };
  const lz1 = await gzipApp.encodeSyncCode(samplePayload);
  assert.ok(lz1.startsWith('LZSYNC1:'));
  const dec1 = await gzipApp.decodeSyncCode(lz1);
  assert.equal(dec1.history[0].title, 'Manga Một');
  assert.equal(dec1.glossaries[0].content, '太郎 → Taro');
  assert.equal(dec1.library?.[0]?.id, 99);

  // Plain fallback path (LZSYNC0) & raw JSON fallback
  const { app: plainApp } = loadFrontend({
    atob: atobPoly,
    btoa: btoaPoly,
    document: fakeDoc,
    TextEncoder,
    TextDecoder,
  });
  const lz0 = await plainApp.encodeSyncCode(samplePayload);
  assert.ok(lz0.startsWith('LZSYNC0:'));
  const dec0 = await plainApp.decodeSyncCode(lz0);
  assert.equal(dec0.history[0].position, 4);
  const decJson = await plainApp.decodeSyncCode(JSON.stringify(samplePayload));
  assert.equal(decJson.glossaries[0].name, 'Manga Một');

  // Corrupt / empty / oversized rejections + EN errors on backup & glossary
  gzipApp.setUiLanguage('en', fakeDoc);
  await assert.rejects(() => gzipApp.decodeSyncCode('   '), /Paste a sync code or backup JSON/);
  await assert.rejects(() => gzipApp.decodeSyncCode('INVALID:abc'), /Invalid or corrupted sync code/);
  await assert.rejects(() => gzipApp.decodeSyncCode('LZSYNC1:!!!'), /Invalid or corrupted sync code/);
  await assert.rejects(() => gzipApp.decodeSyncCode('LZSYNC1:' + 'A'.repeat(500_005)), /exceeds the maximum/);
  assert.throws(() => gzipApp.parseBackupPayload(''), /empty or invalid/);
  assert.throws(() => gzipApp.saveGlossaryPreset('', 'a -> b'), /Enter a series name/);
  gzipApp.setUiLanguage('vi', fakeDoc);
});

test('Koharu Studio room-editor & dialogue-inspector: visible boxes, hover sync, inline bubble editor, nudge, Tab, quick style', () => {
  function makeRichEl(tagName = 'div') {
    const classSet = new Set();
    const listeners = new Map();
    const el = {
      tagName: String(tagName).toUpperCase(),
      children: [],
      dataset: {},
      style: {},
      attributes: new Map(),
      hidden: false,
      disabled: false,
      value: '',
      textContent: '',
      tabIndex: 0,
      get childElementCount() { return this.children.length; },
      get className() { return [...classSet].join(' '); },
      set className(val) {
        classSet.clear();
        for (const c of String(val || '').split(/\s+/).filter(Boolean)) classSet.add(c);
      },
      classList: {
        add(...cls) { for (const c of cls) classSet.add(c); },
        remove(...cls) { for (const c of cls) classSet.delete(c); },
        toggle(c, force) {
          if (force === true) { classSet.add(c); return true; }
          if (force === false) { classSet.delete(c); return false; }
          if (classSet.has(c)) { classSet.delete(c); return false; }
          classSet.add(c);
          return true;
        },
        contains(c) { return classSet.has(c); },
      },
      setAttribute(k, v) { this.attributes.set(k, String(v)); },
      getAttribute(k) { return this.attributes.get(k) ?? null; },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, ev = {}) {
        const event = {
          type,
          target: ev.target ?? el,
          preventDefault() {},
          stopPropagation() {},
          ...ev,
        };
        for (const fn of listeners.get(type) ?? []) fn(event);
      },
      replaceChildren(...nodes) { this.children = [...nodes]; },
      append(...nodes) { this.children.push(...nodes); },
      prepend(...nodes) { this.children.unshift(...nodes); },
      appendChild(node) { this.children.push(node); return node; },
      contains(target) {
        if (target === el) return true;
        return this.children.some(c => typeof c?.contains === 'function' && c.contains(target));
      },
      querySelectorAll(sel) {
        const tag = String(sel || '').toUpperCase();
        return findAll(el, n => n !== el && n.tagName === tag);
      },
      focus() {},
      select() {},
      scrollIntoView() {},
    };
    return el;
  }

  function findAll(root, pred, out = []) {
    if (!root) return out;
    if (pred(root)) out.push(root);
    for (const c of root.children ?? []) findAll(c, pred, out);
    return out;
  }

  const fakeDoc = {
    documentElement: { lang: 'vi', dataset: {} },
    activeElement: null,
    createElement: tag => makeRichEl(tag),
    getElementById: () => null,
    querySelectorAll: () => [],
  };
  const { app } = loadFrontend({ document: fakeDoc, HTMLElement: Object });

  // 1. setupRoomEditor tests
  const entries = [
    { kind: 'dialogue', ja: 'こんにちは', translation: 'Xin chào', room: { left: 0.1, top: 0.1, right: 0.4, bottom: 0.3 } },
    { kind: 'dialogue', ja: 'さようなら', translation: 'Tạm biệt', room: { left: 0.5, top: 0.5, right: 0.8, bottom: 0.7 } },
  ];
  let selectedIdx = 0;
  const textEdits = [];
  const sizeNudges = [];
  const visToggles = [];
  const image = {
    naturalWidth: 1000,
    naturalHeight: 1400,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 500, height: 700, right: 500, bottom: 700 }),
  };

  const roomEditor = app.setupRoomEditor(image, {
    rooms: () => entries,
    selected: () => selectedIdx,
    choose: idx => { selectedIdx = idx; },
    change: (idx, box) => { entries[idx].room = box; },
    add: box => entries.push({ kind: 'dialogue', ja: '', translation: '', room: box }),
    action: () => {},
    onMode: () => {},
    notify: () => {},
    onTextChange: (idx, val) => textEdits.push([idx, val]),
    onNudgeSize: delta => sizeNudges.push(delta),
    onToggleVisible: idx => visToggles.push(idx),
  });

  roomEditor.setBoxesVisible(true);
  assert.equal(roomEditor.boxesVisible, true);
  assert.equal(roomEditor.frame.classList.contains('show-boxes'), true);
  const guides = findAll(roomEditor.frame, n => n.classList?.contains?.('lettering-guide'));
  assert.equal(guides.length, 2);

  roomEditor.setHovered(1);
  assert.equal(guides[1].classList.contains('is-hovered'), true);
  assert.equal(guides[0].classList.contains('is-hovered'), false);

  roomEditor.openInlineEditor(0);
  const popover = findAll(roomEditor.frame, n => n.classList?.contains?.('inline-bubble-editor'))[0];
  const inlineTa = findAll(popover, n => n.classList?.contains?.('inline-bubble-textarea'))[0];
  assert.equal(popover.hidden, false);
  assert.equal(inlineTa.value, 'Xin chào');
  inlineTa.value = 'Chào buổi sáng';
  inlineTa.dispatch('input');
  assert.deepEqual(textEdits, [[0, 'Chào buổi sáng']]);

  findAll(popover, n => n.dataset?.gaButton === 'inline_size_inc')[0].dispatch('click');
  assert.deepEqual(sizeNudges, [2]);
  findAll(popover, n => n.dataset?.gaButton === 'inline_visibility')[0].dispatch('click');
  assert.deepEqual(visToggles, [0]);

  popover.dispatch('keydown', { key: 'Escape' });
  assert.equal(popover.hidden, true);

  roomEditor.frame.dispatch('keydown', { key: 'ArrowRight' });
  assert.ok(Math.abs(entries[0].room.left - 0.102) < 1e-6);
  roomEditor.frame.dispatch('keydown', { key: 'ArrowRight', shiftKey: true });
  assert.ok(Math.abs(entries[0].room.left - 0.112) < 1e-6);

  roomEditor.frame.dispatch('keydown', { key: 'Tab' });
  assert.equal(selectedIdx, 1);

  // 2. createDialogueInspector Koharu quick style + hover sync tests
  const page = {
    font: 'Arial',
    entries: [
      { kind: 'dialogue', ja: 'こんにちは', translation: 'Xin chào', room: { left: 0.1, top: 0.2, right: 0.5, bottom: 0.4 }, style: { size: 24 } },
    ],
    unplaced: [],
  };
  let changes = 0;
  const inspector = app.createDialogueInspector(page, {
    onChange() { changes += 1; },
    onSelect() {},
    notify() {},
  });

  const quickBar = findAll(inspector.wrapper, n => n.classList?.contains?.('dialogue-quick-style'));
  const coords = findAll(inspector.wrapper, n => n.classList?.contains?.('dialogue-coords'));
  assert.equal(quickBar.length, 1);
  assert.equal(coords.length, 1);
  assert.equal(coords[0].textContent, '40×20%');

  inspector.setExternalHover(0);
  const listBtns = findAll(inspector.wrapper, n => n.tagName === 'BUTTON' && n.classList?.contains?.('is-hovered'));
  assert.equal(listBtns.length, 1);
  inspector.setExternalHover(-1);
  assert.equal(findAll(inspector.wrapper, n => n.classList?.contains?.('is-hovered')).length, 0);

  inspector.setEntryTranslation(0, 'Mới');
  assert.equal(inspector.entries[0].translation, 'Mới');
  inspector.nudgeSize(2);
  assert.equal(inspector.entries[0].style?.size, 26);
  inspector.toggleVisibility(0);
  assert.equal(inspector.entries[0].visible, false);
  inspector.toggleVisibility(0);
  assert.equal(inspector.entries[0].visible, true);
  assert.ok(changes >= 3);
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

test('mobile chapter reader auto-hides chrome on scroll, toggles chrome on tap, and controls bottom sheet via button/Escape/backdrop', () => {
  const nodes = new Map();
  const docHandlers = {};
  const winHandlers = {};
  const storage = new Map();
  const makeEl = (id, tag) => {
    const attrs = {};
    const handlers = {};
    const node = {
      id,
      tagName: tag.toUpperCase(),
      hidden: false,
      disabled: false,
      value: '',
      max: '',
      textContent: '',
      dataset: {},
      attributes: attrs,
      children: [],
      options: [],
      style: { props: {}, setProperty(k, v) { this.props[k] = v; }, removeProperty(k) { delete this.props[k]; } },
      classList: {
        set: new Set(),
        add(c) { this.set.add(c); },
        remove(c) { this.set.delete(c); },
        contains(c) { return this.set.has(c); },
        toggle(c, force) {
          const on = force === undefined ? !this.set.has(c) : Boolean(force);
          if (on) this.set.add(c); else this.set.delete(c);
          return on;
        },
      },
      setAttribute(k, v) { attrs[k] = String(v); },
      getAttribute(k) { return attrs[k]; },
      removeAttribute(k) { delete attrs[k]; },
      replaceChildren(...items) { this.children = items; this.options = items; },
      append(...items) { this.children.push(...items); },
      addEventListener(type, fn) { (handlers[type] ||= []).push(fn); },
      dispatchEvent(ev) { for (const fn of handlers[ev.type] || []) fn(ev); },
      click() { this.dispatchEvent({ type: 'click', target: this, preventDefault() {} }); },
      scrollIntoView() {},
      focus() {},
      contains() { return false; },
      querySelectorAll() { return []; },
    };
    if (id) nodes.set(id, node);
    return node;
  };

  makeEl('chapter-reader', 'section');
  makeEl('chapter-reader-heading', 'h2');
  makeEl('chapter-reader-status', 'p');
  makeEl('chapter-reader-jump', 'select');
  makeEl('chapter-reader-pages', 'div');
  makeEl('chapter-reader-version', 'button');
  makeEl('chapter-reader-fit', 'button');
  makeEl('chapter-reader-retry', 'button');
  makeEl('chapter-reader-mobile-controls', 'button');
  makeEl('chapter-reader-controls-close', 'button');
  makeEl('chapter-reader-sheet-backdrop', 'div').hidden = true;
  makeEl('reader-view', 'div');

  const winMock = {
    innerWidth: 390,
    innerHeight: 844,
    scrollY: 0,
    dataLayer: [],
    location: { hostname: 'localhost' },
    addEventListener(type, fn) { (winHandlers[type] ||= []).push(fn); },
  };
  const { app } = loadFrontend({
    Event,
    window: winMock,
    localStorage: {
      getItem: key => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
    },
    document: {
      getElementById: id => nodes.get(id) ?? null,
      createElement: tag => makeEl('', tag),
      addEventListener: (type, fn) => { (docHandlers[type] ||= []).push(fn); },
    },
    Image: class { addEventListener() {} },
  });

  const reader = app.createChapterReader();
  reader.open(3, { id: '["s","1"]', manga: 's', chapter: '1', title: 'Series' });
  const sec = nodes.get('chapter-reader');
  const backdrop = nodes.get('chapter-reader-sheet-backdrop');
  const menuBtn = nodes.get('chapter-reader-mobile-controls');
  const list = nodes.get('chapter-reader-pages');
  sec.hidden = false;

  // Scroll down > 36px hides chrome on mobile vertical mode
  winMock.scrollY = 120;
  for (const fn of winHandlers.scroll || []) fn();
  assert.equal(sec.classList.contains('is-chrome-hidden'), true);
  assert.equal(sec.getAttribute('data-chrome-hidden'), 'true');

  // Scroll back to top reveals chrome
  winMock.scrollY = 0;
  for (const fn of winHandlers.scroll || []) fn();
  assert.equal(sec.classList.contains('is-chrome-hidden'), false);
  assert.equal(sec.getAttribute('data-chrome-hidden'), undefined);

  // Tap toggles chrome off and back on
  list.dispatchEvent({ type: 'click', target: list });
  assert.equal(sec.classList.contains('is-chrome-hidden'), true);
  list.dispatchEvent({ type: 'click', target: list });
  assert.equal(sec.classList.contains('is-chrome-hidden'), false);

  // Opening bottom sheet sets is-controls-open, aria-expanded, and reveals backdrop
  menuBtn.click();
  assert.equal(sec.classList.contains('is-controls-open'), true);
  assert.equal(menuBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(backdrop.hidden, false);

  // Escape closes bottom sheet before exiting reader
  for (const fn of docHandlers.keydown || []) {
    fn({ key: 'Escape', defaultPrevented: false, altKey: false, ctrlKey: false, metaKey: false, target: null, preventDefault() {} });
  }
  assert.equal(sec.classList.contains('is-controls-open'), false);
  assert.equal(backdrop.hidden, true);

  // Reopen and close via close button & backdrop
  menuBtn.click();
  assert.equal(sec.classList.contains('is-controls-open'), true);
  nodes.get('chapter-reader-controls-close').click();
  assert.equal(sec.classList.contains('is-controls-open'), false);
  menuBtn.click();
  backdrop.click();
  assert.equal(sec.classList.contains('is-controls-open'), false);
  assert.equal(backdrop.hidden, true);
});








for (const [button, stage] of [['translate-submit-btn', 'full'], ['detect-submit-btn', 'detect'], ['clean-submit-btn', 'cleanup'], ['submit-btn', 'typeset']]) {
  test('Studio scope for ' + stage + ': current page, all pages, and preserved other results', async () => {
    const { app, fields } = loadFrontend({
      Worker: mockTranslationWorker(() => []),
      URL: { createObjectURL: file => `blob:${file.name}`, revokeObjectURL() {} },
    });
    const files = ['first.png', 'middle.png', 'last.png'].map(name => new File(['image'], name, { type:'image/png' }));
    Object.assign(app.editorState, { files, translationMode:'local' });
    await app.handleProcessSubmit({ preventDefault() {}, submitter:{id:button} });
    assert.deepEqual(Array.from(await app.uploadTypeset.exportPages(), page=>page.index), [0], 'default scope is one page');
    await app.runEditorProcess({stage, pageIndices:[2]});
    let saved = await app.uploadTypeset.exportPages();
    assert.deepEqual(Array.from(saved, page=>page.index), [0,2]);
    assert.equal(saved[0].image, files[0]);
    assert.equal(saved[1].image, files[2]);
    const preserved = saved[0].output;
    await app.runEditorProcess({stage, pageIndices:[1]});
    saved = await app.uploadTypeset.exportPages();
    assert.deepEqual(Array.from(saved, page=>page.index), [0,1,2]);
    assert.equal(saved[0].output,preserved, 'unselected page retains rendered result');
    fields.get('process-all-pages').setAttribute('aria-pressed','true');
    await app.handleProcessSubmit({ preventDefault() {}, submitter:{id:button} });
    assert.deepEqual(Array.from(await app.uploadTypeset.exportPages(), page=>page.index), [0,1,2]);
    assert.match(fields.get('status-banner').textContent, /3 trang/);
    assert.equal(fields.get('process-all-pages').disabled,false);
    fields.get('process-all-pages').setAttribute('aria-pressed','false');
    await app.handleProcessSubmit({ preventDefault() {}, submitter:{id:button} });
    assert.match(fields.get('status-banner').textContent, /1 trang/);
    assert.equal((await app.uploadTypeset.exportPages()).length,3);
  });
}

test('single-page lettering uses the original page number for numbered scripts', async () => {
  const { app } = loadFrontend();
  const provide = app.scriptProvider([{key:1,lines:['First']},{key:3,lines:['Third']}], {pageCount:1,pageOffset:2});
  const box = {left:.1,top:.1,right:.8,bottom:.8};
  const result = await provide(new File(['image'],'last.png'),()=>{},[{ja:'原文',kind:'dialogue',source:box,room:box}]);
  assert.equal(result.entries[0].translation,'Third');
});

test('JVR 9 requires four complete pinned shards or the previous single-file cache', async () => {
  const entries = [];
  const installs = [];
  const { app } = loadFrontend({
    CacheManager: class { async list() { return entries; } },
    ModelManager: class { async getModelOrDownload(source) { installs.push(source.url); } },
    navigator: { storage: { getDirectory() {}, async estimate() { return { quota: 8e9, usage: 7e9 }; } } },
  });
  const model = 'jvr-9-quality';
  const first = app.BROWSER_MODELS[model].url;
  const cached = async () => (await app.inspectBrowserModels()).cachedModels.includes(model);
  const file = (originalURL, size) => ({ name: originalURL.split('/').pop(), size, metadata: { originalURL, originalSize: size } });
  const sizes = [1_913_116_448, 1_888_776_864, 1_898_727_008, 1_015_736_928];
  for (const [i, size] of sizes.entries()) {
    assert.equal(await cached(), false);
    entries.push(file(first.replace('00001-of', `0000${i + 1}-of`), size));
  }
  assert.equal(await cached(), true);
  await app.installBrowserModel(model, () => {});
  assert.equal(installs.pop(), first);
  entries[3].size--;
  assert.equal(await cached(), false);
  entries[3].size++;
  entries[3].metadata.originalURL = entries[3].metadata.originalURL.replace(/resolve\/[^/]+/, 'resolve/main');
  assert.equal(await cached(), false);
  const legacy = 'https://huggingface.co/unsloth/gemma-4-12B-it-qat-GGUF/resolve/980b060c40a8539ac159e0501a3e0f66a6365af3/gemma-4-12B-it-qat-UD-Q4_K_XL.gguf';
  entries.push(file(legacy, 6_716_356_800));
  assert.equal(await cached(), true);
  await app.installBrowserModel(model, () => {});
  assert.equal(installs.pop(), legacy);
});

test('JVR 9 Quality (~6.7 GB 12B QAT) loads with bounded reasoning, parses numbered lines, and falls back to fast mode on truncation', async () => {
  const downloadedUrls = [];
  const loadedUrls = [];
  const loadOptions = [];
  const requests = [];
  class FakeModelManager {
    async getModelOrDownload(source, options) {
      downloadedUrls.push(source.url);
      options.progressCallback?.({ loaded: 3_358_178_400, total: 6_716_356_800 });
      return { url: source.url };
    }
  }
  const { app } = loadFrontend({
    ModelManager: FakeModelManager,
    browserLoad(url, options) {
      loadedUrls.push(url);
      loadOptions.push(options);
    },
    async browserCompletion(request) {
      requests.push(request);
      if (requests.length === 1) {
        return { choices: [{ finish_reason: 'stop', message: { content: '<think>check roles</think>\n1| Anh chưa ngủ à?\n2| Haruka đang chờ đấy.' } }] };
      }
      if (request.chat_template_kwargs?.enable_thinking) {
        return { choices: [{ finish_reason: 'length', message: { content: '1| bị cắt' } }] };
      }
      return { choices: [{ finish_reason: 'stop', message: { content: '1| Dịch nhanh dự phòng.' } }] };
    },
  });

  await app.installBrowserModel('jvr-9-quality', () => {});
  assert.match(
    downloadedUrls[0],
    /^https:\/\/huggingface\.co\/surinatheworld\/JVR\/resolve\/[0-9a-f]{40}\/jvr9-quality\/JVR-9-12B-QAT-Q4_0-00001-of-00004\.gguf$/,
  );

  const entries = [{ ja: '[em/anh] まだ起きてたの？' }, { ja: '   ' }, { ja: '春香は待ってるよ。' }];
  await assert.rejects(
    app.translateIndexPage(entries, { language: 'en', translationModel: 'jvr-9-quality', pages: [], progress() {} }),
    /JVR 9 Quality chỉ dịch Nhật sang tiếng Việt/,
  );
  await assert.rejects(
    app.translateIndexPage(entries, { language: 'vi', sourceLang: 'ko', translationModel: 'jvr-9-quality', pages: [], progress() {} }),
    /JVR 9 Quality chỉ hỗ trợ truyện tiếng Nhật/,
  );

  const result = await app.translateIndexPage(entries, {
    language: 'vi',
    translationModel: 'jvr-9-quality',
    instructions: '春香 → Haruka',
    pages: [],
    progress() {},
  });
  assert.deepEqual(
    result.entries.map(e => e.translation),
    ['Anh chưa ngủ à?', '', 'Haruka đang chờ đấy.'],
  );
  assert.equal(loadOptions[0].n_ctx, 4096);
  assert.equal(loadOptions[0].reasoning_budget_tokens, 768);
  assert.equal(loadOptions[0].cache_type_k, 'q8_0');
  assert.equal(requests[0].chat_template_kwargs?.enable_thinking, true);
  assert.match(requests[0].messages[1].content, /Names: 春香 = Haruka/);

  const fallback = await app.translateIndexPage([{ ja: 'テスト' }], {
    language: 'vi',
    translationModel: 'jvr-9-quality',
    pages: [],
    progress() {},
  });
  assert.equal(fallback.entries[0].translation, 'Dịch nhanh dự phòng.');
  assert.equal(requests.at(-1).chat_template_kwargs?.enable_thinking, false);
});
