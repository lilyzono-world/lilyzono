const assert = require('node:assert/strict');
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

test('setupSharedTranslationSettings syncs browser model selection and Hy-MT3 English lock between editor and raw UI', () => {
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
      ...init,
    };
    domFields.set(id, el);
    return el;
  };
  const tabs = [
    makeEl('script-local-tab', { textContent: 'Index / Hy-MT3' }),
    makeEl('script-file-tab', { textContent: 'Chọn Model xử lý ảnh' }),
    makeEl('script-free-tab', { textContent: 'Google Dịch' }),
  ];
  makeEl('raw-translation-provider', { value: 'local' });
  makeEl('raw-local-model', { value: 'index-translate-9b' });
  makeEl('raw-local-note', { textContent: '' });
  makeEl('raw-target', { value: 'vi' });
  makeEl('raw-translation-guide', { value: '' });
  makeEl('local-model', { value: 'index-translate-9b' });
  makeEl('local-target', { value: 'vi' });
  makeEl('local-guide', { value: '' });
  makeEl('free-target', { value: 'vi' });
  makeEl('free-guide', { value: '' });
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
      querySelectorAll: () => tabs,
      getElementById: id => domFields.get(id) ?? makeEl(id),
      addEventListener() {},
      dispatchEvent() {},
    },
  });

  app.editorState.translationMode = 'local';
  app.setupSharedTranslationSettings();
  assert.equal(domFields.get('raw-local-model').value, 'index-translate-9b');
  assert.match(domFields.get('raw-local-note').textContent, /Index-Translate 9B/);

  domFields.get('raw-local-model').value = 'hy-mt3-vi';
  domFields.get('raw-local-model').dispatchEvent({ type: 'change' });
  assert.equal(domFields.get('local-model').value, 'hy-mt3-vi');
  assert.equal(domFields.get('local-target').value, 'vi');
  assert.equal(domFields.get('raw-target').value, 'vi');
  assert.equal(domFields.get('raw-target').disabled, true);
  assert.equal(domFields.get('hy-mt3-vi-note').hidden, false);
  assert.equal(domFields.get('hy-mt3-note').hidden, true);
  assert.equal(domFields.get('index-model-note').hidden, true);
  assert.match(domFields.get('raw-local-note').textContent, /Bergamot EN→VI/);

  domFields.get('raw-local-model').value = 'index-translate-9b';
  domFields.get('raw-local-model').dispatchEvent({ type: 'change' });
  assert.equal(domFields.get('raw-target').disabled, false);
  assert.equal(domFields.get('index-model-note').hidden, false);

  domFields.get('raw-local-model').value = 'hy-mt3';
  domFields.get('raw-local-model').dispatchEvent({ type: 'change' });
  assert.equal(domFields.get('local-model').value, 'hy-mt3');
  assert.equal(domFields.get('local-target').value, 'en');
  assert.equal(domFields.get('raw-target').value, 'en');
  assert.equal(domFields.get('raw-target').disabled, true);
  assert.equal(domFields.get('hy-mt3-note').hidden, false);
  assert.equal(domFields.get('index-model-note').hidden, true);
  assert.match(domFields.get('raw-local-note').textContent, /Hy-MT3 1\.8B · Nhật → English/);

  domFields.get('raw-local-model').value = 'jvr';
  domFields.get('raw-local-model').dispatchEvent({ type: 'change' });
  assert.equal(domFields.get('local-model').value, 'jvr');
  assert.equal(domFields.get('local-target').value, 'vi');
  assert.equal(domFields.get('raw-target').value, 'vi');
  assert.equal(domFields.get('raw-target').disabled, true);
  assert.equal(domFields.get('index-model-note').hidden, true);
  assert.equal(domFields.get('hy-mt3-note').hidden, true);
  assert.match(domFields.get('raw-local-note').textContent, /JVR 7/);
  assert.ok(dispatched.length > 0);
});

