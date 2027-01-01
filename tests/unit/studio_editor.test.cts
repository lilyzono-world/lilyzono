const assert = require('node:assert/strict');
const { join } = require('node:path');
const { test } = require('node:test');
const { folderSaver } = require('../helpers/save-folder.cts');
const { mockElement, mockTranslationWorker, mockCanvas, loadFrontend } = require('../helpers/frontend-harness.cts');

test('scan flags doubtful free text in both languages without changing the source or dialogue', () => {
  const created = [];
  const { app } = loadFrontend({
    document: {
      createElement() {
        const el = Object.assign(mockElement(), { dataset: {}, click() {} });
        Object.defineProperty(el, 'firstElementChild', { get: () => el.children[0] });
        created.push(el);
        return el;
      },
    },
  });
  const effect = { kind: 'free_text', ja: 'それは、', translation: '' };
  const entries = [
    { ...effect, id: 'a' },
    { ...effect, id: 'b', kind: 'dialogue', fontRole: 'sfx' },
    { ...effect, id: 'c', ja: 'カチ' },
    { ...effect, id: 'd', manual: true },
    { ...effect, id: 'e', ja: '' },
    { ...effect, id: 'f', kind: 'dialogue' },
  ];
  const page = { entries, ocr: true, language: 'vi', font: 'Arial' };
  const inspector = app.createDialogueInspector(page, { onChange() {}, onSelect() {}, notify() {} });
  const rows = created.find(el => el.className === 'dialogue-list').children;
  const marked = () => rows.map(row => row.className.includes('needs-ocr-review'));
  const [first] = rows;
  const label = first.children.find(el => el.className === 'dialogue-line-label');
  const source = first.children.find(el => el.className === 'dialogue-source');
  assert.deepEqual(marked(), [true, false, false, false, false, false]);
  assert.equal(label.hidden, false);
  assert.match(label.textContent, /Đối chiếu với ảnh trước khi dịch/);
  assert.match(source.getAttribute('aria-label'), /Đối chiếu với ảnh trước khi dịch/);
  app.setUiLanguage('en');
  assert.equal(label.textContent, 'Sound effect · Check against the page before translating');
  assert.match(source.getAttribute('aria-label'), /Check against the page before translating/);
  assert.equal(source.value, effect.ja);
  assert.equal(inspector.entries[0].translation, '');
  assert.equal(inspector.history.past.length, 0);

  source.value = 'ぽか';
  source.input();
  assert.equal(label.textContent, 'Sound effect');
  assert.doesNotMatch(source.getAttribute('aria-label'), /Check/);
  assert.equal(inspector.entries[0].ja, 'ぽか');
  assert.equal(inspector.action('undo'), true);
  assert.equal(marked()[0], true);
  inspector.applySources([{ id: 'c', text: 'いいんじゃん' }, { id: 'a', text: 'がばっ' }]);
  assert.deepEqual(marked(), [false, false, true, false, false, false]);
  assert.equal(inspector.entries[1].ja, effect.ja);

  for (const [sourceLang, ocr, expected] of [['auto', true, true], ['ja', false, false], ['ko', true, false], ['zh', true, false]]) {
    created.length = 0;
    app.createDialogueInspector({ ...page, sourceLang, ocr }, { onChange() {}, onSelect() {}, notify() {} });
    const list = created.find(el => el.className === 'dialogue-list');
    assert.equal(list.children[0].className.includes('needs-ocr-review'), expected, sourceLang);
  }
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
  assert.match(fields.get('status-banner').textContent, /1\/2.*trang 2: Không tải/);
  assert.equal(fields.get('translate-submit-btn').textContent, 'Dịch tiếp');

  await app.handleProcessSubmit(submit);
  assert.equal(fields.get('local-typeset-results').childElementCount, 2);
  assert.equal(fields.get('translate-submit-btn').disabled, false);
  assert.deepEqual(read, [files[0].name, files[1].name, files[1].name]);

});

test('resuming after an API timeout uses the new timeout without repeating completed pages', async () => {
  const { app, fields } = loadFrontend({
    URL: { createObjectURL: file => `blob:${file.name}`, revokeObjectURL() {} },
  });
  const files = ['first.png', 'middle.png', 'last.png'].map(name => new File(['image'], name, { type: 'image/png' }));
  Object.assign(app.editorState, { translationMode: 'api', files });
  fields.set('process-all-pages', mockElement());
  fields.get('process-all-pages').setAttribute('aria-pressed', 'true');
  fields.set('api-key', Object.assign(mockElement(), { value: 'test-key' }));
  fields.set('api-timeout', Object.assign(mockElement(), { value: '60' }));
  const submit = { preventDefault() {}, submitter: { id: 'translate-submit-btn' } };
  const attempts = [];
  const append = app.uploadTypeset.append;
  app.uploadTypeset.append = (file, settings, results, progress) => append(file, {
    ...settings,
    async provider() {
      const { timeoutSeconds } = settings.apiKeyConfig;
      attempts.push([file.name, timeoutSeconds]);
      if (file === files[1] && timeoutSeconds === 60) throw new Error('API timeout');
      return { entries: [] };
    },
  }, results, progress);

  await app.handleProcessSubmit(submit);
  assert.match(fields.get('status-banner').textContent, /2\/3.*trang 2: .*API timeout/);
  assert.equal(fields.get('translate-submit-btn').textContent, 'Dịch tiếp');
  const [first] = await app.uploadTypeset.exportPages();

  fields.get('api-timeout').value = '180';
  await app.handleProcessSubmit(submit);
  assert.deepEqual(attempts, [['first.png', 60], ['middle.png', 60], ['last.png', 60], ['middle.png', 180]]);
  const pages = await app.uploadTypeset.exportPages();
  assert.equal(pages.length, 3);
  assert.equal(pages[0].output, first.output);
  assert.equal(app.editorState.translationJob, null);
});

test('requestStopProcessing pauses multi-page jobs cleanly and setupTranslationSettings applies smart defaults & persistence', async () => {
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

  // 2. Smart default translator: Google Dịch on fresh visit, API Key when key exists, and prefs persistence
  const store = new Map();
  const storage = {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
  };
  const tabEnv = loadFrontend({ localStorage: storage, Event: class Event { constructor(t) { this.type = t; } } });
  tabEnv.app.setupTranslationSettings();
  assert.equal(tabEnv.app.editorState.translationMode, 'free');

  store.set('lilyzono.api.config', JSON.stringify({ provider: 'gemini', apiKey: 'AIzaValidTestKey' }));
  const apiEnv = loadFrontend({ localStorage: storage, Event: class Event { constructor(t) { this.type = t; } } });
  apiEnv.app.setupTranslationSettings();
  assert.equal(apiEnv.app.editorState.translationMode, 'api');

  apiEnv.app.setTranslationMode('jvr');
  assert.equal(apiEnv.fields.get('script-jvr-panel').hidden, false);
  assert.equal(apiEnv.fields.get('script-api-panel').hidden, true);
  assert.equal(JSON.parse(store.get('lilyzono.web.prefs')).mode, 'jvr');
  const reloadEnv = loadFrontend({ localStorage: storage, Event: class Event { constructor(t) { this.type = t; } } });
  reloadEnv.app.setupTranslationSettings();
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
    __lilyzonoSystemFonts: ['arial', 'MY COMIC FONT', 'Consolas', 'consolas', '  Việt Nhật 日本  ', '@Vertical', 'bad"name', '', 2],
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
  assert.ok(available.some(([f, c]) => f === 'Shantell Sans' && c === 'builtin'));
  assert.ok(available.some(([f, c]) => f === 'Patrick Hand' && c === 'builtin'));
  assert.deepEqual(available.filter(([, c]) => c === 'system'), [['Consolas', 'system'], ['Việt Nhật 日本', 'system']]);
  assert.equal(available.filter(([f]) => f.toLowerCase() === 'arial').length, 1);
  assert.equal(available.filter(([f]) => f.toLowerCase() === 'my comic font').length, 1);
  assert.ok(fontStore.has('My Comic Font'));
});

