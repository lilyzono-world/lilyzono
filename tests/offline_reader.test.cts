const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');
const { pageModule } = require('./helpers/frontend-harness.cts');

const code = bundleFrontend(`
  export { setEditorCore } from './local-typeset/wasm.js';
  export * from './raw/history.js';
  export * from './raw/offline-limits.js';
  export { chapterImageStats } from './raw/images.js';
  export { setupOfflineReader } from './raw/offline.js';
  export { setUiLanguage } from './i18n.js';
  export * from './translation/sfx-detections.js';
`);
const tick = () => new Promise(resolve => setImmediate(resolve));

function load(globals = {}) {
  const sandbox = {
    Blob, DOMException, queueMicrotask, TextEncoder, TextDecoder,
    // The standalone bundle includes i18n's existing analytics dependency.
    window: { [Symbol.for('lilyzono.ga4.context')]: {} },
    IDBKeyRange: { bound: ([id]) => ({ id }) },
    fetch() { assert.fail('offline reader must not fetch'); },
    ...globals,
  };
  runInNewContext(code, sandbox);
  sandbox.frontend.setEditorCore(new WebAssembly.Instance(pageModule, { canvas: { measure: () => 0 } }).exports);
  return sandbox.frontend;
}

// Simulate v2 backing stores, ordered IDB requests, and commit/abort. Each
// write transaction stages changes, so failure after a put really rolls back.
function memoryDb() {
  const stores = new Map(['chapters', 'sources', 'pages'].map(name => [name, new Map()]));
  const jobs = [];
  let version = 2;
  let running = false;
  let failure;
  let blocked = false;
  let opens = 0;
  const asKey = key => JSON.stringify(key);
  const write = (store, key, value) => store.set(asKey(key), { key, value });
  function next() {
    if (running || !jobs.length) return;
    running = true;
    queueMicrotask(() => {
      jobs.shift()();
      running = false;
      next();
    });
  }
  const db = {
    close() {},
    objectStoreNames: { contains: name => stores.has(name) },
    createObjectStore(name) { stores.set(name, new Map()); },
    transaction(scope, mode) {
      const names = typeof scope === 'string' ? [scope] : scope;
      names.forEach(name => assert.ok(stores.has(name), `store not found: ${name}`));
      const requests = [];
      let draft, aborted = false;
      const tx = {
        error: null,
        abort() {
          aborted = true;
          tx.onabort?.();
        },
        objectStore(name) {
          assert.ok(names.includes(name));
          const request = (getResult, change = false) => {
            const req = {};
            requests.push(() => {
              if (failure?.name === name && failure.change === change) {
                const error = failure.error;
                failure = undefined;
                req.error = tx.error = error;
                tx.onerror?.({ target: req });
                tx.abort();
              } else {
                req.result = getResult(draft.get(name));
                req.onsuccess?.();
              }
            });
            return req;
          };
          const rows = (store, range) => [...store.values()].filter(({ key }) => !range || key[0] === range.id);
          return {
            get: key => request(store => store.get(asKey(key))?.value),
            getAll: () => request(store => rows(store).map(row => row.value)),
            getAllKeys: range => request(store => rows(store, range).map(row => row.key)),
            put(value, key = value.id) {
              assert.equal(mode, 'readwrite');
              return request(store => { write(store, key, value); return key; }, true);
            },
            delete(key) {
              assert.equal(mode, 'readwrite');
              return request(store => store.delete(asKey(key)), true);
            },
            clear() {
              assert.equal(mode, 'readwrite');
              return request(store => store.clear(), true);
            },
            openCursor(range) {
              const req = { result: null };
              requests.push(() => {
                const matching = rows(draft.get(name), range);
                let index = 0;
                const emit = () => {
                  const row = matching[index++];
                  req.result = row ? { ...row, continue: () => requests.push(emit) } : null;
                  req.onsuccess?.();
                };
                emit();
              });
              return req;
            },
          };
        },
      };
      jobs.push(() => {
        draft = new Map(Array.from(names, name => [name, new Map(stores.get(name))]));
        while (!aborted && requests.length) requests.shift()();
        if (aborted) return;
        if (mode === 'readwrite') for (const [name, store] of draft) stores.set(name, store);
        tx.oncomplete?.();
      });
      next();
      return tx;
    },
  };
  return {
    indexedDB: {
      open(name, desiredVersion) {
        opens++;
        assert.equal(name, 'lilyzono-reading');
        const req = { result: db };
        queueMicrotask(() => {
          if (blocked) return req.onblocked?.();
          if (desiredVersion > version) {
            req.onupgradeneeded?.();
            version = desiredVersion;
          }
          req.onsuccess?.();
        });
        return req;
      },
    },
    seed(store, key, value) { write(stores.get(store), key, value); },
    get(store, key) { return stores.get(store)?.get(asKey(key))?.value; },
    failNext(name, errName = 'QuotaExceededError', change = true) {
      failure = { name, change, error: new DOMException('Test storage failure', errName) };
    },
    setBlocked(value) { blocked = value; },
    opens: () => opens,
  };
}

