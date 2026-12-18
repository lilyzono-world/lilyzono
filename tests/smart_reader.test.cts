const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { before, test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { build } = require('esbuild');
const { pageModule } = require('./helpers/frontend-harness.cts');
const readerModule = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/reader-core.wasm')));

// Keep OCR, IndexedDB and unrelated discovery UI offline; exercise the real Reader,
// local file catalog, Google provider, guide composition, and page fingerprinting.
const stubs = {
  session: `
    export const getPageEditor = () => undefined;
    export const download = () => {};
    export function createTypesetSession() {
      const pages = [];
      function add(image, index, target, data) {
        target.append(document.createElement('article'));
        pages.push({ image, index, ...data });
      }
      return {
        reset: () => { pages.length = 0; },
        lastPage: () => pages.at(-1),
        exportPages: async () => pages.slice(),
        appendSaved: async (image, saved, target, progress, save, index) => {
          restored.push(index); add(image, index, target, saved);
        },
        async append(image, settings, target, progress) {
          processed.push({ index: settings.pageIndex, api: settings.apiKeyConfig?.provider, guide: settings.instructions,
            model: settings.translationModel, cleanup: settings.cleanupStrategy, target: settings.language });
          if (gatePage) await gatePage(settings.pageIndex);
          const data = { entries: [], font: 'Arial' };
          if (settings.provider) data.entries = (await settings.provider(image, progress, settings.prefetchedRegions)).entries;
          add(image, settings.pageIndex, target, data);
          await settings.onSave?.(data);
        },
      };
    }`,
  history: `
    export const chapterId = (manga, chapter) => JSON.stringify([manga, String(chapter)]);
    export const formatChapterTitle = (title, chapter) => /^(?:Scan|Bản quét) /.test(chapter) ? title : title + ' · ' + chapter;
    export const isScannedChapter = record => !!record.scanned;
    export const renameScan = async (id, title) => {
      const record = stores.history.get(id);
      if (!record?.scanned) return;
      record.title = title;
      return structuredClone(record);
    };
    export const readChapterHistory = async id => structuredClone(stores.history.get(id));
    export const readingHistory = async () => [...stores.history.values()].map(rec => structuredClone(rec));
    export const saveChapterHistory = async record => stores.history.set(record.id, structuredClone(record));
    export const readChapterSource = async id => stores.sources.get(id);
    export const saveChapterSource = async (id, entries) => stores.sources.set(id, entries);
    export const savedPageIndices = async (id, variant, total) => {
      cacheReads.push('index');
      if (noKeyRange) return undefined;
      const keys = Array.from(stores.pages.keys(), key => JSON.parse(key));
      return new Set(keys.filter(([a, b, n]) => a === id && b === variant && n >= 0 && n < total).map(key => key[2]));
    };
    export const readLettering = async (...key) => {
      cacheReads.push(key[2]);
      return structuredClone(stores.pages.get(JSON.stringify(key)));
    };
    export const saveLettering = async (id, variant, index, page) => stores.pages.set(JSON.stringify([id, variant, index]), structuredClone(page));
    export const clearAllChapterHistory = async () => stores.history.clear();
    export const deleteChapterHistory = async id => stores.history.delete(id);`,
  'japanese-page': `
    export class WorkerCancelledError extends Error {}
    export const cancelJapaneseWorker = () => {};
    export const detectLayout = async image => {
      recognized.push(image.name);
      return [{ ja: 'こんにちは', kind: 'dialogue' }];
    };
    export const readJapaneseLayout = detectLayout;
    export const runSceneStage = () => {};
    export const recognizeImageScene = () => {};
    export const saveImageSceneMask = () => {};
    export const cleanJapanesePage = () => {};
    export const detectKoharuMask = () => {};
    export const inpaintKoharuMask = () => {};`,
  'library-ui': 'export const setupFollowedLibraryUi = () => ({ render() {} });',
};
let code;
before(async () => {
  const out = await build({
    stdin: { resolveDir: join(__dirname, '../frontend'), contents: `
      export { setEditorCore } from './local-typeset/wasm.js';
      export { setupLocalReader } from './raw/catalog.js';
      export { originalFiles, cbzName, saveOriginalCbz } from './raw/reader-files.js';
      export { createChapterReader } from './raw/reader.js';
      export { pageCrop } from './raw/reader-fit.js';
      export { setReaderCore } from './raw/reader-wasm.js';
      export { getActiveSeries } from './translation/series-memory.js';
      export { saveSeriesMemory, emptySeriesMemory } from './translation/memory-store.js';
      export { inferReaderLayout, sourceFingerprint, verifiedReaderVariant } from './raw/smart-reader.js';
      export { setUiLanguage } from './i18n.js';` },
    format: 'iife', globalName: 'frontend', write: false, bundle: true,
    external: ['*.wasm', 'onnxruntime-web', '@wllama/wllama'],
    plugins: [{ name: 'offline-reader-test', setup(bundle) {
      bundle.onResolve({ filter: /\.js$/ }, args => {
        const name = args.path.split('/').at(-1).slice(0, -3);
        if (stubs[name]) return { path: name, namespace: 'offline-reader' };
      });
      bundle.onLoad({ filter: /.*/, namespace: 'offline-reader' }, ({ path }) => ({ contents: stubs[path] }));
    } }],
  });
  code = out.outputFiles[0].text;
});

function fakeEventTarget() {
  const handlers = new Map();
  return {
    addEventListener(type, handler, opts) {
      handlers.set(type, [...(handlers.get(type) ?? []), { handler, once: opts?.once }]);
    },
    dispatchEvent(event) {
      event.target ??= this;
      const listeners = handlers.get(event.type) ?? [];
      handlers.set(event.type, listeners.filter(listener => !listener.once));
      return Promise.all(listeners.map(({ handler }) => handler(event)));
    },
    click() { return this.dispatchEvent({ type: 'click' }); },
    change() { return this.dispatchEvent({ type: 'change' }); },
  };
}

function harness(stores = { history: new Map(), pages: new Map(), sources: new Map() }, dims = [1150, 880]) {
  const nodes = new Map();
  const storage = new Map();
  const timers = new Map();
  let serial = 0;
  let scroll = 0;
  function element(tag = 'div') {
    const attrs = new Map();
    const classes = new Set();
    return {
      ...fakeEventTarget(), hidden: false, disabled: false, value: '', textContent: '',
      tagName: tag.toUpperCase(), dataset: {}, style: { setProperty() {}, removeProperty() {} }, clientWidth: dims[0],
      classList: { add: key => classes.add(key), remove: key => classes.delete(key), contains: key => classes.has(key),
        toggle: (key, value = !classes.has(key)) => value ? classes.add(key) : classes.delete(key) },
      setAttribute(key, value) { attrs.set(key, String(value)); }, getAttribute: key => attrs.get(key) ?? null,
      removeAttribute(key) { attrs.delete(key); if (key === 'src') this.src = ''; },
      append(...children) { this.children.push(...children); },
      prepend(...children) { this.children.unshift(...children); },
      replaceChildren(...children) { this.children = children; this.value = children[0]?.value ?? ''; },
      get childElementCount() { return this.children.length; },
      get options() { return this.children; },
      get selectedIndex() { return this.children.findIndex(option => option.value === this.value); },
      get selectedOptions() { return this.children.filter(option => option.value === this.value); },
      children: [], querySelector() { return null; }, querySelectorAll() { return []; },
      scrollIntoView() { if (attrs.has('data-page-index')) scroll = Number(attrs.get('data-page-index')) * 1000; },
      focus() {},
      getBoundingClientRect() {
        const top = Number(attrs.get('data-page-index') ?? 0) * 1000 - scroll;
        return { top, bottom: top + 1000, left: 0, width: dims[0], height: 1000 };
      },
    };
  }
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  };
  const doc = {
    ...fakeEventTarget(), body: element('body'), documentElement: element('html'), visibilityState: 'visible',
    getElementById: get, createElement: element, querySelector: () => null, querySelectorAll: () => [],
  };
  const fetches = [];
  const context = {
    ...fakeEventTarget(), document: doc, stores, processed: [], recognized: [], restored: [], gatePage: null,
    cacheReads: [], noKeyRange: false,
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    location: { hash: '', hostname: 'offline.test', href: 'https://offline.test/' },
    innerWidth: dims[0], innerHeight: dims[1],
    crypto: webcrypto, Blob, File, structuredClone, URLSearchParams, AbortController, AbortSignal, Event, CustomEvent, TextEncoder, TextDecoder,
    URL: class extends URL { static createObjectURL() { return `blob:fixture-${++serial}`; } static revokeObjectURL() {} },
    Option: function (textContent, value) { return Object.assign(element('option'), { textContent, value }); },
    Image: function () { return Object.assign(element('img'), { naturalWidth: 800, naturalHeight: 1200, complete: true }); },
    setTimeout(fn, delay) { const id = ++serial; timers.set(id, { fn, delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
    async fetch(url) {
      fetches.push(String(url));
      assert.equal(new URL(url).hostname, 'translate.googleapis.com');
      return { ok: true, json: async () => [[['Hello']]] };
    },
    require(name) {
      if (name === '@wllama/wllama') return { Wllama: class {} };
      if (name === 'onnxruntime-web') return {};
      throw new Error(`Unexpected module: ${name}`);
    },
    console,
  };
  context.window = context;
  get('chapter-reader').hidden = true;
  get('raw-translation-provider').value = 'local';
  get('raw-local-model').value = 'index-translate-9b';
  get('raw-target').value = 'vi';
  runInNewContext(code, context);
  context.frontend.setEditorCore(new WebAssembly.Instance(pageModule, { canvas: { measure: () => 0 } }).exports);
  context.frontend.setReaderCore(new WebAssembly.Instance(readerModule, {}).exports);
  return { app: context.frontend, context, doc, get, stores, fetches, storage,
    resetTimers(delay) { for (const [id, timer] of timers) if (timer.delay === delay) { timers.delete(id); timer.fn(); } },
    indices: () => context.processed.map(job => job.index),
    change(id, value) { get(id).value = String(value); return get(id).change(); },
    figures: () => get('chapter-reader-pages').children,
  };
}

test('legacy discovery and series bookmarks select personal tabs without remote lookups', async () => {
  const { app, context, storage, get, fetches } = harness();
  storage.set('lilyzono.home.tab', 'official');
  context.location.hash = '#series/118586';
  app.setupLocalReader();
  const check = tab => {
    for (const name of ['library', 'local']) {
      assert.equal(get(`home-panel-${name}`).hidden, name !== tab);
      assert.equal(get(`home-tab-${name}`).getAttribute('aria-selected'), String(name === tab));
    }
    assert.equal(storage.get('lilyzono.home.tab'), tab);
    assert.deepEqual(fetches, []);
  };
  check('library');
  for (const [hash, tab] of [['#discover', 'local'], ['#library', 'library'], ['#local', 'local'], ['#series/invalid', 'library']]) {
    context.location.hash = hash;
    await context.dispatchEvent({ type: 'hashchange' });
    check(tab);
  }
  await get('home-tab-library').dispatchEvent({ type: 'keydown', key: 'ArrowRight', preventDefault() {} });
  check('local');
});

const files = (count, replacement = -1) => Array.from({ length: count }, (_, index) =>
  new File([index === replacement ? 'xyz' : `p${String(index).padStart(2, '0')}`], `p${index}.png`, { type: 'image/png' }));
const readFiles = async (env, input = files(8)) => {
  const catalog = env.app.setupLocalReader();
  await catalog.openLocalFiles(input);
  await env.get('raw-read').click();
};
const flush = () => new Promise(resolve => setImmediate(resolve));

test('a local chapter is passive until asked; instant Google translates only the current page', async () => {
  const env = harness();
  env.get('raw-translation-provider').value = 'free';
  await readFiles(env);
  assert.deepEqual(env.indices(), []);
  assert.deepEqual(env.fetches, []);
  assert.equal(env.get('chapter-reader-lookahead').value, '0');
  await env.change('chapter-reader-jump', 3);
  await env.get('chapter-reader-translate-page').click();
  assert.deepEqual(env.indices(), [3]);
  assert.deepEqual(env.context.recognized, ['p3.png']);
  assert.equal(env.fetches.length, 1);
  assert.equal(env.get('chapter-reader-jump').value, '3');
  assert.equal(env.get('chapter-reader').getAttribute('data-translation-state'), 'partial');
  assert.equal(env.figures()[3].children[0].children[0].hidden, true);
  await env.get('chapter-reader-version').click();
  assert.equal(env.figures()[3].children[0].children[0].hidden, false);
  await env.get('chapter-reader-translate-page').click();
  assert.deepEqual(env.indices(), [3]); // already translated
  await env.get('chapter-reader-translate-all').click();
  assert.deepEqual(env.indices(), [3, 0, 1, 2, 4, 5, 6, 7]);
  assert.equal(env.get('chapter-reader').getAttribute('data-translation-state'), 'complete');
});

test('next-page OCR reuses one storage lookup per page and respects skipped cached results', async () => {
  const env = harness();
  env.get('raw-translation-provider').value = 'free';
  const catalog = env.app.setupLocalReader();
  await catalog.openLocalFiles(files(6));
  await env.get('raw-translate').click();
  assert.deepEqual(env.context.cacheReads, [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(env.context.recognized, files(6).map(file => file.name));
  assert.deepEqual(env.indices(), [0, 1, 2, 3, 4, 5]);
  const next = harness(env.stores);
  next.get('raw-translation-provider').value = 'free';
  for (const key of env.stores.pages.keys()) if (JSON.parse(key)[2] !== 1) env.stores.pages.delete(key);
  const reopened = next.app.setupLocalReader();
  await reopened.openLocalFiles(files(6));
  await next.get('raw-translate').click();
  assert.deepEqual(next.context.cacheReads, [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(next.context.restored, [1]);
  assert.deepEqual(next.context.recognized, ['p0.png', 'p2.png', 'p3.png', 'p4.png', 'p5.png']);
  assert.deepEqual(next.indices(), [0, 2, 3, 4, 5]);
});

test('the model picker changes the next job only and preserves the open page and current result', async () => {
  const env = harness();
  await readFiles(env, files(3));
  const model = env.get('chapter-reader-provider');
  const api = env.get('chapter-reader-api-model');
  assert.equal(model.value, 'index-translate-9b');
  await env.change('chapter-reader-jump', 1);
  await env.change('chapter-reader-provider', 'api');
  assert.equal(env.get('raw-translation-provider').value, 'api');
  assert.equal(api.hidden, false);
  await env.change('chapter-reader-api-model', 'gemini-2.5-flash');
  assert.equal(env.get('api-model').value, 'gemini-2.5-flash');
  await env.change('chapter-reader-provider', 'free');
  assert.equal(api.hidden, true);
  assert.equal(env.get('raw-translation-provider').value, 'free');
  await env.change('chapter-reader-provider', 'hy-mt3-vi');
  assert.equal(env.get('raw-translation-provider').value, 'local');
  assert.equal(env.get('raw-local-model').value, 'hy-mt3-vi');
  assert.deepEqual(env.indices(), []);
  assert.deepEqual(env.fetches, []);
  assert.deepEqual(env.context.recognized, []);
  env.context.gatePage = () => {
    assert.equal(model.disabled, true);
    assert.equal(api.disabled, true);
  };
  await env.get('chapter-reader-translate-page').click();
  assert.equal(model.disabled, false);
  assert.deepEqual(env.indices(), [1]);
  assert.equal(env.context.processed[0].model, 'hy-mt3-vi');
  assert.equal(env.context.processed[0].target, 'vi');
  await env.change('chapter-reader-provider', 'jvr');
  assert.equal(env.get('raw-translation-provider').value, 'jvr');
  assert.equal(env.get('chapter-reader').getAttribute('data-translation-state'), 'partial');
  assert.equal(env.get('chapter-reader-jump').value, '1');
  assert.deepEqual(env.indices(), [1]);
  await env.get('chapter-reader-translate-page').click();
  assert.deepEqual(env.indices(), [1, 1]);
  assert.equal(env.context.processed[1].model, 'jvr');
  assert.deepEqual(env.fetches, []);
});

test('scan review and reader share cleanup choices without starting work or mixing cached results', async () => {
  const env = harness();
  const catalog = env.app.setupLocalReader();
  const ids = ['raw-cleanup-strategy', 'scan-cleanup-strategy', 'chapter-reader-cleanup-strategy'];
  const verify = value => ids.forEach(id => assert.equal(env.get(id).value, value));
  verify('medium'); // no NVIDIA GPU in this harness
  await env.change('scan-cleanup-strategy', 'koharu');
  verify('koharu');
  await catalog.openLocalFiles(files(3), 'original', undefined, false, '');
  assert.deepEqual(env.indices(), []);
  assert.deepEqual(env.fetches, []);
  assert.equal(env.get('chapter-reader-provider').value, 'index-translate-9b');
  env.context.gatePage = () => ids.forEach(id => assert.equal(env.get(id).disabled, true));
  await env.get('chapter-reader-translate-page').click();
  assert.equal(env.context.processed[0].cleanup, 'koharu');
  assert.equal(env.get('chapter-reader-cleanup-strategy').disabled, false);
  await env.change('chapter-reader-cleanup-strategy', 'medium');
  verify('medium');
  assert.deepEqual(env.indices(), [0]);
  assert.equal(env.get('chapter-reader').getAttribute('data-translation-state'), 'partial');
  await env.get('chapter-reader-translate-page').click();
  assert.deepEqual(env.context.processed.map(job => job.cleanup), ['koharu', 'medium']);
  await env.change('raw-cleanup-strategy', 'koharu');
  verify('koharu');
  await env.get('chapter-reader-translate-all').click();
  assert.deepEqual(env.context.restored, [0]); // only the Extra High result is reusable
  assert.deepEqual(env.indices(), [0, 0, 1, 2]);
  assert.deepEqual(env.context.processed.slice(2).map(job => job.cleanup), ['koharu', 'koharu']);
  const fresh = harness();
  for (const [key, value] of env.storage) fresh.storage.set(key, value);
  fresh.app.setupLocalReader();
  assert.equal(fresh.get('chapter-reader-cleanup-strategy').value, 'koharu');
  assert.deepEqual(fresh.indices(), []);
});

test('renaming scans in the reader and history preserves progress and separate same-name sources', async () => {
  const env = harness();
  const catalog = env.app.setupLocalReader();
  const dialog = env.get('scan-rename-dialog');
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  const name = env.get('scan-rename-name');
  name.select = () => {};
  const submit = () => env.get('scan-rename-form').dispatchEvent({ type: 'submit', preventDefault() {} });
  const title = 'Mùa hạ / 1';
  const open = async n => {
    const input = files(n);
    const paths = new WeakMap(input.map(file => [file, `Scan 2026-12-12 08-11-12.00${n}/${file.name}`]));
    await catalog.openLocalFiles(input, 'original', paths, false, title);
    assert.equal(env.get('chapter-reader-heading').textContent, title);
    assert.equal(env.get('chapter-reader-rename').hidden, false);
  };
  await open(2);
  await env.get('chapter-reader-back').click();
  await open(3);
  await env.change('chapter-reader-jump', 1);
  await env.get('chapter-reader-rename').click();
  assert.equal(name.value, title);
  name.value = '  ';
  await submit();
  assert.equal(dialog.open, true);
  name.value = '  Chương 3  ';
  await submit();
  assert.equal(dialog.open, false);
  assert.equal(env.get('chapter-reader-heading').textContent, 'Chương 3');
  await env.get('chapter-reader-back').click();
  await flush();
  assert.equal(env.stores.sources.size, 2);
  const [first, second] = env.stores.history.values();
  assert.equal(first.title, title);
  assert.equal(second.title, 'Chương 3');
  assert.equal(second.position, 1);
  const row = env.get('raw-history-list').children.find(row => row.children[0].title.startsWith('Chương 3'));
  await row.children[1].click();
  name.value = 'Chương 3 (mới)';
  await submit();
  await env.doc.dispatchEvent({ type: 'lilyzono:resume-local', detail: { id: second.id } });
  assert.equal(env.get('chapter-reader-heading').textContent, name.value);
  assert.equal(env.get('chapter-reader-jump').value, '1');
  assert.equal(env.figures().length, 3);
  assert.deepEqual(env.indices(), []);
  assert.deepEqual(env.fetches, []);
});

test('scanned chapters hide desktop controls until hovered and preserve scan mode in history', async () => {
  const env = harness();
  const catalog = env.app.setupLocalReader();
  const input = files(3);
  const paths = new WeakMap(input.map(file => [file, `Scan test/${file.name}`]));
  await catalog.openLocalFiles(input, 'original', paths, false, '');
  const section = env.get('chapter-reader');
  const bar = env.get('chapter-reader-bar');
  const hidden = () => section.classList.contains('is-chrome-hidden');
  assert.equal(section.hidden, false);
  assert.equal(section.getAttribute('data-scan-reader'), 'true');
  assert.equal(hidden(), true);
  await env.get('chapter-reader-edge').dispatchEvent({ type: 'pointerenter', pointerType: 'mouse' });
  assert.equal(hidden(), false);
  await bar.dispatchEvent({ type: 'pointerleave' });
  await bar.dispatchEvent({ type: 'pointerenter' });
  env.resetTimers(450);
  assert.equal(hidden(), false);
  await bar.dispatchEvent({ type: 'pointerleave' });
  env.resetTimers(450);
  assert.equal(hidden(), true);
  await env.doc.dispatchEvent({ type: 'keydown', key: 'Tab', preventDefault() {} });
  assert.equal(hidden(), false);
  await bar.dispatchEvent({ type: 'focusout' });
  env.resetTimers(450);
  assert.equal(hidden(), true);
  await env.get('chapter-reader-back').click();
  const record = [...env.stores.history.values()][0];
  assert.equal(record.scanned, true);
  assert.equal(section.getAttribute('data-scan-reader'), null);
  await catalog.openLocalFiles(files(2), 'original');
  assert.equal(section.getAttribute('data-scan-reader'), null);
  await bar.dispatchEvent({ type: 'pointerleave' });
  env.resetTimers(450);
  assert.equal(hidden(), false);
  assert.deepEqual(env.indices(), []);
  assert.deepEqual(env.fetches, []);

  const mobile = harness(env.stores, [390, 844]);
  mobile.app.setupLocalReader();
  await flush(); // Let the async history list load before requesting a resume.
  await mobile.doc.dispatchEvent({ type: 'lilyzono:resume-local', detail: { id: record.id } });
  const small = mobile.get('chapter-reader');
  assert.equal(small.getAttribute('data-scan-reader'), 'true');
  assert.equal(small.classList.contains('is-chrome-hidden'), false);
});

test('personal collections preserve each scan identity while navigating and sharing character memory', async () => {
  const env = harness();
  const ids = [];
  const catalog = env.app.setupLocalReader({
    newScan: id => ids.push(id), series: id => ids.includes(id) ? 'Bộ truyện A' : undefined,
    neighbor: (id, step) => ids[ids.indexOf(id) + step],
  });
  for (const n of [2, 3]) {
    const input = files(n);
    const paths = new WeakMap(input.map(file => [file, `Scan 2026-12-12 08-11-12.00${n}/${file.name}`]));
    await catalog.openLocalFiles(input, 'original', paths, false, `Tập ${n}`);
    await flush();
  }
  assert.equal(env.get('chapter-reader-prev-chap').disabled, false);
  await env.get('chapter-reader-prev-chap').click();
  await flush();
  assert.equal(catalog.currentId(), ids[0]);
  assert.equal(env.figures().length, 2);
  assert.equal(env.app.getActiveSeries(), 'Bộ truyện A');
  assert.equal(catalog.current().series, 'Bộ truyện A');
  const memory = env.app.emptySeriesMemory();
  memory.characters = [{ name: 'An', traits: 'đàn chị' }];
  env.app.saveSeriesMemory('Bộ truyện A', 'vi', memory, false);
  await env.get('chapter-reader-next-chap').click();
  await flush();
  assert.equal(catalog.currentId(), ids[1]);
  assert.equal(env.figures().length, 3);
  assert.deepEqual(env.indices(), []);
  await env.get('chapter-reader-translate-page').click();
  assert.match(env.context.processed[0].guide, /đàn chị/);
  const copy = new File(['restored'], 'restored.png', { type: 'image/png' });
  await catalog.openCopy(copy);
  assert.equal(ids.length, 2, 'enhancement does not consume scan review fields');
  assert.notEqual(catalog.currentId(), ids[1]);
  assert.equal(await catalog.current().image.text(), 'restored');
  assert.equal(catalog.label(catalog.currentId()), 'Tập 3 · 1 · HD');
  assert.equal(catalog.label(ids[1]), 'Tập 3', 'restoring a page must not rename its source');
  assert.equal((await catalog.original(ids[1])).entries.length, 3);
  assert.deepEqual(env.indices(), [0]);
});

test('queue runs only on request, stops on pause and resumes the saved variant instead of repeating pages', async () => {
  const env = harness();
  const catalog = env.app.setupLocalReader();
  await catalog.openLocalFiles(files(3), 'original');
  const id = catalog.currentId();
  env.context.gatePage = () => catalog.pause();
  await assert.rejects(catalog.run(id));
  assert.deepEqual(env.indices(), [0]);
  env.context.gatePage = undefined;
  assert.equal(catalog.busy(), false);
  await catalog.run(id);
  assert.deepEqual(env.indices(), [0, 1, 2]);
  assert.deepEqual(env.context.restored, [0]);
  await assert.rejects(catalog.run('missing'));
  assert.deepEqual(env.fetches, []);
});

test('missing API settings after scanning preserve the original chapter and do not start a job', async () => {
  const env = harness();
  env.get('raw-translation-provider').value = 'api';
  env.get('api-key').value = '';
  const catalog = env.app.setupLocalReader();
  const input = files(3);
  const paths = new WeakMap(input.map(file => [file, `Scan 2026-12-12 08-11-12.101/${file.name}`]));
  await catalog.openLocalFiles(input, true, paths, false, 'Tập 1');
  await flush();
  assert.equal(env.figures().length, 3);
  assert.equal(catalog.label(catalog.currentId()), 'Tập 1');
  assert.equal((await catalog.original(catalog.currentId())).entries.length, 3);
  assert.equal(catalog.busy(), false);
  assert.deepEqual(env.indices(), []);
  assert.deepEqual(env.fetches, []);
});

test('Translate with API Key and read starts the chapter on one click without a prompt', async () => {
  const env = harness();
  env.get('raw-translation-provider').value = 'api';
  env.get('api-provider').value = 'gemini';
  env.get('api-model').value = 'gemini-2.5-flash';
  env.get('api-key').value = 'secret-test-only';
  let prompts = 0;
  env.context.confirm = () => { prompts++; return false; };
  const catalog = env.app.setupLocalReader();
  await catalog.openLocalFiles(files(4));
  assert.deepEqual(env.indices(), []);
  await env.get('raw-translate').click();
  assert.equal(prompts, 0);
  assert.equal(env.get('chapter-reader').hidden, false);
  assert.deepEqual(env.indices(), [0, 1, 2, 3]);
  assert.ok(env.context.processed.every(page => page.api === 'gemini'));
  assert.equal(catalog.busy(), false);
  assert.deepEqual(env.fetches, []);
});

test('explicit scan translation processes one chapter without an API cost dialog', async () => {
  const env = harness();
  const asked = [];
  env.get('raw-translation-provider').value = 'api';
  env.get('api-provider').value = 'gemini';
  env.get('api-model').value = 'gemini-2.5-flash';
  env.get('api-key').value = 'secret-test-only';
  env.context.confirm = message => { asked.push(message); return false; };
  const catalog = env.app.setupLocalReader();
  await catalog.openLocalFiles(files(4), true);
  assert.deepEqual(asked, []);
  assert.doesNotMatch(JSON.stringify(catalog.settings()), /secret-test-only/);
  assert.equal(env.figures().length, 4);
  assert.equal(catalog.busy(), false);
  assert.deepEqual(env.indices(), [0, 1, 2, 3]);
  assert.ok(env.context.processed.every(page => page.api === 'gemini'));
  assert.deepEqual(env.fetches, []);
});

test('original CBZ uses safe ordered names, retains bytes, and never downloads after a cancelled save', async () => {
  const { app } = harness();
  const source = [{ filename: '../../weird.png', image: files(1)[0] },
    { filename: 'foo.jpg', image: new Blob(['x'], { type: 'image/webp' }) }];
  const entries = app.originalFiles(source);
  assert.deepEqual(Array.from(entries, item => item.filename), ['001.png', '002.webp']);
  assert.equal(entries[0].image, source[0].image);
  assert.doesNotMatch(app.cbzName('C:/folder/../a.zip', 'Original'), /[:/]/);
  let reads = 0;
  await assert.rejects(app.saveOriginalCbz(async () => { reads++; }, 'title', async () => { throw new Error('cancel'); }), /cancel/);
  assert.equal(reads, 0);
});

test('lookahead follows the viewport with a bounded queue and retains the original toggle', async () => {
  const env = harness();
  const runs = [];
  const input = files(11).map(image => ({ image, filename: image.name }));
  const reader = env.app.createChapterReader(scope => {
    const run = reader.translate({ scope, variant: 'local-v1', guide: '', target: 'en', local: true,
      keepScreentone: true, readingOrder: 'rtl', loadPage: async index => input[index] });
    runs.push(run);
    return run;
  });
  reader.open(input.length, { id: 'one', title: 'Series', manga: 'series', chapter: '1' });
  reader.setOriginals(input);
  reader.show(false);
  await env.change('chapter-reader-jump', 1);
  env.resetTimers(180);
  assert.equal(runs.length, 0);
  await env.change('chapter-reader-lookahead', 2);
  assert.deepEqual(env.indices(), [1, 2, 3]);
  await env.get('chapter-reader-version').click();
  await env.change('chapter-reader-jump', 5);
  env.resetTimers(180);
  await runs.at(-1);
  assert.deepEqual(env.indices(), [1, 2, 3, 5, 6, 7]);
  assert.equal(env.figures()[5].children[0].children[0].hidden, false);
  await env.change('chapter-reader-lookahead', 3);
  assert.deepEqual(env.indices(), [1, 2, 3, 5, 6, 7, 8]);
  let release;
  let started;
  const gate = new Promise(done => { release = done; });
  const startedGate = new Promise(done => { started = done; });
  env.context.gatePage = () => { started(); return gate; };
  await env.change('chapter-reader-jump', 9);
  env.resetTimers(180);
  await startedGate;
  await env.change('chapter-reader-lookahead', 0);
  release();
  await runs.at(-1);
  assert.deepEqual(env.indices(), [1, 2, 3, 5, 6, 7, 8, 9]);
});

test('history resumes sparse, fingerprint-checked pages offline without publishing guide signatures', async () => {
  const original = harness();
  await readFiles(original);
  const name = original.app.getActiveSeries();
  const memory = original.app.emptySeriesMemory();
  memory.terms = [{ source: '手紙', target: 'private series hint' }];
  original.app.saveSeriesMemory(name, 'vi', memory, false);
  await original.change('chapter-reader-jump', 4);
  await original.get('chapter-reader-translate-page').click();
  const record = [...original.stores.history.values()][0];
  assert.equal(record.position, 4);
  assert.match(original.context.processed[0].guide, /private series hint/);
  assert.doesNotMatch(record.variant, /private series hint/);
  assert.match(record.variant, /^reader-sparse-v1:/);
  assert.equal(original.stores.pages.size, 1);

  const env = harness(original.stores);
  env.stores.history.set('older', { id: 'older', manga: 'unused', chapter: '2', title: 'Older', position: 0, time: 1 });
  const updates = [];
  env.doc.addEventListener('lilyzono:history-updated', event => updates.push(event.detail));
  env.app.setupLocalReader();
  await flush();
  assert.deepEqual(Array.from(updates[0], item => item.id), [record.id, 'older']);
  assert.equal(updates[0][0].variant, undefined);
  await env.doc.dispatchEvent({ type: 'lilyzono:resume-local', detail: { id: 'missing' } });
  assert.equal(env.get('chapter-reader').hidden, true);
  await env.doc.dispatchEvent({ type: 'lilyzono:resume-local', detail: { id: record.id } });
  assert.equal(env.get('chapter-reader').getAttribute('data-partial-restore'), 'true');
  assert.deepEqual(env.context.restored, [4]);
  assert.deepEqual(env.indices(), []);
  assert.deepEqual(env.fetches, []);
  assert.equal(env.get('chapter-reader-jump').value, '4');

  const different = harness(original.stores);
  await readFiles(different, files(8, 4));
  assert.deepEqual(different.context.restored, []);
  assert.equal(different.get('chapter-reader').getAttribute('data-translation-state'), 'none');
});

test('resuming 120 pages reads only saved results, prioritizes the current page and preserves export order', async () => {
  const env = harness();
  const reader = env.app.createChapterReader();
  const entries = files(120).map(image => ({ image, filename: image.name }));
  const record = { id: 'sparse', title: 'test', manga: 'test', chapter: '1' };
  const saved = { ...record, time: 1, position: 95, variant: env.app.verifiedReaderVariant('v') };
  for (const i of [1, 94, 95, 96, 119]) {
    const readerSource = await env.app.sourceFingerprint(entries[i].image);
    env.stores.pages.set(JSON.stringify(['sparse', 'v', i]), { entries: [], font: 'Arial', readerSource });
  }
  reader.open(entries.length, record, saved);
  reader.setOriginals(entries);
  reader.show(true);
  await reader.restore(async i => entries[i]);
  assert.deepEqual(env.context.cacheReads, ['index', 95, 96, 94, 119, 1]);
  assert.deepEqual(env.context.restored, [95, 96, 94, 119, 1]);
  assert.deepEqual(Array.from(await reader.exportTranslatedPages(), page => page.index), [1, 94, 95, 96, 119]);
  assert.deepEqual(env.fetches, []);
  assert.deepEqual(env.context.recognized, []);
  assert.deepEqual(env.indices(), []);
});

test('restore falls back to individual lookups when key enumeration is unavailable', async () => {
  const env = harness();
  env.context.noKeyRange = true;
  const reader = env.app.createChapterReader();
  const entries = files(3).map(image => ({ image, filename: image.name }));
  const record = { id: 'fallback', title: 'test', manga: 'test', chapter: '1' };
  reader.open(3, record, { ...record, time: 1, position: 0, variant: 'v' }, true);
  reader.setOriginals(entries);
  env.stores.pages.set(JSON.stringify(['fallback', 'v', 2]), { entries: [], font: 'Arial' });
  await reader.restore(async i => entries[i]);
  assert.deepEqual(env.context.cacheReads, ['index', 0, 1, 2]);
  assert.deepEqual(env.context.restored, [2]);
});

test('Auto Layout can be overridden and auto crop toggles independently of fullscreen', async () => {
  const env = harness();
  await readFiles(env, files(3));
  for (const [i, figure] of env.figures().entries()) {
    const img = figure.children[0].children[0];
    if (!i) img.naturalHeight = 500; // landscape cover is not the dominant format
    await img.dispatchEvent({ type: 'load' });
  }
  const list = env.get('chapter-reader-pages');
  assert.equal(list.getAttribute('data-layout-choice'), 'auto');
  assert.equal(list.getAttribute('data-layout'), 'spread-rtl');
  assert.equal(env.app.inferReaderLayout([2.61, 2.37, 1.3], 1600, 950, false), 'vertical');
  assert.equal(env.app.inferReaderLayout([1.4, 1.5, 1.2], 390, 844, true), 'horizontal-ltr');
  await env.change('chapter-reader-layout', 'vertical');
  assert.equal(list.getAttribute('data-layout'), 'vertical');
  assert.equal(env.storage.get('lilyzono.reader.layout'), 'vertical');
  const crop = env.get('chapter-reader-crop');
  await crop.click();
  assert.equal(crop.getAttribute('aria-pressed'), 'false');
  assert.equal(env.doc.fullscreenElement, undefined);
  await crop.click();
  assert.equal(crop.getAttribute('aria-pressed'), 'true');
  assert.equal(env.get('chapter-reader').hidden, false);
  env.app.setUiLanguage('en');
  assert.equal(crop.textContent, 'Auto crop');
  assert.equal(env.get('chapter-reader-ahead-three').textContent, 'Next 3 pages');
});

test('early dimensions before decoding cannot cache a failed automatic crop', async () => {
  const env = harness();
  const Image = env.context.Image, make = env.doc.createElement;
  env.context.Image = function () {
    return Object.assign(new Image(), { naturalWidth: 240, naturalHeight: 120, complete: false });
  };
  let samples = 0;
  env.doc.createElement = tag => tag !== 'canvas' ? make(tag) : { getContext: () => ({
    drawImage(img) { samples++; if (!img.complete) throw Error('not decoded'); },
    getImageData(x, y, width, height) {
      const data = new Uint8ClampedArray(width * height * 4).fill(255);
      for (let i = 0; i < width * height; i++) {
        if (i % width < 78 || i % width >= width - 78) data.fill(24, i * 4, i * 4 + 3);
      }
      return { data };
    },
  }) };
  await readFiles(env, files(1));
  const view = env.figures()[0].children[0], img = view.children[0];
  assert.equal(samples, 0);
  img.complete = true;
  await img.dispatchEvent({ type: 'load' });
  assert.equal(samples, 1);
  assert.equal(view.getAttribute('data-cropped'), 'true');
});

test('desktop tab keeps the same crop for light and black-edged panels above a scrollbar', () => {
  const { app, doc } = harness();
  const width = 786, height = 352;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  function fill(x, y, w, h, shade) {
    for (let row = y; row < y + h; row++) {
      for (let i = row * width + x; i < row * width + x + w; i++) data.fill(shade, i * 4, i * 4 + 3);
    }
  }
  doc.createElement = () => ({ getContext: () => ({ drawImage() {}, getImageData: () => ({ data }) }) });
  const expected = { x: 278, y: 0, width: 242, height: 336 };
  fill(0, 0, width, height, 13);
  fill(278, 0, 242, 336, 245);
  fill(526, 80, 12, 14, 210); // cursor in the right gutter
  fill(0, 336, width, 16, 44);
  fill(18, 340, 730, 9, 160);
  const crop = () => app.pageCrop({ width, height });
  assert.deepEqual({ ...crop() }, expected);
  fill(278, 0, 42, 235, 0); // black panel touches most of the left edge
  assert.deepEqual({ ...crop() }, expected);
  fill(278, 0, 242, 336, 0);
  assert.equal(crop(), null, 'an empty dark rectangle is not evidence of a page');
  fill(320, 0, 160, 336, 240);
  assert.deepEqual({ ...crop() }, expected, 'keep black borders on both sides');
});

test('zoom ignores only wide, symmetric, solid tab gutters and keeps ambiguous images intact', () => {
  const { app, doc } = harness();
  const image = { naturalWidth: 1440, naturalHeight: 600 };
  let left = 0.35, right = 0.35;
  doc.createElement = () => ({ getContext: () => ({
    drawImage() {},
    getImageData(x, y, w, h) {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        const gutter = i % w < w * left || i % w >= w * (1 - right);
        data.fill(gutter ? 24 : 250, i * 4, i * 4 + 3);
        data[i * 4 + 3] = 255;
      }
      return { data };
    },
  }) });
  const fraction = app.pageCrop(image).width / image.naturalWidth;
  assert.ok(fraction >= .3 && fraction < .34, `Leave a small safe margin around the full page: ${fraction}`);
  right = 0.16;
  assert.equal(app.pageCrop(image), null);
  left = right = 0.02;
  assert.equal(app.pageCrop(image), null);
  left = right = 0.5;
  assert.equal(app.pageCrop(image), null);
  doc.createElement = () => ({ getContext: () => null });
  assert.equal(app.pageCrop(image), null);
});

test('vertical reading announces only the bottom of the last page and does not repeat while there', async () => {
  const env = harness();
  await readFiles(env, files(3));
  await env.change('chapter-reader-layout', 'vertical');
  const notice = env.get('chapter-reader-end');
  let bottom = env.context.innerHeight + 50;
  env.figures()[2].getBoundingClientRect = () => ({ top: bottom - 1000, bottom });
  const scroll = () => env.context.dispatchEvent({ type: 'scroll' });
  await scroll();
  assert.equal(notice.hidden, true);
  bottom = env.context.innerHeight;
  await scroll();
  assert.equal(notice.hidden, false);
  env.resetTimers(2200);
  await scroll();
  assert.equal(notice.hidden, true);
});

test('end notice only on the final page or pair, repeats on next and clears on back', async () => {
  const env = harness();
  await readFiles(env, files(4));
  const end = env.get('chapter-reader-end');
  await env.change('chapter-reader-layout', 'horizontal-rtl');
  await env.change('chapter-reader-jump', 2);
  assert.equal(end.hidden, true);
  await env.get('chapter-reader-next').click();
  assert.equal(end.hidden, false);
  assert.equal(end.textContent, 'Đã hết chương');
  env.resetTimers(2200);
  assert.equal(end.hidden, true);
  await env.doc.dispatchEvent({ type: 'keydown', key: 'ArrowRight', preventDefault() {} });
  assert.equal(end.hidden, false);
  assert.equal(env.get('chapter-reader-jump').value, '3');
  await env.get('chapter-reader-prev').click();
  assert.equal(end.hidden, true);
  await env.change('chapter-reader-jump', 0);
  await env.change('chapter-reader-layout', 'spread-rtl');
  await env.get('chapter-reader-next').click();
  assert.equal(end.hidden, false);
  await env.get('chapter-reader-back').click();
  assert.equal(end.hidden, true);
});

test('next page defaults to right, can be reversed and persists independently of the reading layout', async () => {
  const key = (env, key) => env.doc.dispatchEvent({ type: 'keydown', key, preventDefault() {} });
  const env = harness();
  await readFiles(env, files(5));
  await env.change('chapter-reader-layout', 'horizontal-rtl');
  const jump = env.get('chapter-reader-jump');
  assert.equal(env.get('reader-next-right').getAttribute('aria-pressed'), 'true');
  await key(env, 'ArrowRight');
  assert.equal(jump.value, '1');
  await key(env, 'd');
  assert.equal(jump.value, '2');
  await key(env, 'ArrowLeft');
  assert.equal(jump.value, '1');
  await env.get('reader-next-left').click();
  assert.equal(env.get('reader-next-right').getAttribute('aria-pressed'), 'false');
  await key(env, 'ArrowLeft');
  assert.equal(jump.value, '2');
  await key(env, 'D');
  assert.equal(jump.value, '1');
  const fresh = harness();
  fresh.storage.set('lilyzono.reader.nextKey', env.storage.get('lilyzono.reader.nextKey'));
  await readFiles(fresh, files(5));
  assert.equal(fresh.get('reader-next-left').getAttribute('aria-pressed'), 'true');
  await fresh.change('chapter-reader-layout', 'horizontal-ltr');
  await key(fresh, 'a');
  assert.equal(fresh.get('chapter-reader-jump').value, '1');
  await fresh.get('reader-next-right').click();
  await fresh.change('chapter-reader-layout', 'spread-rtl');
  await key(fresh, 'ArrowRight');
  assert.equal(fresh.get('chapter-reader-jump').value, '2');
  assert.equal(fresh.storage.get('lilyzono.reader.nextKey'), 'right');
});

test('reader edges follow the saved key side, not manga order, and leave the center and tools alone', async () => {
  const env = harness(undefined, [390, 844]);
  await readFiles(env, files(5));
  const list = env.get('chapter-reader-pages'), jump = env.get('chapter-reader-jump');
  const tap = (clientX, extra) => list.dispatchEvent({ type: 'click', clientX, ...extra });
  await env.change('chapter-reader-layout', 'horizontal-rtl');
  await tap(24); assert.equal(jump.value, '0');
  await tap(368); await tap(368); assert.equal(jump.value, '2');
  await tap(195); assert.equal(jump.value, '2');
  await tap(368, { defaultPrevented: true });
  await tap(368, { target: { closest: q => q.includes('button') } });
  assert.equal(jump.value, '2');
  await tap(24); assert.equal(jump.value, '1');
  await env.get('reader-next-left').click();
  await env.change('chapter-reader-layout', 'horizontal-ltr');
  await tap(24); assert.equal(jump.value, '2');
  await tap(368); assert.equal(jump.value, '1');
  await env.change('chapter-reader-layout', 'vertical');
  for (const figure of env.figures()) {
    const rect = figure.getBoundingClientRect;
    figure.getBoundingClientRect = () => ({ ...rect(), height: 800, bottom: rect().top + 800 });
  }
  await tap(24); assert.equal(jump.value, '2');
  await tap(368); assert.equal(jump.value, '1');
  await tap(0, { detail: 0, clientY: 0 }); assert.equal(jump.value, '1');
  const moves = [];
  env.context.scrollBy = (_, dy) => moves.push(dy);
  env.figures()[1].getBoundingClientRect = () => ({ top: -100, bottom: 2300, height: 2400 });
  await tap(24); await tap(368);
  assert.deepEqual(moves, [717, -100]);
  assert.equal(jump.value, '1');
});

test('fullscreen fits the selected page without changing preferences and restores layout on native exit', async () => {
  const env = harness();
  await readFiles(env, files(4));
  const list = env.get('chapter-reader-pages');
  const sec = env.get('chapter-reader');
  const button = env.get('chapter-reader-fullscreen');
  for (const figure of env.figures()) await figure.children[0].children[0].dispatchEvent({ type: 'load' });
  await env.change('chapter-reader-jump', 1);
  assert.equal(list.getAttribute('data-layout'), 'spread-rtl');
  await button.click();
  assert.equal(sec.classList.contains('is-chrome-hidden'), true);
  assert.equal(list.getAttribute('data-layout'), 'horizontal-rtl');
  assert.equal(list.getAttribute('data-layout-choice'), 'auto');
  assert.deepEqual(env.figures().filter(f => !f.hidden).map(f => f.getAttribute('data-page-index')), ['1']);
  await env.doc.dispatchEvent({ type: 'keydown', key: 'ArrowRight', preventDefault() {} });
  assert.equal(env.get('chapter-reader-jump').value, '2');
  env.doc.fullscreenElement = env.doc.documentElement;
  await env.doc.dispatchEvent({ type: 'fullscreenchange' });
  env.doc.fullscreenElement = null;
  await env.doc.dispatchEvent({ type: 'fullscreenchange' });
  assert.equal(button.getAttribute('aria-pressed'), 'false');
  assert.equal(sec.classList.contains('is-chrome-hidden'), false);
  assert.equal(list.getAttribute('data-layout'), 'spread-rtl');
  assert.equal(env.get('chapter-reader-jump').value, '2');
  assert.equal(env.storage.has('lilyzono.reader.layout'), false);
  assert.equal(env.indices().length, 0);
});

test('fullscreen keeps long strips scrollable and respects an explicit page direction', async () => {
  const env = harness();
  await readFiles(env, files(3));
  for (const figure of env.figures()) {
    const img = figure.children[0].children[0];
    img.naturalHeight = 2800;
    await img.dispatchEvent({ type: 'load' });
  }
  await env.get('chapter-reader-fullscreen').click();
  const list = env.get('chapter-reader-pages');
  assert.equal(list.getAttribute('data-layout'), 'vertical');
  await env.change('chapter-reader-layout', 'horizontal-ltr');
  await env.doc.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
  assert.equal(list.getAttribute('data-layout'), 'horizontal-ltr');
  assert.equal(env.get('chapter-reader').hidden, false);
});

test('whole chapter can pause, retry, and skip without translating the failed page twice', async () => {
  const env = harness();
  await readFiles(env, files(3));
  let release;
  let started;
  const outstanding = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { started = resolve; });
  env.context.gatePage = index => {
    if (index === 0) { started(); return outstanding; }
    if (index === 1) throw new Error('Cannot read this image');
  };
  const firstRun = env.get('chapter-reader-translate-all').click();
  await entered;
  await env.get('chapter-reader-pause').click();
  release();
  await firstRun;
  assert.deepEqual(env.indices(), [0]);
  assert.equal(env.get('chapter-reader-retry').hidden, false);
  await env.get('chapter-reader-retry').click();
  assert.deepEqual(env.indices(), [0, 1]);
  assert.equal(env.get('chapter-reader-skip').hidden, false);
  await env.get('chapter-reader-skip').click();
  assert.deepEqual(env.indices(), [0, 1, 2]);
  assert.equal(env.get('chapter-reader').getAttribute('data-translated-count'), '2');
});

test('image uploads stay off on an explicitly text-only vision API configuration', async () => {
  const env = harness();
  env.get('raw-translation-provider').value = 'api';
  env.get('api-provider').value = 'gemini';
  env.get('api-model').value = 'gemini-2.5-flash';
  env.get('api-key').value = 'private-fixture-key';
  env.get('api-send-image').checked = false;
  env.get('source-lang').value = 'ko';
  env.get('raw-target').value = 'en';
  const requests = [];
  env.context.fetch = async (url, options) => {
    assert.equal(new URL(url).hostname, 'generativelanguage.googleapis.com');
    requests.push(options.body);
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: '{"B001":"Hello there"}' }] } }] }) };
  };
  await readFiles(env, files(3));
  assert.equal(requests.length, 0);
  const title = env.app.getActiveSeries();
  const vi = env.app.emptySeriesMemory();
  vi.terms = [{ source: '손님', target: 'Vietnamese-only note' }];
  env.app.saveSeriesMemory(title, 'vi', vi, false);
  await env.get('chapter-reader-translate-page').click();
  assert.equal(env.context.processed[0].api, 'gemini');
  assert.equal(env.context.processed[0].target, 'en');
  assert.deepEqual(env.context.recognized, ['p0.png']);
  assert.ok(requests.length);
  assert.ok(requests.every(body => !/inlineData|image_url|private-fixture-key|Vietnamese-only note/i.test(body)));
  assert.doesNotMatch([...env.stores.history.values()][0].variant, /private-fixture-key/);
});