test('the box of a line keeps the size of its balloon after the line is edited', () => {
  const { app } = loadFrontend();
  const room = { left: .2, top: .2, right: .4, bottom: .4 }, balloon = { left: .1, top: .1, right: .5, bottom: .5 };
  const line = { id: 'a', kind: 'dialogue', ja: 'はい', translation: 'Vâng', room, source: room };
  const page = { entries: [line], expandedRooms: new Map([[line, balloon]]) };
  const shown = entry => app.drawnRooms([entry], page)[0].room;
  assert.deepEqual(shown(line), balloon);
  assert.deepEqual(shown({ ...line, translation: 'Ừ', room: { ...room } }), balloon);
  const moved = { ...room, left: .25 };
  assert.deepEqual(shown({ ...line, room: moved }), moved);
  assert.deepEqual(shown({ ...line, id: 'b' }), room);
  assert.deepEqual(app.drawnRooms([line], { entries: [line] })[0].room, room);
});

test('Studio opens in editing; Read and the logo switch the canvas', () => {
  const { app, fields } = loadFrontend();
  const changes = [];
  app.connectStudioReading({ changed: reading => changes.push(reading) });
  app.setupAppMode();
  const [readTab, editTab, logo] = ['mode-read-tab', 'mode-edit-tab', 'brand-home'].map(id => fields.get(id));
  const tabs = () => [readTab.tabIndex, editTab.tabIndex, readTab.getAttribute('aria-selected'), editTab.getAttribute('aria-selected')];
  assert.equal(app.isStudioReading(), false);
  assert.deepEqual(tabs(), [-1, 0, 'false', 'true']);

  readTab.click();
  readTab.click();
  assert.equal(app.isStudioReading(), true);
  assert.deepEqual(tabs(), [0, -1, 'true', 'false']);
  editTab.click();
  assert.equal(app.isStudioReading(), false);
  readTab.click();
  logo.click({ preventDefault() {} });
  assert.equal(app.isStudioReading(), false, 'the logo goes back to editing');
  editTab.keydown({ key: 'ArrowLeft', preventDefault() {} });
  assert.equal(app.isStudioReading(), true);
  assert.deepEqual(changes, [true, false, true, false, true]);

  // The bookshelf covers the pages and leaves Read as it was; whatever opens pages leaves the bookshelf.
  const [workspace, library] = ['workspace', 'library'].map(id => fields.get(id));
  const hidden = () => [workspace.hidden, library.hidden];
  readTab.keydown({ key: 'ArrowLeft', preventDefault() {} });
  assert.deepEqual([app.isLibraryShown(), ...hidden()], [true, true, false]);
  assert.deepEqual(tabs(), [-1, -1, 'false', 'false']);
  app.setStudioReading(true);
  assert.deepEqual([app.isLibraryShown(), ...hidden()], [false, false, true]);
  assert.equal(changes.length, 5);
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
    },
    results,
    () => {},
  );
  assert.equal(providerCalls, 2);
  assert.equal(session.completed, 1);
  assert.equal((await session.exportPages())[0].image, fileB);
});

