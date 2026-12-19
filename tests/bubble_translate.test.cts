const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const readerModule = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/reader-core.wasm')));
const bundle = bundleFrontend(`
  export { setupBubbleTranslation } from './raw/bubble-translate.js';
  export { readBubbleSettings, translateBubbleText } from './raw/bubble-provider.js';
  export { bubbleImageRect, bubblePoint } from './raw/bubble-geometry.js';
  export { setReaderCore } from './raw/reader-wasm.js';
  export { setUiLanguage } from './i18n.js';
`);

const flush = () => new Promise(resolve => setImmediate(resolve));
const bounds = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });

class Target {
  listeners = {};
  addEventListener(type, fn, options) {
    (this.listeners[type] ??= []).push({ fn, capture: options === true || Boolean(options?.capture) });
  }
}

function event(target, type, extras = {}) {
  const e = {
    target, type, defaultPrevented: false, stopped: false,
    preventDefault() { this.defaultPrevented = true; },
    stopImmediatePropagation() { this.stopped = true; },
    ...extras,
  };
  const path = [];
  for (let node = target; node; node = node.parentElement) path.push(node);
  const dispatch = (nodes, capture) => {
    for (const node of nodes) {
      for (const listener of node.listeners[type] ?? []) {
        if (e.stopped) return;
        if (listener.capture === capture) listener.fn(e);
      }
    }
  };
  dispatch([...path].reverse(), true);
  dispatch(path, false);
  return e;
}

class Element extends Target {
  attributes = new Map();
  children = [];
  dataset = {};
  style = {};
  className = '';
  textContent = '';
  classList = { contains: name => this.className.split(/\s+/).includes(name) };

