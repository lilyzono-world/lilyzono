const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');
const { pageModule } = require('./helpers/frontend-harness.cts');

const bundle = bundleFrontend(`
  export { setEditorCore } from './local-typeset/wasm.js';
  export { setupSeriesMemory, seriesGuide, setActiveSeries, getActiveSeries, translateWithSeriesAi } from './translation/series-memory.js';
  export { beginSeriesTranslation, emptySeriesMemory, getSeriesMemory, saveSeriesMemory, resetSeriesMemory, listSeriesNames } from './translation/memory-store.js';
  export { translateWithApiKey, translatePageWithVisionApi, createChapterMemory } from './translation/api-key.js';
`, ['@wllama/wllama']);

function storage() {
  const data = new Map();
  return {
    get length() { return data.size; },
    key: i => [...data.keys()][i] ?? null,
    getItem: k => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, v),
    removeItem: k => data.delete(k),
    data,
  };
}

function load(overrides = {}, core = true) {
  const mod = runInNewContext(`${bundle}\nfrontend;`, {
    Blob, Buffer, Response, URL, TextEncoder, TextDecoder, AbortSignal, AbortController, setTimeout, clearTimeout,
    fetch: () => { assert.fail('Unexpected network request'); },
    localStorage: storage(),
    require(name) {
      assert.equal(name, '@wllama/wllama');
      return { Wllama: class {} };
    },
    ...overrides,
  });
  if (core) mod.setEditorCore(new WebAssembly.Instance(pageModule, { canvas: { measure: () => 0 } }).exports);
  return mod;
}

function save(app, series, language, values = {}, persistent = false) {
  return app.saveSeriesMemory(series, language, { ...app.emptySeriesMemory(), ...values }, persistent);
}

const enApi = (values = {}) => ({
  language: 'en', config: { provider: 'openai', model: 'model-a', apiKey: 'test-secret-1234', sendImage: false },
  pages: [], progress() {}, ...values,
});
const openAiResponse = value => Response.json({ choices: [{ message: { content: JSON.stringify(value) } }] });
const quiet = () => {};

function fakeDocument() {
  class Element {
    constructor(tag) {
      this.tag = tag;
      this.children = [];
      this.value = '';
      this.events = new Map();
      this.attrs = new Map();
      this.classList = { add() {} };
    }
    append(...children) {
      for (const child of children) child.parent = this;
      this.children.push(...children);
    }
    after(child) {
      child.parent = this.parent;
      this.parent.children.splice(this.parent.children.indexOf(this) + 1, 0, child);
    }
    replaceChildren(...children) {
      this.children = [];
      this.append(...children);
    }
    setAttribute(key, val) { this.attrs.set(key, val); }
    addEventListener(type, cb) { this.events.set(type, [...(this.events.get(type) ?? []), cb]); }
    fire(type, extra = {}) {
      for (const fn of this.events.get(type) ?? []) fn({ type, preventDefault() {}, ...extra });
    }
  }
  const body = new Element('body');
  function find(id, root) {
    if (root.id === id) return root;
    for (const child of root.children) {
      const found = find(id, child);
      if (found) return found;
    }
    return null;
  }
  for (const id of ['raw-reader-options', 'glossary-presets-bar', 'raw-target', 'api-target']) {
    const anchor = new Element('div');
    anchor.id = id;
    body.append(anchor);
  }
  return {
    body,
    documentElement: { lang: 'vi' },
    createElement: tag => new Element(tag),
    getElementById: id => find(id, body),
    querySelectorAll: () => [],
  };
}

function all(root) { return [root, ...root.children.flatMap(all)]; }