test('Koharu Studio room-editor & dialogue-inspector: visible boxes, hover sync, inline bubble editor, nudge, Tab, quick style', async () => {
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
      remove() {},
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
    { kind: 'dialogue', ja: 'こんにちは', translation: 'Xin chào', room: { left: 0.1, top: 0.1, right: 0.4, bottom: 0.3 }, style: { size: 40, font: 'Consolas' } },
    { kind: 'dialogue', ja: 'さようなら', translation: 'Tạm biệt', room: { left: 0.5, top: 0.5, right: 0.8, bottom: 0.7 } },
  ];
  let selectedIdx = 0;
  const textEdits = [];
  const sizeNudges = [];
  const visToggles = [];
  const roomChanges = [];
  const image = {
    naturalWidth: 1000,
    naturalHeight: 1400,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 500, height: 700, right: 500, bottom: 700 }),
  };

  const roomEditor = app.setupRoomEditor(image, {
    rooms: () => entries,
    selected: () => selectedIdx,
    choose: idx => { selectedIdx = idx; },
    change: (idx, box, fontSize) => {
      roomChanges.push(fontSize);
      entries[idx].room = box;
      if (fontSize !== undefined) entries[idx].style = { ...entries[idx].style, size: fontSize };
    },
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
  assert.deepEqual(guides.map(guide => findAll(guide, n => n.className === 'lettering-badge')[0].textContent), ['1', '2']);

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

  findAll(popover, n => n.dataset?.action === 'inline_size_inc')[0].dispatch('click');
  assert.deepEqual(sizeNudges, [2]);
  findAll(popover, n => n.dataset?.action === 'inline_visibility')[0].dispatch('click');
  assert.deepEqual(visToggles, [0]);

  popover.dispatch('keydown', { key: 'Escape' });
  assert.equal(popover.hidden, true);

  roomEditor.frame.dispatch('keydown', { key: 'ArrowRight' });
  assert.ok(Math.abs(entries[0].room.left - 0.102) < 1e-6);
  roomEditor.frame.dispatch('keydown', { key: 'ArrowRight', shiftKey: true });
  assert.ok(Math.abs(entries[0].room.left - 0.112) < 1e-6);

  roomEditor.frame.dispatch('keydown', { key: 'Tab' });
  assert.equal(selectedIdx, 1);

  // A box moves with the first press on it, before the editor was open.
  const pointer = (type, x, y) => roomEditor.frame.dispatch(type, {
    button: 0, isPrimary: true, pointerId: 7, pointerType: 'mouse', clientX: x, clientY: y, target: image, altKey: true,
  });
  const started = entries[0].room;
  pointer('pointerdown', 100, 120);
  assert.equal(selectedIdx, 0);
  await new Promise(resolve => setTimeout(resolve, 0));
  pointer('pointermove', 150, 190);
  assert.ok(roomEditor.frame.classList.contains('dragging'));
  pointer('pointerup', 150, 190);
  assert.ok(!roomEditor.frame.classList.contains('dragging'));
  assert.ok(Math.abs(entries[0].room.left - started.left - 0.1) < 1e-6 && Math.abs(entries[0].room.top - started.top - 0.1) < 1e-6);
  const handle = findAll(roomEditor.frame, n => n.dataset?.corner === 'se')[0];
  const initial = { ...entries[0].room };
  const w = initial.right - initial.left;
  const h = initial.bottom - initial.top;
  const resize = (type, x, y, shiftKey) => roomEditor.frame.dispatch(type, {
    button: 0, isPrimary: true, pointerId: 9, pointerType: 'mouse',
    clientX: x * 500, clientY: y * 700, shiftKey, target: handle,
  });
  assert.ok(roomChanges.every(size => size === undefined), 'moving and keyboard nudges do not resize text');
  resize('pointerdown', initial.right, initial.bottom, false);
  resize('pointermove', initial.left + w * 2, initial.bottom, false);
  assert.equal(entries[0].style.size, 40, 'preview does not alter the entry');
  assert.equal(findAll(roomEditor.frame, n => n.textContent === '57 px').length, 1);
  resize('pointerup', initial.left + w * 1.5, initial.top + h * 1.5, true);
  assert.ok(Math.abs(entries[0].room.right - (initial.left + w * 1.5)) < 1e-8);
  assert.ok(Math.abs(entries[0].room.bottom - (initial.top + h * 1.5)) < 1e-8);
  assert.deepEqual(entries[0].style, { size: 60, font: 'Consolas' });
  resize('pointerdown', entries[0].room.right, entries[0].room.bottom, false);
  resize('pointermove', initial.right, initial.bottom, true);
  roomEditor.frame.dispatch('lostpointercapture');
  assert.equal(entries[0].style.size, 60, 'cancel does not commit');
  selectedIdx = 1;
  const auto = { ...entries[1].room };
  resize('pointerdown', auto.right, auto.bottom, false);
  resize('pointerup', auto.right + 0.05, auto.bottom + 0.07, true);
  assert.equal(roomChanges.at(-1), undefined, 'auto-sized text stays automatic');
  assert.equal(entries[1].style, undefined);
  selectedIdx = 0;
  // Let go before the editor has opened: the box is selected and stays where it was.
  roomEditor.deactivate();
  const before = { ...entries[1].room };
  pointer('pointerdown', 350, 420);
  pointer('pointerup', 350, 420);
  await new Promise(resolve => setTimeout(resolve, 0));
  pointer('pointermove', 400, 500);
  assert.equal(selectedIdx, 1);
  assert.deepEqual({ ...entries[1].room }, before);
  // Where two boxes overlap, the selected one is taken.
  entries[1].room = { left: 0.3, top: 0.3, right: 0.5, bottom: 0.4 };
  pointer('pointerdown', 180, 230);
  pointer('pointerup', 180, 230);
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

  const quickBar = findAll(inspector.wrapper, n => n.classList?.contains?.('text-style-bar'));
  const coords = findAll(inspector.wrapper, n => n.classList?.contains?.('dialogue-coords'));
  assert.equal(quickBar.length, 1);
  assert.equal(coords.length, 1);
  assert.equal(coords[0].textContent, '40×20%');

  inspector.setExternalHover(0);
  const listBtns = findAll(inspector.wrapper, n => n.tagName === 'BUTTON' && n.classList?.contains?.('is-hovered'));
  assert.equal(listBtns.length, 1);
  inspector.setExternalHover(-1);
  assert.equal(findAll(inspector.wrapper, n => n.classList?.contains?.('is-hovered')).length, 0);

  const originalRoom = { ...inspector.entries[0].room };
  const enlarged = { ...originalRoom, bottom: 0.6 };
  inspector.changeRoom(0, enlarged, 34);
  assert.equal(inspector.entries[0].style.size, 34);
  assert.equal(inspector.entries[0].room.bottom, 0.6);
  assert.equal(inspector.action('undo'), true);
  assert.equal(inspector.entries[0].style.size, 24);
  assert.deepEqual({ ...inspector.entries[0].room }, originalRoom);
  assert.equal(inspector.action('redo'), true);
  assert.equal(inspector.entries[0].style.size, 34);
  assert.equal(inspector.entries[0].room.bottom, 0.6);
  assert.equal(inspector.action('undo'), true);
  inspector.setEntryTranslation(0, 'Mới');
  assert.equal(inspector.entries[0].translation, 'Mới');
  inspector.nudgeSize(2);
  assert.equal(inspector.entries[0].style?.size, 26);
  const [left] = findAll(inspector.styleBar, n => n.dataset?.align === 'left');
  left.dispatch('click');
  assert.equal(inspector.entries[0].style?.align, 'left');
  assert.equal(left.attributes?.['aria-pressed'] ?? left.getAttribute('aria-pressed'), 'true');
  const [presets] = findAll(inspector.styleBar, n => n.className === 'text-style-preset');
  assert.equal(presets.value, '');
  presets.value = 'shout';
  presets.dispatch('change');
  assert.equal(presets.value, 'shout');
  inspector.nudgeSize(2);
  assert.equal(presets.value, 'shout', 'size is not part of a preset');
  inspector.toggleVisibility(0);
  assert.equal(inspector.entries[0].visible, false);
  inspector.toggleVisibility(0);
  assert.equal(inspector.entries[0].visible, true);
  assert.ok(changes >= 3);

  // The style bar hides the line, and its row in the list shows it again.
  const [hide] = findAll(inspector.styleBar, n => n.dataset?.action === 'typography_visibility');
  const [show] = findAll(inspector.wrapper, n => n.dataset?.action === 'dialogue_show');
  assert.equal(show.hidden, true);
  hide.dispatch('click');
  assert.equal(inspector.entries[0].visible, false);
  assert.deepEqual([show.hidden, hide.getAttribute('aria-pressed')], [false, 'true']);
  show.dispatch('click');
  assert.equal(inspector.entries[0].visible, true);
  assert.deepEqual([show.hidden, hide.getAttribute('aria-pressed')], [true, 'false']);

  // With no line selected, undo and redo change the line and leave it so.
  assert.deepEqual([inspector.canUndo, inspector.canRedo], [true, false]);
  inspector.choose(-1, false, false);
  assert.equal(inspector.selected, -1);
  assert.equal(inspector.action('remove'), false, 'there is nothing to remove');
  assert.equal(inspector.action('undo'), true);
  assert.equal(inspector.entries[0].visible, false);
  assert.deepEqual([inspector.selected, inspector.canRedo], [-1, true]);
  // A line selected in between stays selected.
  inspector.choose(0);
  assert.equal(inspector.action('redo'), true);
  assert.equal(inspector.entries[0].visible, true);
  assert.equal(inspector.selected, 0);
});

for (const [button, stage] of [['translate-submit-btn', 'full'], ['detect-submit-btn', 'detect'], ['clean-submit-btn', 'cleanup'], ['submit-btn', 'typeset']]) {
  test('Studio scope for ' + stage + ': current page, all pages, and preserved other results', async () => {
    const { app, fields } = loadFrontend({
      Worker: mockTranslationWorker(() => []),
      URL: { createObjectURL: file => `blob:${file.name}`, revokeObjectURL() {} },
    });
    const files = ['first.png', 'middle.png', 'last.png'].map(name => new File(['image'], name, { type:'image/png' }));
    Object.assign(app.editorState, { files, translationMode:'local', glossary:'凪 = Nagi\nnot a pair' });
    await app.handleProcessSubmit({ preventDefault() {}, submitter:{id:button} });
    assert.deepEqual(Array.from(await app.uploadTypeset.exportPages(), page=>page.index), [0], 'default scope is one page');
    await app.runEditorProcess({stage, pageIndices:[2]});
    let saved = await app.uploadTypeset.exportPages();
    assert.deepEqual(Array.from(saved, page=>page.index), [0,2]);
    assert.equal(saved[0].image, files[0]);
    assert.equal(saved[1].image, files[2]);
    const preserved = saved[0].output;
    const method = { full: 'append', cleanup: 'appendCleanup', detect: 'appendDetect', typeset: 'appendLettering' }[stage];
    const append = app.uploadTypeset[method];
    const touched = [];
    app.uploadTypeset[method] = (file, ...args) => {
      touched.push(file);
      assert.equal(args[0].instructions, stage === 'full' ? '凪 → Nagi' : undefined, 'only a translator gets the names and terms');
      return append(file, ...args);
    };
    await app.runEditorProcess({stage});
    assert.deepEqual(touched, [files[1]], 'all pages fills the hole without processing either neighbour');
    assert.match(fields.get('status-banner').textContent, /bỏ qua 2 trang/);
    saved = await app.uploadTypeset.exportPages();
    assert.deepEqual(Array.from(saved, page=>page.index), [0,1,2]);
    assert.equal(saved[0].output,preserved, 'unselected page retains rendered result');
    fields.get('process-all-pages').setAttribute('aria-pressed','true');
    await app.handleProcessSubmit({ preventDefault() {}, submitter:{id:button} });
    assert.deepEqual(Array.from(await app.uploadTypeset.exportPages(), page=>page.index), [0,1,2]);
    assert.match(fields.get('status-banner').textContent, /3 trang/);
    assert.equal(fields.get('process-all-pages').disabled,false);
    assert.deepEqual(touched, [files[1]], 'All does not repeat completed work');
    fields.get('process-all-pages').setAttribute('aria-pressed','false');
    await app.handleProcessSubmit({ preventDefault() {}, submitter:{id:button} });
    assert.match(fields.get('status-banner').textContent, /1 trang/);
    assert.equal((await app.uploadTypeset.exportPages()).length,3);
    assert.deepEqual(touched, [files[1], files[0]], 'turning All off reruns the current page');
    touched.length = 0;
    files.push(new File(['new'], 'added.png', { type: 'image/png' }));
    await app.runEditorProcess({stage});
    assert.deepEqual(touched, [files[3]], 'only the added image needs work');
  });
}

