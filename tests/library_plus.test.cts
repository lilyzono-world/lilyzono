const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');
const readerModule = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/reader-core.wasm')));

const bundle = bundleFrontend(`
  export { setReaderCore } from './raw/reader-wasm.js';
  export { getUiLanguage, setUiLanguage } from './i18n.js';
  export { setupFollowedLibraryUi } from './raw/library-ui.js';
  export { buildBackupPayload, decodeSyncCode, encodeSyncCode, importBackupPayload, parseBackupPayload } from './raw/backup.js';
  export { chapterId } from './raw/history.js';
  export { createReadingClock, readReadingStats, READING_STATS_KEY, setupReadingActivity } from './raw/library-activity.js';
  export { collectLibrarySeries, inLibraryShelf, matchesLibrarySearch, readLibraryCache } from './raw/library-collection.js';
  export { mergeFollowedManga, loadFollowedManga, sanitizeFollowedEntry, updateFollowedChapter } from './raw/official-library.js';
  export { loadLocalShelves, LOCAL_SHELVES_KEY, updateLocalShelf } from './raw/library-shelves.js';
`);

function fakeDom() {
  const matches = (node, selector) => {
    const attr = /^\[([^\]]+)\]$/.exec(selector);
    return attr ? node.attrs.has(attr[1]) : node.tagName.toLowerCase() === selector;
  };
  function node(tag = 'div') {
    const handlers = new Map();
    return {
      tagName: tag.toUpperCase(), children: [], dataset: {}, attrs: new Map(), className: '', value: '',
      get firstElementChild() { return this.children[0] ?? null; },
      hidden: false, textContent: '', style: { setProperty() {} },
      setAttribute(key, value) { this.attrs.set(key, String(value)); },
      removeAttribute(key) { this.attrs.delete(key); },
      getAttribute(key) { return this.attrs.get(key) ?? null; },
      append(...children) { for (const child of children) { child.parentElement = this; this.children.push(child); } },
      replaceChildren(...children) { for (const child of this.children) child.parentElement = null; this.children = []; this.append(...children); },
      insertBefore(child, before) { child.parentElement = this; this.children.splice(this.children.indexOf(before), 0, child); },
      querySelectorAll(selector) {
        return this.children.flatMap(child => [...(matches(child, selector) ? [child] : []), ...child.querySelectorAll(selector)]);
      },
      querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; },
      addEventListener(type, handler) { handlers.set(type, [...(handlers.get(type) ?? []), handler]); },
      dispatchEvent(event) { for (const handler of handlers.get(event.type) ?? []) handler(event); return true; },
      click() { this.dispatchEvent({ type: 'click' }); },
      focus() { document.activeElement = this; },
    };
  }
  const root = node();
  const nodes = new Map();
  const document = node();
  document.referrer = '';
  document.getElementById = id => nodes.get(id) ?? null;
  document.createElement = node;
  document.documentElement = root;
  function add(id, tag, parent = root) {
    const el = node(tag);
    el.id = id;
    nodes.set(id, el);
    parent.append(el);
    return el;
  }
  return { document, nodes, add };
}

function fakeDb(records = [], sources = [], pages = []) {
  const chapters = new Map(records.map(record => [record.id, record]));
  const reads = [];
  const data = new Map([['chapters', chapters], ['sources', new Map(sources.map(id => [id, ['source blob']]))], ['pages', new Map(pages.map(key => [key, 'rendered page']))]]);
  const indexedDB = {
    open(name) {
      assert.equal(name, 'lilyzono-reading');
      const open = {};
      open.result = {
        close() {},
        transaction(names, mode) {
          const allowed = Array.isArray(names) ? names : [names];
          const tx = { objectStore(name) {
            assert.ok(allowed.includes(name));
            const bucket = data.get(name);
            return {
              getAll() { reads.push(`${name}:values`); return { result: [...bucket.values()] }; },
              get(key) { reads.push(`${name}:value`); return { result: bucket.get(key) }; },
              getAllKeys() { reads.push(`${name}:keys`); return { result: [...bucket.keys()] }; },
              put(record) { assert.equal(mode, 'readwrite'); bucket.set(record.id, record); return { result: record.id }; },
            };
          } };
          queueMicrotask(() => tx.oncomplete?.());
          return tx;
        },
      };
      queueMicrotask(() => open.onsuccess?.());
      return open;
    },
  };
  return { indexedDB, chapters, reads };
}

