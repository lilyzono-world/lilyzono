const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');
const { pageModule } = require('./helpers/frontend-harness.cts');

const bundle = bundleFrontend(`
  export { setEditorCore } from './local-typeset/wasm.js';
  export {
    analyzeChapterPronounsWithApiKey,
    translatePageWithVisionApi,
    translateWithApiKey,
  } from './translation/api-key.js';
  export {
    appendPronounPairToGuide,
    computeSomBadgeRect,
    createChapterMemory,
    encodeAnnotatedPageForVision,
    extractStructuredApiLines,
    formatChapterMemoryPrompt,
    previousChapterPages,
    GENRE_PRONOUN_PRESETS,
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

test('extractStructuredApiLines supports speaker-aware, nested, and flat JSON formats', () => {
  const { mod } = loadMod();
  const structured = mod.extractStructuredApiLines({
    characters: [{ name: 'Aoi', traits: 'chị gái' }, 'Sora (em trai)'],
    relations: ['Sora → Aoi: em / chị', { speaker: 'Aoi', listener: 'Sora', self: 'chị', other: 'em' }],
    lines: {
      B001: { sp: 'Sora', to: 'Aoi', tr: 'Chị đi đâu thế?' },
      B002: { speaker: 'Aoi', listener: 'Sora', translation: 'Chị ra ngoài chút.' },
      B003: 'BỊCH!',
    },
  });
  assert.ok(structured);
  assert.equal(structured.characters.length, 2);
  assert.equal(structured.characters[1].name, 'Sora');
  assert.equal(structured.characters[1].traits, 'em trai');
  assert.equal(structured.relations.length, 2);
  assert.equal(structured.relations[0].selfPronoun, 'em');
  assert.equal(structured.relations[0].otherPronoun, 'chị');
  assert.equal(structured.speakers.B001.sp, 'Sora');
  assert.equal(structured.speakers.B001.to, 'Aoi');
  assert.equal(structured.flatLines.B001, 'Chị đi đâu thế?');
  assert.equal(structured.flatLines.B003, 'BỊCH!');

  const legacyFlat = mod.extractStructuredApiLines({ B001: 'Xin chào', B002: 'Tạm biệt' });
  assert.ok(legacyFlat);
  assert.equal(legacyFlat.flatLines.B001, 'Xin chào');
  assert.equal(legacyFlat.flatLines.B002, 'Tạm biệt');
});

test('mergeChapterMemory deduplicates relations and enforces 18-turn rolling cap', () => {
  const { mod } = loadMod();
  const mem = mod.createChapterMemory('Học đường');
  for (let p = 0; p < 22; p++) {
    mod.mergeChapterMemory(
      mem,
      {
        characters: [{ name: 'Minh', traits: 'nam sinh' }, { name: 'Linh', traits: 'đàn chị' }],
        relations: [{ speaker: 'Minh', listener: 'Linh', selfPronoun: 'em', otherPronoun: 'chị' }],
        lines: [{ sp: 'Minh', to: 'Linh', src: `src-${p}`, tr: `Chị ơi ${p}` }],
      },
      p,
    );
  }
  assert.equal(mem.characters.length, 2);
  assert.equal(mem.relations.length, 1);
  assert.equal(mem.recentTurns.length, 18);
  assert.equal(mem.recentTurns[0].src, 'src-4');

  const prompt = mod.formatChapterMemoryPrompt(mem);
  assert.match(prompt, /\[Character & Pronoun Memory \(Cross-Page\)\]/);
  assert.match(prompt, /Minh → Linh: tự xưng "em", gọi "chị"/);
  assert.match(prompt, /\[Minh → Linh\]/);
});

test('translation after a page jump keeps earlier dialogue in story order without mutating memory', () => {
  const { mod } = loadMod();
  const memory = mod.createChapterMemory();
  const pages = [7, 3, 1, 4].map(index => ({ index }));
  for (const { index } of pages) {
    mod.mergeChapterMemory(memory, { lines: [{ src: 'source', tr: `line-${index}` }] }, index);
  }
  assert.deepEqual(Array.from(mod.previousChapterPages(pages, 4), page => page.index), [1, 3]);
  assert.deepEqual(pages.map(page => page.index), [7, 3, 1, 4]);
  const around = mod.formatChapterMemoryPrompt(memory, 'vi', 4);
  assert.match(around, /line-1[\s\S]*line-3/);
  assert.doesNotMatch(around, /line-[47]/);
  assert.equal(mod.formatChapterMemoryPrompt(memory, 'en', 0), '');
  assert.deepEqual(Array.from(memory.recentTurns, turn => turn.page), [8, 4, 2, 5]);
  assert.equal(mod.previousChapterPages(pages), pages);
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

test('appendPronounPairToGuide supports 2-way formatting, dedup, and 1200-char limit', () => {
  const { mod } = loadMod();
  assert.equal(mod.GENRE_PRONOUN_PRESETS.length, 5);
  assert.ok(mod.QUICK_PRONOUN_PAIRS.length >= 6);

  const added = mod.appendPronounPairToGuide('Kuro → Kuro', 'Minh', 'Linh', 'em', 'chị', true);
  assert.match(added, /Xưng hô: Minh → Linh \(xưng "em", gọi "chị"\)/);
  assert.match(added, /Xưng hô: Linh → Minh \(xưng "chị", gọi "em"\)/);

  const deduped = mod.appendPronounPairToGuide(added, 'Minh', 'Linh', 'em', 'chị', true);
  assert.equal(deduped, added);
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
      config: { provider: 'gemini', apiKey: 'AIzaTestSom123', model: 'gemini-3.5-flash-lite', sendImage: true },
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

test('translateWithApiKey omits Visual SoM when sendImage=false and falls back on OpenAI 400 vision rejection', async () => {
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

  const noImgCalls = [];
  await loadMod({
    async fetch(_url, init) {
      noImgCalls.push(JSON.parse(init.body));
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ B001: 'Ổn rồi!' }) }] } }],
      }));
    },
  }).mod.translateWithApiKey(
    [{ ja: '大丈夫', kind: 'dialogue', source: { left: 0.1, top: 0.1, right: 0.4, bottom: 0.3 } }],
    {
      language: 'vi',
      pages: [],
      image: new Blob(['page'], { type: 'image/png' }),
      config: { provider: 'gemini', apiKey: 'AIzaNoImg123', model: 'gemini-3.5-flash-lite', sendImage: false },
      progress() {},
    },
  );
  assert.equal(noImgCalls[0].contents[0].parts.length, 1);

  const oaiRes = await mod.translateWithApiKey(
    [{ ja: 'おはようございます', kind: 'dialogue', source: { left: 0.2, top: 0.2, right: 0.5, bottom: 0.4 } }],
    {
      language: 'vi',
      pages: [],
      image: new Blob(['page'], { type: 'image/png' }),
      config: { provider: 'openai', apiKey: 'sk-test-oai', model: 'gpt-4o-mini', sendImage: true },
      progress() {},
    },
  );
  assert.equal(bodies.length, 2);
  assert.equal(typeof bodies[1].messages.at(-1).content, 'string');
  assert.equal(oaiRes.entries[0].translation, 'Chào anh!');
});

test('analyzeChapterPronounsWithApiKey scans chapter OCR in 1 request and seeds memory', async () => {
  const calls = [];
  const { mod } = loadMod({
    async fetch(_url, init) {
      calls.push(JSON.parse(init.body));
      return new Response(JSON.stringify({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                characters: [{ name: 'Ren', traits: 'em trai' }, { name: 'Yuki', traits: 'chị gái' }],
                relations: ['Ren → Yuki: em / chị', 'Yuki → Ren: chị / em'],
              }),
            }],
          },
        }],
      }));
    },
  });

  const memory = await mod.analyzeChapterPronounsWithApiKey(
    [
      { page: 0, lines: ['姉さん、待って！'] },
      { page: 1, lines: ['レン、早くしなさい'] },
    ],
    {
      config: { provider: 'gemini', apiKey: 'AIzaPrepass123', model: 'gemini-3.5-flash-lite' },
      sourceLang: 'ja',
      language: 'vi',
    },
  );
  assert.equal(calls.length, 1);
  assert.equal(memory.characters.length, 2);
  assert.equal(memory.relations.length, 2);
  assert.equal(memory.relations[0].selfPronoun, 'em');
  assert.equal(memory.relations[0].otherPronoun, 'chị');
});
