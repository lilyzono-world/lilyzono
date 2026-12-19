const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mockTranslationWorker, loadFrontend } = require('./helpers/frontend-harness.cts');

test('Pages prefers Qwen and serves only validated text', async () => {
  const origin = 'https://lilyzono.pages.dev';
  const source = 'data:image/png;base64,aW1hZ2U=';
  const body = JSON.stringify({ image: source, prompt: 'User-supplied prompt' });
  const request = (requestOrigin, length = Buffer.byteLength(body)) => new Request(origin + '/api/translate/ja-en', {
    method: 'POST',
    headers: { origin: requestOrigin, 'Content-Type': 'application/json', 'Content-Length': String(length) },
    body,
  });
  const { app } = loadFrontend({ Response, URL });
  let calls = 0;
  const env = { TRANSLATION_AI: {
    async run(model, options, runtimeOptions) {
      calls++;
      assert.equal(model, '@cf/qwen/qwen3.8-27b');
      assert.equal(options.messages[0].content[0].image_url.url, source);
      assert.match(options.messages[0].content[1].text, /translate it into natural English/);
      assert.equal(runtimeOptions.rejectIfBusy, true);
      return { choices: [{ message: { content: '```json\n{"dialogue": [], "sfx": [{"ja": "ギィ", "en": "CREAK"}]}\n```' } }] };
    },
  } };
  assert.equal((await app.translateQwenRequest({ request: request('https://other.example'), env })).status, 403);
  assert.equal((await app.translateQwenRequest({ request: request(origin, 7_000_000), env })).status, 413);
  assert.equal(calls, 0);
  const result = await app.translateQwenRequest({ request: request(origin), env });
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await result.json(), { entries: [{ kind: 'sfx', ja: 'ギィ', en: 'CREAK' }], model: 'Qwen 3.8 27B' });
  assert.equal(calls, 1);
});

test('Pages switches models after capacity errors or truncated text and skips a model on cooldown', async () => {
  const origin = 'https://lilyzono.pages.dev';
  const body = JSON.stringify({ image: 'data:image/png;base64,aW1hZ2U=' });
  const request = () => new Request(`${origin}/api/translate/ja-en`, {
    method: 'POST', headers: { origin, 'Content-Type': 'application/json', 'Content-Length': String(body.length) }, body,
  });
  const { app } = loadFrontend({ Response, URL, console: { warn() {} } });
  const calls = [];
  const env = { TRANSLATION_AI: { async run(model) {
    calls.push(model);
    const content = '{"dialogue":[]}';
    if (model.includes('qwen')) throw Object.assign(new Error('Capacity temporarily exceeded'), { code: 3040, status: 429 });
    if (model.includes('gemma')) return { choices: [{ finish_reason: 'length', message: { content } }] };
    return { choices: [{ finish_reason: 'stop', message: { content } }] };
  } } };
  for (let page = 0; page < 2; page++) {
    const result = await app.translateQwenRequest({ request: request(), env });
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { entries: [], model: 'Llama 4 Scout' });
  }
  assert.deepEqual(calls, [
    '@cf/qwen/qwen3.8-27b', '@cf/google/gemma-4-26b-a4b-it', '@cf/meta/llama-4-scout-17b-16e-instruct',
    '@cf/google/gemma-4-26b-a4b-it', '@cf/meta/llama-4-scout-17b-16e-instruct',
  ]);
});

test('Pages stops the chain when Cloudflare reports the shared daily quota is exhausted', async () => {
  const origin = 'https://lilyzono.pages.dev';
  const body = JSON.stringify({ image: 'data:image/png;base64,aW1hZ2U=' });
  const request = () => new Request(`${origin}/api/translate/ja-en`, {
    method: 'POST', headers: { origin, 'Content-Type': 'application/json', 'Content-Length': String(body.length) }, body,
  });
  const { app } = loadFrontend({ Response, URL });
  let calls = 0;
  const env = { TRANSLATION_AI: { async run() {
    calls++;
    throw Object.assign(new Error('Account limited'), { code: 3036 });
  } } };
  for (let page = 0; page < 2; page++) {
    const result = await app.translateQwenRequest({ request: request(), env });
    assert.equal(result.status, 429);
    assert.match((await result.json()).detail, /hạn mức miễn phí chung/);
    assert.ok(Number(result.headers.get('Retry-After')) > 0);
  }
  assert.equal(calls, 1);
});

test('Pages uses the configured Modal endpoint before Workers AI and rejects other destinations', async () => {
  const origin = 'https://lilyzono.pages.dev';
  const image = 'data:image/png;base64,aW1hZ2U=';
  const body = JSON.stringify({ image });
  const request = () => new Request(`${origin}/api/translate/ja-en`, {
    method: 'POST', headers: { origin, 'Content-Type': 'application/json', 'Content-Length': String(body.length) }, body,
  });
  const entry = { kind: 'dialogue', ja: 'こんにちは', en: 'Hello' };
  const model = 'MangaOCR + Hy-MT2 Manga';
  let modalCalls = 0;
  let cloudflareCalls = 0;
  let modalAvailable = true;
  const env = {
    MODAL_TRANSLATION_ORIGIN: 'https://workspace--lilyzono-translation.us-east.modal.run',
    MODAL_PROXY_TOKEN_ID: 'test-key', MODAL_PROXY_TOKEN_SECRET: 'test-secret', LILYZONO_TRANSLATION_TOKEN: 'test-backend-token',
    TRANSLATION_AI: { async run() {
      cloudflareCalls++;
      return { response: '{"dialogue":[]}' };
    } },
  };
  const { app } = loadFrontend({ Response, URL, async fetch(url, options) {
    modalCalls++;
    assert.equal(url.href, `${env.MODAL_TRANSLATION_ORIGIN}/api/translate/ja-en`);
    assert.equal(options.headers.Authorization, 'Bearer test-backend-token');
    assert.equal(options.headers['Modal-Key'], 'test-key');
    assert.equal(options.headers['Modal-Secret'], 'test-secret');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(JSON.parse(options.body), { image });
    return modalAvailable ? Response.json({ entries: [entry], model }) : new Response(null, { status: 429 });
  } });

  const result = await app.translateQwenRequest({ request: request(), env });
  assert.deepEqual(await result.json(), { entries: [entry], model });
  assert.equal(cloudflareCalls, 0);

  modalAvailable = false;
  const fallback = await app.translateQwenRequest({ request: request(), env });
  assert.equal((await fallback.json()).model, 'Qwen 3.8 27B');

  env.MODAL_TRANSLATION_ORIGIN = 'https://outside.test';
  const invalid = await app.translateQwenRequest({ request: request(), env });
  assert.equal((await invalid.json()).model, 'Qwen 3.8 27B');
  assert.equal(modalCalls, 2);
  assert.equal(cloudflareCalls, 2);
});