test('JVR 7 loads the verified Gemma 4 26B A4B GGUF revision and translates directly into Vietnamese', async () => {
  const loads = [];
  const requests = [];
  const { app } = loadFrontend({
    browserLoad(url, options) { loads.push({ url, context: options.n_ctx }); },
    async browserCompletion(request) {
      requests.push(request);
      return { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ B001: 'Cảm ơn chị!' }) } }] };
    },
  });
  const entries = [{ ja: 'ありがとう' }];
  const options = { language: 'vi', translationModel: 'jvr', pages: [], progress() {} };
  await assert.rejects(app.translateIndexPage(entries, { ...options, language: 'en' }), /chỉ dịch Nhật sang tiếng Việt/);
  assert.equal(loads.length, 0);

  const result = await app.translateIndexPage(entries, options);
  assert.equal(result.entries[0].translation, 'Cảm ơn chị!');
  assert.deepEqual(loads, [{
    url: 'https://huggingface.co/surinatheworld/JVR/resolve/e5167e5aec341e13883a89b2c84c8891be22680c/gemma-4-26B-A4B-it-UD-Q4_K_M.gguf',
    context: 4096,
  }]);
  assert.equal(requests[0].chat_template_kwargs?.enable_thinking, false);
  assert.match(requests[0].messages[0].content, /dịch giả manga Nhật → Việt/);
  assert.deepEqual(Array.from(requests[0].response_format.json_schema.schema.required), ['B001']);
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

test('JVR and Lite reject images before loading and send only numbered text to inference', async () => {
  const requests = [];
  const { app } = loadFrontend({
    async browserCompletion(request) {
      requests.push(request);
      return { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ B002: 'Chào chị!' }) } }] };
    },
  });
  for (const translationModel of ['jvr', 'jvr-lite']) {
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
    assert.deepEqual(JSON.parse(request.messages.at(-1).content), { B002: entries[1].ja });
    assert.doesNotMatch(JSON.stringify(request), /private-pixels/);
  }
});

