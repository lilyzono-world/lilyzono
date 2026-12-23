const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { loadFrontend } = require('./helpers/frontend-harness.cts');

test('Index translates inside the browser and retries invalid output without the previous page', async () => {
  const previous = { entries: [{ ja: 'おはよう', translation: 'Chào cậu!' }, { ja: '待って', translation: 'Đợi tớ!' }] };
  const entries = [{ ja: '大丈夫？' }, { ja: '' }, { ja: '平気だ' }];
  const requests = [];
  const { app } = loadFrontend({
    async browserCompletion(request) {
      requests.push(request);
      const replies = [
        { B001: 'Chào cậu!', B003: 'thiếu ngữ cảnhかな' },
        { B003: 'Tớ ổn.', B001: 'Cậu có sao không?' },
      ];
      return {
        model: 'index-translate-9b',
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(replies[requests.length - 1]) } }],
      };
    },
  });
  const { entries: translated } = await app.translateIndexPage(entries, {
    language: 'vi', instructions: 'Nagi ↔ Haru: tớ/cậu', pages: [previous], progress() {},
  });
  assert.deepEqual(Array.from(translated, entry => entry.translation), ['Cậu có sao không?', '', 'Tớ ổn.']);
  assert.deepEqual(requests.map(request => request.messages.length), [4, 2]);
  assert.deepEqual(Array.from(requests[0].response_format.json_schema.schema.required), ['B001', 'B003']);
  assert.match(requests[1].messages[0].content, /Nagi ↔ Haru: tớ\/cậu/);
});

test('Hy-MT3 mode is English-only, uses user-only context and validates region IDs', async () => {
  const requests = [];
  const { app } = loadFrontend({ async browserCompletion(request) {
    requests.push(request);
    return { model: 'hy-mt3', choices: [{ finish_reason: 'stop', message: {
      content: JSON.stringify(requests.length === 1 ? { wrong: 'Thanks!' } : { B001: 'Thanks!' }),
    } }] };
  } });
  const entries = [{ ja: 'ありがとう' }];
  const options = { language: 'en', translationModel: 'hy-mt3', instructions: '凪 → Nagi', pages: [], progress() {} };
  await assert.rejects(app.translateIndexPage(entries, { ...options, language: 'vi' }), /English/);
  assert.equal(requests.length, 0);
  const result = await app.translateIndexPage(entries, options);
  assert.equal(result.entries[0].translation, 'Thanks!');
  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.equal(request.messages.length, 1);
    assert.equal(request.messages[0].role, 'user');
    assert.match(request.messages[0].content, /English/);
    assert.match(request.messages[0].content, /凪 → Nagi/);
    assert.equal(request.temperature, .7);
    assert.equal(request.chat_template_kwargs, undefined);
    assert.deepEqual(Array.from(request.response_format.json_schema.schema.required), ['B001']);
  }
});

test('browser model loading failures never fall back to a server', async () => {
  let requests = 0;
  const { app } = loadFrontend({
    async browserLoad(url) {
      assert.match(url, /tencent\/Hy-MT3-1.8B-GGUF\/resolve\/[0-9a-f]{40}\//);
      throw new Error('Insufficient memory');
    },
    async fetch() { requests++; throw new Error('Unexpected network request'); },
  });
  await assert.rejects(app.translateIndexPage([{ ja: 'こんにちは' }], {
    language: 'en', translationModel: 'hy-mt3', pages: [], progress() {},
  }), /Insufficient memory/);
  assert.equal(requests, 0);
});

test('browser inference serializes jobs, reuses weights and unloads on model switch', async () => {
  const loaded = []; let exits = 0, active = 0, peak = 0;
  const { app } = loadFrontend({
    browserLoad(url) { loaded.push(url); },
    browserExit() { exits++; },
    async browserCompletion() {
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, 5));
      active--;
      return { choices: [] };
    },
  });
  await Promise.all(['hy-mt3', 'hy-mt3', 'index-translate-9b'].map(model => app.browserChat(model, { messages: [] }, () => {})));
  assert.equal(loaded.length, 2);
  assert.match(loaded[0], /Hy-MT3-1.8B-Q4_K_M/);
  assert.match(loaded[1], /Index-Translate-9B.Q4_K_M/);
  assert.equal(exits, 1);
  assert.equal(peak, 1);
});

test('a failed browser generation releases its worker and does not poison retry', async () => {
  let loads = 0, calls = 0, exits = 0;
  const { app } = loadFrontend({
    browserLoad() { loads++; },
    browserExit() { exits++; },
    async browserCompletion() {
      if (++calls === 1) throw new Error('GPU device lost');
      return { choices: [] };
    },
  });
  await assert.rejects(app.browserChat('hy-mt3', { messages: [] }, () => {}), /GPU device lost/);
  await app.browserChat('hy-mt3', { messages: [] }, () => {});
  assert.equal(loads, 2);
  assert.equal(exits, 1);
});

test('browser inference checks isolation before downloading a multi-GB model', async () => {
  let loads = 0;
  const { app } = loadFrontend({ crossOriginIsolated: false, browserLoad() { loads++; } });
  await assert.rejects(app.browserChat('index-translate-9b', { messages: [] }, () => {}), /đa luồng/);
  assert.equal(loads, 0);
});

test('a native GPU crash retries the same cached model on CPU only once', async () => {
  const loads = []; let calls = 0;
  const { app } = loadFrontend({
    browserLoad(url, options) { loads.push({ url, options }); },
    async browserCompletion(request) {
      assert.equal(request.cache_prompt, false);
      if (++calls <= 2) {
        const error = new Error('(ABORT)'); error.name = 'RuntimeError'; throw error;
      }
      return { choices: [] };
    },
  });
  await assert.rejects(app.browserChat('index-translate-9b', { messages: [] }, () => {}), /ABORT/);
  assert.equal(calls, 2);
  assert.equal(loads.length, 2);
  assert.equal(loads[0].url, loads[1].url);
  assert.equal(loads[0].options.n_gpu_layers, undefined);
  assert.equal(loads[1].options.n_gpu_layers, 0);
  await app.browserChat('index-translate-9b', { messages: [] }, () => {});
  assert.equal(loads[2].options.n_gpu_layers, 0);
});