test('Pages submits one PaddleOCR image and sends one ordered page to Apps Script', async () => {
  const origin = 'https://lilyzono.pages.dev';
  const body = JSON.stringify({ image: 'data:image/png;base64,aW1hZ2U=' });
  const request = () => new Request(`${origin}/api/translate/ja-en`, {
    method: 'POST', headers: { origin, 'Content-Type': 'application/json', 'Content-Length': String(body.length) }, body,
  });
  const jobs = 'https://paddleocr.aistudio-app.com/api/v2/ocr/jobs';
  const scriptUrl = 'https://script.google.com/macros/s/test-script/exec';
  const googleResult = 'https://script.googleusercontent.com/macros/echo?fixture=1';
  const validOcrResult = 'https://example.bj.bcebos.com/result.jsonl';
  const japanesePage = ['右です。', '左です。', '下です。'];
  const englishPage = ['On the right.', 'On the left.', 'Down below.'];
  let resultUrl = validOcrResult;
  let pending = true;
  let cloudflareCalls = 0;
  const calls = [];
  const env = {
    PADDLEOCR_ACCESS_TOKEN: 'test-paddle-token',
    LILYZONO_GOOGLE_TRANSLATE_URL: scriptUrl,
    LILYZONO_GOOGLE_TRANSLATE_TOKEN: 'test-google-token',
    TRANSLATION_AI: { async run() {
      cloudflareCalls++;
      return { response: '{"dialogue":[]}' };
    } },
  };
  const { app } = loadFrontend({ Blob, FormData, Response, URL, atob, setTimeout: queueMicrotask, async fetch(url, options) {
    const destination = String(url);
    calls.push(destination);
    if (destination === jobs) {
      assert.equal(options.headers.Authorization, 'Bearer test-paddle-token');
      assert.equal(options.body.get('model'), 'PP-OCRv6');
      assert.equal(await options.body.get('file').text(), 'image');
      return Response.json({ code: 0, data: { jobId: 'ocrjob-test' } });
    }
    if (destination === `${jobs}/ocrjob-test`) {
      if (pending) {
        pending = false;
        return Response.json({ code: 0, data: { state: 'pending' } });
      }
      return Response.json({ code: 0, data: { state: 'done', resultUrl: { jsonUrl: resultUrl } } });
    }
    if (destination === validOcrResult) {
      assert.equal(options.headers, undefined);
      return Response.json({ result: { ocrResults: [{ prunedResult: {
        rec_texts: ['左です。', '右です。', '下です。', 'Lilyzono'],
        rec_boxes: [[5, 10, 35, 75], [60, 18, 90, 70], [10, 80, 27, 90], [1, 91, 32, 110]],
      } }] } });
    }
    if (destination === scriptUrl) {
      assert.deepEqual(JSON.parse(options.body), { token: 'test-google-token', target: 'en', page: japanesePage });
      return Response.redirect(googleResult, 302);
    }
    if (destination === googleResult) {
      assert.equal(options.body, undefined);
      assert.equal(options.headers, undefined);
      return Response.json({ translations: englishPage });
    }
    assert.fail(`Unexpected destination ${destination}`);
  } });

  const result = await app.translateQwenRequest({ request: request(), env });
  assert.deepEqual(await result.json(), {
    model: 'PaddleOCR + Google Translate',
    entries: japanesePage.map((ja, index) => ({ kind: 'dialogue', ja, en: englishPage[index] })),
  });
  assert.deepEqual(calls, [jobs, `${jobs}/ocrjob-test`, `${jobs}/ocrjob-test`, validOcrResult, scriptUrl, googleResult]);
  assert.equal(cloudflareCalls, 0);

  resultUrl = 'https://example.net/result.jsonl';
  calls.length = 0;
  const fallback = await app.translateQwenRequest({ request: request(), env });
  assert.equal((await fallback.json()).model, 'Qwen 3.8 27B');
  assert.deepEqual(calls, [jobs, `${jobs}/ocrjob-test`]);
  assert.equal(cloudflareCalls, 1);
});

