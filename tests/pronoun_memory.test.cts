const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');
const { pageModule } = require('./helpers/frontend-harness.cts');

const bundle = bundleFrontend(`
  export { setEditorCore } from './local-typeset/wasm.js';
  export {
    translatePageWithVisionApi,
    translateWithApiKey,
  } from './translation/api-key.js';
  export {
    computeSomBadgeRect,
    createChapterMemory,
    encodeAnnotatedPageForVision,
    extractStructuredApiLines,
    formatChapterMemoryPrompt,
    previousChapterPages,
    mergeChapterMemory,
    QUICK_PRONOUN_PAIRS,
  } from './translation/pronoun-memory.js';
`, ['@wllama/wllama', 'onnxruntime-web']);

function loadMod(overrides = {}) {
  let bitmapClosed = false;
  const drawnLabels = [];
  const context = {
    Blob,
    File,
    Response,
    Headers,
    URL,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    Uint8ClampedArray,
    ArrayBuffer,
    Buffer,
    btoa: str => Buffer.from(str, 'binary').toString('base64'),
    AbortSignal,
    setTimeout: overrides.setTimeout ?? setTimeout,
    clearTimeout,
    require(name) {
      if (name === '@wllama/wllama') return { Wllama: class {} };
      if (name === 'onnxruntime-web' || name === 'onnxruntime-web/webgpu') {
        return { InferenceSession: {}, Tensor: class {}, env: { versions: { web: '1.31.0' }, wasm: {}, webgpu: {} } };
      }
      return {};
    },
    fetch: overrides.fetch ?? (async () => { throw new Error('Unexpected fetch'); }),
    createImageBitmap: async () => ({
      width: 800,
      height: 1200,
      close() { bitmapClosed = true; },
    }),
    OffscreenCanvas: class MockOffscreenCanvas {
      constructor(w, h) {
        this.width = w;
        this.height = h;
      }
      getContext() {
        return {
          fillStyle: '',
          strokeStyle: '',
          lineWidth: 1,
          font: '',
          textBaseline: '',
          textAlign: '',
          fillRect() {},
          strokeRect() {},
          drawImage() {},
          fillText(text) { drawnLabels.push(String(text)); },
        };
      }
      async convertToBlob() {
        return new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' });
      }
    },
  };
  const mod = runInNewContext(`${bundle}\nfrontend;`, context);
  mod.setEditorCore(new WebAssembly.Instance(pageModule, { canvas: { measure: () => 0 } }).exports);
  return { mod, getBitmapClosed: () => bitmapClosed, drawnLabels };
}

test('pronoun memory TS wrappers marshal JSON and defaults across the WASM boundary', () => {
  const { mod } = loadMod();
  assert.ok(mod.QUICK_PRONOUN_PAIRS.length >= 6);

  const structured = mod.extractStructuredApiLines({
    characters: [{ name: 'Aoi', traits: 'chị gái' }],
    relations: ['Sora → Aoi: em / chị'],
    lines: { B001: { sp: 'Sora', to: 'Aoi', tr: 'Chị đi đâu thế?' } },
  });
  assert.equal(structured.speakers.B001.sp, 'Sora');
  assert.equal(structured.flatLines.B001, 'Chị đi đâu thế?');

  const mem = mod.createChapterMemory('Học đường');
  mod.mergeChapterMemory(mem, structured, 2);
  const pages = [7, 1, 4].map(index => ({ index }));
  assert.deepEqual(Array.from(mod.previousChapterPages(pages, 4), page => page.index), [1]);
  assert.match(mod.formatChapterMemoryPrompt(mem, 'vi', 4), /\[Character & Pronoun Memory \(Cross-Page\)\]/);
});

test('computeSomBadgeRect & encodeAnnotatedPageForVision stamp numbered badges and release bitmap', async () => {
  const { mod, getBitmapClosed, drawnLabels } = loadMod();
  const topCorner = mod.computeSomBadgeRect({ left: 0.01, top: 0.005, right: 0.2, bottom: 0.1 }, 400, 600, 22, 18);
  assert.ok(topCorner.x >= 1 && topCorner.y >= 1);

  const encoded = await mod.encodeAnnotatedPageForVision(
    new Blob(['img'], { type: 'image/png' }),
    [
      { left: 0.1, top: 0.1, right: 0.3, bottom: 0.2 },
      { left: 0.5, top: 0.4, right: 0.7, bottom: 0.6 },
    ],
    1024,
  );
  assert.ok(encoded);
  assert.equal(encoded.mimeType, 'image/jpeg');
  assert.deepEqual(drawnLabels, ['1', '2']);
  assert.equal(getBitmapClosed(), true);
});