test('JVR 7 mode uses Gemma 4 non-thinking JSON sampling, Japanese cues, 15-register pronoun lock, drift corrective retry, and blocks romaji SFX & repetition loops', async () => {
  const requests = [];
  const { app } = loadFrontend({
    async browserCompletion(request) {
      requests.push(request);
      if (requests.length === 1) {
        return { model: 'jvr', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ B001: 'Chào chị!', B002: 'Doki' }) } }] };
      }
      if (requests.length === 2) {
        return { model: 'jvr', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ B001: 'Chào chị!', B002: 'THÌNH THỊCH' }) } }] };
      }
      if (requests.length === 3) {
        return { model: 'jvr', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ B001: 'Bên đó sao rồi?' }) } }] };
      }
      return { model: 'jvr', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ B001: 'Em sao rồi?' }) } }] };
    },
  });

  assert.equal(app.isJvrRomajiSfxLeak('Doki'), true);
  assert.equal(app.isJvrRomajiSfxLeak('Shiiin!!'), true);
  assert.equal(app.isJvrRomajiSfxLeak('THÌNH THỊCH'), false);
  const hints = app.lookupJvrSfxHints({ B001: 'おはよう', B002: 'ドキッ' }, ['B002']);
  assert.equal(hints.length, 1);
  assert.match(hints[0], /THÌNH THỊCH/);

  assert.equal(app.hasJvrRepetitionDefect('Tôi tôi tôi không biết'), true);
  assert.equal(app.hasJvrRepetitionDefect('Không, không, không thể nào'), true);
  assert.equal(app.hasJvrRepetitionDefect('Anh ơi anh ơi anh ơi'), true);
  assert.equal(app.hasJvrRepetitionDefect('Tôi không biết tôi không biết'), true);
  assert.equal(app.hasJvrRepetitionDefect('Ààààààà!'), true);
  assert.equal(app.hasJvrRepetitionDefect('tôitôitôitôi'), true);
  assert.equal(app.hasJvrRepetitionDefect('Cái gì cái gì cái gì cái gì cái gì cái gì'), true);
  assert.equal(app.hasJvrRepetitionDefect('Từ từ thôi!'), false);
  assert.equal(app.hasJvrRepetitionDefect('RÀO RÀO'), false);
  assert.equal(app.hasJvrRepetitionDefect('ẦM ẦM ẦM'), false);
  assert.equal(app.hasJvrRepetitionDefect('Đi đi!'), false);
  assert.equal(
    app.hasJvrPageRepetitionDefect(
      { B001: 'Tôi không hiểu đâu', B002: 'Tôi không hiểu đâu', B003: 'Tôi không hiểu đâu' },
      { B001: 'あ', B002: 'い', B003: 'う' },
    ),
    true,
  );
  assert.equal(app.cleanJvrTranslationText('  "Xin chào......"  '), 'Xin chào…');

  const jaCues = app.detectJvrJaPronounCues({
    B001: 'お姉ちゃん、そっちは大丈夫？',
    B002: 'お前も先輩に挨拶しろ',
    B003: '陛下のお通りだ',
  });
  assert.ok(jaCues.some(c => c.includes('chị – em')));
  assert.ok(jaCues.some(c => c.includes('そっち/こっち')));
  assert.ok(jaCues.some(c => c.includes('お前')));
  assert.ok(jaCues.some(c => c.includes('陛下')));

  const page1Entries = [{ ja: 'お姉ちゃんおはよう', kind: 'dialogue' }, { ja: 'ドキッ', kind: 'free_text' }];
  await assert.rejects(app.translateIndexPage(page1Entries, {
    language: 'en',
    translationModel: 'jvr',
    pages: [],
    progress() {},
  }), /tiếng Việt/);
  assert.equal(requests.length, 0);

  const page1 = await app.translateIndexPage(page1Entries, {
    language: 'vi',
    translationModel: 'jvr',
    instructions: '先輩 → chị',
    pages: [],
    progress() {},
  });
  assert.equal(requests.length, 2);
  assert.deepEqual(Array.from(page1.entries, e => e.translation), ['Chào chị!', 'THÌNH THỊCH']);
  assert.equal(requests[0].temperature, 0.0);
  assert.equal(requests[0].top_p, 0.9);
  assert.equal(requests[0].top_k, 64);
  assert.equal(requests[0].penalty_repeat, 1.0);
  assert.equal(requests[0].chat_template_kwargs?.enable_thinking, false);
  assert.equal(requests[1].temperature, 0.15);
  assert.equal(requests[1].penalty_repeat, 1.05);
  assert.equal(requests[1].penalty_last_n, 96);
  assert.equal(requests[1].chat_template_kwargs?.enable_thinking, false);
  assert.equal(requests[1].messages[0].role, 'system');
  assert.match(requests[1].messages[0].content, /Vietnamese/);
  assert.match(requests[1].messages[0].content, /\[JVR SFX Lexicon Hints\]/);
  assert.match(requests[1].messages[0].content, /\[Japanese Pronoun & Address Cues\]/);
  assert.match(requests[1].messages[0].content, /THÌNH THỊCH/);

  const prevPage = {
    entries: [
      { ja: '姉さん', translation: 'Chị ơi đợi em với!' },
    ],
  };
  assert.ok(app.detectJvrPronounDrift([prevPage], { B001: 'Bạn sao thế?' }, { B001: 'どうした？' }));
  const page2 = await app.translateIndexPage([{ ja: 'そっちは？', kind: 'dialogue' }], {
    language: 'vi',
    translationModel: 'jvr',
    pages: [prevPage],
    progress() {},
  });
  assert.equal(page2.entries[0].translation, 'Em sao rồi?');
  assert.equal(requests.length, 4);
  assert.match(requests[2].messages[0].content, /\[Active Pronoun Lock\]/);
  assert.match(requests[2].messages[0].content, /chị – em/);
  assert.match(requests[3].messages[0].content, /\[Correction\]/);
  assert.equal(requests[2].messages.some(m => m.role === 'assistant'), true);
});