test('translateWithApiKey supports Gemini with x-goog-api-key header, AQ AI Studio vs Vertex routing, deprecated 404 fallback, 503 retry, thought filtering, and detailed 403 errors', async () => {
  const calls = [];
  const { app } = loadFrontend({
    setTimeout: fn => fn(),
    async fetch(url, init) {
      calls.push({ url, init });
      const idx = calls.length;
      if (idx === 1) {
        return new Response(JSON.stringify({
          candidates: [{ content: { parts: [{ text: '```json\n{"B001":"Chào chị!","B002":"Doki"}\n```' }] } }],
        }));
      }
      if (idx === 2) {
        return new Response(JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ B001: 'Chào chị!', B002: 'THÌNH THỊCH' }) }] } }],
        }));
      }
      if (idx === 3) {
        return new Response(JSON.stringify({
          candidates: [{ content: { parts: [{ thought: true, text: '{"B001":"wrong"}' }, { text: JSON.stringify({ B001: 'Em đây ạ.' }) }] } }],
        }));
      }
      if (idx === 4) {
        return new Response(JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ B001: 'Cảm ơn nhé!' }) }] } }],
        }));
      }
      if (idx === 5) {
        return new Response(JSON.stringify({ error: { message: 'API key not valid' } }), { status: 400 });
      }
      if (idx === 6 || idx === 7) {
        return new Response(JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ B001: 'Được rồi!' }) }] } }],
        }));
      }
      if (idx === 8) {
        return new Response(JSON.stringify({
          error: {
            code: 404,
            message: 'This model models/gemini-2.5-flash is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite.',
          },
        }), { status: 404 });
      }
      if (idx === 9) {
        return new Response(JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ B001: 'Đúng rồi!' }) }] } }],
        }));
      }
      if (idx === 10) {
        return new Response(JSON.stringify({ error: { message: 'Temporary overload' } }), { status: 503 });
      }
      if (idx === 11) {
        return new Response(JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ B001: 'Ổn rồi!' }) }] } }],
        }));
      }
      if (idx === 12) {
        return new Response(JSON.stringify({ error: { message: 'API key restricted' } }), { status: 403 });
      }
      return new Response(JSON.stringify({ error: { message: 'API key restricted' } }), { status: 403 });
    },
  });

  const config = { provider: 'gemini', apiKey: 'AIzaTestKey123', model: 'gemini-3.5-flash-lite' };
  const page1Entries = [{ ja: 'お姉ちゃんおはよう', kind: 'dialogue' }, { ja: 'ドキッ', kind: 'free_text' }];
  const page1 = await app.translateWithApiKey(page1Entries, {
    language: 'vi',
    instructions: '先輩 → chị',
    pages: [],
    config,
    progress() {},
  });

  assert.equal(calls.length, 2);
  assert.deepEqual(Array.from(page1.entries, e => e.translation), ['Chào chị!', 'THÌNH THỊCH']);
  assert.equal(calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
  assert.equal(calls[0].init.headers['x-goog-api-key'], 'AIzaTestKey123');
  assert.equal(calls[0].init.credentials, 'omit');
  const body1 = JSON.parse(calls[0].init.body);
  assert.match(body1.systemInstruction.parts[0].text, /THÌNH THỊCH/);

  const page2 = await app.translateWithApiKey([{ ja: 'こっちだ', kind: 'dialogue' }], {
    language: 'vi',
    pages: [{ entries: [{ ja: '姉さん', translation: 'Chị ơi đợi em với!' }] }],
    config,
    progress() {},
  });
  assert.equal(page2.entries[0].translation, 'Em đây ạ.');
  const body2 = JSON.parse(calls[2].init.body);
  assert.match(body2.systemInstruction.parts[0].text, /\[Active Pronoun Lock\]/);
  assert.match(body2.systemInstruction.parts[0].text, /chị – em/);
  assert.equal(body2.contents.length, 3);

  const aiStudioAqPage = await app.translateWithApiKey([{ ja: 'ありがとう', kind: 'dialogue' }], {
    language: 'vi',
    pages: [],
    config: { provider: 'gemini', apiKey: 'AQ.AiStudioTestKey123', model: 'gemini-3.5-flash-lite' },
    progress() {},
  });
  assert.equal(aiStudioAqPage.entries[0].translation, 'Cảm ơn nhé!');
  assert.equal(calls.length, 4);
  assert.equal(calls[3].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
  assert.equal(calls[3].init.headers['x-goog-api-key'], 'AQ.AiStudioTestKey123');

  const vertexPage1 = await app.translateWithApiKey([{ ja: 'いいよ', kind: 'dialogue' }], {
    language: 'vi',
    pages: [],
    config: { provider: 'gemini', apiKey: 'AQ.VertexTestKey123', model: 'gemini-3.5-flash-lite' },
    progress() {},
  });
  assert.equal(vertexPage1.entries[0].translation, 'Được rồi!');
  assert.equal(calls[4].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
  assert.equal(calls[5].url, 'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.5-flash-lite:generateContent');
  assert.equal(calls[5].init.headers['x-goog-api-key'], 'AQ.VertexTestKey123');

  const vertexPage2 = await app.translateWithApiKey([{ ja: 'いいよ', kind: 'dialogue' }], {
    language: 'vi',
    pages: [],
    config: { provider: 'gemini', apiKey: 'AQ.VertexTestKey123', model: 'gemini-3.5-flash-lite' },
    progress() {},
  });
  assert.equal(vertexPage2.entries[0].translation, 'Được rồi!');
  assert.equal(calls.length, 7);
  assert.equal(calls[6].url, 'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.5-flash-lite:generateContent');

  const deprecatedFallbackPage = await app.translateWithApiKey([{ ja: '本当？', kind: 'dialogue' }], {
    language: 'vi',
    pages: [],
    config: { provider: 'gemini', apiKey: 'AQ.AiStudioTestKey123', model: 'gemini-2.5-flash' },
    progress() {},
  });
  assert.equal(deprecatedFallbackPage.entries[0].translation, 'Đúng rồi!');
  assert.equal(calls[7].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
  assert.equal(calls[8].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');

  const retry503Page = await app.translateWithApiKey([{ ja: '大丈夫', kind: 'dialogue' }], {
    language: 'vi',
    pages: [],
    config: { provider: 'gemini', apiKey: 'AQ.AiStudioTestKey123', model: 'gemini-3.5-flash-lite' },
    progress() {},
  });
  assert.equal(retry503Page.entries[0].translation, 'Ổn rồi!');
  assert.equal(calls.length, 11);

  await assert.rejects(app.translateWithApiKey([{ ja: 'だめ', kind: 'dialogue' }], {
    language: 'vi',
    pages: [],
    config: { provider: 'gemini', apiKey: 'AIzaRestrictedKey', model: 'gemini-3.5-flash-lite' },
    progress() {},
  }), /403.*API key restricted/);
});

test('translateWithApiKey supports OpenAI-compatible 400 fallback, Claude direct browser header, and HTTP 401/429/missing-key errors', async () => {
  const { app } = loadFrontend({
    URL,
    async fetch(url, init) {
      if (url.includes('/chat/completions')) {
        const parsed = JSON.parse(init.body);
        if (parsed.response_format) {
          return new Response(JSON.stringify({ error: { message: 'response_format unsupported' } }), { status: 400 });
        }
        return new Response(JSON.stringify({
          choices: [{ message: { content: 'Here is the translation:\n{"B001":"Xin chào!"}' } }],
        }));
      }
      if (url === 'https://api.anthropic.com/v1/messages') {
        assert.equal(init.headers['x-api-key'], 'sk-ant-123');
        assert.equal(init.headers['anthropic-dangerous-direct-browser-access'], 'true');
        if (init.headers['x-api-key'] === 'sk-ant-123' && JSON.parse(init.body).model === 'rate-limit-test') {
          return new Response('{}', { status: 429 });
        }
        if (JSON.parse(init.body).model === 'bad-key-test') {
          return new Response('{}', { status: 401 });
        }
        return new Response(JSON.stringify({ content: [{ type: 'text', text: '{"B001":"Hello!"}' }] }));
      }
      throw new Error('Unexpected URL ' + url);
    },
  });

  assert.throws(() => app.validateApiKeyConfig({ provider: 'openai', apiKey: '   ', model: 'gpt-4o-mini' }), /Chưa nhập API Key/);
  assert.throws(() => app.validateApiKeyConfig({ provider: 'custom', apiKey: 'sk-1', model: 'm', baseUrl: 'http://evil.example/v1' }), /https:\/\//);

  const customResult = await app.translateWithApiKey([{ ja: 'こんにちは', kind: 'dialogue' }], {
    language: 'vi',
    pages: [],
    config: { provider: 'custom', apiKey: 'sk-local', model: 'my-model', baseUrl: 'http://127.0.0.1:8080/v1' },
    progress() {},
  });
  assert.equal(customResult.entries[0].translation, 'Xin chào!');

  const claudeResult = await app.translateWithApiKey([{ ja: 'こんにちは', kind: 'dialogue' }], {
    language: 'en',
    pages: [],
    config: { provider: 'claude', apiKey: 'sk-ant-123', model: 'claude-sonnet-4-20250514' },
    progress() {},
  });
  assert.equal(claudeResult.entries[0].translation, 'Hello!');

  await assert.rejects(app.translateWithApiKey([{ ja: 'こんにちは', kind: 'dialogue' }], {
    language: 'en',
    pages: [],
    config: { provider: 'claude', apiKey: 'sk-ant-123', model: 'rate-limit-test' },
    progress() {},
  }), /429/);

  await assert.rejects(app.translateWithApiKey([{ ja: 'こんにちは', kind: 'dialogue' }], {
    language: 'en',
    pages: [],
    config: { provider: 'claude', apiKey: 'sk-ant-123', model: 'bad-key-test' },
    progress() {},
  }), /401/);
});

test('translateWithApiKey retries transient 429/529 with Retry-After and inferenceWeights validates downloads', async () => {
  let claudeAttempts = 0;
  let openaiAttempts = 0;
  let badKeyAttempts = 0;
  const { app: apiApp } = loadFrontend({
    URL,
    async fetch(url, init) {
      const parsed = JSON.parse(init.body);
      if (url === 'https://api.anthropic.com/v1/messages') {
        if (parsed.model === 'bad-key') {
          badKeyAttempts++;
          return new Response('{}', { status: 401 });
        }
        claudeAttempts++;
        if (claudeAttempts === 1) {
          return new Response(JSON.stringify({ error: { message: 'overloaded' } }), {
            status: 529,
            headers: { 'Retry-After': '0' },
          });
        }
        return new Response(JSON.stringify({ content: [{ type: 'text', text: '{"B001":"Xin chào!"}' }] }));
      }
      if (url.includes('/chat/completions')) {
        openaiAttempts++;
        if (openaiAttempts === 1) {
          return new Response('{}', { status: 429, headers: { 'Retry-After': '0' } });
        }
        return new Response(JSON.stringify({ choices: [{ message: { content: '{"B001":"Chào!"}' } }] }));
      }
      throw new Error('Unexpected URL ' + url);
    },
  });

  const claudeRecovered = await apiApp.translateWithApiKey([{ ja: 'おはよう', kind: 'dialogue' }], {
    language: 'vi',
    pages: [],
    config: { provider: 'claude', apiKey: 'sk-ant-123', model: 'claude-sonnet-4-20250514' },
    progress() {},
  });
  assert.equal(claudeRecovered.entries[0].translation, 'Xin chào!');
  assert.equal(claudeAttempts, 2);

  const openaiRecovered = await apiApp.translateWithApiKey([{ ja: 'おはよう', kind: 'dialogue' }], {
    language: 'vi',
    pages: [],
    config: { provider: 'openai', apiKey: 'sk-test', model: 'gpt-4o-mini' },
    progress() {},
  });
  assert.equal(openaiRecovered.entries[0].translation, 'Chào!');
  assert.equal(openaiAttempts, 2);

  await assert.rejects(apiApp.translateWithApiKey([{ ja: 'おはよう', kind: 'dialogue' }], {
    language: 'vi',
    pages: [],
    config: { provider: 'claude', apiKey: 'sk-ant-123', model: 'bad-key' },
    progress() {},
  }), /401/);
  assert.equal(badKeyAttempts, 1);

  assert.equal(apiApp.BROWSER_MODELS['index-translate-9b'].sizeLabel, '~5,8 GB');

  // inferenceWeights: retry 503 with Retry-After, reject truncated Content-Length, serve verified cache
  const cacheStore = new Map();
  let weightAttempt = 0;
  const validPayload = Uint8Array.from([1, 2, 3, 4]);
  const { app: weightsApp } = loadFrontend({
    Response,
    caches: {
      open: async () => ({
        match: async key => cacheStore.get(key) ?? null,
        put: async (key, response) => cacheStore.set(key, response),
        delete: async key => cacheStore.delete(key),
      }),
    },
    async fetch() {
      weightAttempt++;
      if (weightAttempt === 1) {
        return new Response('busy', { status: 503, headers: { 'Retry-After': '0' } });
      }
      if (weightAttempt === 2) {
        return new Response(new Uint8Array([1, 2]), { status: 200, headers: { 'Content-Length': '4' } });
      }
      return new Response(validPayload, { status: 200, headers: { 'Content-Length': '4' } });
    },
  });

  const downloaded = await weightsApp.inferenceWeights('https://huggingface.co/example/model.onnx');
  assert.deepEqual(Array.from(new Uint8Array(downloaded)), [1, 2, 3, 4]);
  assert.equal(weightAttempt, 3);
  const fromCache = await weightsApp.inferenceWeights('https://huggingface.co/example/model.onnx');
  assert.deepEqual(Array.from(new Uint8Array(fromCache)), [1, 2, 3, 4]);
  assert.equal(weightAttempt, 3);
});

test('custom API: manual model skips blocked discovery, and diagnostics separate CORS from HTTP errors', async () => {
  const calls = [];
  const base = 'https://router.example.invalid/v1';
  const config = { provider: 'custom', baseUrl: `${base}/chat/completions/`, model: 'example/model', apiKey: 'fake-test-only' };
  let mode = 'blocked-list';
  const { app } = loadFrontend({
    URL, location: { origin: 'https://web.example.invalid' },
    async fetch(url, init) {
      calls.push([url, init.method]);
      assert.equal(init.credentials, 'omit');
      assert.equal(init.headers.Authorization, `Bearer ${config.apiKey}`);
      if (mode === 'denied') return new Response('{}', { status: 401 });
      if (mode === 'timeout') throw new DOMException('Timed out', 'TimeoutError');
      if (mode === 'blocked-chat' || (url.endsWith('/models') && mode === 'blocked-list')) throw new TypeError('Failed to fetch');
      if (url.endsWith('/models')) return Response.json({ data: [{ id: config.model }] });
      assert.equal(JSON.parse(init.body).model, config.model);
      return Response.json({ choices: [{ message: { content: 'OK' } }] });
    },
  });
  const discover = () => app.testApiKeyConnection({ ...config, model: '' });
  const failed = await discover();
  assert.equal(failed.ok, false);
  assert.match(failed.error, /\/models.*CORS.*web\.example\.invalid.*Nhập tên model/);
  assert.ok(!failed.error.includes(config.apiKey));
  assert.equal((await app.testApiKeyConnection(config)).ok, true);
  assert.deepEqual(calls, [[`${base}/models`, 'GET'], [`${base}/chat/completions`, 'POST']]);
  mode = 'blocked-chat';
  assert.match((await app.testApiKeyConnection(config)).error, /\/chat\/completions.*CORS/);
  await assert.rejects(app.translateWithApiKey([{ ja: 'こんにちは', kind: 'dialogue' }], {
    language: 'vi', pages: [], config, progress() {},
  }), /\/chat\/completions.*CORS/);
  mode = 'denied';
  assert.match((await app.testApiKeyConnection(config)).error, /401/);
  assert.match((await discover()).error, /401/);
  mode = 'timeout';
  assert.match((await discover()).error, /Hết thời gian/);
  mode = 'allow';
  assert.equal((await discover()).model, config.model);
});

test('custom API: reasoning models drop unsupported temperature/max_tokens and local Ollama allows empty API key', async () => {
  const seen = [];
  const { app } = loadFrontend({
    URL,
    async fetch(url, init) {
      const body = init.body ? JSON.parse(init.body) : null;
      seen.push({ url, auth: init.headers?.Authorization, body });
      if (url === 'http://127.0.0.1:11434/v1/chat/completions') {
        assert.equal(init.headers?.Authorization, undefined, 'Local Ollama without key must omit Authorization header');
        return Response.json({ choices: [{ message: { content: '{"B001":"Chào!"}' } }] });
      }
      if (url === 'https://vps.example.invalid/v1/chat/completions') {
        if ('temperature' in body) {
          return new Response(JSON.stringify({ error: { message: 'Unsupported value: temperature does not support 0.2' } }), { status: 400 });
        }
        if ('max_tokens' in body) {
          return new Response(JSON.stringify({ error: { message: 'Use max_completion_tokens instead of max_tokens' } }), { status: 400 });
        }
        return Response.json({ choices: [{ message: { content: '{"B001":"Xin chào!"}' } }] });
      }
      throw new Error('Unexpected fetch ' + url);
    },
  });

  // Remote custom endpoint still requires an API key.
  assert.throws(() => app.validateApiKeyConfig({ provider: 'custom', apiKey: '', model: 'm', baseUrl: 'https://vps.example.invalid/v1' }), /Chưa nhập API Key/);

  // Local 127.0.0.1 endpoint works with empty API key.
  const localCfg = { provider: 'custom', apiKey: '', model: 'qwen2.5:7b', baseUrl: 'http://127.0.0.1:11434/v1' };
  const localPing = await app.testApiKeyConnection(localCfg);
  assert.equal(localPing.ok, true);
  const localTr = await app.translateWithApiKey([{ ja: 'こんにちは', kind: 'dialogue' }], {
    language: 'vi', pages: [], config: localCfg, progress() {},
  });
  assert.equal(localTr.entries[0].translation, 'Chào!');

  // Reasoning/strict proxy rejecting temperature & max_tokens succeeds automatically.
  const strictCfg = { provider: 'custom', apiKey: 'sk-vps', model: 'strict-proxy-model', baseUrl: 'https://vps.example.invalid/v1' };
  const strictPing = await app.testApiKeyConnection(strictCfg);
  assert.equal(strictPing.ok, true);
  const strictTr = await app.translateWithApiKey([{ ja: 'こんにちは', kind: 'dialogue' }], {
    language: 'vi', pages: [], config: strictCfg, progress() {},
  });
  assert.equal(strictTr.entries[0].translation, 'Xin chào!');
  assert.ok(seen.some(call => call.url.includes('vps.example.invalid') && !('temperature' in call.body)));
});

test('per-provider API profiles keep separate keys/models/baseUrls and respect sessionOnly + reader inline toggles', () => {
  const storage = new Map();
  const session = new Map();
  const domFields = new Map();
  const makeEl = (id, init = {}) => {
    const listeners = {};
    const el = {
      id, value: '', hidden: false, disabled: false, checked: false, type: 'text', textContent: '', options: [], dataset: {},
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
      dispatchEvent(ev) { for (const fn of listeners[ev.type] || []) fn(ev); },
      click() { this.dispatchEvent({ type: 'click' }); },
      replaceChildren(...items) { this.options = items; },
      ...init,
    };
    domFields.set(id, el);
    return el;
  };
  const tabs = ['local', 'file', 'free', 'jvr', 'api'].map(m => makeEl(`script-${m}-tab`, { textContent: m }));
  for (const [id, init] of [
    ['raw-translation-provider', { value: 'api' }], ['raw-target', { value: 'vi' }], ['raw-translation-guide', { value: '' }],
    ['local-model', { value: 'index-translate-9b' }], ['local-target', { value: 'vi' }], ['local-guide', { value: '' }],
    ['free-target', { value: 'vi' }], ['free-guide', { value: '' }], ['api-target', { value: 'vi' }], ['api-guide', { value: '' }],
    ['hy-mt3-vi-note', { hidden: true }], ['hy-mt3-note', { hidden: true }], ['index-model-note', { hidden: false }],
    ['api-provider', { value: 'gemini' }], ['api-key', { value: '', type: 'password' }], ['api-key-toggle', { textContent: 'Hiện' }],
    ['api-key-clear', { hidden: true }], ['api-key-session-only', { checked: false }], ['api-send-image', { checked: true }],
    ['api-model', { value: 'gemini-3.5-flash-lite' }], ['api-model-custom-field', { hidden: true }], ['api-model-custom', { value: '' }],
    ['api-base-url-field', { hidden: true }], ['api-base-url', { value: '' }],
    ['reader-api-provider', { value: 'gemini' }], ['reader-api-key', { value: '', type: 'password' }],
    ['reader-api-key-toggle', { textContent: 'Hiện' }], ['reader-api-key-clear', { hidden: true }],
    ['reader-api-session-only', { checked: false }], ['reader-api-send-image', { checked: true }],
    ['reader-api-model', { value: 'gemini-3.5-flash-lite' }], ['reader-api-model-custom', { value: '' }], ['reader-api-base-url', { value: '' }],
  ]) makeEl(id, init);

  const { app } = loadFrontend({
    localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) },
    sessionStorage: { getItem: k => session.get(k) ?? null, setItem: (k, v) => session.set(k, v), removeItem: k => session.delete(k) },
    Event: class Event { constructor(type) { this.type = type; } },
    document: { querySelectorAll: () => tabs, getElementById: id => domFields.get(id) ?? makeEl(id), addEventListener() {} },
  });
  app.setupSharedTranslationSettings();

  // Save Gemini key, then switch to VPS/custom and enter separate key + model + baseUrl.
  domFields.get('api-key').value = 'AQ.gemini-key';
  domFields.get('api-key').dispatchEvent({ type: 'input' });
  domFields.get('api-provider').value = 'custom';
  domFields.get('api-provider').dispatchEvent({ type: 'change' });
  assert.equal(domFields.get('api-key').value, '');
  domFields.get('reader-api-key').value = 'sk-vps-key';
  domFields.get('reader-api-key').dispatchEvent({ type: 'input' });
  domFields.get('reader-api-model-custom').value = 'vps/model-a';
  domFields.get('reader-api-model-custom').dispatchEvent({ type: 'input' });
  domFields.get('reader-api-base-url').value = 'https://my-vps.example.invalid/v1';
  domFields.get('reader-api-base-url').dispatchEvent({ type: 'input' });

  // Switch back to Gemini: Gemini key is restored without losing VPS profile.
  domFields.get('api-provider').value = 'gemini';
  domFields.get('api-provider').dispatchEvent({ type: 'change' });
  assert.equal(domFields.get('api-key').value, 'AQ.gemini-key');
  assert.equal(domFields.get('reader-api-key').value, 'AQ.gemini-key');

  // Switch back to VPS/custom: VPS key, custom model and Base URL are restored.
  domFields.get('api-provider').value = 'custom';
  domFields.get('api-provider').dispatchEvent({ type: 'change' });
  assert.equal(domFields.get('api-key').value, 'sk-vps-key');
  assert.equal(domFields.get('api-model-custom').value, 'vps/model-a');
  assert.equal(domFields.get('api-base-url').value, 'https://my-vps.example.invalid/v1');

  // Reader inline controls sync with Studio and sessionOnly strips all keys from localStorage.
  domFields.get('reader-api-key-toggle').click();
  assert.equal(domFields.get('api-key').type, 'text');
  assert.equal(domFields.get('reader-api-key').type, 'text');
  domFields.get('reader-api-send-image').checked = false;
  domFields.get('reader-api-send-image').dispatchEvent({ type: 'change' });
  assert.equal(domFields.get('api-send-image').checked, false);
  domFields.get('reader-api-session-only').checked = true;
  domFields.get('reader-api-session-only').dispatchEvent({ type: 'change' });
  const persisted = storage.get('lilyzono.api.config') ?? '';
  assert.ok(!persisted.includes('AQ.gemini-key') && !persisted.includes('sk-vps-key'), 'sessionOnly must strip all keys from localStorage');
  assert.ok((session.get('lilyzono.api.key') ?? '').includes('sk-vps-key'));
});

test('testApiKeyConnection discovers filtered models and verifies live connection for Gemini, Vertex AQ, OpenAI-compatible, and 403 errors', async () => {
  const { app } = loadFrontend({
    URL,
    async fetch(url, init) {
      const apiKey = init.headers['x-goog-api-key'];
      if (url === 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100') {
        if (apiKey === 'AQ.VertexConnKey') {
          return new Response(JSON.stringify({ error: { message: 'API key not valid' } }), { status: 400 });
        }
        return new Response(JSON.stringify({
          models: [
            { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-3.5-flash-lite', displayName: 'Gemini 3.5 Flash Lite', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-3-flash-preview', displayName: 'Gemini 3 Flash Preview', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash-preview-tts', displayName: 'TTS', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/embedding-001', displayName: 'Emb', supportedGenerationMethods: ['embedContent'] },
          ],
        }));
      }
      if (url === 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent') {
        if (apiKey === 'AQ.VertexConnKey') {
          return new Response(JSON.stringify({ error: { message: 'API key not valid' } }), { status: 400 });
        }
        return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'OK' }] } }] }));
      }
      if (url === 'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.5-flash-lite:generateContent') {
        return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'OK' }] } }] }));
      }
      if (url === 'https://api.openai.com/v1/models') {
        if (init.headers.Authorization === 'Bearer sk-bad') {
          return new Response(JSON.stringify({ error: { message: 'Incorrect API key provided' } }), { status: 401 });
        }
        return new Response(JSON.stringify({
          data: [
            { id: 'whisper-1' },
            { id: 'gpt-4o-mini' },
            { id: 'gpt-4.1-mini' },
          ],
        }));
      }
      if (url === 'https://api.openai.com/v1/chat/completions') {
        return new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }));
      }
      throw new Error('Unexpected fetch ' + url);
    },
  });

  const aiStudioOk = await app.testApiKeyConnection({
    provider: 'gemini',
    apiKey: 'AQ.AiStudioConnKey',
    model: 'gemini-3.5-flash-lite',
  });
  assert.equal(aiStudioOk.ok, true);
  assert.equal(aiStudioOk.model, 'gemini-3.5-flash-lite');
  assert.deepEqual(Array.from(aiStudioOk.models, m => m.id), ['gemini-3.5-flash-lite', 'gemini-3-flash-preview']);

  const vertexOk = await app.testApiKeyConnection({
    provider: 'gemini',
    apiKey: 'AQ.VertexConnKey',
    model: 'gemini-3.5-flash-lite',
  });
  assert.equal(vertexOk.ok, true);
  assert.equal(vertexOk.model, 'gemini-3.5-flash-lite');

  const openaiOk = await app.testApiKeyConnection({
    provider: 'openai',
    apiKey: 'sk-good',
    model: 'gpt-4o-mini',
  });
  assert.equal(openaiOk.ok, true);
  assert.deepEqual(Array.from(openaiOk.models, m => m.id), ['gpt-4o-mini', 'gpt-4.1-mini']);

  const openaiFail = await app.testApiKeyConnection({
    provider: 'openai',
    apiKey: 'sk-bad',
    model: 'gpt-4o-mini',
  });
  assert.equal(openaiFail.ok, false);
  assert.match(openaiFail.error, /401.*Incorrect API key/);
});

