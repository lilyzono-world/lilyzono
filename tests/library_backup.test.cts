const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mockElement, mockCanvas, loadFrontend } = require('./helpers/frontend-harness.cts');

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

test('a title monogram uses the initials, or the first two letters of one word', () => {
  const { app } = loadFrontend({ URL });
  assert.equal(app.getTitleMonogram('Gokurakugai'), 'GO');
  assert.equal(app.getTitleMonogram('One Piece'), 'OP');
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