function load({ dom = fakeDom(), indexedDB, storage = new Map(), overrides = {} } = {}) {
  const { document } = dom;
  class CustomEvent {
    constructor(type, options) { this.type = type; this.detail = options?.detail; }
  }
  const localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: key => storage.delete(key),
  };
  const window = { location: { href: 'https://lilyzono.test/#library', hash: '#library' }, addEventListener() {} };
  const context = vm.createContext({
    window, document, localStorage, indexedDB, CustomEvent, URL, TextEncoder, TextDecoder, btoa, atob,
    ...overrides,
    fetch() { assert.fail('The personal library must not fetch on setup or filtering.'); },
  });
  vm.runInContext(bundle, context);
  context.frontend.setReaderCore(new WebAssembly.Instance(readerModule, {}).exports);
  return { app: context.frontend, storage, dom, CustomEvent };
}

const simple = value => JSON.parse(JSON.stringify(value));
const tick = () => new Promise(resolve => setImmediate(resolve));
const manga = 'local:Đêm Đỏ';
const title = 'Đêm Đỏ';
const now = Date.now();
const record = (id, chapter, time, variant) => ({ id, manga, chapter, title, time, variant, position: 4, total: 20 });
const actualVariant = '["free",{"guide":"private translation settings"}]';
const cleanupVariant = '["cleanup",{}]';

const rows = [
  record('read', 'Ch. 4', now),
  record('metadata-only', 'Ch. 3', now - 500, actualVariant),
  record('cleanup', 'Ch. 2', now - 1000, cleanupVariant),
  record('translated', 'Ch. 1', now - 2000, actualVariant),
];

const sources = ['cleanup', 'translated'];
const savedPages = [['cleanup', cleanupVariant, 0], ['translated', actualVariant, 7], ['metadata-only', 'other variant', 0]];

function fixtureFollow(app, extra = {}) {
  return app.sanitizeFollowedEntry({ id: 18, title, status: 'Releasing', addedAt: now - 10_000, updatedAt: now - 5000, ...extra });
}

test('groups history by local series and keeps real translations, recent reads and offline sources independent', async () => {
  const db = fakeDb(rows, sources, savedPages);
  const { app } = load(db);
  const index = await app.readLibraryCache();
  assert.deepEqual(db.reads, ['sources:keys', 'pages:keys']);
  const pref = { manga, title, readingStatus: 'finished', favorite: true, updatedAt: now };
  const follow = fixtureFollow(app, { currentChapter: '9' });
  const all = app.collectLibrarySeries(rows, [follow], [pref], index);
  assert.equal(all.length, 2, 'a local title is not merged with a same-name official follow');
  const [local, official] = all;
  assert.equal(local.chapterCount, 4);
  assert.equal(local.lastRead.id, 'read');
  assert.equal(local.lastTranslated.id, 'translated');
  assert.equal(local.lastOffline.id, 'cleanup');
  assert.equal(official.readingStatus, 'reading');
  assert.equal(official.entry.status, 'Releasing');
  assert.equal(app.inLibraryShelf(official, 'translated', now), false);
  assert.equal(app.inLibraryShelf(official, 'recent', now), false, 'legacy follow has no trustworthy reading date');
  for (const shelf of ['finished', 'favorites', 'translated', 'recent']) assert.equal(app.inLibraryShelf(local, shelf, now), true);
  assert.equal(app.inLibraryShelf(local, 'reading', now), false);
  assert.equal(app.inLibraryShelf(local, 'recent', now + 31 * 86_400_000), false);
  assert.equal(app.matchesLibrarySearch(local, 'dem do'), true);
  assert.equal(app.collectLibrarySeries(rows, [], [], null)[0].lastTranslated, undefined);
  assert.equal(app.collectLibrarySeries([], [], [{ ...pref, readingStatus: undefined, favorite: false }], index).length, 0);
});