test('setupSharedTranslationSettings syncs 5th API Key tab, model selector, connection test status, custom Base URL, and raw guide/target', async () => {
  const domFields = new Map();
  let tabClicks = 0;
  const storage = new Map();
  const makeEl = (id, init = {}) => {
    const handlers = {};
    const el = {
      getAttribute() { return null; },
      id,
      value: '',
      type: 'text',
      hidden: false,
      disabled: false,
      textContent: '',
      placeholder: '',
      options: [],
      dataset: {},
      setAttribute(name, val) {
        if (name.startsWith('data-')) this.dataset[name.slice(5)] = val;
      },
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
    makeEl('script-api-tab', { textContent: 'API Key' }),
  ];
  for (const [id, init] of [
    ['raw-translation-provider', { value: 'local' }],
    ['raw-local-model', { value: 'index-translate-9b' }],
    ['raw-local-note', { textContent: '' }],
    ['raw-jvr-note', { textContent: '', hidden: true }],
    ['raw-api-note', { textContent: '', hidden: true }],
    ['raw-target', { value: 'vi' }],
    ['raw-translation-guide', { value: '' }],
    ['local-model', { value: 'index-translate-9b' }],
    ['local-target', { value: 'vi' }],
    ['local-guide', { value: '' }],
    ['api-provider', { value: 'gemini' }],
    ['api-key', { value: '', type: 'password' }],
    ['api-key-toggle', { textContent: 'Hiện' }],
    ['api-key-clear', { hidden: true }],
    ['api-test-connection', { disabled: false }],
    ['api-get-key', { href: 'https://aistudio.google.com/apikey', hidden: false, title: '' }],
    ['api-connection-status', { hidden: true, textContent: '' }],
    ['api-model', { value: 'gemini-3.5-flash-lite' }],
    ['api-model-custom-field', { hidden: true }],
    ['api-model-custom', { value: '' }],
    ['api-base-url-field', { hidden: true }],
    ['api-base-url', { value: '' }],
    ['api-target', { value: 'vi' }],
    ['api-guide', { value: '' }],
    ['free-target', { value: 'vi' }],
    ['free-guide', { value: '' }],
    ['hy-mt3-vi-note', { hidden: true }],
    ['hy-mt3-note', { hidden: true }],
    ['index-model-note', { hidden: false }],
  ]) makeEl(id, init);

  let failNextConn = false;
  let docListeners = {};
  const { app } = loadFrontend({
    async fetch(url) {
      if (url === 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100') {
        if (failNextConn) return new Response('{}', { status: 403 });
        return new Response(JSON.stringify({
          models: [
            { name: 'models/gemini-3.5-flash-lite', displayName: 'Gemini 3.5 Flash Lite', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-3-flash-preview', displayName: 'Gemini 3 Flash Preview', supportedGenerationMethods: ['generateContent'] },
          ],
        }));
      }
      if (url.endsWith(':generateContent')) {
        if (failNextConn) return new Response(JSON.stringify({ error: { message: 'Key denied' } }), { status: 403 });
        return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'OK' }] } }] }));
      }
      throw new Error('Unexpected fetch ' + url);
    },
    localStorage: {
      getItem: k => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
      removeItem: k => storage.delete(k),
    },
    Event: class Event { constructor(type) { this.type = type; } },
    document: {
      querySelectorAll: () => tabs,
      getElementById: id => domFields.get(id) ?? makeEl(id),
      addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); },
      dispatchEvent(ev) { for (const fn of docListeners[ev.type] || []) fn(ev); },
    },
  });

  domFields.get('script-api-tab').addEventListener('click', () => {
    tabClicks++;
    app.editorState.translationMode = 'api';
    for (const fn of docListeners.translationmodechange || []) fn();
  });

  app.editorState.translationMode = 'local';
  app.setupSharedTranslationSettings();
  assert.deepEqual(domFields.get('raw-translation-provider').options.map(o => o.value), ['local', 'file', 'free', 'jvr', 'api']);

  domFields.get('raw-translation-provider').value = 'api';
  domFields.get('raw-translation-provider').dispatchEvent({ type: 'change' });
  assert.equal(tabClicks, 1);
  assert.equal(domFields.get('raw-target').disabled, false);
  assert.match(domFields.get('raw-api-note').textContent, /Chưa nhập key/);

  domFields.get('api-provider').value = 'deepseek';
  domFields.get('api-provider').dispatchEvent({ type: 'change' });
  assert.equal(domFields.get('api-model').value, 'deepseek-chat');
  assert.equal(domFields.get('api-model-custom-field').hidden, true);
  assert.equal(domFields.get('api-base-url-field').hidden, true);
  assert.equal(domFields.get('api-get-key').href, 'https://platform.deepseek.com/api_keys');
  assert.equal(domFields.get('api-get-key').hidden, false);

  domFields.get('api-provider').value = 'custom';
  domFields.get('api-provider').dispatchEvent({ type: 'change' });
  assert.equal(domFields.get('api-base-url-field').hidden, false);
  assert.equal(domFields.get('api-model').value, '__custom__');
  assert.equal(domFields.get('api-model-custom-field').hidden, false);
  assert.equal(domFields.get('api-get-key').hidden, true);
  assert.equal(domFields.get('reader-api-custom-grid').hidden, false);
  assert.equal(domFields.get('reader-api-model').value, '__custom__');
  assert.equal(domFields.get('reader-api-model-custom-field').hidden, false);
  assert.equal(domFields.get('reader-api-base-url-field').hidden, false);

  domFields.get('reader-api-model-custom').value = 'custom/9router-model';
  domFields.get('reader-api-model-custom').dispatchEvent({ type: 'input' });
  assert.equal(domFields.get('api-model-custom').value, 'custom/9router-model');

  domFields.get('reader-api-base-url').value = 'https://vps.example.invalid/v1';
  domFields.get('reader-api-base-url').dispatchEvent({ type: 'input' });
  assert.equal(domFields.get('api-base-url').value, 'https://vps.example.invalid/v1');

  domFields.get('api-key').value = 'sk-secret';
  domFields.get('api-key').dispatchEvent({ type: 'input' });
  assert.equal(domFields.get('api-key-clear').hidden, false);
  assert.match(domFields.get('raw-api-note').textContent, /Tùy chỉnh/);

  domFields.get('api-key-toggle').click();
  assert.equal(domFields.get('api-key').type, 'text');
  assert.equal(domFields.get('api-key-toggle').textContent, 'Ẩn');

  domFields.get('api-guide').value = '凪 → Nagi';
  domFields.get('api-guide').dispatchEvent({ type: 'input' });
  assert.equal(domFields.get('raw-translation-guide').value, '凪 → Nagi');

  domFields.get('api-key-clear').click();
  assert.equal(domFields.get('api-key').value, '');
  assert.equal(domFields.get('api-key-clear').hidden, true);

  domFields.get('api-provider').value = 'gemini';
  domFields.get('api-provider').dispatchEvent({ type: 'change' });
  assert.equal(domFields.get('api-get-key').href, 'https://aistudio.google.com/apikey');
  assert.equal(domFields.get('api-get-key').hidden, false);
  domFields.get('api-key').value = 'AQ.LiveUiTestKey123';
  domFields.get('api-test-connection').click();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(domFields.get('api-connection-status').hidden, false);
  assert.equal(domFields.get('api-connection-status').dataset.status, 'ok');
  assert.equal(domFields.get('reader-api-connection-status').hidden, false);
  assert.equal(domFields.get('reader-api-connection-status').dataset.status, 'ok');
  assert.match(domFields.get('api-connection-status').textContent, /Kết nối OK · gemini-3\.5-flash-lite \(2 model\)/);
  assert.deepEqual(
    domFields.get('api-model').options.map(o => o.value),
    ['gemini-3.5-flash-lite', 'gemini-3-flash-preview', '__custom__'],
  );
  assert.deepEqual(
    domFields.get('reader-api-model').options.map(o => o.value),
    ['gemini-3.5-flash-lite', 'gemini-3-flash-preview', '__custom__'],
  );

  failNextConn = true;
  domFields.get('api-test-connection').click();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(domFields.get('api-connection-status').dataset.status, 'error');
  assert.match(domFields.get('api-connection-status').textContent, /403.*Key denied/);

  storage.set('lilyzono.api.config', JSON.stringify({
    provider: 'gemini',
    apiKey: 'AQ.test',
    model: 'gemini-2.5-flash',
  }));
  app.setupSharedTranslationSettings();
  assert.equal(domFields.get('api-model').value, 'gemini-3.5-flash-lite');
  assert.equal(JSON.parse(storage.get('lilyzono.api.config')).model, 'gemini-3.5-flash-lite');
});