const record = (name, total = 2) => ({
  id: JSON.stringify([`local:${name}`, '1']), manga: `local:${name}`, chapter: '1', title: name, total,
});
const localPages = (total = 2) => Array.from({ length: total }, (_, i) => ({
  filename: `${i + 1}.png`, image: new Blob([`${i + 1}`], { type: 'image/png' }),
}));
const samplePage = { entries: [], font: 'Arial', clean: null, cleanupSkipped: [], language: 'vi', keepScreentone: true };

test('reader queries a bounded index of actual chapter pages with a safe fallback on storage failure', async () => {
  const db = memoryDb();
  const bounds = [];
  const app = load({ indexedDB: db.indexedDB, IDBKeyRange: { bound(from, to) {
    bounds.push([[...from], [...to]]);
    return { id: from[0] };
  } } });
  for (const key of [['one', 'v', 1], ['one', 'v', 97], ['one', 'v', -1], ['one', 'v', 120],
    ['one', 'v', 1.5], ['one', 'v', '2'], ['one', 'other', 0], ['two', 'v', 8]]) db.seed('pages', key, samplePage);
  assert.deepEqual([...(await app.savedPageIndices('one', 'v', 120))], [1, 97]);
  assert.deepEqual(bounds, [[['one', 'v', 0], ['one', 'v', 119]]]);
  assert.equal((await app.savedPageIndices('empty', 'v', 120)).size, 0);
  db.failNext('pages', 'UnknownError', false);
  assert.equal(await app.savedPageIndices('one', 'v', 120), undefined);
  assert.equal(await app.readLettering('one', 'v', 97), samplePage);
});

test('supplemental SFX keeps nearby dialogue and protects balloon interiors, even when speech is only in a tile', () => {
  const app = load();
  const speech = [10, 20, 64, 90, .80, 1];
  const paintOverSpeech = [37, 25, 95, 85, .72, 2]; // only ~43% overlap of the smaller box
  const balloon = [120, 100, 230, 215, .80, 0];
  const insideBalloon = [140, 120, 212, 205, .66, 2];
  const outsideBalloon = [225, 114, 259, 175, .64, 2];
  assert.deepEqual(Array.from(app.supplementalEffects([balloon], [[paintOverSpeech, insideBalloon, outsideBalloon], [speech]]), b => Array.from(b)), [outsideBalloon]);
  assert.deepEqual(Array.from(app.uncertainEffects([[paintOverSpeech, speech, insideBalloon, outsideBalloon]], [balloon]), b => Array.from(b)), [outsideBalloon]);
  assert.equal(app.confirmedZoomEffect(paintOverSpeech, [paintOverSpeech, speech]), undefined);
  assert.deepEqual(Array.from(app.confirmedZoomEffect(outsideBalloon, [balloon, outsideBalloon])), [...outsideBalloon.slice(0, 4), .30, 2]);
});