test('sparse reader caches count a single variant, not the sum of models or cleanup passes', async () => {
  const current = record('sparse', 'Ch. 5', now, `reader-sparse-v1:${actualVariant}`);
  const pages = [['sparse', actualVariant, 2], ['sparse', actualVariant, 5], ['sparse', 'other', 4],
    ...[0, 1, 2, 3].map(index => ['sparse', cleanupVariant, index]), ['only-clean', 'cleanup', 0]];
  const db = fakeDb([current], ['sparse'], pages);
  const { app } = load(db);
  const index = await app.readLibraryCache();
  assert.equal(index.translated.get('sparse'), 2);
  assert.equal(index.translated.has('only-clean'), false);
  assert.equal(app.collectLibrarySeries([current], [], [], index)[0].lastTranslated.id, 'sparse');
  assert.deepEqual(db.reads, ['sources:keys', 'pages:keys']);
});

test('portable v1 backup restores reading status and favorites, not private signatures, counters, or cached pages', async () => {
  const { app, storage, dom } = load(fakeDb(rows));
  const changes = [];
  dom.document.addEventListener('lilyzono:library-changed', event => changes.push(event.detail));
  const old = fixtureFollow(app, { currentChapter: '9' });
  assert.equal(app.mergeFollowedManga([old]), 1);
  assert.equal(app.updateFollowedChapter(18, { readingStatus: 'paused', favorite: true }).status, 'Releasing');
  const progress = app.updateFollowedChapter(18, { currentChapter: '10' });
  assert.ok(progress.lastReadAt >= now);
  assert.equal(app.updateFollowedChapter(18, { note: 'My note' }).lastReadAt, progress.lastReadAt);
  assert.equal(app.updateLocalShelf(manga, title, { readingStatus: 'finished', favorite: true }), true);
  assert.equal(app.updateLocalShelf(manga, title, { favorite: false }), true);
  assert.deepEqual(changes, ['follows', 'follows', 'follow-edit', 'follow-edit', 'shelves', 'shelves']);
  storage.set(app.READING_STATS_KEY, '{"readingMs":787878,"chaptersViewed":12}');
  const backup = await app.buildBackupPayload();
  assert.equal(backup.version, 1);
  assert.equal(backup.library[0].readingStatus, 'paused');
  assert.equal(backup.library[0].favorite, true);
  assert.equal(backup.localShelves[0].readingStatus, 'finished');
  assert.equal(backup.localShelves[0].favorite, false);
  assert.equal(backup.history[0].total, 20);
  assert.doesNotMatch(JSON.stringify(backup), /private translation settings|787878|variant/);

  const freshDb = fakeDb();
  const fresh = load(freshDb).app;
  const decoded = await fresh.decodeSyncCode(await app.encodeSyncCode(backup));
  const result = await fresh.importBackupPayload(decoded);
  assert.equal(result.historyMerged, rows.length);
  assert.equal(result.libraryMerged, 2);
  assert.equal(fresh.loadFollowedManga()[0].note, 'My note');
  assert.equal(fresh.loadFollowedManga()[0].favorite, true);
  assert.equal(fresh.loadLocalShelves()[0].favorite, false);
  assert.equal(fresh.readReadingStats().readingMs, 0);
  const restricted = load().app;
  const restoredWithoutHistory = await restricted.importBackupPayload(decoded);
  assert.equal(restoredWithoutHistory.historyMerged, 0);
  assert.equal(restoredWithoutHistory.libraryMerged, 2, 'IndexedDB is not required to restore shelf preferences');

  // Both an older schema and an explicit new favorite removal can be imported.
  const v1 = fresh.parseBackupPayload(JSON.stringify({ app: 'lilyzono', version: 1, library: [{ ...old, updatedAt: now + 50_000 }] }));
  await fresh.importBackupPayload(v1);
  assert.equal(fresh.loadFollowedManga()[0].readingStatus, 'paused');
  assert.equal(fresh.loadFollowedManga()[0].favorite, true);
  const invalid = fresh.sanitizeFollowedEntry({ ...old, readingStatus: 'translated', favorite: 'false' });
  assert.equal(invalid.readingStatus, undefined);
  assert.equal(invalid.favorite, undefined);
  assert.equal(fresh.mergeFollowedManga([{ ...old, updatedAt: now + 60_000, readingStatus: 'plan', favorite: false }]), 1);
  assert.equal(fresh.loadFollowedManga()[0].readingStatus, 'plan');
  assert.equal(fresh.loadFollowedManga()[0].favorite, false);
});