test('a JVR load error in page progress uses the UI language and keeps the native detail', async () => {
  const message = 'Không nạp được JVR 7 Lite trong trình duyệt. Kiểm tra mạng, dung lượng trống và bộ nhớ thiết bị. ABORT';
  for (const [language, expected] of [
    ['vi', `Trang 2/3 · ${message}`],
    ['en', 'Page 2/3 · Could not load JVR 7 Lite. Check the connection, free storage and memory. ABORT'],
  ]) {
    const { app, fields } = loadFrontend({ Worker: mockTranslationWorker(() => []), URL });
    const files = ['one.png', 'two.png', 'three.png'].map(name => new File(['image'], name, { type: 'image/png' }));
    Object.assign(app.editorState, { files, translationMode: 'local' });
    app.setUiLanguage(language);
    const attempted = [];
    app.uploadTypeset.append = async file => {
      attempted.push(file);
      throw message;
    };
    await app.runEditorProcess({ stage: 'full', pageIndices: [1] });
    assert.deepEqual(attempted, [files[1]]);
    assert.equal(fields.get('status-banner').textContent, expected, language);
  }
});

test('resuming another step preserves completed output, including pages restored from a project', async () => {
  const { app, fields } = loadFrontend({ Worker: mockTranslationWorker(() => []), URL });
  const files = ['one.png', 'two.png'].map(name => new File(['image'], name, { type: 'image/png' }));
  Object.assign(app.editorState, { files, translationMode: 'local' });
  await app.runEditorProcess({ stage: 'full', pageIndices: [1] });
  await app.runEditorProcess({ stage: 'detect' });
  const saved = await app.uploadTypeset.exportPages();
  assert.deepEqual(Array.from(saved, p => [...p.completedStages]), [['detect'], ['full']]);
  const results = fields.get('local-typeset-results');
  // The page list names the last of these steps, so a scan does not read as a lettered page.
  assert.deepEqual(results.children.map(article => [...app.getPageEditor(article).completedStages]),
    [['detect'], ['detect', 'cleanup', 'typeset', 'full']]);
  await app.uploadTypeset.restore(saved, results, () => {});
  const original = app.uploadTypeset.append;
  const seen = [];
  app.uploadTypeset.append = (image, ...args) => {
    seen.push(image);
    if (seen.length === 1) throw new Error('interrupted');
    return original(image, ...args);
  };
  await app.runEditorProcess({ stage: 'full' });
  assert.match(fields.get('status-banner').textContent, /interrupted/);
  assert.equal((await app.uploadTypeset.exportPages())[0].output, saved[0].output, 'failure preserves the scan');
  await app.runEditorProcess({ stage: 'full' });
  assert.deepEqual(seen, [files[0], files[0]]);
  assert.equal(results.childElementCount, 2);
  const after = await app.uploadTypeset.exportPages();
  assert.equal(after[1].output, saved[1].output);
  assert.ok(after[0].completedStages.includes('full'));
  assert.equal(app.editorState.translationJob, null);
  await app.runEditorProcess({ stage: 'detect', pageIndices: [1] });
  await app.runEditorProcess({ stage: 'full' });
  assert.deepEqual(seen, [files[0], files[0], files[1]], 'a fresh single-page scan invalidates the old translation');
});

for (const [stage, method] of [['full', 'append'], ['detect', 'appendDetect'], ['typeset', 'appendLettering']]) {
  test('All only reruns stale ' + stage + ' pages after layout settings change', async () => {
    const { app, fields } = loadFrontend({ Worker: mockTranslationWorker(() => []), URL });
    const files = ['fresh.png', 'stale.png'].map(name => new File(['image'], name, { type: 'image/png' }));
    Object.assign(app.editorState, { files, translationMode: 'local' });
    await app.runEditorProcess({ stage: 'cleanup' });
    await app.runEditorProcess({ stage });
    const append = app.uploadTypeset[method];
    const touched = [];
    app.uploadTypeset[method] = (file, settings, ...rest) => {
      touched.push([file, settings.sfxMode, settings.cleaned]);
      return append(file, settings, ...rest);
    };

    fields.get('sfx-mode').value = 'remove';
    fields.get('sfx-mode').value = 'keep';
    await app.runEditorProcess({ stage });
    assert.deepEqual(touched, [], 'toggling back without processing preserves completed work');
    fields.get('sfx-mode').value = 'remove';
    await app.runEditorProcess({ stage, pageIndices: [0] });
    await app.runEditorProcess({ stage });
    assert.deepEqual(touched, files.map(file => [file, 'remove', undefined]));
    await app.runEditorProcess({ stage });
    assert.equal(touched.length, 2, 'unchanged All does not repeat work');

    fields.get('sfx-mode').value = 'keep';
    await app.runEditorProcess({ stage: 'cleanup', pageIndices: [1] });
    const [page] = (await app.uploadTypeset.exportPages()).filter(page => page.index === 1);
    assert.deepEqual([...page.completedStages], ['cleanup'], 'a fresh cleanup does not inherit stale completion');
  });
}

test('Ultra does pages of the fast mode again, and the fast mode keeps those of Ultra', async () => {
  const { app, fields } = loadFrontend({ Worker: mockTranslationWorker(() => []), URL });
  const files = ['1.png', '2.png'].map(name => new File(['image'], name, { type: 'image/png' }));
  Object.assign(app.editorState, { files, translationMode: 'local' });
  const append = app.uploadTypeset.append;
  const done = [];
  app.uploadTypeset.append = (file, settings, ...rest) => {
    done.push([file.name, settings.cleanupStrategy === 'fast']);
    return append(file, settings, ...rest);
  };
  fields.set('speed-fast', { checked: true });
  await app.runEditorProcess({ stage: 'full', pageIndices: [0] });
  fields.get('speed-fast').checked = false;
  await app.runEditorProcess({ stage: 'full' });
  fields.get('speed-fast').checked = true;
  await app.runEditorProcess({ stage: 'full' });
  assert.deepEqual(done, [['1.png', true], ['1.png', false], ['2.png', false]]);
});