  constructor(doc, tag) {
    super();
    this.ownerDocument = doc;
    this.tagName = tag.toUpperCase();
  }
  *descendants() {
    for (const child of this.children) {
      yield child;
      yield* child.descendants();
    }
  }
  append(...children) {
    for (const child of children) {
      child.parentElement = this;
      this.children.push(child);
    }
    this.ownerDocument.emitMutation({ type: 'childList', target: this });
  }
  replaceChildren(...children) {
    for (const child of this.children) child.parentElement = null;
    this.children = [];
    this.append(...children);
  }
  querySelector() {
    return [...this.descendants()].find(node => node.tagName === 'IMG' && !node.hidden &&
      node.getAttribute('src')?.startsWith('blob:') && node.parentElement.classList.contains('chapter-page-view') &&
      node.parentElement.parentElement?.classList.contains('chapter-page') && !node.parentElement.parentElement.hidden) ?? null;
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    this.ownerDocument.emitMutation({ type: 'attributes', attributeName: name, target: this });
  }
  removeAttribute(name) {
    if (this.attributes.delete(name)) this.ownerDocument.emitMutation({ type: 'attributes', attributeName: name, target: this });
  }
  hasAttribute(name) { return this.attributes.has(name); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  set hidden(value) { if (value) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
  get hidden() { return this.hasAttribute('hidden'); }
  click() { return event(this, 'click', { detail: 0 }); }
  focus() { this.ownerDocument.activeElement = this; }
  getBoundingClientRect() { return this.rect ?? bounds(0, 0, 0, 0); }
  setPointerCapture(id) { this.capture = id; }
  hasPointerCapture(id) { return this.capture === id; }
  releasePointerCapture() { this.capture = undefined; }
}

function fixture(mode = 'free') {
  const draws = [];
  const requests = [];
  const workers = [];
  const watchers = [];
  class MockObserver {
    records = [];
    targets = [];
    constructor(callback) { this.callback = callback; watchers.push(this); }
    observe(node, options) { this.targets.push({ node, options }); }
  }
  class MockWorker {
    messages = [];
    constructor(url) { this.url = url; workers.push(this); }
    postMessage(message) { this.messages.push(message); }
    reply(data) { this.onmessage?.({ data }); }
    terminate() { this.terminated = true; }
  }
  const window = Object.assign(new Target(), { innerWidth: 800, innerHeight: 800, location: new URL('https://reader.example.invalid/') });
  const document = Object.assign(new Target(), {
    defaultView: window,
    emitMutation(record) {
      for (const watcher of watchers) {
        const received = watcher.targets.some(({ node, options }) => {
          if (record.type === 'attributes' && (!options.attributes || !options.attributeFilter.includes(record.attributeName))) return false;
          if (record.type === 'childList' && !options.childList) return false;
          for (let el = record.target; el; el = options.subtree ? el.parentElement : null) {
            if (el === node) return true;
          }
          return false;
        });
        if (!received) continue;
        if (!watcher.records.length) queueMicrotask(() => watcher.callback(watcher.records.splice(0)));
        watcher.records.push(record);
      }
    },
    createElement(tag) {
      const el = new Element(this, tag);
      if (tag === 'canvas') {
        el.getContext = () => ({ fillRect() {}, drawImage: (...args) => draws.push(args) });
        el.toBlob = callback => callback(new Blob([`crop:${el.width}x${el.height}`], { type: 'image/png' }));
      }
      return el;
    },
    getElementById(id) { return [...this.documentElement.descendants()].find(el => el.id === id) ?? null; },
  });
  document.documentElement = document.createElement('html');
  document.documentElement.parentElement = document;
  const node = (tag, parent, id, className = '') => {
    const el = document.createElement(tag);
    el.id = id;
    el.className = className;
    parent.append(el);
    return el;
  };
  const root = node('div', document.documentElement, 'reader-view');
  const section = node('section', root, 'chapter-reader');
  const sheet = node('div', section, 'chapter-reader-controls');
  const next = node('button', section, 'chapter-reader-next');
  const pages = node('div', section, 'chapter-reader-pages');
  const figure = node('figure', pages, 'fixture-page', 'chapter-page');
  const view = node('div', figure, 'fixture-view', 'chapter-page-view');
  const image = node('img', view, 'fixture-image');
  image.rect = view.rect = bounds(100, 100, 400, 600);
  Object.assign(image, { currentSrc: 'blob:local-original', complete: true, naturalWidth: 1000, naturalHeight: 1500 });
  image.setAttribute('src', 'blob:local-original');
  for (const [id, value] of Object.entries({
    'raw-translation-provider': mode, 'raw-target': 'en', 'source-lang': 'ja', 'reading-order': 'rtl',
    'api-provider': 'openai', 'api-model': 'fixture-model', 'api-key': 'unit-test-key',
    'raw-translation-guide': 'chapter context that must not be sent',
  })) node('input', root, id).value = value;
  node('input', root, 'reader-api-send-image').checked = true;
  node('input', root, 'reader-api-chapter-prepass').checked = true;
  const env = {
    document, window, URL, URLSearchParams, Blob, AbortController, TextEncoder, TextDecoder,
    Worker: MockWorker, MutationObserver: MockObserver, clearTimeout,
    setTimeout: (...args) => setTimeout(...args).unref(),
    fetch(url, init) {
      return new Promise(resolve => requests.push({ url: String(url), init,
        answer: (data, status = 200) => resolve({ ok: status === 200, status, json: async () => data }),
      }));
    },
  };
  runInNewContext(bundle, env);
  const api = env.frontend;
  api.setReaderCore(new WebAssembly.Instance(readerModule, {}).exports);
  api.setupBubbleTranslation();
  const by = name => document.getElementById(`reader-bubble-${name}`);
  const pointer = (type, x, y, pointerType = 'mouse', target = image) => event(target, type, {
    button: 0, pointerId: 1, pointerType, isPrimary: true, clientX: x, clientY: y,
  });
  const drag = async (x, y, xx, yy) => {
    pointer('pointerdown', x, y);
    pointer('pointermove', xx, yy);
    pointer('pointerup', xx, yy);
    await flush();
  };
  return { api, by, document, section, sheet, pages, next, view, figure, image, window, pointer, drag, draws, requests, workers };
}

test('mounts once, starts dormant, and does not consume normal reader input', () => {
  const f = fixture();
  f.api.setupBubbleTranslation();
  assert.deepEqual(f.sheet.children, [f.by('toggle')]);
  assert.equal(f.by('toggle').textContent, 'Dịch bóng thoại');
  assert.equal(f.by('overlay').hidden, true);
  assert.equal(f.pointer('pointerdown', 300, 400).defaultPrevented, false);
  assert.equal(event(f.image, 'touchstart', { touches: [{ clientX: 300, clientY: 400 }] }).stopped, false);
  assert.deepEqual(f.draws, []);
  assert.deepEqual(f.workers, []);
  assert.deepEqual(f.requests, []);
  const tracking = [...f.section.descendants()].filter(el => el.id?.startsWith('reader-bubble-') && el.tagName === 'BUTTON').map(el => el.dataset.gaButton);
  assert.equal(tracking.length, 4);
  assert.equal(new Set(tracking).size, tracking.length);
  for (const name of tracking) assert.match(name, /^[a-z][a-z0-9_]{0,23}$/);
});

test('touch tap uses a bounded local lookup and OCRs only the hit before optional Google submission', async () => {
  const f = fixture();
  f.by('toggle').click();
  assert.equal(f.section.hasAttribute('data-bubble-selecting'), true);
  assert.equal(f.pointer('pointerdown', 300, 400, 'touch').defaultPrevented, true);
  assert.equal(event(f.image, 'touchstart', { touches: [{ clientX: 300, clientY: 400 }] }).stopped, true);
  f.pointer('pointerup', 300, 400, 'touch');
  assert.equal(event(f.image, 'touchend', { touches: [] }).stopped, true);
  assert.equal(event(f.image, 'click', { detail: 1 }).stopped, true);
  await flush();
  const worker = f.workers[0];
  assert.equal(worker.messages[0].type, 'layout');
  assert.equal(worker.messages[0].input.recognize, false);
  const neighbor = { left: .05, top: .05, right: .2, bottom: .25 };
  const hit = { left: .35, top: .35, right: .55, bottom: .6 };
  worker.reply({ result: [{ source: neighbor }, { source: hit }] });
  await flush();
  assert.equal(worker.messages[1].type, 'ocr-regions');
  assert.equal(worker.messages[1].input.regions.length, 1);
  assert.notEqual(worker.messages[0].input.image, worker.messages[1].input.image);
  assert.ok(f.draws[0][3] < f.image.naturalWidth && f.draws[0][4] < f.image.naturalHeight);
  assert.ok(f.draws[1][3] < f.draws[0][3] && f.draws[1][4] < f.draws[0][4]);
  worker.reply({ result: ['「こんにちは」 <b>'] });
  await flush();
  assert.equal(f.requests.length, 0);
  assert.equal(f.by('original').textContent, '「こんにちは」 <b>');
  assert.equal(f.by('original').children.length, 0);
  assert.equal(f.by('overlay').dataset.state, 'review');
  assert.equal(f.section.hasAttribute('data-bubble-selecting'), false);
  assert.equal(f.pointer('pointerdown', 300, 400, 'touch').defaultPrevented, false);
  f.api.setUiLanguage('en');
  assert.equal(f.by('toggle').textContent, 'Bubble translate');
  assert.match(f.by('status').textContent, /Google Translate.*No image or chapter history/u);
  f.by('send').click();
  f.by('send').click();
  assert.equal(f.requests.length, 1);
  const req = f.requests[0];
  assert.equal(new URL(req.url).searchParams.get('q'), '「こんにちは」 <b>');
  assert.equal(req.init.credentials, 'omit');
  req.answer([[['Hello', 'こんにちは']]]);
  await flush();
  assert.equal(f.by('translation').textContent, 'Hello');
  assert.equal(f.by('translation').lang, 'en');
  assert.equal(f.by('overlay').dataset.state, 'result');
  f.by('close').click();
  assert.equal(f.by('overlay').hidden, true);
  assert.equal(f.by('original').textContent, '');
  assert.equal(worker.terminated, true);
});

test('manual rectangle sends one explicitly approved text-only API request with no automatic retries', async () => {
  const f = fixture('api');
  f.api.setUiLanguage('en');
  f.by('toggle').click();
  await f.drag(140, 160, 220, 220);
  assert.deepEqual(f.draws[0].slice(1, 5), [100, 150, 200, 150]);
  const worker = f.workers[0];
  assert.equal(worker.messages.length, 1);
  assert.equal(worker.messages[0].type, 'ocr-regions');
  worker.reply({ result: ['選んだ文字'] });
  await flush();
  assert.equal(f.requests.length, 0);
  assert.match(f.by('status').textContent, /OpenAI.*may charge/);
  f.by('send').click();
  const req = f.requests[0];
  assert.equal(req.url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(req.init.headers.Authorization, 'Bearer unit-test-key');
  assert.equal(req.init.redirect, 'error');
  const payload = JSON.parse(req.init.body);
  assert.equal(payload.model, 'fixture-model');
  assert.deepEqual(payload.messages.map(row => row.role), ['system', 'user']);
  assert.equal(JSON.parse(payload.messages[1].content), '選んだ文字');
  assert.doesNotMatch(req.init.body, /image_url|inlineData|chapter context|unit-test-key|blob:/);
  req.answer(null, 429);
  await flush();
  assert.equal(f.requests.length, 1);
  assert.equal(f.by('overlay').dataset.state, 'review');
  assert.match(f.by('status').textContent, /Check the provider/);
});

test('page switches abort OCR and chapter replacement aborts requests without rendering late results', async () => {
  const f = fixture('api');
  f.by('toggle').click();
  await f.drag(140, 160, 220, 220);
  const firstWorker = f.workers[0];
  const lateOcr = firstWorker.onmessage;
  f.figure.hidden = true;
  await flush();
  assert.equal(firstWorker.terminated, true);
  assert.equal(f.by('overlay').hidden, true);
  assert.equal(f.by('original').textContent, '');
  assert.equal(f.requests.length, 0);

  f.figure.hidden = false;
  f.by('toggle').click();
  await f.drag(140, 160, 220, 220);
  // A stale worker task cannot reactivate review or replace the new task.
  lateOcr({ data: { result: ['遅い'] } });
  await flush();
  assert.equal(f.by('overlay').dataset.state, 'ocr');
  f.workers[1].reply({ result: ['次の文字'] });
  await flush();
  f.by('send').click();
  const req = f.requests[0];
  assert.equal(req.init.signal.aborted, false);
  f.pages.replaceChildren();
  await flush();
  assert.equal(req.init.signal.aborted, true);
  assert.equal(f.by('overlay').hidden, true);
  req.answer({ choices: [{ message: { content: 'stale reply' } }] });
  await flush();
  assert.equal(f.by('translation').textContent, '');
  assert.equal(f.requests.length, 1);
});

test('missing originals, a whole-page crop, and a missed tap never translate', async () => {
  const f = fixture();
  f.api.setUiLanguage('en');
  f.image.hidden = true;
  f.by('toggle').click();
  assert.match(f.by('status').textContent, /Only original images/);
  assert.equal(f.pointer('pointerdown', 300, 400).defaultPrevented, false);
  f.image.hidden = false;
  f.image.setAttribute('src', 'https://example.invalid/page.png');
  assert.equal(f.pointer('pointerdown', 300, 400).defaultPrevented, false);
  assert.equal(f.workers.length, 0);
  f.image.setAttribute('src', 'blob:local-original');
  await f.drag(100, 100, 500, 700);
  assert.match(f.by('status').textContent, /not the whole page/);
  assert.equal(f.workers.length, 0);
  f.pointer('pointerdown', 300, 400);
  f.pointer('pointerup', 300, 400);
  await flush();
  f.workers[0].reply({ result: [{ source: { left: 0, top: 0, right: .1, bottom: .1 } }] });
  await flush();
  assert.match(f.by('status').textContent, /Drag a tight box/);
  assert.equal(f.workers[0].messages.length, 1);
  assert.equal(f.requests.length, 0);
  f.by('close').click();
});

test('settings changes, page controls, and scrolling discard already reviewed text', async () => {
  const f = fixture('api');
  f.api.setUiLanguage('en');
  f.by('toggle').click();
  await f.drag(140, 160, 220, 220);
  f.workers[0].reply({ result: ['東京'] });
  await flush();
  const provider = f.document.getElementById('api-provider');
  provider.value = 'claude';
  event(provider, 'change');
  assert.match(f.by('status').textContent, /settings changed/);
  f.by('send').click();
  assert.equal(f.requests.length, 0);
  await f.drag(140, 160, 220, 220);
  f.workers[0].reply({ result: ['京都'] });
  await flush();
  f.next.click();
  assert.equal(f.by('original').textContent, '');
  assert.equal(f.by('overlay').hidden, true);
  f.by('toggle').click();
  await f.drag(140, 160, 220, 220);
  f.workers[1].reply({ result: ['大阪'] });
  await flush();
  f.view.rect = f.image.rect = bounds(100, -300, 400, 600);
  event(f.window, 'scroll');
  assert.equal(f.by('original').textContent, '');
  assert.equal(f.by('overlay').hidden, true);
  assert.equal(f.pointer('pointerdown', 300, 400).defaultPrevented, false);
});

test('fit-to-height letterboxing is not part of the selectable image; local targets follow the reader model', () => {
  const f = fixture('jvr');
  assert.equal(f.api.readBubbleSettings().kind, 'local');
  assert.equal(f.api.readBubbleSettings().target, 'vi');
  f.image.rect = bounds(0, 0, 600, 600);
  const fitted = f.api.bubbleImageRect(f.image);
  assert.equal(fitted.left, 100);
  assert.equal(fitted.width, 400);
  assert.equal(f.api.bubblePoint(fitted, 20, 400), undefined);
  f.by('toggle').click();
  assert.equal(f.pointer('pointerdown', 20, 400).defaultPrevented, false);
  assert.equal(f.requests.length, 0);
});


test('the existing mobile sheet closes on opt-in and supplied-translation mode does not start OCR', async () => {
  const f = fixture('file');
  const sheetClose = f.document.createElement('button');
  sheetClose.id = 'chapter-reader-controls-close';
  f.sheet.append(sheetClose);
  f.section.className = 'is-controls-open';
  sheetClose.addEventListener('click', () => { f.section.className = ''; });
  f.api.setUiLanguage('en');
  f.by('toggle').click();
  assert.equal(f.section.classList.contains('is-controls-open'), false);
  assert.equal(f.pointer('pointerdown', 140, 160).defaultPrevented, false);
  await f.drag(140, 160, 220, 220);
  assert.match(f.by('status').textContent, /supplied-translation mode/);
  assert.equal(f.workers.length, 0);
  assert.equal(f.requests.length, 0);
  assert.equal(event(f.by('close'), 'keydown', { key: 'Escape' }).defaultPrevented, true);
  assert.equal(f.by('overlay').hidden, true);
});

test('configured Gemini, Claude and custom adapters each send one text-only request', async () => {
  const cases = [
    ['gemini', 'https://generativelanguage.googleapis.com/v1beta/models/fixture-model:generateContent',
      { candidates: [{ content: { parts: [{ text: 'not visible', thought: true }, { text: 'Translation' }] } }] },
      body => body.contents[0].parts[0].text],
    ['claude', 'https://api.anthropic.com/v1/messages',
      { content: [{ type: 'text', text: 'Translation' }] }, body => body.messages[0].content],
    ['custom', 'https://custom.example.invalid/v1/chat/completions',
      { choices: [{ message: { content: 'Translation' } }] }, body => body.messages[1].content],
  ];
  for (const [provider, url, reply, payloadText] of cases) {
    const f = fixture('api');
    f.document.getElementById('api-provider').value = provider;
    if (provider === 'custom') {
      const base = f.document.createElement('input');
      base.id = 'api-base-url';
      base.value = 'https://custom.example.invalid/v1/chat/completions/';
      f.sheet.append(base);
    }
    const promise = f.api.translateBubbleText('選んだ文字', f.api.readBubbleSettings(), new AbortController().signal);
    assert.equal(f.requests.length, 1);
    const req = f.requests[0];
    assert.equal(req.url, url);
    assert.equal(JSON.parse(payloadText(JSON.parse(req.init.body))), '選んだ文字');
    assert.doesNotMatch(req.init.body, /image_url|inlineData|chapter context|unit-test-key|blob:/);
    req.answer(reply);
    assert.equal(await promise, 'Translation');
    assert.equal(f.requests.length, 1);
  }
});
