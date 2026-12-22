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

function load(fetch = async () => { throw new Error('Unexpected fetch'); }) {
  const mod = runInNewContext(`${bundle}\nfrontend;`, {
    AbortSignal, Blob, Buffer, Headers, Response, TextDecoder, TextEncoder, URL,
    clearInterval, clearTimeout, setInterval, setTimeout, fetch, require: () => ({}),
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