test('a page that fails does not hold up the others, and two in a row end the run', async () => {
  const { app, fields } = loadFrontend({ URL: { createObjectURL: file => `blob:${file.name}`, revokeObjectURL() {} } });
  const files = ['1.png', '2.png', '3.png', '4.png', '5.png'].map(name => new File(['image'], name, { type: 'image/png' }));
  Object.assign(app.editorState, { translationMode: 'google', files });
  const append = app.uploadTypeset.append;
  const tried = [];
  const broken = new Set(['2.png', '4.png', '5.png']);
  app.uploadTypeset.append = (file, settings, ...rest) => append(file, {
    ...settings,
    async provider() {
      tried.push(file.name);
      if (broken.has(file.name)) throw new Error('refused ' + file.name);
      return { entries: [] };
    },
  }, ...rest);
  const status = () => fields.get('status-banner').textContent;

  await app.runEditorProcess({ stage: 'full' });
  assert.deepEqual(tried, ['1.png', '2.png', '3.png', '4.png', '5.png']);
  assert.match(status(), /5\/5.*refused 5\.png/, 'the second failure in a row is what the run ended with');

  broken.delete('5.png');
  tried.length = 0;
  await app.runEditorProcess({ stage: 'full' });
  assert.deepEqual(tried, ['2.png', '4.png', '5.png'], 'finished pages are not repeated');
  assert.match(status(), /3\/5.*trang 2: .*refused 2\.png.*trang 4: .*refused 4\.png/);

  broken.delete('4.png');
  tried.length = 0;
  await app.runEditorProcess({ stage: 'full' });
  assert.deepEqual(tried, ['2.png', '4.png']);
  assert.match(status(), /4\/5.*trang 2: .*refused 2\.png/);
  assert.equal((await app.uploadTypeset.exportPages()).length, 4);
});

test('skipped pages keep their place in numbered and flat scripts', async () => {
  const { app } = loadFrontend();
  const image = new File(['image'], 'middle.png');
  const region = { kind: 'dialogue', ja: 'あ' };
  const slots = [{ index: 0, skipped: [region] }, { index: 1 }];
  for (const script of [[{ key: 1, lines: ['First'] }, { key: 2, lines: ['Second'] }], [{ key: 0, lines: ['First', 'Second'] }]]) {
    const provider = app.scriptProvider(script, { pageCount: 2, slots });
    assert.equal((await provider(image, () => {}, [region])).entries[0].translation, 'Second');
  }
});

test('single-page lettering uses the original page number for numbered scripts', async () => {
  const { app } = loadFrontend();
  const provide = app.scriptProvider([{key:1,lines:['First']},{key:3,lines:['Third']}], {pageCount:1,pageOffset:2});
  const box = {left:.1,top:.1,right:.8,bottom:.8};
  const result = await provide(new File(['image'],'last.png'),()=>{},[{ja:'原文',kind:'dialogue',source:box,room:box}]);
  assert.equal(result.entries[0].translation,'Third');
});

test('Remove text reruns All after layout settings change and resumes after a failure', async () => {
  let fail = true;
  const cleanupLayouts = [];
  const { app, fields } = loadFrontend({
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
  fields.set('process-all-pages', mockElement());
  fields.get('process-all-pages').setAttribute('aria-pressed', 'true');
  await app.handleProcessSubmit(submit);
  assert.match(fields.get('status-banner').textContent, /OCR failed/);

  fail = false;
  const append = app.uploadTypeset.appendCleanup;
  const touched = [];
  app.uploadTypeset.appendCleanup = (image, settings, ...rest) => {
    touched.push([image, settings.sfxMode, settings.sourceLang, settings.cleaned]);
    return append(image, settings, ...rest);
  };
  for (const [mode, language] of [['keep', 'ja'], ['remove', 'ja'], ['remove', 'ko']]) {
    fields.get('sfx-mode').value = mode;
    fields.get('source-lang').value = language;
    touched.length = 0;
    await app.handleProcessSubmit(submit);
    assert.deepEqual(touched, app.editorState.files.map(file => [file, mode, language, undefined]));
    assert.match(fields.get('status-banner').textContent, /Đã xử lý xóa chữ/);
    assert.equal(fields.get('local-typeset-results').childElementCount, 2);
    await app.handleProcessSubmit(submit);
    assert.match(fields.get('status-banner').textContent, /Không cần xử lý lại/);
    assert.equal(touched.length, 2);
  }
  assert.ok(cleanupLayouts.length >= 6 && cleanupLayouts.every(Boolean));
});

test('Alt and the wheel zoom the page and keep the browser from scrolling', () => {
  const { app } = loadFrontend();
  const element = mockElement();
  let steps = 0;
  let prevented = 0;
  app.altWheelZoom(element, () => ++steps !== 4);
  for (const altKey of [false, true, true, true, true, true]) {
    element.wheel({ altKey, deltaY: 1, preventDefault() { prevented++; } });
  }
  assert.deepEqual([steps, prevented], [5, 4]);
});

test('download attaches the anchor to document.body before clicking and keeps the blob URL alive for 60s', () => {
  const events = [];
  const timers = [];
  const revoked = [];
  const body = {
    append(node) {
      events.push(['append', node.download, node.href, node.hidden]);
    },
  };
  const { app } = loadFrontend({
    URL: {
      createObjectURL() { return 'blob:https://lilyzono.pages.dev/export-1'; },
      revokeObjectURL(url) { revoked.push(url); },
    },
    setTimeout(fn, delay) {
      timers.push({ fn, delay });
      return timers.length;
    },
    document: {
      body,
      createElement(tag) {
        assert.equal(tag, 'a');
        return {
          download: '',
          href: '',
          hidden: false,
          click() { events.push(['click']); },
          remove() { events.push(['remove']); },
        };
      },
    },
  });
  app.download(new Blob(['pdf']), 'lilyzono-manga.pdf');
  assert.deepEqual(events, [
    ['append', 'lilyzono-manga.pdf', 'blob:https://lilyzono.pages.dev/export-1', true],
    ['click'],
    ['remove'],
  ]);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].delay, 60_000);
  assert.deepEqual(revoked, []);
  timers[0].fn();
  assert.deepEqual(revoked, ['blob:https://lilyzono.pages.dev/export-1']);
});