test('series guides are opt-in, target-specific, deterministic and local', () => {
  const localStorage = storage();
  const app = load({ localStorage });
  const original = '\n  凪 → Nagi\n';
  assert.doesNotThrow(() => app.setupSeriesMemory());
  assert.equal(app.seriesGuide(original), original);
  app.setActiveSeries('  Ca\u0301nh Hoa  ');
  const series = 'Cánh Hoa';
  assert.equal(app.getActiveSeries(), series);
  assert.equal(app.seriesGuide(original), original);
  assert.equal(localStorage.data.size, 0);

  assert.equal(save(app, series, 'vi', {
    register: 'school',
    characters: [{ name: 'Nagi', traits: 'đàn chị' }],
    terms: [{ source: '部活', target: 'câu lạc bộ' }],
  }), true);
  assert.equal(save(app, series, 'en', {
    register: 'historical', terms: [{ source: '部活', target: 'school club' }],
  }, true), true);
  const vi = app.seriesGuide(original);
  const en = app.seriesGuide(original, series, 'en');
  assert.match(vi, /giọng học đường/);
  assert.match(vi, /câu lạc bộ/);
  assert.match(en, /period diction/);
  assert.match(en, /school club/);
  assert.doesNotMatch(en, /đàn chị|câu lạc bộ/);
  assert.ok(en.endsWith(original));
  assert.equal(app.seriesGuide(en, series, 'en'), en);
  assert.equal(app.seriesGuide(vi, 'Other Series'), original);
  assert.equal(app.seriesGuide(original, ''), original);
  assert.equal(localStorage.data.size, 1);

  const restored = load({ localStorage });
  assert.equal(restored.getActiveSeries(), '');
  assert.deepEqual(Array.from(restored.listSeriesNames()), [series]);
  assert.equal(restored.getSeriesMemory(series, 'vi'), null);
  assert.equal(restored.seriesGuide(original, series, 'en'), en);
  assert.ok(restored.resetSeriesMemory(series, 'en'));
  assert.equal(localStorage.data.size, 0);
  assert.equal(restored.seriesGuide(en, series, 'en'), original);
});

test('capture prevents late results from restoring reset or edited memory', () => {
  const app = load();
  save(app, 'A', 'vi');
  save(app, 'B', 'vi');
  app.setActiveSeries('A');
  const pending = app.beginSeriesTranslation(app.seriesGuide(''), 'vi');
  app.setActiveSeries('B');
  pending.remember({ characters: [{ name: 'Aoi' }], relations: [], terms: [] });
  assert.equal(app.getSeriesMemory('A', 'vi').memory.characters[0].name, 'Aoi');
  assert.equal(app.getSeriesMemory('B', 'vi').memory.characters.length, 0);
  const beforeReset = app.beginSeriesTranslation('', 'vi', 'A');
  const cached = beforeReset.cache(['test-context']);
  cached.write(['some translation']);
  assert.ok(cached.read());
  assert.ok(app.resetSeriesMemory('A', 'vi'));
  save(app, 'A', 'vi', { register: 'literal' });
  beforeReset.remember({ characters: [{ name: 'Sora' }], relations: [], terms: [] });
  cached.write(['stale translation']);
  assert.equal(cached.read(), undefined);
  assert.equal(app.getSeriesMemory('A', 'vi').memory.characters.length, 0);
});