test('setupSharedTranslationSettings syncs browser model selection and locks the target of one-language models', () => {
  const domFields = new Map();
  const dispatched = [];
  const makeEl = (id, init = {}) => {
    const handlers = {};
    const el = {
      getAttribute() { return null; },
      id,
      value: '',
      hidden: false,
      disabled: false,
      textContent: '',
      options: [],
      addEventListener(type, fn) {
        (handlers[type] ||= []).push(fn);
      },
      dispatchEvent(ev) {
        dispatched.push({ id, type: ev.type });
        for (const fn of handlers[ev.type] || []) fn(ev);
      },
      click() {
        this.dispatchEvent({ type: 'click' });
      },
      replaceChildren(...items) {
        this.options = items;
        this.value = items[0]?.value ?? '';
      },
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      ...init,
    };
    domFields.set(id, el);
    return el;
  };
  makeEl('local-model', { value: 'index-translate-9b' });
  makeEl('local-target', { value: 'vi' });
  makeEl('free-target', { value: 'vi' });
  makeEl('hy-mt3-note', { hidden: true });
  makeEl('index-model-note', { hidden: false });
  makeEl('translate-submit-btn', { disabled: false, textContent: '' });
  makeEl('export-ocr-project', { disabled: false });
  makeEl('backend-badge', { textContent: '' });
  makeEl('local-download-text', { hidden: true });
  makeEl('clean-submit-btn', { textContent: '' });
  makeEl('file-target', { disabled: false });

  const { app } = loadFrontend({
    URL,
    Event: class Event { constructor(type) { this.type = type; } },
    document: {
      querySelectorAll: () => [],
      getElementById: id => domFields.get(id) ?? makeEl(id),
      addEventListener() {},
      dispatchEvent() {},
    },
  });

  app.editorState.translationMode = 'local';
  app.setupSharedTranslationSettings();

  domFields.get('local-model').value = 'hy-mt3-vi';
  domFields.get('local-model').dispatchEvent({ type: 'change' });
  assert.equal(domFields.get('local-target').value, 'vi');
  assert.equal(domFields.get('hy-mt3-vi-note').hidden, false);
  assert.equal(domFields.get('hy-mt3-note').hidden, true);
  assert.equal(domFields.get('index-model-note').hidden, true);

  domFields.get('local-model').value = 'index-translate-9b';
  domFields.get('local-model').dispatchEvent({ type: 'change' });
  assert.equal(domFields.get('index-model-note').hidden, false);

  domFields.get('local-model').value = 'hy-mt3';
  domFields.get('local-model').dispatchEvent({ type: 'change' });
  assert.equal(domFields.get('local-target').value, 'en');
  assert.equal(domFields.get('hy-mt3-note').hidden, false);
  assert.equal(domFields.get('index-model-note').hidden, true);

  domFields.get('local-model').value = 'jvr';
  domFields.get('local-model').dispatchEvent({ type: 'change' });
  assert.equal(domFields.get('local-target').value, 'vi');
  assert.equal(domFields.get('index-model-note').hidden, true);
  assert.equal(domFields.get('hy-mt3-note').hidden, true);
  assert.ok(dispatched.length > 0);
});

test('JVR 7 loads the verified Gemma 4 26B A4B GGUF revision and translates directly into Vietnamese', async () => {
  const loads = [];
  const requests = [];
  const { app } = loadFrontend({
    browserLoad(url, options) { loads.push({ url, context: options.n_ctx }); },
    async browserCompletion(request) {
      requests.push(request);
      return { choices: [{ finish_reason: 'stop', message: { content: jvrReply('jvr', 'Cảm ơn chị!') } }] };
    },
  });
  const entries = [{ ja: 'ありがとう' }];
  const options = { language: 'vi', translationModel: 'jvr', pages: [], progress() {} };
  await assert.rejects(app.translateIndexPage(entries, { ...options, language: 'en' }), /chỉ dịch Nhật sang tiếng Việt/);
  assert.equal(loads.length, 0);

  const result = await app.translateIndexPage(entries, options);
  assert.equal(result.entries[0].translation, 'Cảm ơn chị!');
  assert.deepEqual(loads, [{
    url: 'https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF/resolve/c099eb48e663fd284577b04978a94ffccb261841/gemma-4-26B-A4B-it-UD-Q3_K_M.gguf',
    context: 6144,
  }]);
  assert.equal(requests[0].chat_template_kwargs?.enable_thinking, true);
  assert.match(requests[0].messages[0].content, /Japanese-to-Vietnamese manga translator/);
  assert.match(requests[0].messages[1].content, /\n1: ありがとう$/);
});

test('hy-mt3-vi translates JA->EN via Hy-MT3 then EN->VI locally and preserves English chapter history', async () => {
  const requests = [];
  const enToViCalls = [];
  const { app } = loadFrontend({
    async browserCompletion(request) {
      requests.push(request);
      if (requests.length === 1) {
        return { model: 'hy-mt3', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ B001: 'Good morning!', B002: 'BOOM' }) } }] };
      }
      return { model: 'hy-mt3', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ B001: 'See you tomorrow.' }) } }] };
    },
  });
  const enToVi = async lines => {
    enToViCalls.push(Array.from(lines));
    return lines.map(line => line === 'Good morning!' ? 'Chào buổi sáng!' : line === 'BOOM' ? 'ẦM' : 'Hẹn ngày mai.');
  };

  const page1Entries = [{ ja: 'おはよう', kind: 'dialogue' }, { ja: 'ドーン', kind: 'free_text' }];
  const page1 = await app.translateIndexPage(page1Entries, {
    language: 'vi',
    translationModel: 'hy-mt3-vi',
    pages: [],
    enToVi,
    progress() {},
  });
  assert.deepEqual(Array.from(page1.entries, e => e.translation), ['Chào buổi sáng!', 'ẦM']);
  assert.match(requests[0].messages[0].content, /Off-bubble sound effects or scene text keys: B002/);
  assert.deepEqual(enToViCalls[0], ['Good morning!', 'BOOM']);

  // Simulate session copying styled entries on page1 before calling page2
  const styledCopy = page1.entries.map(e => ({ ...e, fontRole: 'dialogue' }));
  const page2 = await app.translateIndexPage([{ ja: 'また明日', kind: 'dialogue' }], {
    language: 'vi',
    translationModel: 'hy-mt3-vi',
    pages: [{ entries: styledCopy }],
    enToVi,
    progress() {},
  });
  assert.equal(page2.entries[0].translation, 'Hẹn ngày mai.');
  assert.match(requests[1].messages[0].content, /Good morning!/);
  assert.doesNotMatch(requests[1].messages[0].content, /Chào buổi sáng!/);
});