test('JVR v2.5 classifies SelfName, catches hyphenated stutters & tai-ha/ta-nguoi drift, and salvages repaired outputs', async () => {
  let calls = 0;
  const { app } = loadFrontend({
    async browserCompletion() {
      calls++;
      return {
        model: 'jvr',
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ B001: 'Tôi tôi tôi không biết' }) } }],
      };
    },
  });

  assert.equal(
    app.classifyJvrPronounRegisters(['Mẹ ơi, hôm nay bé Hana được giải nhất!']).includes('self-name'),
    true,
  );
  assert.equal(
    app.classifyJvrPronounRegisters(['Cậu bé chạy nhanh quá!', 'Cô bé đó giỏi lắm!']).includes('self-name'),
    false,
  );

  const cues = app.detectJvrJaPronounCues({
    B001: 'お嬢様、お義兄さんが来ました',
    B002: 'あいつは逃げたぞ',
  });
  assert.ok(cues.some(c => c.includes('tiểu thư')));
  assert.ok(cues.some(c => c.includes('anh rể')));
  assert.ok(cues.some(c => c.includes('thằng đó')));

  assert.ok(app.detectJvrPronounDrift(
    [{ entries: [{ ja: '諸君', translation: 'Tại hạ đa tạ các hạ đã chỉ điểm.' }] }],
    { B001: 'Bạn sao thế?' },
    { B001: 'どうした？' },
  ));
  assert.ok(app.detectJvrPronounDrift(
    [{ entries: [{ ja: '我', translation: 'Ta cho ngươi một cơ hội.' }] }],
    { B001: 'Bạn đi đi!' },
    { B001: '行け！' },
  ));

  assert.equal(app.hasJvrRepetitionDefect('đ-đ-đ-đợi đã!'), true);
  assert.equal(app.hasJvrRepetitionDefect('k-k-k-không phải!'), true);
  assert.equal(app.hasJvrRepetitionDefect('Đ-Đâu phải!'), false);
  assert.equal(app.hasJvrRepetitionDefect('Ha ha ha!', 'わはは！'), false);

  assert.equal(app.repairJvrTranslationText('Tôi tôi tôi không biết'), 'Tôi không biết');
  assert.equal(app.repairJvrTranslationText('Không, không, không thể nào'), 'Không thể nào');
  assert.equal(app.repairJvrTranslationText('Àààààà!'), 'Ààà!');
  assert.equal(app.repairJvrTranslationText('tôitôitôitôi'), 'tôi');
  assert.equal(app.repairJvrTranslationText('Chị ở đây với em, chị ở đây với em'), 'Chị ở đây với em');
  assert.equal(app.repairJvrTranslationText('Từ từ thôi!'), 'Từ từ thôi!');
  assert.equal(app.repairJvrTranslationText('Đ-Đâu phải!'), 'Đ-Đâu phải!');
  assert.equal(app.repairJvrTranslationText('Ha ha ha!', 'ハハハ'), 'Ha ha ha!');

  const salvaged = await app.translateIndexPage([{ ja: 'わからない', kind: 'dialogue' }], {
    language: 'vi',
    translationModel: 'jvr',
    pages: [],
    progress() {},
  });
  assert.equal(calls, 3);
  assert.equal(salvaged.entries[0].translation, 'Tôi không biết');

  assert.equal(
    app.checkedLines({ B001: "Cậu đến rồi chứ?','B003':'Ừ." }, ['B001'], true, { B001: '来たの？' }),
    undefined,
  );
  assert.equal(
    app.checkedLines({ B001: 'Là 蒼穹石 đấy' }, ['B001'], true, { B001: '蒼穹石だ' }),
    undefined,
  );
});