test('distant originals can release their image source on mobile and wake on navigation', async () => {
  const env = harness(undefined, [390, 844]);
  await readFiles(env);
  for (const figure of env.figures()) await figure.children[0].children[0].dispatchEvent({ type: 'load' });
  await env.change('chapter-reader-layout', 'horizontal-rtl');
  await env.change('chapter-reader-jump', 6);
  const firstView = env.figures()[0].children[0];
  assert.equal(firstView.getAttribute('data-parked-original'), 'true');
  assert.equal(firstView.children[0].src, '');
  await env.change('chapter-reader-jump', 0);
  assert.equal(firstView.getAttribute('data-parked-original'), null);
  assert.match(firstView.children[0].src, /^blob:/);
});

test('new chapter reader buttons have unique bounded analytics IDs', () => {
  const html = readFileSync(join(__dirname, '../frontend/pages/chapter-reader.html'), 'utf8');
  const ids = [...html.matchAll(/data-ga-button="([^"]+)"/g)].map(([, id]) => id);
  assert.doesNotMatch(html, /chapter-reader-focus|reader_focus|Tập trung/i);
  for (const id of ['reader_translate_page', 'reader_translate_all', 'reader_lookahead', 'reader_layout_auto', 'reader_auto_crop',
    'reader_show_tools', 'reader_model', 'reader_chapter_api_model', 'reader_cleanup_model']) {
    assert.match(id, /^[a-z][a-z0-9_]{0,23}$/);
    assert.equal(ids.filter(value => value === id).length, 1);
  }
});
