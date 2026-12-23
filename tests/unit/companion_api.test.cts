const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loadFrontend } = require('../helpers/frontend-harness.cts');

function fixture(provider, model, ...responses) {
  const requests = [];
  const usage = [];
  const { app } = loadFrontend({
    URL, setInterval, clearInterval,
    async fetch(url, init) {
      requests.push({ url, body: JSON.parse(init.body) });
      const response = responses.shift();
      if (!response) throw new Error('Unexpected request');
      return response instanceof Response ? response : Response.json(response);
    },
  });
  const options = {
    language: 'en', sourceLang: 'ja', progress() {},
    config: { provider, model, apiKey: 'synthetic-secret', ...(provider === 'custom' ? { baseUrl: 'https://example.test/v1' } : {}) },
    pages: [{ entries: [{ ja: '前', translation: 'studio-history' }] }],
    chapterMemory: Object.freeze({ genre: 'studio-memory' }), image: new Blob(['studio-image']),
    companion: { context: ['oldest', 'one', 'two', 'recent'], onUsage: counts => usage.push({ ...counts }) },
  };
  const run = (texts = ['行こう']) => app.translateWithApiKey(texts.map((ja, id) => ({ id, ja })), options);
  return { requests, usage, run, options };
}

function chat(lines) {
  return { choices: [{ message: { content: JSON.stringify(lines) } }], usage: { prompt_tokens: 12, completion_tokens: 4 } };
}

test('live OpenAI retains valid IDs, retries only missing or invalid lines and accounts for each response', async () => {
  const { run, requests, usage } = fixture('openai', 'gpt-5.2',
    chat({ B001: 'Go!', B003: '誰', B005: false, B099: 'extra' }),
    chat({ B001: 'overwrite', B003: 'Who?', B004: 'Wait!', B005: 'Yes' }));
  const { entries } = await run(['行こう', ' ', '誰', '待って', 'はい']);
  assert.deepEqual(Array.from(entries, e => [e.id, e.translation]), [[0, 'Go!'], [1, ''], [2, 'Who?'], [3, 'Wait!'], [4, 'Yes']]);
  assert.deepEqual(usage, [{ input: 12, output: 4 }, { input: 12, output: 4 }]);
  assert.equal(requests.length, 2);
  for (const { body, url } of requests) {
    assert.equal(body.reasoning_effort, 'none');
    assert.deepEqual(body.messages.map(m => m.role), ['system', 'user']);
    assert.match(body.messages[0].content, /recent/);
    assert.doesNotMatch(url + JSON.stringify(body), /synthetic-secret|studio-|oldest|image_url|characters|relations/);
  }
  assert.deepEqual(JSON.parse(requests[1].body.messages[1].content), { B003: '誰', B004: '待って', B005: 'はい' });
});

test('live Gemini minimizes thinking, excludes thought parts and counts billed output', async () => {
  for (const [model, thinkingConfig] of [
    ['gemini-2.5-flash', { thinkingBudget: 0 }],
    ['gemini-3.5-flash-lite', { thinkingLevel: 'MINIMAL' }],
    ['gemini-3.6-flash', { thinkingLevel: 'MINIMAL' }],
    // These two do not take MINIMAL.
    ['gemini-3.8-flash', { thinkingLevel: 'LOW' }],
    ['gemini-4-hydrogen', { thinkingLevel: 'LOW' }],
    ['gemini-3.1-pro-preview', { thinkingLevel: 'LOW' }],
  ]) {
    const { run, requests, usage } = fixture('gemini', model, {
      candidates: [{ content: { parts: [{ thought: true, text: '{"B001":"hidden"}' }, { text: '{"B001":"Go!"}' }] } }],
      usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 6, thoughtsTokenCount: 2 },
    });
    assert.equal((await run()).entries[0].translation, 'Go!');
    assert.deepEqual(usage, [{ input: 20, output: 8 }]);
    const { body } = requests[0];
    assert.deepEqual(body.generationConfig.thinkingConfig, thinkingConfig);
    assert.deepEqual(body.contents, [{ role: 'user', parts: [{ text: '{"B001":"行こう"}' }] }]);
  }
});

test('live Claude sends just text and reports numeric usage only', async () => {
  const { run, requests, usage } = fixture('claude', 'claude-sonnet-5-6', {
    stop_reason: 'end_turn', content: [{ type: 'text', text: '{"B001":"Go!"}' }],
    usage: { input_tokens: 16, output_tokens: 3, other: 'synthetic-secret' },
  });
  await run();
  assert.deepEqual(usage, [{ input: 16, output: 3 }]);
  // Claude Sonnet 5.6 refuses a request that turns thinking off or sets a temperature.
  assert.deepEqual(requests[0].body.output_config, { effort: 'low' });
  assert.equal(requests[0].body.thinking, undefined);
  assert.equal(requests[0].body.temperature, undefined);
  assert.deepEqual(requests[0].body.messages, [{ role: 'user', content: '{"B001":"行こう"}' }]);
});

test('live requests keep what each listed model accepts and ask other OpenRouter models not to think', async () => {
  for (const [provider, model, fields] of [
    ['openai', 'gpt-6-luna', { reasoning_effort: 'low' }],
    ['openrouter', 'anthropic/claude-sonnet-5.6', { reasoning: { effort: 'low' } }],
    ['openrouter', 'someone/unlisted', { reasoning: { effort: 'none' } }],
    ['deepseek', 'deepseek-flash', { thinking: { type: 'disabled' } }],
  ]) {
    const { run, requests } = fixture(provider, model, chat({ B001: 'Go!' }));
    await run();
    const { reasoning_effort, reasoning, thinking } = requests[0].body;
    assert.deepEqual(JSON.parse(JSON.stringify({ reasoning_effort, reasoning, thinking })), fields);
  }
});

test('live Gemini asks again after an unreadable reply but not after a refusal', async () => {
  const gemini = (text, finishReason = 'STOP') => ({ candidates: [{ content: { parts: [{ text }] }, finishReason }] });
  const unreadable = fixture('gemini', 'gemini-3.5-flash-lite', gemini('Sorry'), gemini('{"B001":"Go!"}'));
  assert.equal((await unreadable.run()).entries[0].translation, 'Go!');
  const refused = fixture('gemini', 'gemini-3.5-flash-lite', gemini('', 'SAFETY'));
  await assert.rejects(refused.run());
  assert.equal(refused.requests.length, 1);
});

test('live custom servers retain JSON-mode fallback and receive no vendor reasoning options', async () => {
  const { run, requests, usage, options } = fixture('custom', 'gpt-5.2', new Response('unsupported format', { status: 400 }),
    { ...chat({ B001: 'Go!' }), usage: { prompt_tokens: 'synthetic-secret', completion_tokens: -1 } });
  options.companion.context = [];
  assert.equal((await run()).entries[0].translation, 'Go!');
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.response_format, undefined);
  assert.doesNotMatch(JSON.stringify(requests), /thinking|reasoning|studio-/);
  assert.deepEqual(usage, []);
});

test('live failures stop after one correction and do not forward provider details', async () => {
  const incomplete = fixture('openai', 'gpt-4o-mini', chat({}), chat({ B001: '' }));
  await assert.rejects(incomplete.run());
  assert.equal(incomplete.requests.length, 2);
  const denied = fixture('openai', 'gpt-4o-mini', Response.json({ error: { message: 'synthetic-secret' } }, { status: 401 }));
  await assert.rejects(denied.run(), error => !error.message.includes('synthetic-secret'));
  assert.equal(denied.requests.length, 1);
  assert.deepEqual(denied.usage, []);
});