test('JVR v3 blocks English leaks, romaji interjections, bridged near-repeats, and enforces direct honorific/toi drift checks', () => {
  const { app } = loadFrontend({});

  assert.equal(
    app.hasJvrEnglishLeak('Sera, the Lam Khung Thạch should be sleeping deep inside this ruin.'),
    true,
  );
  assert.equal(
    app.hasJvrEnglishLeak('Sera, Lam Khung Thạch hẳn đang ngủ sâu trong phế tích này.'),
    false,
  );
  assert.equal(app.hasJvrRomajiDialogueLeak('Yaba, phải chạy nhanh lên!'), true);
  assert.equal(app.hasJvrRomajiDialogueLeak('Nguy rồi, phải chạy nhanh lên!'), false);

  assert.equal(
    app.hasJvrRepetitionDefect('Thầy ơi, kiểu kiếm hôm nay của hôm nay thế nào vậy!'),
    true,
  );
  assert.equal(
    app.repairJvrTranslationText('Thầy ơi, kiểu kiếm hôm nay của hôm nay thế nào vậy!'),
    'Thầy ơi, kiểu kiếm hôm nay thế nào vậy!',
  );

  // Single-anchor Chị ơi + そっち literal 'bên đó' drift (eval-hospital/p3 pattern)
  assert.ok(app.detectJvrPronounDrift(
    [{ entries: [{ ja: 'お姉ちゃん', translation: 'Chị ơi, ở đây nhé.' }] }],
    { B001: 'Cảm thấy đau à, có lẽ là bên đó chứ?' },
    { B001: '痛かったの、もしかしてそっち？' },
  ));
  // Standalone "tôi" in anh-em / chau-chu-bac-co scenes
  assert.ok(app.detectJvrPronounDrift(
    [{ entries: [{ ja: '兄ちゃん', translation: 'Em xin lỗi anh nhé.' }] }],
    { B001: 'Tôi không sao đâu.' },
    { B001: '大丈夫だから。' },
  ));
  // Direct Japanese honorific anchors & sibling clash
  assert.ok(app.detectJvrPronounDrift(
    [],
    { B001: 'Ngài ơi, sứ giả đến rồi.' },
    { B001: '陛下、使者が参りました。' },
  ));
  assert.ok(app.detectJvrPronounDrift(
    [],
    { B001: 'Thầy ơi, con tập xong rồi.' },
    { B001: '師匠、終わりました！' },
  ));
  assert.ok(app.detectJvrPronounDrift(
    [],
    { B001: 'Chị ơi đợi nhé!', B002: 'Ừ, tớ sẽ đợi ở đây.' },
    { B001: 'お姉ちゃん待って！', B002: 'うん、ここで待ってるよ。' },
  ));
});