function studioExportHarness(systemFonts) {
  const blobs = new Map();
  const downloads = [];
  const saver = folderSaver();
  let id = 0;
  const model = loadFrontend({
    fetch: saver.fetch,
    URLSearchParams,
    __lilyzonoSystemFonts: systemFonts,
    Worker: mockTranslationWorker(() => []),
    setTimeout: (fn, delay) => setTimeout(fn, delay).unref(),
    URL: {
      createObjectURL(blob) { const url = `blob:export-test-${++id}`; blobs.set(url, blob); return url; },
      revokeObjectURL(url) { blobs.delete(url); },
    },
    document: {
      createElement(tag) {
        if (tag === 'canvas') {
          const canvas = mockCanvas();
          const ctx = {
            canvas, fillRect() {}, clearRect() {}, drawImage() {}, save() {}, restore() {},
            fillText() {}, strokeText() {}, beginPath() {}, rect() {}, clip() {}, translate() {}, rotate() {},
            measureText(text) {
              const width = text.length * 4;
              return { width, actualBoundingBoxAscent: 6, actualBoundingBoxDescent: 2, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width };
            },
            getImageData(_x, _y, w, h) { return { data: new Uint8ClampedArray(w * h * 4).fill(255) }; },
          };
          canvas.getContext = () => ctx;
          return canvas;
        }
        return Object.assign(mockElement(), { dataset: {}, click() {
          if (this.download) downloads.push({ filename: this.download, blob: blobs.get(this.href) });
        } });
      },
    },
  });
  const { app, fields } = model;
  const element = name => Object.assign(mockElement(), { id: name });
  const progress = element('status-progress');
  const progressBar = { ...element('status-progress-bar'), style: { width: '0%' } };
  progress.hidden = true;
  const controls = ['png', 'psd', 'pdf', 'lzp'].map(format => ({ dataset: { format } }));
  fields.set('status-progress', progress);
  fields.set('status-progress-bar', progressBar);
  fields.set('local-typeset-exports', { ...element('local-typeset-exports'), querySelectorAll: () => controls });
  app.setupTranslationSettings();
  const accept = app.setupDropzone();
  const get = name => fields.get(name);
  const click = format => get('local-typeset-exports').click({ target: { dataset: { format } } });
  return { ...model, get, accept, click, progress, progressBar, controls, downloads, saver };
}
const savedNames = saver => [...saver.saved.at(-1).files.keys()];

async function zipMemberNames(blob) {
  const bytes = Buffer.from(await blob.arrayBuffer());
  const eocd = bytes.length - 22;
  assert.equal(bytes.readUInt32LE(eocd), 0x06054b50);
  let offset = bytes.readUInt32LE(eocd + 16);
  return Array.from({ length: bytes.readUInt16LE(eocd + 10) }, () => {
    assert.equal(bytes.readUInt32LE(offset), 0x02014b50);
    const nameLength = bytes.readUInt16LE(offset + 28);
    const extra = bytes.readUInt16LE(offset + 30);
    const comment = bytes.readUInt16LE(offset + 32);
    const name = bytes.toString('utf8', offset + 46, offset + 46 + nameLength);
    offset += 46 + nameLength + extra + comment;
    return name;
  });
}

function firstIn(node, predicate) {
  if (predicate(node)) return node;
  for (const child of node.children ?? []) {
    const found = firstIn(child, predicate);
    if (found) return found;
  }
}

function typeManualLine(editor, text) {
  firstIn(editor.inspector, el => el.dataset?.action === 'dialogue_add').click();
  const input = firstIn(editor.inspector, el => el.className === 'dialogue-translation');
  input.value = text;
  input.input();
}

test('Studio uses an installed font in the picker and saves only its family in LZP', async () => {
  for (const absent of [undefined, [], 'not an array']) {
    const { app } = loadFrontend({ __lilyzonoSystemFonts: absent });
    assert.ok(app.listAvailableFonts().length > 0);
    assert.ok(app.listAvailableFonts().every(font => font.category !== 'system'));
  }
  const { app, get, accept, click, downloads } = studioExportHarness(['Consolas']);
  await accept([new File(['image'], 'font-test.png', { type: 'image/png' })]);
  assert.equal(await app.openManualPage(app.editorState.files, 0), true);
  const editor = app.getPageEditor(get('local-typeset-results').children[0]);
  typeManualLine(editor, 'Font test');
  const picker = firstIn(editor.styleBar, el => el.className === 'font-quick-select');
  assert.ok(picker.children.some(option => option.value === 'Consolas' && option.textContent === 'Consolas · Font trên máy'));
  picker.value = 'Consolas';
  picker.change();
  assert.equal(editor.dialogueEntries[0].style.font, 'Consolas');
  await click('lzp');
  const saved = downloads.at(-1);
  assert.equal(saved.filename, 'lilyzono.lzp');
  const members = await zipMemberNames(saved.blob);
  assert.ok(members.includes('project.json'));
  assert.ok(members.every(name => !/\.(?:tt[fc]|otf|woff2?)$/i.test(name)));
  await app.openProjectFile(new File([saved.blob], saved.filename));
  assert.equal((await app.uploadTypeset.exportPages())[0].entries[0].style.font, 'Consolas');
});

for (const manualFirst of [true, false]) {
  test(`PNG folder and LZP include all Studio pages (manual ${manualFirst ? 'first' : 'last'})`, async () => {
    const { app, get, accept, click, downloads, saver } = studioExportHarness();
    const files = ['one.png', 'two.png', 'unopened.png'].map(name => new File(['image'], name, { type: 'image/png' }));
    await accept(files);
    app.editorState.translationMode = 'local';
    const openManual = () => app.openManualPage(app.editorState.files, 1);
    const auto = () => app.runEditorProcess({ stage: 'full', pageIndices: [0] });
    const results = get('local-typeset-results');
    const getManual = () => results.children.map(app.getPageEditor).find(editor => editor.index === 1);
    let manual;
    if (manualFirst) {
      assert.equal(await openManual(), true);
      manual = getManual();
      typeManualLine(manual, 'My manual edit');
      await auto();
    } else {
      await auto();
      assert.equal(await openManual(), true);
      manual = getManual();
      typeManualLine(manual, 'My manual edit');
    }
    assert.equal(await openManual(), true);
    assert.equal(getManual(), manual, 'keep the original editor and its undo history');
    assert.equal(results.children.length, 2, get('status-banner').textContent);
    app.setupSharedTranslationSettings();
    get('sfx-mode').value = 'remove';
    get('sfx-mode').change();
    get('source-lang').value = 'ko';
    get('reading-order').value = 'ltr';
    get('source-lang').change();
    assert.equal(getManual(), manual, 'setting changes leave the manually edited page open');
    await auto();
    assert.equal((await app.uploadTypeset.exportPages())[0].sourceLang, 'ko');
    assert.equal(manual.travel('undo'), true);
    assert.equal(manual.travel('redo'), true);
    await click('png');
    assert.deepEqual(savedNames(saver), ['one.png', 'two.png', 'unopened.png']);
    await get('local-download-text').click();
    assert.match(await downloads.at(-1).blob.text(), /two\.png[\s\S]*My manual edit/);
    await click('lzp');
    const project = downloads.at(-1);
    assert.equal(project.filename, 'lilyzono.lzp');
    const originalFiles = app.editorState.files.slice();
    await app.openProjectFile(new File([project.blob], project.filename));
    assert.match(get('status-banner').textContent, /Đã mở 3 trang/);
    const restored = await app.uploadTypeset.exportPages();
    assert.deepEqual(Array.from(restored, page => [page.index, page.image.name]), [[0, 'one.png'], [1, 'two.png'], [2, 'unopened.png']]);
    assert.ok(restored.every(page => !originalFiles.includes(page.image)));
    assert.equal(restored[0].sourceLang, 'ko', 'the source language survives saving and reopening');
    assert.equal(restored[1].entries[0].translation, 'My manual edit');
    assert.equal(app.closeEditorPage(app.editorState.files, 0), true);
    await click('png');
    assert.deepEqual(savedNames(saver), ['two.png', 'unopened.png']);
    assert.equal(app.closeEditorPage(app.editorState.files, 0), true);
    assert.equal(app.closeEditorPage(app.editorState.files, 0), true);
    await accept([new File(['image'], 'next.png', { type: 'image/png' })]);
    await app.openManualPage(app.editorState.files, 0);
    await click('png');
    assert.deepEqual(savedNames(saver), ['next.png']);
  });
}