test('both settings panels are idempotent, bilingual, editable and require opted-in disk storage', () => {
  const document = fakeDocument();
  const localStorage = storage();
  const languageListeners = [];
  const app = load({ document, localStorage, window: {
    confirm: () => true,
    addEventListener(type, cb) {
      assert.equal(type, 'lilyzono:langchange');
      languageListeners.push(cb);
    },
  } });
  app.setupSeriesMemory();
  app.setupSeriesMemory();
  const reader = document.getElementById('reader-series-memory');
  const studio = document.getElementById('studio-series-memory');
  assert.ok(reader && studio);
  const get = field => document.getElementById(`reader-series-memory-${field}`);
  const tracking = all(document.body).filter(el => ['button', 'summary'].includes(el.tag))
    .map(el => el.attrs.get('data-ga-button'));
  assert.equal(tracking.length, 6);
  assert.equal(new Set(tracking).size, 6);
  for (const token of tracking) assert.match(token, /^[a-z][a-z0-9_]{0,23}$/);
  assert.match(reader.children[0].textContent, /Bộ nhớ/);
  get('name').value = 'Series <sample>';
  get('name').fire('change');
  assert.equal(document.getElementById('studio-series-memory-name').value, 'Series <sample>');
  get('characters').value = 'Nagi | chị của Sora';
  get('terms').value = '部活 | câu lạc bộ';
  get('relations').value = 'Sora | Nagi | em | chị | note \\| extra';
  get('characters').fire('input');
  document.documentElement.lang = 'en';
  for (const listener of languageListeners) listener();
  assert.equal(reader.children[0].textContent, 'Series memory');
  assert.equal(get('characters').value, 'Nagi | chị của Sora');
  get('save').fire('click');
  assert.match(get('status').textContent, /enabled/);
  assert.equal(localStorage.data.has('lilyzono.series-memory.v1:vi:Series <sample>'), false);
  assert.match(get('relations').value, /note \\\| extra/);
  assert.match(app.seriesGuide(''), /câu lạc bộ/);
  get('persist').checked = true;
  get('save').fire('click');
  assert.equal(localStorage.data.has('lilyzono.series-memory.v1:vi:Series <sample>'), true);
  get('target').value = 'en';
  get('target').fire('change');
  assert.equal(get('characters').value, '');
  get('target').value = 'vi';
  get('target').fire('change');
  assert.equal(get('persist').checked, true);
  get('reset').fire('click');
  assert.match(get('status').textContent, /cleared/);
  assert.equal(app.seriesGuide('manual guide'), 'manual guide');
  assert.equal(localStorage.data.has('lilyzono.series-memory.v1:vi:Series <sample>'), false);
});

test('saved notes stay closed and untouched until the core has loaded', async () => {
  const id = 'lilyzono.series-memory.v1:vi:Saved';
  const notes = JSON.stringify({ register: 'school', learnFromApi: true, characters: [{ name: 'Nagi' }], relations: [], terms: [] });
  for (const fails of [false, true]) {
    const localStorage = storage();
    localStorage.setItem(id, notes);
    const document = fakeDocument();
    let finish;
    const loaded = new Promise((resolve, reject) => { finish = fails ? reject : resolve; });
    const app = load({ document, localStorage, fetch: quiet, WebAssembly: { instantiateStreaming: () => loaded } }, false);
    app.setupSeriesMemory();
    const get = field => document.getElementById(`reader-series-memory-${field}`);
    const fields = all(document.body).find(el => el.tag === 'fieldset');
    get('name').value = 'Saved';
    get('name').fire('change');
    assert.equal(fields.disabled, true);
    assert.match(get('status').textContent, /Đang mở bộ nhớ/);
    assert.throws(() => app.seriesGuide('guide'), /WASM/);
    assert.throws(() => save(app, 'Saved', 'vi', {}, true), /WASM/);
    assert.equal(localStorage.getItem(id), notes);
    const instance = new WebAssembly.Instance(pageModule, { canvas: { measure: () => 0 } });
    finish(fails ? new Error('offline') : { instance });
    await new Promise(setImmediate);
    assert.equal(fields.disabled, fails);
    assert.match(get('status').textContent, fails ? /Chưa tải được lõi/ : /đã lưu trên trình duyệt/);
    assert.equal(get('characters').value, fails ? '' : 'Nagi');
    assert.equal(localStorage.getItem(id), notes);
  }
});