test('supplemental SFX rejects thin noise and lone marginal detections; corroborated real-size effects still work', () => {
  const app = load();
  const rule = [0, 0, 5, 110, .90, 2];
  const speck = [5, 5, 14, 14, .60, 2];
  const reversed = [36, 33, 15, 15, .91, 2];
  const uncertain = [70, 40, 101, 80, .35, 2];
  const agree = [71, 41, 100, 80, .22, 2];
  assert.equal(app.supplementalEffects([], [[rule, speck, reversed, uncertain], [rule, speck, reversed]]).length, 0);
  assert.deepEqual(Array.from(app.supplementalEffects([], [[uncertain], [agree]]), b => Array.from(b)), [uncertain]);
  const weak = [70, 40, 101, 80, .057, 2];
  const weakCrop = [71, 41, 100, 80, .109, 2];
  assert.equal(app.supplementalEffects([weak], [[weakCrop]]).length, 0);
  assert.equal(app.supplementalEffects([weak], [[weakCrop]], true)[0][4], app.CORROBORATED_SMALL_SCORE);
});

test('renaming a legacy scan only updates its title and pin, not the source, progress or translation', async () => {
  const db = memoryDb();
  const app = load({ indexedDB: db.indexedDB });
  await app.readingHistory(); // Upgrade the v2 fixture to include offline pins.
  const title = 'Bản quét 2026-12-12 08-55-10.720';
  const manga = `local:${title}`;
  const id = app.chapterId(manga, title);
  const chapter = { id, manga, chapter: title, title, position: 1, total: 2, time: 100, variant: 'saved' };
  db.seed('chapters', id, chapter);
  db.seed('sources', id, localPages());
  db.seed('pages', [id, 'saved', 1], samplePage);
  db.seed('pins', id, { id, label: title, total: 2, bytes: 567 });
  const before = db.get('sources', id);
  const next = await app.renameScan(id, '  Mùa hè / Chương 2  ');
  assert.equal(next.title, 'Mùa hè / Chương 2');
  assert.equal(app.formatChapterTitle(next.title, next.chapter), next.title);
  assert.equal(db.get('pins', id).label, next.title);
  assert.equal(db.get('pins', id).bytes, 567);
  assert.equal(db.get('sources', id), before);
  assert.equal(db.get('pages', [id, 'saved', 1]), samplePage);
  assert.deepEqual({ ...db.get('chapters', id) }, { ...chapter, scanned: true, title: next.title });
  assert.equal(await app.renameScan(id, '    '), undefined);
  assert.equal(await app.renameScan(id, 'x'.repeat(121)), undefined);
  const ordinary = record('Ordinary');
  db.seed('chapters', ordinary.id, ordinary);
  assert.equal(await app.renameScan(ordinary.id, 'new name'), undefined);
  db.failNext('pins');
  await assert.rejects(app.renameScan(id, 'Failed rename'));
  assert.equal(db.get('chapters', id).title, next.title);
  assert.equal(db.get('pins', id).label, next.title);
});

test('offline status matches verified reader signatures to the underlying page keys', async () => {
  const db = memoryDb();
  const app = load({ indexedDB: db.indexedDB });
  const chapter = record('Active', 3);
  db.seed('chapters', chapter.id, { ...chapter, variant: 'reader-sparse-v1:active' });
  db.seed('pages', [chapter.id, 'active', 0], samplePage);
  db.seed('pages', [chapter.id, 'active', 1], samplePage);
  db.seed('pages', [chapter.id, 'different', 2], samplePage);
  assert.equal((await app.readOfflineChapter(chapter.id, chapter.total)).translatedPages, 2);
});