test('a script stops at the page that fails, since its lines follow the pages in order', async () => {
  const { app, fields } = loadFrontend({ URL: { createObjectURL: file => `blob:${file.name}`, revokeObjectURL() {} } });
  const files = ['1.png', '2.png', '3.png'].map(name => new File(['image'], name, { type: 'image/png' }));
  Object.assign(app.editorState, { translationMode: 'file', files });
  fields.set('translation-text', Object.assign(mockElement(), { value: 'một\nhai\nba' }));
  const append = app.uploadTypeset.append;
  const tried = [];
  app.uploadTypeset.append = (file, settings, ...rest) => {
    tried.push(file.name);
    if (file.name === '2.png') throw new Error('unreadable');
    return append(file, { ...settings, async provider() { return { entries: [] }; } }, ...rest);
  };
  await app.runEditorProcess({ stage: 'full' });
  assert.deepEqual(tried, ['1.png', '2.png']);
  assert.match(fields.get('status-banner').textContent, /2\/3.*unreadable/);

  // The failed page may have had its lines already. It asks for them again, before the page after it.
  const clearPending = app.uploadTypeset.clearPending;
  let cleared = 0;
  app.uploadTypeset.clearPending = () => { cleared++; clearPending(); };
  await app.runEditorProcess({ stage: 'full' });
  assert.equal(cleared, 1);
});

test('a line typed on a scanned page does not have it scanned again', async () => {
  const { app, get, accept } = studioExportHarness();
  await accept([new File(['image'], '1.png', { type: 'image/png' })]);
  await app.runEditorProcess({ stage: 'detect' });
  typeManualLine(app.getPageEditor(get('local-typeset-results').children[0]), 'Tự gõ');
  const append = app.uploadTypeset.append;
  const drafts = [];
  app.uploadTypeset.append = (file, settings, ...rest) => {
    drafts.push(Boolean(settings.draft));
    return append(file, { ...settings, async provider(_image, _progress, known) { return { entries: known ?? [] }; } }, ...rest);
  };
  await app.runEditorProcess({ stage: 'full', pageIndices: [0] });
  await app.runEditorProcess({ stage: 'full', pageIndices: [0] });
  assert.deepEqual(drafts, [true, false], 'only a page that was translated before starts afresh');
});

test('the OCR project takes the pages as they are and scans only the rest', async () => {
  const { app, get, accept, downloads } = studioExportHarness();
  await accept(['1.png', '2.png', '3.png'].map(name => new File(['image'], name, { type: 'image/png' })));
  await app.runEditorProcess({ stage: 'detect', pageIndices: [0] });
  const editor = app.getPageEditor(get('local-typeset-results').children[0]);
  typeManualLine(editor, 'Đã dịch');
  editor.dialogueEntries[0].ja = '直した';
  const detect = app.uploadTypeset.appendDetect;
  const scanned = [];
  let broken = true;
  app.uploadTypeset.appendDetect = (file, ...rest) => {
    scanned.push(file.name);
    if (broken && file.name === '2.png') throw new Error('unreadable');
    return detect(file, ...rest);
  };
  const exported = async () => {
    await app.exportOcrProject();
    const { filename, blob } = downloads.at(-1);
    assert.equal(filename, 'lilyzono-ocr.lzp');
    return app.readProject(new File([blob], filename));
  };

  let project = await exported();
  assert.deepEqual(scanned, ['2.png', '3.png'], 'the first page is not scanned again');
  assert.deepEqual(Array.from(project.pages, page => page.image.name), ['1.png', '3.png']);
  assert.deepEqual(Array.from(project.pages[0].entries, ({ ja, translation }) => [ja, translation]), [['直した', '']]);
  assert.match(get('status-banner').textContent, /2 trang.*Còn 1 trang/);
  assert.equal(app.editorState.processing, false);
  assert.equal(editor.dialogueEntries[0].translation, 'Đã dịch', 'Studio keeps the translation');

  broken = false;
  scanned.length = 0;
  project = await exported();
  assert.deepEqual(scanned, ['2.png']);
  assert.equal(project.pages.length, 3);

  // Other settings do not have the pages scanned again, which would replace them.
  scanned.length = 0;
  get('sfx-mode').value = 'keep';
  get('source-lang').value = 'ko';
  project = await exported();
  assert.deepEqual(scanned, []);
  assert.equal(project.pages.length, 3);
  assert.equal(editor.dialogueEntries[0].translation, 'Đã dịch');
});

test('the OCR project scans a page that was only opened, and says when there is nothing to export', async () => {
  const { app, get, accept, downloads } = studioExportHarness();
  await accept(['1.png', '2.png'].map(name => new File(['image'], name, { type: 'image/png' })));
  get('sfx-mode').value = 'keep';
  await app.openManualPage(app.editorState.files, 0);
  const detect = app.uploadTypeset.appendDetect;
  const scanned = [];
  app.uploadTypeset.appendDetect = (file, ...rest) => { scanned.push(file.name); return detect(file, ...rest); };
  const running = app.exportOcrProject();
  assert.equal(app.editorState.processing, true, 'nothing else can start meanwhile');
  await running;
  assert.deepEqual(scanned, ['1.png', '2.png']);
  assert.equal(downloads.length, 1);
  assert.equal(app.editorState.processing, false);

  // Lettered by hand: a scan would replace the page, and it has no original text.
  const byHand = studioExportHarness();
  await byHand.accept([new File(['image'], '1.png', { type: 'image/png' })]);
  await byHand.app.openManualPage(byHand.app.editorState.files, 0);
  const editor = byHand.app.getPageEditor(byHand.get('local-typeset-results').children[0]);
  typeManualLine(editor, 'Tự gõ');
  await byHand.app.exportOcrProject();
  assert.equal(byHand.downloads.length, 0);
  assert.match(byHand.get('status-banner').textContent, /Chưa trang nào có chữ gốc/);
  assert.equal(editor.dialogueEntries[0].translation, 'Tự gõ');
  assert.equal(byHand.app.editorState.processing, false);
});

test('the OCR project does not scan pages of older projects or pages cleaned with other settings', async () => {
  const { app, get, accept, downloads } = studioExportHarness();
  await accept(['1.png', '2.png', '3.png'].map(name => new File(['image'], name, { type: 'image/png' })));
  await app.runEditorProcess({ stage: 'detect', pageIndices: [2] });
  await app.runEditorProcess({ stage: 'cleanup', pageIndices: [0] });
  await app.runEditorProcess({ stage: 'cleanup', pageIndices: [1] });
  const pages = await app.uploadTypeset.exportPages();
  app.uploadTypeset.exportPages = async () => pages;
  const at = index => pages.find(page => page.index === index);
  // Lettered from a script in a version that did not record the steps: no original text, a translation in the found box.
  const bounds = { left: 0.1, top: 0.1, right: 0.3, bottom: 0.3 };
  at(0).completedStages = undefined;
  at(0).script = true;
  at(0).entries = [{ ja: '', translation: 'Theo kịch bản', kind: 'dialogue', source: bounds, room: bounds, layoutModel: 'koharu-highres' }];
  const prepareScans = app.uploadTypeset.prepareScans;
  app.uploadTypeset.prepareScans = async settings => new Map([...await prepareScans(settings), [at(0).image, { entries: at(0).entries }]]);
  const scanned = [];
  app.uploadTypeset.appendDetect = file => { scanned.push(file.name); };
  get('source-lang').value = 'ko';
  await app.exportOcrProject();
  assert.deepEqual(scanned, []);
  assert.equal(downloads.length, 1);
  assert.match(get('status-banner').textContent, /1 trang.*Còn 2 trang/);
});

