const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loadFrontend } = require('../helpers/frontend-harness.cts');
const { partlyReadPdf } = require('../helpers/partly-read-pdf.cts');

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
    blob: { size: 385 * 1024 * 1024 },
    pageCount: 2,
    firstPageName: '001.png',
    updatedAt: 1000,
    size: 385 * 1024 * 1024,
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

  // A page that finishes while the pages are packed does not throw that save away; its own follows.
  app.cancelScheduledDraftSave();
  const packed = [];
  const save = name => app.scheduleDraftSave(async () => {
    packed.push(name);
    await new Promise(r => setTimeout(r, 20));
    return { blob, pageCount: 4, firstPageName: name, updatedAt: 789, size: blob.size };
  }, 0);
  save('page 1');
  for (const page of ['page 2', 'page 3']) {
    await new Promise(r => setTimeout(r, 8));
    save(page);
  }
  await new Promise(r => setTimeout(r, 40));
  assert.equal((await app.peekDraft()).firstPageName, 'page 1');
  // The next save waits, since packing takes a tenth of the time at most, and it is a single one.
  assert.deepEqual(packed, ['page 1']);
  await new Promise(r => setTimeout(r, 700));
  assert.equal((await app.peekDraft()).firstPageName, 'page 3');
  assert.deepEqual(packed, ['page 1', 'page 3']);
  app.cancelScheduledDraftSave();

  // Whether the pages could be saved is told.
  const settled = [];
  for (const record of [oversized, { blob, pageCount: 1, firstPageName: 'p01.png', updatedAt: 1, size: blob.size }]) {
    app.scheduleDraftSave(async () => record, 0, saved => { settled.push(saved); });
    await new Promise(r => setTimeout(r, 30));
    app.cancelScheduledDraftSave();
  }
  assert.deepEqual(settled, [false, true]);
  app.cancelScheduledDraftSave();
});

test('a draft that cannot be saved is told after the run, once for these pages', async () => {
  const { app, fields } = loadFrontend({
    indexedDB: { open() { throw new Error('blocked'); } },
    setTimeout: fn => setTimeout(fn, 0),
    URL: { createObjectURL: file => `blob:${file.name}`, revokeObjectURL() {} },
  });
  const accept = app.setupDropzone();
  const status = () => fields.get('status-banner').textContent;
  const settle = () => new Promise(r => setTimeout(r, 40));
  const warning = /Không tự lưu được bản nháp/;
  const work = async name => {
    app.setProcessing(true);
    fields.get('status-banner').textContent = 'Thinking 50%';
    await app.uploadTypeset.append(new File(['image'], name), { language: 'vi', async provider() { return { entries: [] }; } }, fields.get('local-typeset-results'), () => {});
    await settle();
    assert.doesNotMatch(status(), warning, 'the progress of the run would replace it');
    fields.get('status-banner').textContent = 'Xong 1 trang.';
    app.setProcessing(false);
    await settle();
  };
  await accept([new File(['image'], '1.png', { type: 'image/png' })]);
  await work('1.png');
  assert.match(status(), /^Xong 1 trang\. Không tự lưu được bản nháp/);
  await work('2.png');
  assert.equal(status(), 'Xong 1 trang.', 'said once');
  fields.get('clear-pages-dialog').close = () => {};
  fields.get('confirm-clear-pages').click();
  await work('3.png');
  assert.match(status(), warning, 'said again for other pages');
});

test('a chapter from the bookshelf takes the place of the open pages, in its own order, or changes nothing', async () => {
  const { app, fields } = loadFrontend({ URL: { createObjectURL: file => `blob:${file.name}`, revokeObjectURL() {} } });
  const accept = app.setupDropzone();
  const pages = (...names) => names.map(name => new File(['image'], name, { type: 'image/png' }));
  const open = () => Array.from(app.editorState.files, file => file.name);
  await accept(pages('b.png', 'a.png'));
  assert.deepEqual(open(), ['a.png', 'b.png']);
  await accept(pages('2.png', '1.png', '2.png'), true);
  assert.deepEqual(open(), ['2.png', '1.png', '2.png']);
  await accept(pages(...Array.from({ length: 121 }, (_, index) => `${index}.png`)), true);
  assert.deepEqual(open(), ['2.png', '1.png', '2.png']);
  assert.match(fields.get('status-banner').textContent, /tối đa 120 trang/);
});