test('translateWithApiKey sends Visual SoM for Japanese when image is given, preserves history on pronoun-drift retry, and merges chapterMemory', async () => {
  const calls = [];
  const { mod } = loadMod({
    setTimeout: fn => fn(),
    async fetch(url, init) {
      calls.push({ url, body: JSON.parse(init.body) });
      if (calls.length === 1) {
        // Attempt 1 triggers pronoun drift ("tôi" instead of "chị – em") while prior page used chị-em
        return new Response(JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ B001: 'Tôi đi trước đây!' }) }] } }],
        }));
      }
      return new Response(JSON.stringify({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                characters: [{ name: 'Aoi', traits: 'chị gái' }, { name: 'Sora', traits: 'em trai' }],
                relations: ['Sora → Aoi: em / chị'],
                lines: {
                  B001: { sp: 'Sora', to: 'Aoi', tr: 'Chị đi đâu đấy, đợi em với!' },
                },
              }),
            }],
          },
        }],
      }));
    },
  });

  const mem = mod.createChapterMemory();
  const prevPages = [{ entries: [{ ja: 'お姉ちゃん', translation: 'Chị ơi đợi em với!' }] }];
  const res = await mod.translateWithApiKey(
    [{ ja: 'そっちは大丈夫？', kind: 'dialogue', source: { left: 0.1, top: 0.1, right: 0.4, bottom: 0.3 } }],
    {
      language: 'vi',
      sourceLang: 'ja',
      pages: prevPages,
      image: new Blob(['page'], { type: 'image/png' }),
      chapterMemory: mem,
      pageIndex: 1,
      config: { provider: 'gemini', apiKey: 'AIza-test-test', model: 'gemini-3.5-flash-lite' },
      progress() {},
    },
  );

  assert.equal(calls.length, 2);
  assert.equal(res.entries[0].translation, 'Chị đi đâu đấy, đợi em với!');
  // Attempt 1 included inlineData SoM image
  assert.ok(calls[0].body.contents.at(-1).parts.some(p => p.inlineData?.mimeType === 'image/jpeg'));
  // Attempt 2 KEPT previous page turn history AND injected Correction!
  assert.equal(calls[1].body.contents.length, 3);
  assert.match(calls[1].body.systemInstruction.parts[0].text, /\[Correction\]/);
  assert.equal(mem.relations.length, 1);
  assert.equal(mem.recentTurns[0].sp, 'Sora');
});

test('translateWithApiKey sends the text alone to a text-only provider and after an OpenAI 400 vision rejection', async () => {
  const bodies = [];
  const { mod } = loadMod({
    setTimeout: fn => fn(),
    async fetch(_url, init) {
      const parsed = JSON.parse(init.body);
      bodies.push(parsed);
      if (bodies.length === 1) {
        return new Response(JSON.stringify({ error: { message: 'This model does not support image_url multimodal input' } }), { status: 400 });
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ lines: { B001: { sp: 'A', to: 'B', tr: 'Chào anh!' } } }) } }],
      }));
    },
  });

  const textOnlyCalls = [];
  await loadMod({
    async fetch(_url, init) {
      textOnlyCalls.push(JSON.parse(init.body));
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ B001: 'Ổn rồi!' }) } }],
      }));
    },
  }).mod.translateWithApiKey(
    [{ ja: '大丈夫', kind: 'dialogue', source: { left: 0.1, top: 0.1, right: 0.4, bottom: 0.3 } }],
    {
      language: 'vi',
      pages: [],
      image: new Blob(['page'], { type: 'image/png' }),
      config: { provider: 'deepseek', apiKey: 'sk-test-text', model: 'deepseek-chat' },
      progress() {},
    },
  );
  assert.equal(typeof textOnlyCalls[0].messages.at(-1).content, 'string');

  const oaiRes = await mod.translateWithApiKey(
    [{ ja: 'おはようございます', kind: 'dialogue', source: { left: 0.2, top: 0.2, right: 0.5, bottom: 0.4 } }],
    {
      language: 'vi',
      pages: [],
      image: new Blob(['page'], { type: 'image/png' }),
      config: { provider: 'openai', apiKey: 'sk-test-oai', model: 'gpt-4o-mini' },
      progress() {},
    },
  );
  assert.equal(bodies.length, 2);
  assert.equal(typeof bodies[1].messages.at(-1).content, 'string');
  assert.equal(oaiRes.entries[0].translation, 'Chào anh!');
});