test('a Hy-MT3 translation with keepHistory false is not used as English history of the next page', async () => {
  const requests = [];
  const { app } = loadFrontend({
    async browserCompletion(request) {
      requests.push(request);
      const content = requests.length === 1 ? { B001: 'Good morning!' } : { B001: 'See you tomorrow.' };
      return { model: 'hy-mt3', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(content) } }] };
    },
  });
  const enToVi = async lines => lines.map(line => line === 'Good morning!' ? 'Chào buổi sáng!' : 'Hẹn ngày mai.');
  const options = { language: 'vi', translationModel: 'hy-mt3-vi', enToVi, progress() {} };
  const preview = await app.translateIndexPage([{ ja: 'おはよう', kind: 'dialogue' }], { ...options, pages: [], keepHistory: false });
  assert.equal(preview.entries[0].translation, 'Chào buổi sáng!');
  await app.translateIndexPage([{ ja: 'また明日', kind: 'dialogue' }], {
    ...options, pages: [{ entries: [{ ja: 'おはよう', kind: 'dialogue', translation: 'Chào buổi sáng!' }] }],
  });
  assert.doesNotMatch(requests[1].messages[0].content, /Good morning!/);
});

test('inspectBrowserModels recommends hy-mt3-vi on <=8GB devices and clearBrowserModelCache frees cached models', async () => {
  let clearedWllama = false;
  let clearedBergamot = false;
  let exits = 0;
  class FakeCache {
    async list() {
      return [{ name: 'abc_Hy-MT3-1.8B-Q4_K_M.gguf', size: 1_350_000_000, metadata: { originalURL: 'https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF/resolve/02969629feae5b30a9c084179517a5de188f8862/Hy-MT3-1.8B-Q4_K_M.gguf' } }];
    }
    async clear() { clearedWllama = true; }
  }
  const { app } = loadFrontend({
    CacheManager: FakeCache,
    caches: { async delete() { clearedBergamot = true; return true; } },
    navigator: {
      deviceMemory: 8,
      gpu: {},
      hardwareConcurrency: 4,
      storage: { getDirectory() {}, async estimate() { return { quota: 10e9, usage: 2e9 }; } },
    },
    browserLoad(_url, options) {
      return new Promise((_res, rej) => {
        options.signal.addEventListener('abort', () => rej(new Error('Aborted')));
        app.abortBrowserModelDownload();
      });
    },
    browserExit() { exits++; },
  });

  const info = await app.inspectBrowserModels();
  assert.equal(info.recommended, 'hy-mt3-vi');
  assert.equal(info.hasWebGpu, true);
  assert.equal(info.totalBytes, 1_350_000_000);
  assert.deepEqual(Array.from(info.cachedModels), ['hy-mt3']);

  await assert.rejects(app.browserChat('hy-mt3', { messages: [] }, () => {}), /Đã hủy tải/);
  await app.clearBrowserModelCache();
  assert.equal(clearedWllama, true);
  assert.equal(clearedBergamot, true);
  assert.ok(exits >= 0);
});

/** The numbered lines of a JVR reply: JVR 7 and JVR 7 Lite write the scene and the speakers before the text. */
const jvrReply = (model, ...lines) => (model !== 'jvr-9-quality' ? ['Scene| Hai người nói chuyện.'] : [])
  .concat(lines.map((line, i) => `${i + 1}| ${model !== 'jvr-9-quality' ? 'em → chị (em–chị)| ' : ''}${line}`))
  .join('\n');

test('JVR models reject images before loading and send only numbered text to inference', async () => {
  const requests = [];
  let translationModel;
  const { app } = loadFrontend({
    async browserCompletion(request) {
      requests.push(request);
      return { choices: [{ finish_reason: 'stop', message: { content: jvrReply(translationModel, 'Chào chị!') } }] };
    },
  });
  for (translationModel of ['jvr', 'jvr-lite', 'jvr-9-quality']) {
    await assert.rejects(app.browserChat(translationModel, {
      messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }] }],
    }, () => assert.fail('must not start loading')), /chỉ dịch văn bản/);
    const options = { translationModel, language: 'vi', pages: [], progress() {} };
    const count = requests.length;
    await app.translateIndexPage([{ ja: ' ' }], options);
    assert.equal(requests.length, count);
    const entries = [{ ja: '' }, { ja: 'お姉ちゃんおはよう', kind: 'dialogue', image: 'private-pixels' }];
    const result = await app.translateIndexPage(entries, options);
    assert.equal(result.entries[1].translation, 'Chào chị!');
    assert.equal(requests.length, count + 1);
    const request = requests.at(-1);
    assert.ok(request.messages.every(m => typeof m.content === 'string'));
    assert.match(request.messages.at(-1).content, /\n1(?: \[role unspecified\])?: お姉ちゃんおはよう$/);
    assert.doesNotMatch(JSON.stringify(request), /private-pixels/);
  }
});

