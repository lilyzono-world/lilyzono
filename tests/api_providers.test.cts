const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');
const { pageModule } = require('./helpers/frontend-harness.cts');

const bundle = bundleFrontend(`
  export { setEditorCore } from './local-typeset/wasm.js';
  export { testApiKeyConnection, translatePageWithVisionApi, translateWithApiKey } from './translation/api-key.js';
  export {
    API_PROVIDERS, isOpenAiReasoningModel, mergeApiModelOptions, migrateRetiredApiModel, modelRequestFields,
  } from './translation/api-providers.js';
`, ['@wllama/wllama', 'onnxruntime-web']);

function load(fetch = async () => { throw new Error('Unexpected fetch'); }, globals = {}) {
  const mod = runInNewContext(`${bundle}\nfrontend;`, {
    AbortSignal, Blob, Buffer, Headers, Response, TextDecoder, TextEncoder, URL,
    clearInterval, clearTimeout, setInterval, setTimeout, fetch, require: () => ({}),
    ...globals,
  });
  mod.setEditorCore(new WebAssembly.Instance(pageModule, { canvas: { measure: () => 0 } }).exports);
  return mod;
}

const line = { ja: '大丈夫ですか', kind: 'dialogue', source: { left: 0.1, top: 0.1, right: 0.4, bottom: 0.3 } };
const claude = { provider: 'claude', apiKey: 'test', model: 'claude-sonnet-5-6' };
const page = config => ({ language: 'vi', sourceLang: 'ja', pages: [], progress() {}, config });
const claudeReply = (text, stop_reason = 'end_turn') => Response.json({
  stop_reason,
  content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text }],
});

// The models offered until v0.9.9 that their providers have shut down or are about to.
const RETIRED = {
  gemini: ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-pro', 'gemini-3.5-flash'],
  openai: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4.1-nano', 'gpt-4o', 'gpt-4.1'],
  openrouter: ['google/gemini-2.5-flash', 'openai/gpt-4o-mini', 'anthropic/claude-sonnet-4'],
  deepseek: ['deepseek-chat', 'deepseek-reasoner'],
  groq: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'qwen/qwen3-32b'],
  claude: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest'],
};

test('a saved retired model becomes one that is still offered, and is not offered again', () => {
  const { API_PROVIDERS, mergeApiModelOptions, migrateRetiredApiModel } = load();
  for (const [provider, retired] of Object.entries(RETIRED)) {
    const offered = API_PROVIDERS[provider].models.map(model => model.id);
    assert.equal(offered[0], API_PROVIDERS[provider].defaultModel, provider);
    for (const id of retired) {
      const next = migrateRetiredApiModel(provider, ` ${id} `);
      assert.ok(offered.includes(next), `${id} → ${next}`);
      assert.ok(!offered.includes(id), id);
      const live = mergeApiModelOptions(provider, [{ id, label: id }, { id: offered[0], label: 'live' }]);
      assert.deepEqual(Array.from(live, item => item.id), [offered[0]]);
    }
    for (const id of offered) assert.equal(migrateRetiredApiModel(provider, id), id);
  }
  assert.equal(migrateRetiredApiModel('custom', 'gpt-4o-mini'), 'gpt-4o-mini');
});

test('Claude gets no temperature, room to think and light effort for a page, an image and the connection check', async () => {
  const bodies = [];
  const mod = load(async (_url, init) => {
    if (init.method === 'GET') return Response.json({ data: [{ id: 'claude-sonnet-5-6', display_name: 'Claude Sonnet 5.6' }] });
    bodies.push(JSON.parse(init.body));
    return claudeReply(JSON.stringify({ B001: 'Cậu ổn chứ?' }));
  });
  const translated = await mod.translateWithApiKey([line], page(claude));
  assert.equal(translated.entries[0].translation, 'Cậu ổn chứ?');
  await mod.translatePageWithVisionApi({
    ...page(claude), image: new Blob(['page']), detectedRegions: [line],
    visionImage: { mimeType: 'image/jpeg', base64: 'AA==', width: 1, height: 1 },
  });
  assert.equal((await mod.testApiKeyConnection(claude)).ok, true);
  assert.equal(bodies.length, 3);
  for (const body of bodies) {
    assert.ok(!('temperature' in body));
    assert.deepEqual(body.output_config, { effort: 'low' });
  }
  assert.equal(bodies[0].max_tokens, 16_000);
  assert.equal(bodies[1].max_tokens, 16_000);
  assert.equal(bodies[1].messages[0].content[0].type, 'image');

  await mod.translateWithApiKey([line], page({ ...claude, model: 'claude-haiku-4-5' }));
  assert.ok(!('output_config' in bodies.at(-1)), 'Haiku 4.5 rejects an effort');
});