test('api-key-session-only stores API key only in sessionStorage and restores on reload', () => {
  const local = new Map();
  const session = new Map();
  const makeStorage = map => ({
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k),
  });
  function setupMocked(localMap, sessionMap) {
    const domFields = new Map();
    const makeEl = id => {
      const listeners = new Map();
      const el = {
        value: '',
        checked: false,
        hidden: false,
        disabled: false,
        options: [],
        dataset: {},
        replaceChildren(...opts) { el.options = opts; },
        addEventListener(type, fn) { (listeners.get(type) ?? listeners.set(type, []).get(type)).push(fn); },
        dispatchEvent(ev) { for (const fn of listeners.get(ev.type) ?? []) fn(ev); },
        click() { el.dispatchEvent({ type: 'click' }); },
        querySelector: () => null,
      };
      domFields.set(id, el);
      return el;
    };
    const env = loadFrontend({
      document: { querySelectorAll: () => [], getElementById: id => domFields.get(id) ?? makeEl(id) },
      localStorage: makeStorage(localMap),
      sessionStorage: makeStorage(sessionMap),
      Event: class Event { constructor(t) { this.type = t; } },
    });
    env.app.setupSharedTranslationSettings();
    return domFields;
  }

  const dom = setupMocked(local, session);
  dom.get('api-key').value = 'AIzaSessionOnlySecret';
  dom.get('api-key-session-only').checked = true;
  dom.get('api-key-session-only').dispatchEvent({ type: 'change' });

  assert.equal(session.get('lilyzono.api.key'), 'AIzaSessionOnlySecret');
  const savedMeta = JSON.parse(local.get('lilyzono.api.config'));
  assert.equal(savedMeta.sessionOnly, true);
  assert.equal(savedMeta.apiKey, undefined);

  const reloaded = setupMocked(local, session);
  assert.equal(reloaded.get('api-key-session-only').checked, true);
  assert.equal(reloaded.get('api-key').value, 'AIzaSessionOnlySecret');
});