test('JVR 7 names the speakers, the larger models think, and all are told of the pages before', async () => {
  const previous = { entries: [{ ja: 'お姉ちゃん、待って！', translation: 'Chị ơi, đợi em với!' }] };
  for (const translationModel of ['jvr', 'jvr-lite', 'jvr-9-quality']) {
    const requests = [];
    const loads = [];
    const { app } = loadFrontend({
      browserLoad(_url, options) { loads.push(options); },
      async browserCompletion(request) {
        requests.push(request);
        return { choices: [{ finish_reason: 'stop', message: { content: jvrReply(translationModel, 'Em sao rồi?', 'THÌNH THỊCH') } }] };
      },
    });
    const page = await app.translateIndexPage(
      [{ ja: 'そっちは？', kind: 'dialogue' }, { ja: 'ドキッ', kind: 'free_text' }],
      { language: 'vi', translationModel, instructions: 'Hai chị em', pages: [previous], progress() {} },
    );
    assert.deepEqual(Array.from(page.entries, e => e.translation), ['Em sao rồi?', 'THÌNH THỊCH']);
    assert.equal(requests.length, 1);
    const thinks = translationModel !== 'jvr-lite';
    assert.equal(requests[0].chat_template_kwargs.enable_thinking, thinks);
    assert.equal(loads[0].reasoning_budget_tokens, thinks ? 768 : 0);
    const { content } = requests[0].messages[1];
    assert.equal(/Scene\| one Vietnamese sentence/.test(content), translationModel !== 'jvr-9-quality');
    assert.match(content, /お姉ちゃん、待って！ => Chị ơi, đợi em với!/);
    assert.match(content, /Style and address guide: Hai chị em/);
    assert.match(content, /\n1(?: \[role unspecified\])?: そっちは？\n2 \[sound effect, often "THÌNH THỊCH"\]: ドキッ$/);
  }
});

test('a second request of a long page carries the lines of the first', async () => {
  const requests = [];
  const { app } = loadFrontend({
    async browserCompletion(request) {
      requests.push(request);
      const count = Number(/exactly (\d+) lines/.exec(request.messages[1].content)[1]);
      const lines = Array.from({ length: count }, (_, i) => `Lượt ${requests.length} câu ${i + 1}.`);
      return { choices: [{ finish_reason: 'stop', message: { content: jvrReply('jvr', ...lines) } }] };
    },
  });
  const entries = Array.from({ length: 15 }, (_, i) => ({ ja: `台詞${i + 1}。` }));
  const page = await app.translateIndexPage(entries, { language: 'vi', translationModel: 'jvr', pages: [], progress() {} });
  assert.equal(requests.length, 2);
  assert.match(requests[1].messages[1].content, /台詞12。 => em → chị \(em–chị\)\| Lượt 1 câu 12\./);
  assert.equal(page.entries[14].translation, 'Lượt 2 câu 3.');

  // The next page is told who spoke, unless the line was changed by hand since.
  const pages = [{ entries: [page.entries[13], { ...page.entries[14], translation: 'Câu sửa tay.' }] }];
  await app.translateIndexPage([{ ja: 'またね。' }], { language: 'vi', translationModel: 'jvr', pages, progress() {} });
  assert.match(requests[2].messages[1].content, /with who speaks to whom.*\n台詞14。 => em → chị \(em–chị\)\| Lượt 2 câu 2\.\n台詞15。 => Câu sửa tay\.\n/);
});

test('JVR keeps a line whose loop could be removed and asks again for English', async () => {
  const replies = ['Tôi tôi tôi không biết', 'Wait, are you there?', 'Khoan, cậu có đó không?'];
  const requests = [];
  const { app } = loadFrontend({
    async browserCompletion(request) {
      requests.push(request);
      return { choices: [{ finish_reason: 'stop', message: { content: jvrReply('jvr', replies[requests.length - 1]) } }] };
    },
  });
  const options = { language: 'vi', translationModel: 'jvr', pages: [], progress() {} };
  const looped = await app.translateIndexPage([{ ja: 'わからない' }], options);
  assert.equal(looped.entries[0].translation, 'Tôi không biết');
  assert.equal(requests.length, 1);

  const english = await app.translateIndexPage([{ ja: '待って、いるの？' }], options);
  assert.equal(english.entries[0].translation, 'Khoan, cậu có đó không?');
  assert.deepEqual(requests.map(r => r.chat_template_kwargs.enable_thinking), [true, true, false]);
});

test('a form of address that does not fit the Japanese is reported', () => {
  const { app } = loadFrontend({});
  assert.ok(app.detectJvrPronounDrift([], { B001: 'Ngài ơi, sứ giả đến rồi.' }, { B001: '陛下、使者が参りました。' }));
});

test('JVR asks again when a reply hands back the lines of the page before', async () => {
  const pages = [{ entries: [
    { ja: 'おはよう', translation: 'Chào em!' },
    { ja: '早いね', translation: 'Em dậy sớm thế.' },
  ] }];
  for (const translationModel of ['jvr', 'jvr-lite', 'jvr-9-quality']) {
    const replies = [['Chào em!', 'Em dậy sớm thế.'], ['Gặp lại sau nhé.', 'Đi cẩn thận.']];
    let asked = 0;
    const { app } = loadFrontend({
      async browserCompletion() {
        return { choices: [{ finish_reason: 'stop', message: { content: jvrReply(translationModel, ...replies[asked++]) } }] };
      },
    });
    const { entries } = await app.translateIndexPage([{ ja: 'またね' }, { ja: '気をつけて' }], {
      translationModel, language: 'vi', pages, progress() {},
    });
    assert.deepEqual(entries.map(entry => entry.translation), ['Gặp lại sau nhé.', 'Đi cẩn thận.']);
    assert.equal(asked, 2);
  }
});

test('installBrowserModel downloads pinned JVR 7 weights (~12.7 GB) to OPFS without WASM load, and browserChat loads with n_ctx 6144', async () => {
  const downloadedUrls = [];
  const loadedUrls = [];
  const loadOptions = [];
  const messages = [];
  let chatCalls = 0;
  class FakeModelManager {
    async getModelOrDownload(source, options) {
      downloadedUrls.push(source.url);
      options.progressCallback?.({ loaded: 8_500_000_000, total: 12_728_497_888 });
      return { url: source.url };
    }
  }
  const { app } = loadFrontend({
    ModelManager: FakeModelManager,
    browserLoad(url, options) {
      loadedUrls.push(url);
      loadOptions.push(options);
    },
    async browserCompletion() {
      chatCalls++;
      return { choices: [] };
    },
  });

  await app.installBrowserModel('jvr', msg => messages.push(msg));
  assert.equal(downloadedUrls.length, 1);
  assert.equal(loadedUrls.length, 0);
  assert.equal(downloadedUrls[0], 'https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF/resolve/c099eb48e663fd284577b04978a94ffccb261841/gemma-4-26B-A4B-it-UD-Q3_K_M.gguf');
  assert.ok(messages.some(m => m.includes('JVR')));

  await app.browserChat('jvr', { messages: [] }, () => {});
  assert.equal(loadedUrls.length, 1);
  assert.equal(loadOptions[0].n_ctx, 6144);
  assert.equal(chatCalls, 1);
});

