// Shared setup for the frontend unit tests: one bundle of the Studio modules
// loaded into a fresh VM context per test, plus small DOM and worker mocks.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./bundle-frontend.cts');
const pageWasm = readFileSync(join(__dirname, '../../dist/site/assets/koharu-page.wasm'));
const pageModule = new WebAssembly.Module(pageWasm);
const readerWasm = readFileSync(join(__dirname, '../../dist/site/assets/reader-core.wasm'));
const readerModule = new WebAssembly.Module(readerWasm);

const bundle = bundleFrontend(`
  export { setEditorCore } from './local-typeset/wasm.js';
  export { setReaderCore } from './raw/reader-wasm.js';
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
  export { redrawWindows, compactRedrawWindows, fullRedrawWindow, wideContextRedrawWindows, contextualRedrawWindow, redrawInputSize } from './local-typeset/redraw-windows.js';
  export { retainedInk, residualImproved, seamError, confirmedMask } from './local-typeset/cleanup-review.js';
  export { allowLamaWindows } from './local-typeset/lama-shape.js';
  export { confirmedZoomEffect, effectViews, nextFaintEffect, regionTraits, supplementalEffects, uncertainEffects, wholeDetections, zoomView } from './translation/comic-detections.js';
  export { numericCaptionEvidence, confirmedWhiteJapanese, confirmedJapanese, confirmedSceneJapanese, corroboratedJapaneseBlock, corroboratedJapanesePhrase, corroboratedOutlinedJapanese } from './translation/japanese-evidence.js';
  export { fragmentOfUnverifiedCaption, overlapsExistingText, recoveredEntryIndex } from './local-typeset/scene-recovery.js';
  export { detectedGlyphBlocks } from './local-typeset/automatic-mask.js';
  export { continueBackgroundBands } from './local-typeset/background-bands.js';
  export { completeLetterKeylines } from './local-typeset/letter-keylines.js';
  export { includeIsolatedTextMarks } from './local-typeset/caption-mask.js';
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
    decodeLine,
    lineInput,
    loadLineDictionary,
    splitLines,
    hasSourceScript,
  } from './translation/cjk-ocr.js';
  export { requireEditorCore } from './local-typeset/wasm.js';
  export { finishSceneText, loadSceneVocabulary, nextToken } from './translation/scene-ocr.js';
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
    if (typeof url === 'string' && url.startsWith('/assets/reader-core.wasm?')) {
      return Promise.resolve(new Response(readerWasm, { headers: { 'Content-Type': 'application/wasm' } }));
    }
    return globals.fetch(url, options);
  };
  const loadBundle = () => {
    const loaded = runInNewContext(`${bundle}\nfrontend;`, context);
    loaded.setEditorCore(new WebAssembly.Instance(pageModule, { canvas: { measure: () => 0 } }).exports);
    loaded.setReaderCore(new WebAssembly.Instance(readerModule, {}).exports);
    return loaded;
  };
  const app = loadBundle();
  const events = name => window.dataLayer
    .filter(([kind, event]) => kind === 'event' && event === name)
    .map(([, , params]) => ({ ...params }));
  return { app, events, listeners, fields, loadBundle, dataLayer: window.dataLayer };
}

module.exports = { pageWasm, pageModule, readerWasm, readerModule, bundle, mockElement, mockTranslationWorker, mockCanvas, loadFrontend };