test('googleProvider translates regions with bounded concurrency of 4 and preserves order', async () => {
  const source = { left: 0.1, top: 0.1, right: 0.2, bottom: 0.2 };
  const regions = ['一', '二', '三', '四', '五', '六'].map(ja => ({
    kind: 'dialogue',
    ja,
    source,
    room: source,
  }));
  let inFlight = 0;
  let maxInFlight = 0;
  const { app } = loadFrontend({
    URL,
    Worker: class {
      postMessage() {
        queueMicrotask(() => this.onmessage({ data: { result: regions } }));
      }
      terminate() {}
    },
    async fetch(url) {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise(resolve => setTimeout(resolve, 15));
      inFlight--;
      const q = new URL(url).searchParams.get('q');
      return {
        ok: true,
        async json() {
          return [[[`vi:${q}`]]];
        },
      };
    },
  });

  const provide = app.googleProvider({
    target: 'vi',
    guide: '',
    readingOrder: 'rtl',
    surface: 'chapter_reader',
    sfxMode: 'keep',
  });
  const output = await provide(new Blob(), () => {});
  assert.equal(maxInFlight, 4);
  assert.deepEqual(
    Array.from(output.entries, entry => entry.translation),
    ['vi:一', 'vi:二', 'vi:三', 'vi:四', 'vi:五', 'vi:六'],
  );
});

