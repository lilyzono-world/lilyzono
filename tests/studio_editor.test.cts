const assert = require('node:assert/strict');
const { join } = require('node:path');
const { test } = require('node:test');
const { mockElement, mockTranslationWorker, loadFrontend } = require('./helpers/frontend-harness.cts');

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
  assert.match(fields.get('status-banner').textContent, /2\/2.*Không tải/);
  assert.equal(fields.get('translate-submit-btn').textContent, 'Dịch tiếp');

  await app.handleProcessSubmit(submit);
  assert.equal(fields.get('local-typeset-results').childElementCount, 2);
  assert.equal(fields.get('translate-submit-btn').disabled, false);
  assert.deepEqual(read, [files[0].name, files[1].name, files[1].name]);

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
  assert.equal(app.vietnameseFallbackFont('sfx'), 'Bangers');
  assert.equal(app.vietnameseFallbackFont('square'), 'Be Vietnam Pro');
  assert.equal(app.vietnameseFallbackFont('normal'), 'Shantell Sans');

  await app.removeCustomFont('My Comic Font');
  assert.equal(addedFaces.has('My Comic Font'), false);
  assert.equal(fontStore.has('My Comic Font'), false);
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

test('Read in Studio never opens the library, and leaves it for the open pages', () => {
  const { app, fields } = loadFrontend({ document: { body: { dataset: {} } } });
  let pages = 0;
  const changes = [];
  app.connectStudioReading({ hasPages: () => pages > 0, changed: reading => changes.push(reading) });
  app.setupAppMode();
  const [readTab, editTab, workspace] = ['mode-read-tab', 'mode-edit-tab', 'workspace'].map(id => fields.get(id));

  editTab.click();
  readTab.click();
  assert.equal(app.getAppMode(), 'edit', 'no pages: still Studio');
  assert.equal(app.isStudioReading(), true);

  app.setAppMode('read');
  readTab.click();
  assert.equal(app.getAppMode(), 'read', 'in the library without open pages there is nothing to go back to');

  pages = 2;
  fields.set('chapter-reader', Object.assign(mockElement(), { hidden: false }));
  readTab.click();
  assert.equal(app.getAppMode(), 'read', 'a chapter being read stays open');
  fields.get('chapter-reader').hidden = true;
  readTab.click();
  assert.equal(app.getAppMode(), 'edit');
  assert.equal(app.isStudioReading(), true);
  assert.equal(workspace.hidden, false);
  assert.equal(readTab.tabIndex, 0);
  assert.equal(editTab.tabIndex, -1);

  editTab.click();
  assert.equal(app.isStudioReading(), false);
  readTab.click();
  app.setAppMode('read');
  assert.equal(app.getAppMode(), 'read', 'what the logo does: the library');
  assert.equal(app.isStudioReading(), false);
  assert.deepEqual(changes, [true, false, true, false, true, false]);
});

test('Studio and sample deep links open the editor without claiming unrelated hash routes', () => {
  for (const [hash, mode] of [['#studio', 'edit'], ['#studio-demo', 'edit'], ['#studio-not-a-route', 'read']]) {
    const env = loadFrontend({}, 'localhost', `http://localhost/${hash}`);
    env.app.setupAppMode();
    assert.equal(env.app.getAppMode(), mode, hash);
    assert.equal(env.fields.get('workspace').hidden, mode !== 'edit', hash);
  }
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
