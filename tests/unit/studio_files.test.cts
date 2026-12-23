const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loadFrontend } = require('../helpers/frontend-harness.cts');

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

test('dialogue inspector supports per-bubble and whole-page retranslation with undo', async () => {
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

test('buildPdfFromJpegs generates valid PDF 1.4 binary', async () => {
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
});