test('translateGoogleText retries transient HTTP/network failures and googleProvider preserves partial translations across retry', async () => {
  const source = { left: 0.1, top: 0.1, right: 0.2, bottom: 0.2 };
  const regions = ['おはよう', 'ありがとう', 'さようなら'].map(ja => ({
    kind: 'dialogue',
    ja,
    source,
    room: source,
  }));

  let singleAttempts = 0;
  const fetchCallsByText = new Map();
  let failSecondBubbleOnce = true;
  const { app } = loadFrontend({
    URL,
    setTimeout: (fn, ms) => (ms < 10_000 ? (fn(), 0) : globalThis.setTimeout(fn, ms)),
    clearTimeout: id => globalThis.clearTimeout(id),
    Worker: class {
      postMessage() {
        queueMicrotask(() => this.onmessage({ data: { result: regions } }));
      }
      terminate() {}
    },
    async fetch(url) {
      const q = new URL(url).searchParams.get('q');
      if (q === 'SINGLE') {
        singleAttempts++;
        if (singleAttempts < 3) {
          return { ok: false, status: 429, headers: { get: () => '0' }, body: { cancel: async () => {} } };
        }
        return { ok: true, async json() { return [[['Đơn']]]; } };
      }
      fetchCallsByText.set(q, (fetchCallsByText.get(q) ?? 0) + 1);
      if (q === 'ありがとう' && failSecondBubbleOnce) {
        failSecondBubbleOnce = false;
        return { ok: false, status: 503, body: { cancel: async () => {} } };
      }
      return { ok: true, async json() { return [[[`vi:${q}`]]]; } };
    },
  });

  assert.equal(await app.translateGoogleText('SINGLE', 'vi'), 'Đơn');
  assert.equal(singleAttempts, 3);

  const file = new File([new Blob(['p'])], 'p1.png', { type: 'image/png' });
  const provide = app.googleProvider({
    target: 'vi',
    guide: '',
    readingOrder: 'rtl',
    surface: 'chapter_reader',
    sfxMode: 'keep',
  });

  // Simulate fatal bubble failure with maxRetries=0 via non-retryable 400 on first run,
  // or first verify retry handles 503 seamlessly!
  const firstRun = await provide(file, () => {});
  assert.deepEqual(
    Array.from(firstRun.entries, e => e.translation),
    ['vi:おはよう', 'vi:ありがとう', 'vi:さようなら'],
  );
  assert.equal(fetchCallsByText.get('ありがとう'), 2);
  assert.equal(fetchCallsByText.get('おはよう'), 1);

  // Now force a hard 400 error on region 2 to prove partial translations for region 1 & 3 are reused on retry!
  let failHard = true;
  const counts = new Map();
  const { app: app2 } = loadFrontend({
    URL,
    Worker: class {
      postMessage() {
        queueMicrotask(() => this.onmessage({ data: { result: regions } }));
      }
      terminate() {}
    },
    async fetch(url) {
      const q = new URL(url).searchParams.get('q');
      counts.set(q, (counts.get(q) ?? 0) + 1);
      if (q === 'ありがとう' && failHard) {
        failHard = false;
        return { ok: false, status: 400 };
      }
      return { ok: true, async json() { return [[[`vi:${q}`]]]; } };
    },
  });
  const provide2 = app2.googleProvider({
    target: 'vi',
    guide: '',
    readingOrder: 'rtl',
    surface: 'chapter_reader',
    sfxMode: 'keep',
  });
  await assert.rejects(provide2(file, () => {}), /HTTP 400/);
  const secondTry = await provide2(file, () => {});
  assert.deepEqual(
    Array.from(secondTry.entries, e => e.translation),
    ['vi:おはよう', 'vi:ありがとう', 'vi:さようなら'],
  );
  assert.equal(counts.get('おはよう'), 1);
  assert.equal(counts.get('ありがとう'), 2);
});