test('v2 cached originals and processed pages survive migration and a pin outlasts both auto-pruners', async () => {
  const db = memoryDb();
  const app = load({ indexedDB: db.indexedDB });
  const chapter = record('First', 3);
  const original = localPages(3);
  const progress = { ...chapter, position: 2, variant: 'private local settings', time: 10 };
  db.seed('chapters', chapter.id, progress);
  db.seed('sources', chapter.id, original);
  db.seed('pages', [chapter.id, progress.variant, 0], samplePage);
  db.seed('pages', [chapter.id, progress.variant, 2], samplePage);
  const cached = await app.readOfflineChapter(chapter.id, chapter.total);
  assert.equal(cached.sources.complete, true);
  assert.equal(cached.sources.bytes, 3);
  assert.equal(cached.translatedPages, 1, 'only the contiguous active variant can be restored');
  assert.equal(cached.pin, undefined);
  // Pinning a valid existing source needs only metadata, not a second blob write.
  db.failNext('sources');
  assert.equal(await app.saveOfflineChapter(chapter), 'saved');
  // Consume the simulated failure on the next real sources write.
  await app.saveChapterSource(record('Quota check').id, localPages());
  assert.equal(await app.readChapterHistory(chapter.id), progress);
  assert.ok((await app.readOfflineChapter(chapter.id, 3)).pin.bytes > 3);

  let current;
  for (let i = 0; i < 24; i++) {
    current = record(`Recent ${i}`);
    db.seed('chapters', current.id, { ...current, position: 0, time: 20 + i });
    db.seed('sources', current.id, localPages());
    db.seed('pages', [current.id, 'v', 0], samplePage);
  }
  await app.saveChapterSource(current.id, localPages());
  await app.pruneOldLetteringPages();
  await app.saveChapterSource(chapter.id, localPages(1));
  assert.equal((await app.readChapterSource(chapter.id)).length, 3, 'a pinned source is not replaced by automatic caching');
  assert.equal(await app.readLettering(chapter.id, progress.variant, 2), samplePage);
  assert.equal(await app.readChapterSource(record('Recent 0').id), undefined);
  assert.equal(await app.readLettering(record('Recent 0').id, 'v', 0), undefined);
  assert.equal(await app.readLettering(current.id, 'v', 0), samplePage);
});

test('requires every local image and does not count sparse, empty, or URL-backed pages', async () => {
  const app = load({ indexedDB: memoryDb().indexedDB });
  const chapter = record('Partial');
  const pages = [localPages(1)[0], { filename: 'remote.png', image: 'https://unrequested.invalid/image' }];
  const stats = app.chapterImageStats(pages, 2);
  assert.equal(stats.pages, 1);
  assert.equal(stats.complete, false);
  assert.equal(app.chapterImageStats([localPages(1)[0], ,], 2).complete, false);
  assert.equal(app.chapterImageStats([{ filename: 'empty.png', image: new Blob() }], 1).complete, false);
  assert.equal(await app.saveOfflineChapter(chapter, pages), 'incomplete');
  assert.equal(await app.readChapterHistory(chapter.id), undefined);
  assert.equal(await app.saveOfflineChapter(chapter, localPages()), 'saved');
  assert.equal((await app.readOfflineChapter(chapter.id, 2)).sources.complete, true);
});

test('quota abort is atomic; remove and retry affects only explicitly selected chapter and keeps progress', async () => {
  const db = memoryDb();
  const app = load({ indexedDB: db.indexedDB });
  const older = record('Older');
  const current = record('Current');
  const other = record('Unrelated');
  const progress = { ...older, position: 1, variant: 'v', time: 1 };
  await app.saveChapterHistory(progress);
  await app.saveLettering(older.id, 'v', 0, samplePage);
  await app.saveLettering(older.id, 'edited', 0, samplePage);
  await app.saveOfflineChapter(older, localPages());
  db.seed('sources', other.id, localPages());
  db.seed('pages', [other.id, 'v', 0], samplePage);

  db.failNext('pins');
  await assert.rejects(app.saveOfflineChapter(current, localPages()), { name: 'QuotaExceededError' });
  assert.equal(await app.readChapterSource(current.id), undefined);
  assert.equal(await app.readChapterHistory(current.id), undefined);
  assert.equal((await app.readOfflineChapter(current.id, 2)).pins.length, 1);
  assert.equal(await app.removeOfflineChapter(other.id), false);
  assert.equal(await app.removeOfflineChapter(older.id), true);
  assert.equal(await app.readLettering(older.id, 'v', 0), undefined);
  assert.equal(await app.readLettering(older.id, 'edited', 0), undefined);
  assert.equal(await app.readChapterSource(older.id), undefined);
  assert.equal(await app.readChapterHistory(older.id), progress);
  assert.equal((await app.readChapterSource(other.id)).length, 2);
  assert.equal(await app.readLettering(other.id, 'v', 0), samplePage);
  assert.equal(await app.saveOfflineChapter(current, localPages()), 'saved');

  await app.deleteChapterHistory(current.id);
  assert.equal((await app.readOfflineChapter(current.id, 2)).pins.length, 0);
  await app.saveOfflineChapter(older, localPages());
  await app.clearAllChapterHistory();
  assert.equal((await app.readOfflineChapter(older.id, 2)).pins.length, 0);
  assert.equal(await app.readChapterHistory(older.id), undefined);
});