test('All protects hand edits on stale automatic pages', async () => {
  const { app, get, accept } = studioExportHarness();
  await accept(['edited.png', 'untouched.png'].map(name => new File(['image'], name, { type: 'image/png' })));
  app.editorState.translationMode = 'local';
  await app.runEditorProcess({ stage: 'full' });
  const editorAt = index => get('local-typeset-results').children.map(app.getPageEditor).find(editor => editor.index === index);
  const edited = editorAt(0);
  typeManualLine(edited, 'Keep my edit');

  get('sfx-mode').value = 'remove';
  for (const stage of ['full', 'detect', 'cleanup', 'typeset']) {
    const before = editorAt(1);
    await app.runEditorProcess({ stage });
    assert.equal(editorAt(0), edited);
    assert.match(get('status-banner').textContent, /Đã giữ chỉnh sửa trên 1 trang/);
    assert.notEqual(editorAt(1), before, `${stage} still processes the untouched page`);
    get('source-lang').value = get('source-lang').value === 'ko' ? 'zh' : 'ko';
  }
  assert.equal(edited.dialogueEntries[0].translation, 'Keep my edit');
  assert.equal(edited.travel('undo'), true);
  assert.equal(edited.travel('redo'), true);
  await app.runEditorProcess({ stage: 'full', pageIndices: [0] });
  assert.notEqual(editorAt(0), edited, 'an explicit page action can replace the old result');
});

test('Studio reports an empty export and ignores whitespace-only dialogue', async () => {
  const { app, get, accept, click, downloads } = studioExportHarness();
  await click('lzp');
  assert.match(get('status-banner').textContent, /Chưa có trang/);
  await accept([new File(['image'], 'blank.png', { type: 'image/png' })]);
  await app.openManualPage(app.editorState.files, 0);
  const editor = app.getPageEditor(get('local-typeset-results').children[0]);
  typeManualLine(editor, '   ');
  app.setUiLanguage('en');
  await get('local-download-text').click();
  assert.equal(get('status-banner').textContent, 'There is no text to export.');
  assert.equal(downloads.length, 0);
  assert.equal(get('local-download-text').disabled, false);
});

test('Studio keeps page stems for direct downloads and resolves folder collisions on Windows', async () => {
  const { app, accept, click, downloads, get, saver } = studioExportHarness();
  await accept([
    new File(['image'], '0007.v2.jfif', { type: 'image/jpeg' }),
    ...['Cover.png', 'cover.webp', 'NUL.png'].map(name => new File(['image'], name, { type: 'image/png' })),
  ]);
  await app.openManualPage(app.editorState.files, 0);
  for (const format of ['png', 'psd']) {
    const button = firstIn(get('local-typeset-results'), el => el.dataset?.action === `page_export_${format}`);
    await button.click();
    assert.equal(downloads.at(-1).filename, `0007.v2.${format}`);
    await click(format);
    assert.deepEqual(savedNames(saver), ['0007.v2', 'Cover', 'cover (2)', '_NUL'].map(name => `${name}.${format}`));
  }
});

test('an export holds every page, also those no step was used on', async () => {
  const { app, accept, click, downloads, get, saver } = studioExportHarness();
  const files = ['1.png', '2.jpg', '3.png', '4.png'].map(name => new File([`raw ${name}`], name, { type: name.endsWith('jpg') ? 'image/jpeg' : 'image/png' }));
  await accept(files);
  await app.runEditorProcess({ stage: 'detect', pageIndices: [2] });
  for (const format of ['png', 'psd']) {
    await click(format);
    const { name, files: written } = saver.saved.at(-1);
    assert.equal(name, `lilyzono-${format}`);
    assert.equal(get('status-banner').textContent, `Đã lưu vào thư mục D:\\Downloads\\lilyzono-${format}`);
    assert.equal(get('open-saved-folder').hidden, false);
    assert.deepEqual([...written.keys()], ['1', '2', '3', '4'].map(name => `${name}.${format}`));
    if (format === 'png') {
      assert.deepEqual(['1.png', '4.png'].map(name => written.get(name).toString()), ['raw 1.png', 'raw 4.png'], 'an untouched PNG stays as it is');
      assert.ok(!written.get('2.png').includes('raw 2.jpg'), 'other pictures become PNG');
    }
  }
  assert.equal(downloads.length, 0);
  await click('pdf');
  assert.equal(downloads.at(-1).filename, 'lilyzono-manga.pdf', get('status-banner').textContent);
  assert.equal(get('open-saved-folder').hidden, true, 'belongs to the last message only');
  assert.match(Buffer.from(await downloads.at(-1).blob.arrayBuffer()).toString('latin1'), /\/Count 4\b/);

  await click('lzp');
  assert.equal(app.uploadTypeset.completed, 1, 'an export opens no page');
  await app.openProjectFile(new File([downloads.at(-1).blob], 'lilyzono.lzp'));
  assert.deepEqual(Array.from(app.editorState.files, file => file.name), files.map(file => file.name));
  // The pages that were not touched are still open for the steps.
  const scanned = [];
  const detect = app.uploadTypeset.appendDetect;
  app.uploadTypeset.appendDetect = (file, ...rest) => { scanned.push(file.name); return detect(file, ...rest); };
  await app.runEditorProcess({ stage: 'detect' });
  assert.deepEqual(scanned, ['1.png', '2.jpg', '4.png']);
});

test('Studio disables exports during jobs and never shows completion before packing finishes', async () => {
  const { app, get, accept, click, progress, progressBar, controls, downloads, saver } = studioExportHarness();
  await accept([new File(['image'], 'one.png', { type: 'image/png' })]);
  await app.openManualPage(app.editorState.files, 0);
  app.setUiLanguage('en');
  const text = get('local-download-text');
  const banner = get('status-banner');
  app.setProcessing(true);
  banner.textContent = 'Other job in progress';
  await click('png');
  await text.click();
  assert.equal(banner.textContent, 'Other job in progress');
  assert.ok(text.disabled && controls.every(button => button.disabled));
  assert.equal(downloads.length, 0);
  app.setProcessing(false);

  const original = app.uploadTypeset.savePages;
  let waiting;
  const gate = new Promise((_, reject) => { waiting = reject; });
  app.uploadTypeset.savePages = (_format, report) => { report('Saving page 1/1…'); return gate; };
  const job = click('png');
  assert.equal(progress.hidden, false);
  assert.notEqual(progressBar.style.width, '100%');
  assert.equal(banner.textContent, 'Saving page 1/1…');
  assert.ok(text.disabled && controls.every(button => button.disabled));
  await click('lzp');
  await text.click();
  assert.equal(banner.textContent, 'Saving page 1/1…');
  waiting(new Error('Test export failure'));
  await job;
  assert.match(banner.textContent, /Test export failure/);
  assert.equal(progress.hidden, true);
  assert.ok(!text.disabled && controls.every(button => !button.disabled));

  const messages = [];
  app.uploadTypeset.savePages = (format, report) => original(format, message => {
    messages.push(message);
    report(message);
    assert.notEqual(progressBar.style.width, '100%');
  });
  await click('png');
  assert.deepEqual(messages, ['Saving page 1/1…']);
  assert.match(banner.textContent, /^Saved to the folder .*lilyzono-png$/);
  assert.equal(downloads.length, 0);
  saver.onWrite = () => 'The disk is full.';
  await click('png');
  assert.equal(banner.textContent, 'Could not save: The disk is full.');
  assert.equal(get('open-saved-folder').hidden, true);
  assert.equal(saver.discarded, 1);
});