test('installBrowserModel downloads pinned JVR 7 weights (~15.8 GB) to OPFS without WASM load, and browserChat loads with n_ctx 4096', async () => {
  const downloadedUrls = [];
  const loadedUrls = [];
  const loadOptions = [];
  const messages = [];
  let chatCalls = 0;
  class FakeModelManager {
    async getModelOrDownload(source, options) {
      downloadedUrls.push(source.url);
      options.progressCallback?.({ loaded: 8_500_000_000, total: 16_947_541_728 });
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
  assert.equal(downloadedUrls[0], 'https://huggingface.co/surinatheworld/JVR/resolve/e5167e5aec341e13883a89b2c84c8891be22680c/gemma-4-26B-A4B-it-UD-Q4_K_M.gguf');
  assert.ok(messages.some(m => m.includes('JVR')));

  await app.browserChat('jvr', { messages: [] }, () => {});
  assert.equal(loadedUrls.length, 1);
  assert.equal(loadOptions[0].n_ctx, 4096);
  assert.equal(chatCalls, 1);
});

test('setupSharedTranslationSettings syncs JVR tab, locks Vietnamese, and toggles Install/Clear buttons by cache state', async () => {
  const domFields = new Map();
  let tabClicks = 0;
  let cachedList = [];
  class FakeCache {
    async list() { return cachedList; }
    async clear() { cachedList = []; }
  }
  class FakeModelManager {
    async getModelOrDownload(source) {
      cachedList = [{ name: 'abc_gemma-4-26B-A4B-it-UD-Q4_K_M.gguf', size: 16_947_541_728, metadata: { originalURL: source.url } }];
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
      ...init,
    };
    domFields.set(id, el);
    return el;
  };
  const tabs = [
    makeEl('script-local-tab', { textContent: 'Index / Hy-MT3' }),
    makeEl('script-file-tab', { textContent: 'Chọn Model xử lý ảnh' }),
    makeEl('script-free-tab', { textContent: 'Google Dịch' }),
    makeEl('script-jvr-tab', { textContent: 'JVR' }),
  ];
  for (const [id, init] of [
    ['raw-translation-provider', { value: 'local' }],
    ['raw-local-model', { value: 'index-translate-9b' }],
    ['raw-local-note', { textContent: '' }],
    ['raw-jvr-note', { textContent: '', hidden: true }],
    ['raw-target', { value: 'en' }],
    ['raw-translation-guide', { value: '' }],
    ['local-model', { value: 'index-translate-9b' }],
    ['local-target', { value: 'en' }],
    ['local-guide', { value: '' }],
    ['jvr-guide', { value: '' }],
    ['jvr-install-model', { hidden: false, disabled: false }],
    ['jvr-cancel-model', { hidden: true }],
    ['jvr-clear-models', { hidden: true }],
    ['jvr-model-storage', { textContent: '' }],
    ['free-target', { value: 'vi' }],
    ['free-guide', { value: '' }],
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
      querySelectorAll: () => tabs,
      getElementById: id => domFields.get(id) ?? makeEl(id),
      addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); },
      dispatchEvent(ev) { for (const fn of docListeners[ev.type] || []) fn(ev); },
    },
  });

  domFields.get('script-jvr-tab').addEventListener('click', () => {
    tabClicks++;
    app.editorState.translationMode = 'jvr';
    for (const fn of docListeners.translationmodechange || []) fn();
  });

  app.editorState.translationMode = 'local';
  app.setupSharedTranslationSettings();
  await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(domFields.get('raw-translation-provider').options.map(o => o.value), ['local', 'file', 'free', 'jvr']);

  domFields.get('raw-translation-provider').value = 'jvr';
  domFields.get('raw-translation-provider').dispatchEvent({ type: 'change' });
  assert.equal(tabClicks, 1);
  assert.match(domFields.get('raw-jvr-note').textContent, /JVR 7/);
  assert.equal(domFields.get('raw-target').value, 'vi');
  assert.equal(domFields.get('raw-target').disabled, true);
  assert.equal(domFields.get('jvr-install-model').hidden, false);
  assert.equal(domFields.get('jvr-clear-models').hidden, true);
  assert.match(domFields.get('jvr-model-storage').textContent, /Chưa cài/);

  domFields.get('jvr-guide').value = '先輩 → chị';
  domFields.get('jvr-guide').dispatchEvent({ type: 'input' });
  assert.equal(domFields.get('raw-translation-guide').value, '先輩 → chị');

  domFields.get('jvr-install-model').click();
  await new Promise(r => setTimeout(r, 15));
  assert.equal(domFields.get('jvr-install-model').hidden, true);
  assert.equal(domFields.get('jvr-clear-models').hidden, false);
  assert.match(domFields.get('jvr-model-storage').textContent, /Đã cài sẵn/);
});