test('backup import updates progress while retaining only this browser’s usable cache variant', async () => {
  const id = JSON.stringify([manga, 'Ch. 1']);
  const db = fakeDb([{ ...rows[3], id }]);
  const { app } = load(db);
  const parsed = app.parseBackupPayload(JSON.stringify({ app: 'lilyzono', version: 1, history: [
    { ...rows[3], position: 7, time: now + 1, variant: '["api",{"token":"never import"}]' },
  ] }));
  assert.equal(parsed.history[0].variant, undefined);
  await app.importBackupPayload(parsed);
  assert.equal(db.chapters.get(id).position, 7);
  assert.equal(db.chapters.get(id).variant, actualVariant);
});

test('reading clock credits foreground, active intervals only and counts each open chapter once', () => {
  const { app } = load();
  const clock = app.createReadingClock({ idleMs: 8000, minChapterMs: 5000, maxGapMs: 5000 });
  assert.deepEqual(simple(clock('A', true, 0)), { readingMs: 0, chaptersViewed: 0 });
  assert.deepEqual(simple(clock('A', true, 4000)), { readingMs: 4000, chaptersViewed: 0 });
  assert.deepEqual(simple(clock('A', false, 5000)), { readingMs: 0, chaptersViewed: 0 });
  assert.deepEqual(simple(clock('A', true, 40_000)), { readingMs: 0, chaptersViewed: 0 });
  assert.deepEqual(simple(clock('A', true, 42_000)), { readingMs: 2000, chaptersViewed: 1 });
  assert.deepEqual(simple(clock('A', true, 47_000)), { readingMs: 5000, chaptersViewed: 0 });
  assert.deepEqual(simple(clock('A', true, 50_000)), { readingMs: 1000, chaptersViewed: 0 });
  assert.equal(clock('A', true, 52_000, true).readingMs, 0);
  assert.equal(clock('A', true, 54_000).readingMs, 2000);
  assert.equal(clock('A', true, 66_000).readingMs, 0, 'oversized timer delay is not counted');
  assert.equal(clock(null, false, 67_000).readingMs, 0);
  assert.equal(clock('A', true, 68_000).chaptersViewed, 0);
  assert.equal(clock('A', true, 73_000).chaptersViewed, 1);
});

function descendants(el) { return el.children.flatMap(child => [child, ...descendants(child)]); }
function action(el, name) { return descendants(el).find(child => child.dataset.gaButton === name); }
function text(el) { return el.textContent + el.children.map(text).join(''); }