test('setupSharedTranslationSettings toggles the JVR Install/Clear buttons by cache state', async () => {
  const domFields = new Map();
  let cachedList = [];
  class FakeCache {
    async list() { return cachedList; }
    async clear() { cachedList = []; }
  }
  class FakeModelManager {
    async getModelOrDownload(source) {
      cachedList = [{ name: 'abc_gemma-4-26B-A4B-it-UD-Q3_K_M.gguf', size: 12_728_497_888, metadata: { originalURL: source.url } }];
      return { url: source.url };
    }
  }
  const makeEl = (id, init = {}) => {
    const handlers = {};
    const el = {
      id,
      value: '',
      hidden: false,
      disabled: false,
      textContent: '',
      options: [],
      addEventListener(type, fn) { (handlers[type] ||= []).push(fn); },
      dispatchEvent(ev) { for (const fn of handlers[ev.type] || []) fn(ev); },
      click() { this.dispatchEvent({ type: 'click' }); },
      replaceChildren(...items) { this.options = items; this.value = items[0]?.value ?? ''; },
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      ...init,
    };
    domFields.set(id, el);
    return el;
  };
  for (const [id, init] of [
    ['local-model', { value: 'index-translate-9b' }],
    ['local-target', { value: 'en' }],
    ['jvr-install-model', { hidden: false, disabled: false }],
    ['jvr-cancel-model', { hidden: true }],
    ['jvr-clear-models', { hidden: true }],
    ['jvr-model-storage', { textContent: '' }],
    ['free-target', { value: 'vi' }],
    ['hy-mt3-vi-note', { hidden: true }],
    ['hy-mt3-note', { hidden: true }],
    ['index-model-note', { hidden: false }],
  ]) makeEl(id, init);

  let docListeners = {};
  const { app } = loadFrontend({
    CacheManager: FakeCache,
    ModelManager: FakeModelManager,
    Event: class Event { constructor(type) { this.type = type; } },
    document: {
      querySelectorAll: () => [],
      getElementById: id => domFields.get(id) ?? makeEl(id),
      addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); },
      dispatchEvent(ev) { for (const fn of docListeners[ev.type] || []) fn(ev); },
    },
  });

  app.editorState.translationMode = 'local';
  app.setupSharedTranslationSettings();
  await new Promise(r => setTimeout(r, 10));

  assert.equal(domFields.get('jvr-install-model').hidden, false);
  assert.equal(domFields.get('jvr-clear-models').hidden, true);
  assert.match(domFields.get('jvr-model-storage').textContent, /Chưa cài/);

  domFields.get('jvr-install-model').click();
  await new Promise(r => setTimeout(r, 15));
  assert.equal(domFields.get('jvr-install-model').hidden, true);
  assert.equal(domFields.get('jvr-clear-models').hidden, false);
  assert.match(domFields.get('jvr-model-storage').textContent, /Đã cài sẵn/);
});

test('JVR 7 Lite (~4.2 GB E4B QAT) loads pinned GGUF, translates, and syncs version picker', async () => {
  const downloadedUrls = [];
  const loadedUrls = [];
  const loadOptions = [];
  const requests = [];
  class FakeModelManager {
    async getModelOrDownload(source, options) {
      downloadedUrls.push(source.url);
      options.progressCallback?.({ loaded: 2_100_000_000, total: 4_215_695_776 });
      return { url: source.url };
    }
  }
  const { app } = loadFrontend({
    ModelManager: FakeModelManager,
    browserLoad(url, options) {
      loadedUrls.push(url);
      loadOptions.push(options);
    },
    async browserCompletion(request) {
      requests.push(request);
      return { choices: [{ finish_reason: 'stop', message: { content: '1| em → chị (em–chị)| Cảm ơn chị!' } }] };
    },
  });

  await app.installBrowserModel('jvr-lite', () => {});
  assert.equal(
    downloadedUrls[0],
    'https://huggingface.co/surinatheworld/JVR/resolve/92f7a49bcf7a7faa40a236ff6437900aad655590/gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf',
  );
  assert.equal(loadedUrls.length, 0);

  const entries = [{ ja: 'ありがとう' }];
  await assert.rejects(
    app.translateIndexPage(entries, { language: 'en', translationModel: 'jvr-lite', pages: [], progress() {} }),
    /JVR 7 Lite chỉ dịch Nhật sang tiếng Việt/,
  );
  await assert.rejects(
    app.translateIndexPage(entries, { language: 'vi', sourceLang: 'ko', translationModel: 'jvr-lite', pages: [], progress() {} }),
    /JVR 7 Lite chỉ hỗ trợ truyện tiếng Nhật/,
  );

  const result = await app.translateIndexPage(entries, { language: 'vi', translationModel: 'jvr-lite', pages: [], progress() {} });
  assert.equal(result.entries[0].translation, 'Cảm ơn chị!');
  assert.deepEqual(loadedUrls, [
    'https://huggingface.co/surinatheworld/JVR/resolve/92f7a49bcf7a7faa40a236ff6437900aad655590/gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf',
  ]);
  assert.equal(loadOptions[0].n_ctx, 4096);
  assert.equal(requests[0].chat_template_kwargs?.enable_thinking, false);

  const domFields = new Map();
  let cachedList = [];
  class FakeCache {
    async list() { return cachedList; }
    async clear() { cachedList = []; }
  }
  const makeEl = (id, init = {}) => {
    const handlers = {};
    const el = {
      id,
      value: '',
      hidden: false,
      disabled: false,
      textContent: '',
      options: [],
      addEventListener(type, fn) { (handlers[type] ||= []).push(fn); },
      dispatchEvent(ev) { for (const fn of handlers[ev.type] || []) fn(ev); },
      click() { this.dispatchEvent({ type: 'click' }); },
      replaceChildren(...items) { this.options = items; this.value = items[0]?.value ?? ''; },
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      ...init,
    };
    domFields.set(id, el);
    return el;
  };
  for (const [id, init] of [
    ['local-model', { value: 'index-translate-9b' }],
    ['local-target', { value: 'vi' }],
    ['jvr-model', { value: 'jvr-lite' }],
    ['jvr-model-note', { textContent: '' }],
    ['jvr-install-model', { hidden: false, disabled: false }],
    ['jvr-cancel-model', { hidden: true }],
    ['jvr-clear-models', { hidden: true }],
    ['jvr-model-storage', { textContent: '' }],
    ['free-target', { value: 'vi' }],
    ['hy-mt3-vi-note', { hidden: true }],
    ['hy-mt3-note', { hidden: true }],
    ['index-model-note', { hidden: false }],
  ]) makeEl(id, init);

  const ui = loadFrontend({
    CacheManager: FakeCache,
    Event: class Event { constructor(type) { this.type = type; } },
    document: {
      querySelectorAll: () => [],
      getElementById: id => domFields.get(id) ?? makeEl(id),
      addEventListener() {},
      dispatchEvent() {},
    },
  });
  ui.app.editorState.translationMode = 'jvr';
  ui.app.setupSharedTranslationSettings();
  await new Promise(r => setTimeout(r, 10));

  assert.match(domFields.get('jvr-model-note').textContent, /4,2 GB/);
  assert.match(domFields.get('jvr-model-storage').textContent, /4,2 GB/);

  domFields.get('jvr-model').value = 'jvr';
  domFields.get('jvr-model').dispatchEvent({ type: 'change' });
  assert.match(domFields.get('jvr-model-note').textContent, /12,7 GB/);
  assert.match(domFields.get('jvr-model-storage').textContent, /12,7 GB/);
});