test('API translation learns only evidenced, non-conflicting reference data and keeps chapter context', async () => {
  const requests = [];
  const localStorage = storage();
  const app = load({ localStorage, fetch: async (url, init) => {
    requests.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return openAiResponse({
      terms: [{ source: '凪', target: 'Nagi' }, { source: '嘘', target: 'made up' }],
      characters: [{ name: 'Nagi', traits: 'model guess' }, { name: 'Sora' }, { name: 'test-secret-1234' }],
      relations: [{ speaker: 'Sora', listener: 'Nagi', selfPronoun: 'I', otherPronoun: 'Nagi' }],
      lines: { B001: { sp: 'Sora', to: 'Nagi', tr: 'Nagi is here.' } },
    });
  } });
  app.setActiveSeries('Owned Series');
  save(app, 'Owned Series', 'en', {
    register: 'literal', characters: [{ name: 'Nagi', traits: 'my notes' }],
  }, true);
  assert.equal(requests.length, 0);
  const chapterMemory = app.createChapterMemory();
  const entries = [{ ja: '凪はここ。', kind: 'dialogue' }];
  const first = await app.translateWithApiKey(entries, enApi({ chapterMemory, series: 'Owned Series' }));
  assert.equal(first.entries[0].translation, 'Nagi is here.');
  const sent = requests[0];
  assert.equal(sent.url, 'https://api.openai.com/v1/chat/completions');
  assert.match(sent.body.messages[0].content, /Stay close to the source/);
  assert.match(sent.body.messages[0].content, /my notes/);
  assert.doesNotMatch(sent.body.messages[0].content, /Owned Series|Owned%20Series|test-secret/);
  const memory = app.getSeriesMemory('Owned Series', 'en').memory;
  assert.equal(memory.characters[0].traits, 'my notes');
  assert.equal(memory.characters[1].name, 'Sora');
  assert.equal(memory.characters.length, 2);
  assert.equal(memory.terms.length, 1);
  assert.equal(memory.terms[0].target, 'Nagi');
  assert.equal(chapterMemory.relations[0].listener, 'Nagi');
  assert.equal(chapterMemory.recentTurns[0].sp, 'Sora');
  assert.doesNotMatch(JSON.stringify([...localStorage.data]), /Nagi is here|test-secret-1234/);

  // Without an explicit scope or a prepared guide, an unrelated job cannot inherit the active title.
  await app.translateWithApiKey(entries, enApi());
  assert.equal(requests.length, 2);
  assert.doesNotMatch(requests[1].body.messages[0].content, /my notes|series reference fields/);
  await app.translateWithApiKey(entries, enApi({ series: 'Other Series' }));
  assert.doesNotMatch(requests[2].body.messages[0].content, /my notes|series reference fields/);
  assert.equal(app.getSeriesMemory('Other Series', 'en'), null);
});

test('API memoization isolates target, provider, model, endpoint, guide, history and series', async () => {
  const requests = [];
  const app = load({ fetch: async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push({ url, body });
    return url.includes('anthropic.com')
      ? Response.json({ content: [{ type: 'text', text: '{"B001":"Hello."}' }] })
      : openAiResponse({ B001: body.messages[0].content.includes('Nhật → Việt') ? 'Xin chào.' : 'Hello.' });
  } });
  for (const series of ['A', 'B']) {
    save(app, series, 'en', { learnFromApi: false });
    save(app, series, 'vi', { learnFromApi: false });
  }
  const base = enApi({ series: 'A' });
  const line = [{ ja: 'こんにちは', kind: 'dialogue' }];
  const run = overrides => app.translateWithApiKey(line, { ...base, ...overrides });
  app.setActiveSeries('A');
  await run();
  await run();
  assert.equal(requests.length, 1);
  await run({ config: { ...base.config, model: 'model-b' } });
  await run({ config: { ...base.config, provider: 'claude' } });
  await run({ config: { ...base.config, provider: 'custom', baseUrl: 'https://one.invalid/v1' } });
  await run({ config: { ...base.config, provider: 'custom', baseUrl: 'https://two.invalid/v1' } });
  await run({ instructions: 'Formal tone' });
  await run({ pages: [{ entries: [{ ja: '以前', translation: 'Earlier.' }] }] });
  await run({ sourceLang: 'ko' });
  assert.equal(requests.length, 8);
  assert.equal((await run({ language: 'vi' })).entries[0].translation, 'Xin chào.');
  assert.equal(requests.length, 9);
  await run({ series: 'B' });
  assert.equal(requests.length, 10);
  await run();
  assert.equal(requests.length, 10);
  save(app, 'A', 'en', { register: 'school', learnFromApi: false });
  await run();
  assert.equal(requests.length, 11);
});