test('a page Claude declines or cuts off fails with the reason after one request', async () => {
  for (const [reason, message] of [['refusal', /từ chối/], ['max_tokens', /max_tokens/]]) {
    let sent = 0;
    const mod = load(async () => { sent++; return claudeReply('{"B001":"Cậu', reason); });
    await assert.rejects(mod.translateWithApiKey([line], page(claude)), message);
    assert.equal(sent, 1);
  }
});

test('OpenAI reasoning models get no temperature from the first request', async () => {
  const bodies = [];
  const mod = load(async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return Response.json({ choices: [{ message: { content: '{"B001":"Cậu ổn chứ?"}' } }] });
  });
  await mod.translateWithApiKey([line], page({ provider: 'openai', apiKey: 'test', model: 'gpt-6-luna' }));
  await mod.translateWithApiKey([line], page({ provider: 'deepseek', apiKey: 'test', model: 'deepseek-flash' }));
  assert.equal(bodies.length, 2);
  assert.ok(!('temperature' in bodies[0]));
  assert.equal(bodies[0].reasoning_effort, 'low');
  assert.equal(bodies[1].temperature, 0.2);
  assert.deepEqual(bodies[1].thinking, { type: 'disabled' });

  for (const model of ['o3', 'o4-mini', 'gpt-5', 'gpt-5.6-luna', 'openai/gpt-6.1-terra', 'gpt-10']) {
    assert.ok(mod.isOpenAiReasoningModel(model), model);
  }
  for (const model of ['gpt-4o-mini', 'openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'local-model']) {
    assert.ok(!mod.isOpenAiReasoningModel(model), model);
  }
  assert.deepEqual({ ...mod.modelRequestFields('openrouter', 'meta/muse-glimmer-1.5:free') }.reasoning.effort, 'low');
  assert.deepEqual({ ...mod.modelRequestFields('openrouter', 'someone/else') }, {});
});

/** Studio as in the app, which answers `answer(route, body, signal)` for ChatGPT. */
function inApp(answer) {
  const calls = [], stored = new Map(), heard = [];
  const mod = load(async (url, { body, signal }) => {
    const { hostname, pathname } = new URL(url);
    assert.equal(hostname, 'lilyzono-agent.localhost');
    calls.push([pathname.slice(1), JSON.parse(body)]);
    const { status = 200, ...reply } = await answer(calls.at(-1)[0], calls.at(-1)[1], signal);
    return Response.json(reply, { status });
  }, {
    AbortController, Event, crypto, document: { dispatchEvent: event => heard.push(event.type) },
    localStorage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key) },
  });
  return { mod, calls, stored, heard };
}
const chatgpt = { provider: 'chatgpt', apiKey: '', model: 'gpt-listed' };
const said = text => ({ text, usage: { input: 9, output: 4 } });
const visionPage = config => ({ ...page(config), image: new Blob(['page']), detectedRegions: [line],
  visionImage: { mimeType: 'image/jpeg', base64: 'AA==', width: 1, height: 1 } });