test('JVR 9 Quality is the default, and an installed JVR 7 Lite nobody chose by hand stays selected', async () => {
  const page = readFileSync(join(__dirname, '../frontend/pages/translation-settings.html'), 'utf8');
  const picker = page.slice(page.indexOf('<select id="jvr-model">'), page.indexOf('</select>', page.indexOf('<select id="jvr-model">')));
  assert.deepEqual([...picker.matchAll(/value="([^"]+)" selected/g)].map(match => match[1]), ['jvr-9-quality']);

  const lite = { name: 'abc_gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf', size: 4_215_695_776, metadata: {} };
  const selectedAfterStart = async (cached, prefs, processing = false) => {
    const fields = new Map();
    const makeEl = id => {
      const handlers = {};
      const el = {
        id, value: '', hidden: false, disabled: false, textContent: '', options: [],
        addEventListener(type, fn) { (handlers[type] ||= []).push(fn); },
        dispatchEvent(ev) { for (const fn of handlers[ev.type] || []) fn(ev); },
        replaceChildren(...items) { this.options = items; this.value = items[0]?.value ?? ''; },
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      };
      fields.set(id, el);
      return el;
    };
    makeEl('jvr-model').value = 'jvr-9-quality';
    const { app } = loadFrontend({
      CacheManager: class { async list() { return cached; } },
      Event: class Event { constructor(type) { this.type = type; } },
      localStorage: { getItem: key => key === 'lilyzono.web.prefs' ? JSON.stringify(prefs) : null, setItem() {} },
      document: {
        querySelectorAll: () => [],
        getElementById: id => fields.get(id) ?? makeEl(id),
        addEventListener() {},
        dispatchEvent() {},
      },
    });
    app.setupSharedTranslationSettings();
    app.editorState.processing = processing;
    await new Promise(r => setTimeout(r, 10));
    return fields.get('jvr-model').value;
  };
  assert.equal(await selectedAfterStart([], {}), 'jvr-9-quality');
  assert.equal(await selectedAfterStart([lite], {}), 'jvr-lite');
  assert.equal(await selectedAfterStart([lite], { jvrModel: 'jvr-9-quality' }), 'jvr-9-quality');
  assert.equal(await selectedAfterStart([lite], {}, true), 'jvr-9-quality', 'a running job keeps its model');
});

test('translateIndexPage emits panel grouping and auto-extracted chapter glossary across pages', async () => {
  const requests = [];
  const { app } = loadFrontend({
    async browserCompletion(request) {
      requests.push(request);
      return {
        model: 'index-translate-9b',
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ B001: 'Này Frieren!', B002: 'Đi thôi.' }) } }],
      };
    },
  });
  const panelA = { left: 0.5, top: 0.05, right: 0.95, bottom: 0.45 };
  const panelB = { left: 0.05, top: 0.5, right: 0.95, bottom: 0.95 };
  const pages = [
    { entries: [{ ja: 'フリーレンが来た', translation: 'Frieren đã tới rồi' }] },
    { entries: [{ ja: 'フリーレン、気をつけて', translation: 'Frieren, cẩn thận đấy' }] },
    { entries: [{ ja: 'p3', translation: 't3' }] },
    { entries: [{ ja: 'p4', translation: 't4' }] },
    { entries: [{ ja: 'p5', translation: 't5' }] },
    { entries: [{ ja: 'p6', translation: 't6' }] },
  ];
  await app.translateIndexPage(
    [
      { ja: 'おいフリーレン！', kind: 'dialogue', panel: panelA },
      { ja: '行くぞ。', kind: 'dialogue', panel: panelB },
    ],
    { language: 'vi', pages, progress() {} },
  );
  const sys = requests[0].messages[0].content;
  assert.match(sys, /Panel grouping \(reading order\): Panel 1: B001; Panel 2: B002/);
  assert.match(sys, /\[Chapter recurring terms\]/);
  assert.match(sys, /フリーレン → Frieren/);
});