test('bounded pin count and bytes, including saved lettering growth, do not evict existing copies', async () => {
  const db = memoryDb();
  const app = load({ indexedDB: db.indexedDB });
  const first = record('Large');
  const next = record('Waiting');
  assert.equal(await app.saveOfflineChapter(first, localPages()), 'saved');
  await app.saveLettering(first.id, 'v', 0, samplePage);
  const pin = db.get('pins', first.id);
  assert.ok(pin.bytes > 2, 'layer data is counted');
  db.seed('pins', first.id, { ...pin, bytes: app.OFFLINE_MAX_BYTES });
  assert.equal(await app.saveOfflineChapter(next, localPages()), 'size');
  const largerPage = { ...samplePage, clean: new Blob(['larger']) };
  await assert.rejects(app.saveLettering(first.id, 'v', 0, largerPage), { name: 'QuotaExceededError' });
  assert.equal(await app.readLettering(first.id, 'v', 0), samplePage, 'a refused edit keeps the older cache');
  assert.equal(db.get('pins', first.id).bytes, app.OFFLINE_MAX_BYTES);
  await app.removeOfflineChapter(first.id);
  for (let i = 0; i < app.OFFLINE_MAX_CHAPTERS; i++) {
    assert.equal(await app.saveOfflineChapter(record(`Small ${i}`), localPages()), 'saved');
  }
  assert.equal(await app.saveOfflineChapter(next, localPages()), 'count');
  assert.equal((await app.readOfflineChapter(next.id, 2)).pins.length, app.OFFLINE_MAX_CHAPTERS);
});

test('blocked IndexedDB can be retried and a failed automatic prune never treats history as empty', async () => {
  const db = memoryDb();
  const app = load({ indexedDB: db.indexedDB });
  const chapter = record('Kept');
  db.setBlocked(true);
  await assert.rejects(app.readOfflineChapter(chapter.id, 2), /ReadingDatabaseBlocked/);
  db.setBlocked(false);
  await app.saveChapterHistory({ ...chapter, position: 1, time: 1 });
  await app.saveLettering(chapter.id, 'v', 0, samplePage);
  db.failNext('chapters', 'UnknownError', false);
  await app.pruneOldLetteringPages();
  assert.equal(await app.readLettering(chapter.id, 'v', 0), samplePage);
  assert.equal(db.opens(), 2);
});

function readerDom(chapter) {
  const created = [];
  const observers = [];
  function createElement(tag) {
    const listeners = {};
    const element = {
      tag, children: [], attrs: {}, dataset: {}, hidden: false, value: '', disabled: false,
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      setAttribute(key, value) { this.attrs[key] = value; },
      addEventListener(type, listener) { (listeners[type] ??= []).push(listener); },
      dispatch(type) { for (const listener of listeners[type] ?? []) listener(); },
      get childElementCount() { return this.children.length; },
    };
    created.push(element);
    return element;
  }
  const mount = (id, tag) => Object.assign(createElement(tag), { id });
  const reader = mount('chapter-reader', 'section');
  reader.hidden = true;
  mount('chapter-reader-controls', 'div');
  const pages = mount('chapter-reader-pages', 'div');
  const series = mount('raw-series', 'select');
  const chapters = mount('raw-chapter', 'select');
  mount('chapter-reader-mobile-controls', 'button');
  const document = {
    documentElement: {},
    createElement,
    getElementById: id => created.find(element => element.id === id) ?? null,
  };
  return {
    document,
    MutationObserver: class {
      constructor(callback) { observers.push(callback); }
      observe() {}
    },
    show(other = chapter) {
      reader.hidden = false;
      series.value = other.manga;
      series.selectedOptions = [{ textContent: other.title }];
      chapters.value = other.chapter;
      pages.replaceChildren(...Array.from({ length: other.total }, () => createElement('figure')));
      observers.forEach(callback => callback());
    },
    elements: created,
  };
}