test('ChatGPT translates a page through the app, without a key, with the earlier pages and the image', async () => {
  const { mod, calls } = inApp(() => said('```json\n{"B001":"Cậu ổn chứ?"}\n```'));
  const before = [{ entries: [{ ja: '行こう', translation: 'Đi thôi', kind: 'dialogue' }], image: new Blob(), index: 0 }];
  const { entries } = await mod.translateWithApiKey([line], { ...page(chatgpt), pages: before });
  assert.equal(entries[0].translation, 'Cậu ổn chứ?');
  await mod.translatePageWithVisionApi(visionPage(chatgpt));
  assert.deepEqual(calls.map(([route]) => route), ['translate', 'translate']);
  const [text, vision] = calls.map(([, body]) => body);
  // The app refuses a request with any other field.
  assert.deepEqual(Object.keys(text).sort(), ['id', 'image', 'instructions', 'model', 'quick', 'text', 'turns']);
  assert.deepEqual([text.model, text.quick, text.image], ['gpt-listed', false, null]);
  assert.deepEqual(text.turns.map(turn => Object.keys(turn).sort()), [['input', 'output']]);
  assert.match(text.turns[0].output, /Đi thôi/);
  assert.match(text.text, /大丈夫ですか/);
  assert.equal(vision.image, 'data:image/jpeg;base64,AA==');
  assert.notEqual(text.id, vision.id);
});

test('live lines ask ChatGPT for a quick answer and count what it used', async () => {
  const { mod, calls } = inApp(() => said('{"B001":"Cậu ổn chứ?"}'));
  const usage = [];
  await mod.translateWithApiKey([line], { ...page(chatgpt), companion: { context: [], onUsage: counts => usage.push({ ...counts }) } });
  assert.deepEqual([calls[0][1].quick, usage], [true, [{ input: 9, output: 4 }]]);
});

test('a page given up is stopped in the app as well', async () => {
  const stop = new AbortController();
  const { mod, calls } = inApp((route, _body, signal) => route === 'cancel' ? {} : new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason));
    stop.abort();
  }));
  await assert.rejects(mod.translateWithApiKey([line], { ...page(chatgpt), signal: stop.signal }), { name: 'AbortError' });
  assert.deepEqual(calls.map(([route]) => route), ['translate', 'cancel']);
  assert.deepEqual(calls[1][1], { translation: calls[0][1].id });
});

test('ChatGPT problems are told in words, and an ended sign-in empties the list of models', async () => {
  for (const [error, detail, message, forgotten] of [
    ['login', undefined, /Chưa đăng nhập ChatGPT/, true], ['plan', undefined, /chưa cho Lilyzono dùng gói/, true],
    ['limit', undefined, /hết hạn mức/, false], ['unavailable', undefined, /quá tải/, false],
    ['rejected', 'No such model', /^ChatGPT: No such model$/, false], ['failed', undefined, /không trả lời được/, false],
  ]) {
    const { mod, calls, stored } = inApp(() => ({ status: 502, error, detail }));
    stored.set('lilyzono.chatgpt.models', '[{"id":"gpt-listed","label":"Listed"}]');
    await assert.rejects(mod.translateWithApiKey([line], page(chatgpt)), { message });
    assert.equal(calls.length, 1, `${error}: the app has already tried again`);
    assert.equal(stored.has('lilyzono.chatgpt.models'), !forgotten, error);
  }
  // Nothing is asked before there is a model, that is before the first sign-in.
  const { mod, calls } = inApp(() => ({}));
  await assert.rejects(mod.translateWithApiKey([line], page({ ...chatgpt, model: '' })), /Tiếp tục với ChatGPT/);
  assert.equal(calls.length, 0);
});

test('checking ChatGPT asks for the models of the plan and keeps them for the lists of Studio', async () => {
  const { mod, calls, stored, heard } = inApp(() => ({ state: 'connected', account: null, models: [{ id: 'gpt-listed', name: 'Listed' }, { id: 'gpt-small', name: 'Small' }] }));
  const checked = await mod.testApiKeyConnection({ ...chatgpt, model: 'gone' });
  assert.deepEqual([checked.ok, checked.model], [true, 'gpt-listed']);
  assert.equal((await mod.testApiKeyConnection({ ...chatgpt, model: 'gpt-small' })).model, 'gpt-small');
  assert.deepEqual(calls[0], ['connect', { provider: 'chatgpt', operation: 'models' }]);
  assert.deepEqual(Array.from(mod.mergeApiModelOptions('chatgpt', []), item => item.id), ['gpt-listed', 'gpt-small']);
  assert.deepEqual(heard, ['chatgptmodelschange', 'chatgptmodelschange']);
  stored.set('lilyzono.chatgpt.models', '{"broken"');
  assert.equal(mod.mergeApiModelOptions('chatgpt', []).length, 0);
});