test('JVR 7 Lite (~4.2 GB E4B QAT) loads pinned GGUF, translates with non-thinking schema, and syncs version picker', async () => {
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
      return { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ B001: 'Cảm ơn chị!' }) } }] };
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
      ...init,
    };
    domFields.set(id, el);
    return el;
  };
  const tabs = [
    makeEl('script-local-tab', { textContent: 'Index / Hy-MT3' }),
    makeEl('script-free-tab', { textContent: 'Google Dịch' }),
    makeEl('script-jvr-tab', { textContent: 'JVR' }),
  ];
  for (const [id, init] of [
    ['raw-translation-provider', { value: 'jvr' }],
    ['raw-local-model', { value: 'index-translate-9b' }],
    ['raw-jvr-model', { value: 'jvr-lite' }],
    ['raw-jvr-model-field', { hidden: true }],
    ['raw-jvr-note', { textContent: '', hidden: false }],
    ['raw-target', { value: 'vi' }],
    ['raw-translation-guide', { value: '' }],
    ['local-model', { value: 'index-translate-9b' }],
    ['local-target', { value: 'vi' }],
    ['local-guide', { value: '' }],
    ['jvr-model', { value: 'jvr-lite' }],
    ['jvr-model-note', { textContent: '' }],
    ['jvr-guide', { value: '' }],
    ['jvr-install-model', { hidden: false, disabled: false }],
    ['jvr-cancel-model', { hidden: true }],
    ['jvr-clear-models', { hidden: true }],
    ['jvr-model-storage', { textContent: '' }],
    ['free-target', { value: 'vi' }],
    ['free-guide', { value: '' }],
    ['hy-mt3-vi-note', { hidden: true }],
    ['hy-mt3-note', { hidden: true }],
    ['index-model-note', { hidden: false }],
  ]) makeEl(id, init);

  const ui = loadFrontend({
    CacheManager: FakeCache,
    Event: class Event { constructor(type) { this.type = type; } },
    document: {
      querySelectorAll: () => tabs,
      getElementById: id => domFields.get(id) ?? makeEl(id),
      addEventListener() {},
      dispatchEvent() {},
    },
  });
  ui.app.editorState.translationMode = 'jvr';
  ui.app.setupSharedTranslationSettings();
  await new Promise(r => setTimeout(r, 10));

  assert.equal(domFields.get('raw-jvr-model-field').hidden, false);
  assert.match(domFields.get('jvr-model-note').textContent, /4,2 GB/);
  assert.match(domFields.get('raw-jvr-note').textContent, /4,2 GB/);
  assert.match(domFields.get('jvr-model-storage').textContent, /4,2 GB/);

  domFields.get('raw-jvr-model').value = 'jvr';
  domFields.get('raw-jvr-model').dispatchEvent({ type: 'change' });
  assert.equal(domFields.get('jvr-model').value, 'jvr');
  assert.match(domFields.get('jvr-model-note').textContent, /15,8 GB/);
  assert.match(domFields.get('raw-jvr-note').textContent, /15,8 GB/);
  assert.match(domFields.get('jvr-model-storage').textContent, /15,8 GB/);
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

test('JVR 9 Quality (~6.7 GB 12B QAT) loads with bounded reasoning, parses numbered lines, and falls back to fast mode on truncation', async () => {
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
      if (request.chat_template_kwargs?.enable_thinking) {
        return { choices: [{ finish_reason: 'length', message: { content: '1| bị cắt' } }] };
      }
      return { choices: [{ finish_reason: 'stop', message: { content: '1| Dịch nhanh dự phòng.' } }] };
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
  assert.equal(loadOptions[0].reasoning_budget_tokens, 768);
  assert.equal(loadOptions[0].cache_type_k, 'q8_0');
  assert.equal(requests[0].chat_template_kwargs?.enable_thinking, true);
  assert.match(requests[0].messages[1].content, /Names: 春香 = Haruka/);

  const fallback = await app.translateIndexPage([{ ja: 'テスト' }], {
    language: 'vi',
    translationModel: 'jvr-9-quality',
    pages: [],
    progress() {},
  });
  assert.equal(fallback.entries[0].translation, 'Dịch nhanh dự phòng.');
  assert.equal(requests.at(-1).chat_template_kwargs?.enable_thinking, false);
});