test('reader mounts one bilingual offline UI; failed cache write can retry from memory without fetching', async () => {
  const chapter = record('Current');
  const db = memoryDb();
  const { document, MutationObserver, show, elements } = readerDom(chapter);
  const app = load({ document, MutationObserver, indexedDB: db.indexedDB });
  app.setupOfflineReader();
  app.setupOfflineReader();
  await tick();
  assert.equal(db.opens(), 0, 'hidden reader does not open storage on init');
  const byId = document.getElementById;
  const tool = byId('chapter-offline-tools');
  const save = byId('chapter-offline-save');
  const remove = byId('chapter-offline-remove');
  const status = byId('chapter-offline-status');
  const feedback = elements.find(element => element.className === 'chapter-offline-feedback');
  assert.equal(elements.filter(element => element.id === tool.id).length, 1);
  assert.equal(new Set(elements.filter(el => el.attrs['data-ga-button']).map(el => el.attrs['data-ga-button'])).size, 3);
  for (const element of [save, remove, byId('chapter-offline-remove-other')]) {
    assert.match(element.attrs['data-ga-button'], /^[a-z][a-z0-9_]{0,23}$/);
  }

  db.failNext('sources');
  await app.saveChapterSource(chapter.id, localPages());
  show();
  await tick();
  assert.equal(tool.attrs['data-offline-state'], 'incomplete');
  assert.equal(save.textContent, 'Lưu ngoại tuyến');
  assert.equal(save.disabled, false);
  app.setUiLanguage('en', document);
  assert.equal(save.textContent, 'Save offline');
  assert.match(status.textContent, /0\/2 original pages/);
  db.failNext('pins');
  save.dispatch('click');
  await tick();
  assert.match(feedback.textContent, /Browser storage is full/);
  assert.equal(save.disabled, false);
  assert.equal(tool.attrs['data-offline-state'], 'incomplete');
  save.dispatch('click');
  await tick();
  assert.equal(tool.attrs['data-offline-state'], 'saved');
  assert.match(status.textContent, /2\/2 original pages/);
  assert.equal(remove.hidden, false);
  remove.dispatch('click');
  await tick();
  assert.equal(tool.attrs['data-offline-state'], 'incomplete');
  assert.match(feedback.textContent, /reading position was kept/);
  assert.ok(await app.readChapterHistory(chapter.id));
});

test('management estimates local space and removes only the selected offline copy', async () => {
  const chapter = record('Active');
  const saved = record('Older copy');
  const kept = record('Separate copy');
  const db = memoryDb();
  const { document, MutationObserver, show, elements } = readerDom(chapter);
  let estimates = 0;
  const navigator = { storage: { async estimate() { estimates++; return { usage: 512, quota: 2048 }; } } };
  const app = load({ document, MutationObserver, navigator, indexedDB: db.indexedDB });
  await app.saveOfflineChapter(saved, localPages());
  await app.saveOfflineChapter(kept, localPages());
  await app.saveChapterSource(chapter.id, localPages());
  app.setupOfflineReader();
  show();
  await tick();
  app.setUiLanguage('en', document);
  const tool = document.getElementById('chapter-offline-tools');
  assert.equal(tool.attrs['data-offline-state'], 'cached');
  assert.equal(estimates, 0);
  const details = elements.find(element => element.tag === 'details');
  details.open = true;
  details.dispatch('toggle');
  await tick();
  assert.equal(estimates, 1);
  assert.match(details.children[1].textContent, /estimates 1.5 KiB free/);
  const select = details.children.find(element => element.tag === 'select');
  const button = document.getElementById('chapter-offline-remove-other');
  assert.equal(button.disabled, true);
  select.value = saved.id;
  select.dispatch('change');
  assert.equal(button.disabled, false);
  button.dispatch('click');
  await tick();
  assert.equal(await app.readChapterSource(saved.id), undefined);
  assert.equal((await app.readChapterSource(kept.id)).length, 2);
  assert.equal((await app.readChapterSource(chapter.id)).length, 2);
  assert.equal(tool.attrs['data-offline-state'], 'cached');
});