test('JVR 9 requires four complete pinned shards or the previous single-file cache', async () => {
  const entries = [];
  const installs = [];
  const { app } = loadFrontend({
    CacheManager: class { async list() { return entries; } },
    ModelManager: class { async getModelOrDownload(source) { installs.push(source.url); } },
    navigator: { storage: { getDirectory() {}, async estimate() { return { quota: 8e9, usage: 7e9 }; } } },
  });
  const model = 'jvr-9-quality';
  const first = app.BROWSER_MODELS[model].url;
  const cached = async () => (await app.inspectBrowserModels()).cachedModels.includes(model);
  const file = (originalURL, size) => ({ name: originalURL.split('/').pop(), size, metadata: { originalURL, originalSize: size } });
  const sizes = [1_913_116_448, 1_888_776_864, 1_898_727_008, 1_015_736_928];
  for (const [i, size] of sizes.entries()) {
    assert.equal(await cached(), false);
    entries.push(file(first.replace('00001-of', `0000${i + 1}-of`), size));
  }
  assert.equal(await cached(), true);
  await app.installBrowserModel(model, () => {});
  assert.equal(installs.pop(), first);
  entries[3].size--;
  assert.equal(await cached(), false);
  entries[3].size++;
  entries[3].metadata.originalURL = entries[3].metadata.originalURL.replace(/resolve\/[^/]+/, 'resolve/main');
  assert.equal(await cached(), false);
  const legacy = 'https://huggingface.co/unsloth/gemma-4-12B-it-qat-GGUF/resolve/980b060c40a8539ac159e0501a3e0f66a6365af3/gemma-4-12B-it-qat-UD-Q4_K_XL.gguf';
  entries.push(file(legacy, 6_716_356_800));
  assert.equal(await cached(), true);
  await app.installBrowserModel(model, () => {});
  assert.equal(installs.pop(), legacy);
});

test('JVR 7 goes on with the larger file saved by an earlier version, if it is complete', async () => {
  const larger = 'https://huggingface.co/surinatheworld/JVR/resolve/e5167e5aec341e13883a89b2c84c8891be22680c/gemma-4-26B-A4B-it-UD-Q4_K_M.gguf';
  const smaller = 'https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF/resolve/c099eb48e663fd284577b04978a94ffccb261841/gemma-4-26B-A4B-it-UD-Q3_K_M.gguf';
  const file = (originalURL, size) => ({ name: originalURL.split('/').pop(), size, metadata: { originalURL, originalSize: size } });
  const used = async (entries, free = 100e9) => {
    const urls = [];
    const { app } = loadFrontend({
      CacheManager: class { async list() { return entries; } },
      ModelManager: class { async getModelOrDownload(source) { urls.push(source.url); } },
      navigator: { storage: { getDirectory() {}, async estimate() { return { quota: free, usage: 0 }; } } },
      browserLoad(url) { urls.push(url); },
      async browserCompletion() { return { choices: [] }; },
    });
    const saved = (await app.inspectBrowserModels()).cachedModels.includes('jvr');
    await app.installBrowserModel('jvr', () => {});
    await app.browserChat('jvr', { messages: [] }, () => {});
    return { saved, urls };
  };
  assert.deepEqual(await used([]), { saved: false, urls: [smaller, smaller] });
  assert.deepEqual(await used([file(larger, 16_947_541_728)], 1e9), { saved: true, urls: [larger, larger] });
  assert.deepEqual(await used([file(larger, 9_000_000_000)]), { saved: false, urls: [smaller, smaller] });
  assert.deepEqual(await used([file(larger, 16_947_541_728), file(smaller, 12_728_497_888)]), { saved: true, urls: [smaller, smaller] });
  await assert.rejects(used([], 13e9), /cần khoảng 13\.3 GB, còn 13\.0 GB/);
  // WebView2 reports 10 GiB free however much more the disk has.
  assert.deepEqual(await used([], 10 * 2 ** 30), { saved: false, urls: [smaller, smaller] });
});

test('JVR 9 Quality (~6.7 GB 12B QAT) loads its shards, keeps the names of the guide and asks again when a reply is cut off', async () => {
  const downloadedUrls = [];
  const loadedUrls = [];
  const loadOptions = [];
  const requests = [];
  class FakeModelManager {
    async getModelOrDownload(source, options) {
      downloadedUrls.push(source.url);
      options.progressCallback?.({ loaded: 3_358_178_400, total: 6_716_356_800 });
      return { url: source.url };
    }
  }
  const { app } = loadFrontend({
    ModelManager: FakeModelManager,
    browserLoad(url, options) {
      loadedUrls.push(url);
      loadOptions.push(options);
    },
    async browserCompletion(request) {
      requests.push(request);
      if (requests.length === 1) {
        return { choices: [{ finish_reason: 'stop', message: { content: '<think>check roles</think>\n1| Anh chưa ngủ à?\n2| Haruka đang chờ đấy.' } }] };
      }
      if (requests.length === 2) {
        return { choices: [{ finish_reason: 'length', message: { content: '1| bị cắt' } }] };
      }
      return { choices: [{ finish_reason: 'stop', message: { content: '1| Lượt thứ hai.' } }] };
    },
  });

  await app.installBrowserModel('jvr-9-quality', () => {});
  assert.match(
    downloadedUrls[0],
    /^https:\/\/huggingface\.co\/surinatheworld\/JVR\/resolve\/[0-9a-f]{40}\/jvr9-quality\/JVR-9-12B-QAT-Q4_0-00001-of-00004\.gguf$/,
  );

  const entries = [{ ja: '[em/anh] まだ起きてたの？' }, { ja: '   ' }, { ja: '春香は待ってるよ。' }];
  await assert.rejects(
    app.translateIndexPage(entries, { language: 'en', translationModel: 'jvr-9-quality', pages: [], progress() {} }),
    /JVR 9 Quality chỉ dịch Nhật sang tiếng Việt/,
  );
  await assert.rejects(
    app.translateIndexPage(entries, { language: 'vi', sourceLang: 'ko', translationModel: 'jvr-9-quality', pages: [], progress() {} }),
    /JVR 9 Quality chỉ hỗ trợ truyện tiếng Nhật/,
  );

  const result = await app.translateIndexPage(entries, {
    language: 'vi',
    translationModel: 'jvr-9-quality',
    instructions: '春香 → Haruka',
    pages: [],
    progress() {},
  });
  assert.deepEqual(
    result.entries.map(e => e.translation),
    ['Anh chưa ngủ à?', '', 'Haruka đang chờ đấy.'],
  );
  assert.equal(loadOptions[0].n_ctx, 4096);
  assert.equal(loadOptions[0].cache_type_k, 'q8_0');
  assert.match(requests[0].messages[1].content, /Names: 春香 = Haruka/);

  const secondTry = await app.translateIndexPage([{ ja: 'テスト' }], {
    language: 'vi',
    translationModel: 'jvr-9-quality',
    pages: [],
    progress() {},
  });
  assert.equal(secondTry.entries[0].translation, 'Lượt thứ hai.');
  assert.deepEqual(requests.slice(1).map(r => r.chat_template_kwargs.enable_thinking), [true, false]);
});