test('UI keeps legacy controls and filters both source types in Vietnamese and English without network', async () => {
  const dom = fakeDom();
  const section = dom.add('official-library-section');
  dom.add('official-library-count', 'p', section);
  const search = dom.add('official-library-filter', 'input', section);
  const sort = dom.add('official-library-sort', 'select', section);
  const grid = dom.add('official-library-grid', 'div', section);
  const insights = dom.add('reader-insights-metrics');
  const chooser = dom.add('reader-file-input', 'input');
  const { app, CustomEvent } = load({ dom, ...fakeDb(rows, sources, savedPages) });
  app.mergeFollowedManga([fixtureFollow(app, { title: 'Followed series', currentChapter: '3', note: 'Private note',
    coverUrl: 'https://s4.anilist.co/cover.jpg', preferredUrl: 'https://www.viz.com/series/1',
    links: [{ url: 'https://www.viz.com/series/1', kind: 'direct' }],
  })]);
  const opened = [];
  dom.document.addEventListener('lilyzono:resume-local', event => opened.push(event.detail));
  chooser.addEventListener('click', () => opened.push('picker'));
  const handle = app.setupFollowedLibraryUi({ setHomeTab: tab => opened.push(tab), syncSeriesGlossary() {}, showToast() {} });
  await tick();
  assert.equal(handle.getCount(), 1);
  assert.deepEqual(Array.from(grid.children, child => child.getAttribute('data-library-kind')), ['local', 'official']);
  assert.match(text(grid), /Đọc lần cuối: Ch\. 4/);
  assert.match(text(grid), /Bản dịch đã lưu đệm: Ch\. 1/);
  const progressOnly = rows.map(({ variant, ...row }) => row);
  dom.document.dispatchEvent(new CustomEvent('lilyzono:history-updated', { detail: progressOnly }));
  await tick();
  assert.match(text(grid), /Bản dịch đã lưu đệm: Ch\. 1/, 'public progress event does not remove the private cache lookup');
  const followedCard = grid.children[1];
  assert.equal(action(followedCard, 'library_series_detail'), undefined);
  assert.equal(action(followedCard, 'official_open_site'), undefined);
  assert.equal(descendants(followedCard).some(el => el.src || el.href), false);
  const [saved] = app.loadFollowedManga();
  assert.equal(saved.coverUrl, '');
  assert.equal(saved.preferredUrl, '');
  assert.equal(saved.links.length, 0);
  assert.equal(saved.note, 'Private note');
  action(followedCard, 'library_inc_chap').click();
  assert.equal(app.loadFollowedManga()[0].currentChapter, '4');
  action(followedCard, 'library_fav_official').click();
  action(section, 'library_shelf_favorites').click();
  assert.equal(grid.children.length, 1);
  assert.equal(grid.children[0].getAttribute('data-library-kind'), 'official');
  const status = grid.children[0].querySelector('[data-library-status]');
  status.value = 'finished';
  status.dispatchEvent({ type: 'change' });
  assert.equal(app.loadFollowedManga()[0].readingStatus, 'finished');
  assert.equal(app.loadFollowedManga()[0].favorite, true);
  action(section, 'library_shelf_translated').click();
  assert.equal(grid.children[0].getAttribute('data-library-kind'), 'local');
  action(grid, 'library_resume_local').click();
  assert.deepEqual(opened, ['translated']);
  action(section, 'library_shelf_all').click();
  search.value = 'dem do';
  search.dispatchEvent({ type: 'input' });
  assert.equal(grid.children.length, 1);
  action(grid, 'library_resume_local').click();
  action(grid, 'library_pick_local').click();
  assert.deepEqual(opened, ['translated', 'cleanup', 'local', 'picker']);
  app.setUiLanguage('en');
  assert.match(text(action(section, 'library_shelf_finished')), /Finished/);
  assert.match(text(grid), /Cached translation: Ch\. 1/);
  assert.match(text(insights), /Chapter reads/);
  assert.match(text(insights), /Active reading time/);
  search.value = '';
  sort.value = 'title';
  sort.dispatchEvent({ type: 'change' });
  for (const button of section.querySelectorAll('button')) {
    assert.match(button.dataset.gaButton, /^[a-z][a-z0-9_]{0,23}$/);
  }
});


test('reader tracker observes visibility and focus and stores only live aggregate counters', () => {
  const dom = fakeDom();
  const { document } = dom;
  const view = dom.add('reader-view');
  const reader = dom.add('chapter-reader', 'section', view);
  const pages = dom.add('chapter-reader-pages', 'div', reader);
  dom.add('raw-series', 'select').value = manga;
  dom.add('raw-chapter', 'select').value = '1';
  document.visibilityState = 'visible';
  document.hasFocus = () => true;
  const windowEvents = new Map();
  const window = { location: { href: 'https://lilyzono.test/' }, addEventListener(type, handler) { windowEvents.set(type, handler); } };
  let mutate, intersect, interval;
  let nowMs = 0;
  const { app, storage } = load({ dom, overrides: {
    window,
    MutationObserver: class { constructor(callback) { mutate = callback; } observe() {} },
    IntersectionObserver: class { constructor(callback) { intersect = callback; } observe() {} },
    performance: { now: () => nowMs },
    setInterval(handler) { interval = handler; return 1; },
    clearInterval() { interval = undefined; },
  } });
  const updates = [];
  app.setupReadingActivity(stats => updates.push(stats));
  assert.equal(interval, undefined, 'mounted reader alone is not a chapter');
  pages.append(document.createElement('figure'));
  mutate();
  assert.equal(interval, undefined, 'opening outside the viewport does not start the timer');
  intersect([{ isIntersecting: true, intersectionRect: { height: 100 } }]);
  nowMs = 4000;
  interval();
  nowMs = 8000;
  interval();
  assert.deepEqual(simple(updates.at(-1)), { readingMs: 8000, chaptersViewed: 1 });
  document.visibilityState = 'hidden';
  document.dispatchEvent({ type: 'visibilitychange' });
  assert.equal(interval, undefined);
  nowMs = 100_000;
  document.visibilityState = 'visible';
  document.dispatchEvent({ type: 'visibilitychange' });
  nowMs = 104_000;
  interval();
  windowEvents.get('blur')();
  assert.equal(interval, undefined);
  assert.deepEqual(JSON.parse(storage.get(app.READING_STATS_KEY)), { readingMs: 12_000, chaptersViewed: 1 });
});
