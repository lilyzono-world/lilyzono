const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { mockElement, mockTranslationWorker, mockCanvas, loadFrontend } = require('./helpers/frontend-harness.cts');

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

test('reader-home.css overrides full surface tokens', () => {
  const css = readFileSync(join(__dirname, '../dist/site/assets/reader-home.css'), 'utf8');
  assert.match(css, /\.reader-view\.is-reading\[data-reader-surface="sepia"\][\s\S]*--surface:\s*#fbf6ea/);
  assert.match(css, /\.reader-view\.is-reading\[data-reader-surface="dark"\][\s\S]*--surface:\s*#141925/);
  assert.equal(/\.reader-view\[data-reader-surface=/.test(css), false);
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