test('In the Windows app, JVR downloads into the engine and is run by it', async () => {
  const requests = [];
  const messages = [];
  let model = { state: 'absent', bytes: 6_716_357_248 };
  let jvr7 = 'absent';
  let reply = () => Response.json({ choices: [{ finish_reason: 'stop', message: { content: '1| Chào.' } }] });
  let cached = [];
  const { app } = loadFrontend({
    location: { search: '?engine=1' },
    performance,
    CacheManager: class { async list() { return cached; } async clear() { cached = []; } },
    ModelManager: class { async getModelOrDownload() { throw new Error('WebView2 must not download it'); } },
    async browserLoad(url) { requests.push(url); },
    async browserCompletion() { return { choices: [] }; },
    async fetch(url, options = {}) {
      const { pathname, search } = new URL(url);
      if (pathname === '/status') return Response.json({ engine: '1', state: { phase: 'ready' }, highres: null, lama: null, jvr: true });
      if (pathname === '/jvr') {
        const now = model;
        if (model.state === 'downloading') model = { ...model, state: 'ready' };
        return Response.json({ 'jvr-9-quality': now, 'jvr': { state: jvr7, bytes: 11_026_638_144 } });
      }
      requests.push(`${options.method} ${pathname}${search}`);
      if (pathname === '/jvr/install') model = { ...model, state: 'downloading', done: 3_358_178_624 };
      if (pathname === '/jvr/remove') model = { ...model, state: 'absent' };
      if (pathname === '/jvr/chat') return reply(JSON.parse(options.body));
      return Response.json({});
    },
  });
  const id = 'jvr-9-quality';
  await app.installBrowserModel(id, message => messages.push(message));
  assert.deepEqual(requests.splice(0), [`POST /jvr/install?model=${id}`]);
  assert.ok(messages.some(message => /Đang tải JVR 9 Quality: 3\.36 \/ 6\.72 GB \(50%\)/.test(message)));
  const info = await app.inspectBrowserModels();
  assert.deepEqual([...info.cachedModels], [id]);
  assert.equal(info.totalBytes, 6_716_357_248);
  assert.equal(info.engineBytes.jvr, 11_026_638_144);
  await app.installBrowserModel('jvr', message => messages.push(message)).catch(() => {});
  assert.ok(messages.includes('Đang chuẩn bị tải JVR 7 (~11,0 GB) về thiết bị…'));
  assert.deepEqual(requests.splice(0), ['POST /jvr/install?model=jvr']);

  let asked;
  const answer = reply;
  reply = body => { asked = body; return answer(); };
  const result = await app.browserChat(id, { messages: [{ role: 'user', content: '1: やあ' }], max_tokens: 9 }, () => {});
  assert.equal(result.choices[0].message.content, '1| Chào.');
  assert.deepEqual(requests.splice(0), [`POST /jvr/chat?model=${id}`]);
  assert.equal(asked.reasoning_budget_tokens, 768);
  assert.equal(asked.max_tokens, 9);
  assert.equal(asked.n, undefined);

  // JVR 7 writes three drafts at once, and the one most like the others is used.
  jvr7 = 'ready';
  const drafts = ['Đợi tớ với!', 'Chờ chút, đợi em!', 'Đợi em với!'].map((text, index) =>
    ({ index, finish_reason: 'stop', message: { content: jvrReply('jvr', text) } }));
  reply = body => { asked = body; return Response.json({ choices: drafts }); };
  const page = await app.translateIndexPage([{ ja: '待って！' }], { language: 'vi', translationModel: 'jvr', pages: [], progress() {} });
  assert.equal(page.entries[0].translation, 'Đợi em với!');
  assert.deepEqual([asked.n, asked.temperature, asked.seed], [3, 0.6, 1412]);
  assert.deepEqual(requests.splice(0), ['POST /jvr/chat?model=jvr']);

  reply = () => new Response('llama.cpp stopped', { status: 500 });
  await assert.rejects(app.browserChat(id, { messages: [] }, () => {}), /Không chạy được JVR 9 Quality trên máy này\. llama\.cpp stopped/);
  const abort = new AbortController();
  reply = () => { abort.abort(); return new Response('Stopped', { status: 500 }); };
  requests.length = 0;
  await assert.rejects(app.browserChat(id, { messages: [], abortSignal: abort.signal }, () => {}), { name: 'AbortError' });
  assert.deepEqual(requests.splice(0), [`POST /jvr/chat?model=${id}`, 'POST /jvr/stop?model=']);

  // Another model needs the graphics card that llama.cpp holds.
  await app.browserChat('hy-mt3', { messages: [] }, () => {});
  assert.deepEqual(requests.splice(0), ['POST /jvr/close?model=', app.BROWSER_MODELS['hy-mt3'].url]);

  await app.clearBrowserModelCache();
  assert.deepEqual(requests.splice(0), ['POST /jvr/remove?model=']);

  // Saved in WebView2 by an earlier version: it goes on there.
  const legacy = 'https://huggingface.co/unsloth/gemma-4-12B-it-qat-GGUF/resolve/980b060c40a8539ac159e0501a3e0f66a6365af3/gemma-4-12B-it-qat-UD-Q4_K_XL.gguf';
  cached = [{ name: 'x', size: 6_716_356_800, metadata: { originalURL: legacy, originalSize: 6_716_356_800 } }];
  await app.browserChat(id, { messages: [] }, () => {});
  assert.deepEqual(requests, ['POST /jvr/close?model=', legacy]);
});