test('translateGoogleText and googleProvider pass sl=ko, sl=zh-CN, and sl=auto with glossary substitution', async () => {
  const seenUrls = [];
  const png = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
  const { app } = loadFrontend({
    File,
    URL,
    Worker: mockTranslationWorker(() => [
      { kind: 'dialogue', ja: '성진우님 괜찮아요?', source: { left: 0.1, top: 0.1, right: 0.4, bottom: 0.3 }, room: { left: 0.1, top: 0.1, right: 0.4, bottom: 0.3 } },
    ]),
    async fetch(url) {
      seenUrls.push(String(url));
      return { ok: true, async json() { return [[['LZTERM0QZ ổn chứ?']]]; } };
    },
  });

  const koTr = await app.translateGoogleText('성진우가 왔다!', 'vi', '성진우 → Sung Jin-woo', 0, 'ko');
  assert.equal(koTr, 'Sung Jin-woo ổn chứ?');
  assert.match(seenUrls[0], /[?&]sl=ko(?:&|$)/);

  await app.translateGoogleText('萧炎来了', 'vi', '', 0, 'zh');
  assert.match(seenUrls[1], /[?&]sl=zh-CN(?:&|$)/);

  await app.translateGoogleText('안녕하세요', 'en', '', 0, 'auto');
  assert.match(seenUrls[2], /[?&]sl=auto(?:&|$)/);

  const gp = app.googleProvider({
    target: 'vi',
    guide: '성진우 → Sung Jin-woo',
    readingOrder: 'ltr',
    surface: 'chapter_reader',
    sfxMode: 'keep',
    sourceLang: 'ko',
  });
  const res = await gp(new File([png], 'manhwa-1.png', { type: 'image/png' }), () => {});
  assert.equal(res.entries[0].translation, 'Sung Jin-woo ổn chứ?');
  assert.match(seenUrls[3], /[?&]sl=ko(?:&|$)/);
});

test('Vision API translates Korean/Chinese across Gemini, Claude, OpenAI, falls back on VisionUnsupportedError, and guards JA-only local models', async () => {
  const { app } = loadFrontend();
  assert.equal(app.isVisionCapableApiConfig({ provider: 'gemini', model: 'gemini-3.5-flash-lite' }), true);
  assert.equal(app.isVisionCapableApiConfig({ provider: 'claude', model: 'claude-sonnet-4-20250514' }), true);
  assert.equal(app.isVisionCapableApiConfig({ provider: 'openai', model: 'gpt-4o-mini' }), true);
  assert.equal(app.isVisionCapableApiConfig({ provider: 'openrouter', model: 'deepseek/deepseek-chat-v3-0324' }), false);
  assert.equal(app.isVisionCapableApiConfig({ provider: 'openrouter', model: 'meta/muse-glimmer-1.5' }), true);
  assert.equal(app.reasoningField('openrouter', 'meta/muse-glimmer-1.5').reasoning.effort, 'low');
  assert.equal('reasoning' in app.reasoningField('openrouter', 'google/gemini-2.5-flash'), false);
  assert.equal(app.isVisionCapableApiConfig({ provider: 'deepseek', model: 'deepseek-chat' }), false);
  assert.equal(app.isVisionCapableApiConfig({ provider: 'groq', model: 'llama-3.3-70b-versatile' }), false);

  const visionImg = { mimeType: 'image/jpeg', base64: 'AAAA', width: 800, height: 1200 };
  const sampleBox = { left: 0.1, top: 0.2, right: 0.4, bottom: 0.35 };
  const dummyBlob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' });

  // 1. Gemini Hybrid Region-Guided mode (+ extra floating webtoon narration box)
  let capturedBody;
  const { app: gemApp } = loadFrontend({
    async fetch(_url, init) {
      capturedBody = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      B001: { src: '형! 조심해!', tr: 'Anh ơi! Cẩn thận!' },
                      extra: [{ box: [600, 150, 720, 850], src: '[시스템 각성]', tr: '[Hệ thống thức tỉnh]' }],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    },
  });
  const gemOut = await gemApp.translatePageWithVisionApi({
    image: dummyBlob,
    visionImage: visionImg,
    detectedRegions: [{ kind: 'dialogue', ja: '', source: sampleBox, room: sampleBox }],
    language: 'vi',
    sourceLang: 'ko',
    sfxMode: 'remove',
    instructions: '형 → anh',
    progress() {},
    pages: [],
    config: { provider: 'gemini', apiKey: 'AIzaVisionTest', model: 'gemini-3.5-flash-lite' },
  });
  assert.ok(capturedBody.contents[0].parts[0].inlineData.data === 'AAAA');
  assert.equal(gemOut.entries.length, 2);
  assert.equal(gemOut.entries[0].ja, '형! 조심해!');
  assert.equal(gemOut.entries[0].translation, 'Anh ơi! Cẩn thận!');
  assert.equal(gemOut.entries[1].translation, '[Hệ thống thức tỉnh]');

  // 2. Claude Full-Page Discovery mode (detectedRegions = [])
  let claudeReq;
  const { app: claudeApp } = loadFrontend({
    async fetch(url, init) {
      claudeReq = { url: String(url), body: JSON.parse(init.body) };
      return new Response(
        JSON.stringify({
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                bubbles: [{ box: [100, 200, 300, 700], ja: '师父！小心！', translation: 'Sư phụ! Cẩn thận!' }],
              }),
            },
          ],
        }),
        { status: 200 },
      );
    },
  });
  const claudeOut = await claudeApp.translatePageWithVisionApi({
    image: dummyBlob,
    visionImage: visionImg,
    detectedRegions: [],
    language: 'vi',
    sourceLang: 'zh',
    progress() {},
    pages: [],
    config: { provider: 'claude', apiKey: 'sk-ant-test', model: 'claude-sonnet-4-20250514' },
  });
  assert.equal(claudeReq.body.messages[0].content[0].type, 'image');
  assert.equal(claudeOut.entries.length, 1);
  assert.equal(claudeOut.entries[0].ja, '师父！小心！');
  assert.equal(claudeOut.entries[0].translation, 'Sư phụ! Cẩn thận!');

  // 3. OpenAI/Custom Vision rejection throws VisionUnsupportedError so session falls back cleanly
  const { app: oaiApp } = loadFrontend({
    URL,
    async fetch() {
      return new Response(
        JSON.stringify({ error: { message: 'This model does not support image inputs.' } }),
        { status: 400 },
      );
    },
  });
  await assert.rejects(
    () =>
      oaiApp.translatePageWithVisionApi({
        image: dummyBlob,
        visionImage: visionImg,
        detectedRegions: [],
        language: 'vi',
        sourceLang: 'ko',
        progress() {},
        pages: [],
        config: { provider: 'custom', apiKey: 'sk-cust', model: 'text-only-v1', baseUrl: 'https://api.example.com/v1' },
      }),
    err => err instanceof oaiApp.VisionUnsupportedError,
  );

  // 4. checkedLines rejects leaked Hangul/Hanzi while accepting non-JA names/terms
  assert.equal(
    app.checkedLines({ B001: '안녕하세요' }, ['B001'], true, { B001: '안녕하세요' }, false, 'ko'),
    undefined,
  );
  const checkedNonJa = app.checkedLines({ B001: 'Sung Jin-woo · Rank S!' }, ['B001'], true, { B001: '성진우 · S급!' }, false, 'ko');
  assert.equal(checkedNonJa?.B001, 'Sung Jin-woo · Rank S!');

  // 5. JA-only local models (JVR / Hy-MT3) show clear Vietnamese error on 'ko' / 'zh'
  await assert.rejects(
    () =>
      app.translateIndexPage(
        [{ kind: 'dialogue', ja: '안녕', source: sampleBox, room: sampleBox }],
        { language: 'vi', sourceLang: 'ko', progress() {}, pages: [], translationModel: 'jvr' },
      ),
    /JVR 7 chỉ hỗ trợ truyện tiếng Nhật/,
  );
  await assert.rejects(
    () =>
      app.translateIndexPage(
        [{ kind: 'dialogue', ja: '你好', source: sampleBox, room: sampleBox }],
        { language: 'vi', sourceLang: 'zh', progress() {}, pages: [], translationModel: 'hy-mt3-vi' },
      ),
    /Hy-MT3 chỉ hỗ trợ truyện tiếng Nhật/,
  );
});