test('pages of several chapters added together stay in chapter order', async () => {
  const { app } = loadFrontend({ URL: { createObjectURL: file => `blob:${file.name}`, revokeObjectURL() {} } });
  const accept = app.setupDropzone();
  // Each picture holds its own path, which tells the pages apart whatever they are named in Studio.
  const picture = path => new Blob([path]);
  const archive = async (name, paths) => new File(
    [await app.createRawChapterArchive(paths.map(filename => ({ filename, image: picture(`${name}/${filename}`) })))], name);
  const open = () => Promise.all(Array.from(app.editorState.files, file => file.text()));
  const clear = () => { app.editorState.files.length = 0; };

  const names = ['001.png', '002.png', '003.png'];
  await accept([await archive('ch10.cbz', names), await archive('ch2.cbz', names)]);
  assert.deepEqual(await open(), ['ch2.cbz', 'ch10.cbz'].flatMap(name => names.map(page => `${name}/${page}`)));

  clear();
  const folders = [...names.map(page => `chapter 1/${page}`), ...[...names, '004.png', '005.png'].map(page => `chapter 2/${page}`)];
  await accept([await archive('book.zip', folders)]);
  assert.deepEqual(await open(), folders.map(page => `book.zip/${page}`));

  // Loose images are sorted by name, and come before the pages of archives.
  clear();
  const loose = name => new File([picture(name)], name, { type: 'image/png' });
  await accept([loose('10.png'), await archive('ch1.cbz', ['001.png']), loose('2.png')]);
  assert.deepEqual(await open(), ['2.png', '10.png', 'ch1.cbz/001.png']);

  // A whole chapter keeps the order it is given in, in archives as in loose images.
  await accept([await archive('b.cbz', ['001.png']), await archive('a.cbz', ['001.png'])], true);
  assert.deepEqual(await open(), ['b.cbz/001.png', 'a.cbz/001.png']);
});

test('pages of a PDF that cannot be read are named when the others are added', async () => {
  const { app, fields } = loadFrontend({ URL: { createObjectURL: file => `blob:${file.name}`, revokeObjectURL() {} } });
  const accept = app.setupDropzone();
  const status = () => fields.get('status-banner').textContent;
  await accept([partlyReadPdf('chap.pdf')]);
  assert.equal(app.editorState.files.length, 2);
  assert.equal(status(), 'Một số trang của chap.pdf bị bỏ qua hoặc thiếu ảnh vì Studio không đọc được: 2.');
  app.setUiLanguage('en');
  await accept([partlyReadPdf('next.pdf'), partlyReadPdf('last.pdf')]);
  assert.equal(app.editorState.files.length, 6);
  // Archives are read in name order, the order their pages take.
  assert.equal(status(), 'Some pages of last.pdf were left out or are missing a picture, because Studio could not read them: 2. '
    + 'Some pages of next.pdf were left out or are missing a picture, because Studio could not read them: 2.');
});

test('a PDF whose page list cannot be read is added with a warning about the order', async () => {
  const { app, fields } = loadFrontend({ URL: { createObjectURL: file => `blob:${file.name}`, revokeObjectURL() {} } });
  const accept = app.setupDropzone();
  const status = () => fields.get('status-banner').textContent;
  const picture = id => `${id} 0 obj\n<</Subtype/Image/Width 800/Height 1200/Filter/DCTDecode>>\nstream\n\xff\xd8${id}\xff\xd9\nendstream\nendobj\n`;
  const pdf = new File([Buffer.from(`%PDF-1.7\n${picture(1)}${picture(2)}`, 'latin1')], 'chap.pdf', { type: 'application/pdf' });
  await accept([pdf]);
  assert.equal(app.editorState.files.length, 2);
  assert.equal(status(), 'Không đọc được danh sách trang của chap.pdf, nên các trang có thể sai thứ tự.');
  app.setUiLanguage('en');
  await accept([pdf]);
  assert.equal(status(), 'The page list of chap.pdf could not be read, so its pages may be in the wrong order.');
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