test('annotated OCR cache keys include the actual image and image opt-out', async () => {
  let requestCount = 0;
  const app = load({
    crypto: webcrypto,
    createImageBitmap: async blob => ({ blob, width: 10, height: 10, close() {} }),
    OffscreenCanvas: class {
      getContext() {
        return { drawImage: bitmap => { this.page = bitmap.blob; }, fillRect() {}, strokeRect() {}, fillText() {} };
      }
      async convertToBlob() { return this.page; }
    },
    fetch: async () => { requestCount++; return openAiResponse({ B001: 'Hello.' }); },
  });
  save(app, 'A', 'en', { learnFromApi: false });
  const entries = [{ ja: 'こんにちは', kind: 'dialogue', source: { top: 0, bottom: 0.2, left: 0, right: 0.3 } }];
  const options = enApi({ series: 'A' });
  const run = (bytes, sendImage = true) => app.translateWithApiKey(entries, {
    ...options, image: new Blob([bytes], { type: 'image/jpeg' }), config: { ...options.config, sendImage },
  });
  await run('first image');
  await run('first image');
  assert.equal(requestCount, 1);
  await run('different image');
  assert.equal(requestCount, 2);
  await run('first image', false);
  await run('different image', false);
  assert.equal(requestCount, 3);
});

test('API honors the series carried by a queued guide and Vision respects image opt-out', async () => {
  const requests = [];
  const app = load({ fetch: async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body) });
    return openAiResponse({ B001: { tr: 'Sora', src: 'ソラ' }, terms: [{ source: 'ソラ', target: 'Sora' }] });
  } });
  save(app, 'Queued', 'en', { register: 'historical' });
  save(app, 'Active', 'en', { register: 'school' });
  app.setActiveSeries('Active');
  const instructions = app.seriesGuide('local guide', 'Queued', 'en');
  const options = {
    ...enApi(), sourceLang: 'ja', instructions,
    image: new Blob(['test']), visionImage: { width: 10, height: 10, mimeType: 'image/jpeg', base64: 'ZmFrZQ==' },
    detectedRegions: [{ ja: 'ソラ', kind: 'dialogue', source: { top: 0, bottom: 0.3, left: 0, right: 0.4 } }],
  };
  await assert.rejects(app.translatePageWithVisionApi(options), { name: 'VisionUnsupportedError' });
  assert.equal(requests.length, 0);
  await app.translatePageWithVisionApi({ ...options, config: { ...options.config, sendImage: true } });
  assert.match(requests[0].body.messages[0].content, /period diction/);
  assert.doesNotMatch(requests[0].body.messages[0].content, /Queued|school dialogue/);
  assert.equal(app.getSeriesMemory('Queued', 'en').memory.terms[0].target, 'Sora');
  assert.equal(app.getSeriesMemory('Active', 'en').memory.terms.length, 0);
});

test('local AI uses series context and reuses only identical requests', async () => {
  const prompts = [];
  const app = load({
    isSecureContext: true,
    crossOriginIsolated: true,
    navigator: { storage: { getDirectory: quiet } },
    require(name) {
      assert.equal(name, '@wllama/wllama');
      return { Wllama: class {
        setCompat() {}
        async loadModelFromUrl() {}
        async exit() {}
        async createChatCompletion({ messages }) {
          prompts.push(messages);
          return { choices: [{ finish_reason: 'stop', message: { content: '{"B001":"Hello."}' } }] };
        }
      } };
    },
  });
  app.setActiveSeries('Local');
  save(app, 'Local', 'en', { register: 'xianxia', learnFromApi: false });
  const entries = [{ ja: 'こんにちは', kind: 'dialogue' }];
  const options = { language: 'en', pages: [], progress: quiet, series: 'Local' };
  const out = await app.translateWithSeriesAi(entries, options);
  assert.equal(out.entries[0].translation, 'Hello.');
  await app.translateWithSeriesAi(entries, options);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0][0].content, /cultivation-fantasy register/);
  await app.translateWithSeriesAi(entries, { ...options, instructions: 'Custom' });
  await app.translateWithSeriesAi(entries, { ...options, series: '' });
  assert.equal(prompts.length, 3);
  assert.doesNotMatch(prompts[2][0].content, /cultivation-fantasy/);
});
