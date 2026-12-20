const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { transformSync } = require('esbuild');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const wasmModule = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/koharu-page.wasm')));
const evidenceContext = { TextEncoder, TextDecoder };
runInNewContext(bundleFrontend("export { setEditorCore } from './local-typeset/wasm.js'; export * from './translation/japanese-evidence.js'; export * from './local-typeset/geometry.js'; export * from './local-typeset/probes.js'; export * from './local-typeset/cleanup-plan.js';"), evidenceContext);
const evidence = evidenceContext.frontend;
evidence.setEditorCore(new WebAssembly.Instance(wasmModule, { canvas: { measure: () => 0 } }).exports);
const source = readFileSync(join(__dirname, '../frontend/local-typeset/cleanup.ts'), 'utf8');

// Exercise the actual verification stage and its real evidence thresholds with
// controlled model responses. Stop before repainting: these are decision tests,
// not image-quality benchmarks or tests of the OCR models themselves.
function verificationCode(input) {
  const boundary = 'const budget = cleanupBudget(automatic ? Date.now() : undefined);';
  assert.equal(input.split(boundary).length, 2, 'update the verification boundary if cleanup is reorganized');
  return transformSync(input.replace(boundary, `return {
    rejected: [...rejected],
    masks: [...verifiedMasks].map(([index, region]) => ({
      index, source: region.source, box: region.box, mask: region.drawMask.label,
    })),
    added,
  };`), { loader: 'ts', format: 'cjs', target: 'es2020' }).code;
}

const compiled = verificationCode(source);
const unreadable = { text: '', confidence: 0 };
const japanese = { text: 'こんにちは', confidence: 0.98 };
const box = (left, top, right, bottom) => ({ left, top, right, bottom });
const pixelBox = (b, w, h) => box(Math.floor(b.left * w), Math.floor(b.top * h), Math.ceil(b.right * w), Math.ceil(b.bottom * h));

async function verify(cases, code = compiled) {
  const calls = { inverseSegmentation: 0, inverseOCR: 0, maskedOCR: 0, scene: 0, tailMasks: [] };
  const entries = [
    { source: box(.8, .05, .9, .15), kind: 'dialogue' },
    ...cases.map((item, i) => ({ source: box(.10, .20 + i * .20, .30, .30 + i * .20), kind: 'free_text', ...item.entry })),
  ];
  const row = b => cases.reduce((best, item, i) => {
    const center = (.25 + i * .20) * 512;
    return Math.abs((b.top + b.bottom) / 2 - center) < best.distance
      ? { item, distance: Math.abs((b.top + b.bottom) / 2 - center) } : best;
  }, { item: cases[0], distance: Infinity }).item;
  const mask = label => Object.assign(() => {}, { label });
  const region = (b, label) => ({ source: b, box: b, drawMask: mask(label), readMask: mask(label) });
  class Canvas {
    constructor(width, height) { this.width = width; this.height = height; }
    getContext() {
      return {
        canvas: this, fillRect() {}, drawImage() {}, translate() {},
        // A controlled, fully selected test mask for inkBounds. Rasterization
        // and protection of real artwork are covered by separate WASM tests.
        getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255), width: w, height: h }),
      };
    }
  }
  const imports = {
    'onnxruntime-web': { env: { wasm: {} } },
    '../translation/japanese-evidence.js': evidence,
    '../translation/vision-runtime.js': { visionThreads: 1 },
    '../types/dom.js': { requireOffscreen2d: canvas => canvas.getContext('2d') },
    '../types/domain.js': { asPixelBox: b => b },
    './geometry.js': evidence,
    './probes.js': evidence,
    './cleanup-plan.js': evidence,
    './imaging.js': { editorCore: async () => ({}) },
    './redraw-windows.js': { MODEL_SIDE: 512 },
    '../translation/manga-ocr.js': {
      readCleanupRegion: async (image, bounds) => {
        if (image.inverse) {
          calls.inverseOCR++;
          return row(pixelBox(bounds, 512, 512)).negativeEvidence ?? unreadable;
        }
        return bounds.left === .8 ? japanese : unreadable;
      },
      readMaskedCleanupRegion: async () => { calls.maskedOCR++; return unreadable; },
    },
    '../translation/scene-ocr.js': {
      readSceneText: async (_image, bounds) => row(bounds).whiteEvidence ?? unreadable,
    },
    './automatic-mask.js': {
      segmentGlyphs: async image => {
        if (image.inverse) {
          calls.inverseSegmentation++;
          if (cases.some(item => item.modelFails)) throw new Error('fixture: model unavailable');
        }
        return { inverse: Boolean(image.inverse) };
      },
      glyphMaskRegion: (segmentation, bounds) => {
        const item = row(bounds);
        return segmentation.inverse
          ? item.negativeMask ? region(bounds, 'negative') : null
          : item.originalMask ? region(bounds, 'original') : null;
      },
      detectedGlyphBlocks: () => [],
      matchingGlyphBlock: () => null,
      glyphsInBox: (_segmentation, bounds) => row(bounds).maskedEvidence ? mask('isolated') : null,
      horizontalGlyphLines: () => [],
      refineCaptionMask: async (_image, value) => value,
    },
    './scene-recovery.js': {
      recoverSceneRegions: async () => [],
      captionInk: async (_image, value) => value,
      sceneVerifier: () => async bounds => { calls.scene++; return Boolean(row(bounds).sceneAccepted); },
    },
    './scene-strokes.js': {
      completeWhiteEffectTail: (_context, value) => { calls.tailMasks.push(value.drawMask.label); return value; },
    },
    './mask-ops.js': {
      // The test canvas returns fully selected masks, so the ink fills the box.
      maskInkBounds: (_data, width, height, left, top) => box(left, top, left + width, top + height),
    },
    './white-ink.js': {
      whiteInkView: image => Object.assign(new Canvas(image.width, image.height), { inverse: true }),
      whiteLetterMask: (_image, bounds) => row(bounds).whiteMask ? mask('white') : null,
    },
  };
  const module = { exports: {} };
  runInNewContext(code, {
    module,
    OffscreenCanvas: Canvas,
    createImageBitmap: async () => ({ width: 512, height: 512, close() {} }),
    console: { warn() {} },
    require: name => new Proxy(imports[name] ?? {}, {
      get(target, key) {
        if (key in target) return target[key];
        throw new Error(`Unmocked verification dependency: ${name}:${String(key)}`);
      },
    }),
  });
  const result = await module.exports.cleanPage({ image: {}, entries, reviewStartedAt: 1 }, () => {}, {});
  return { result: JSON.parse(JSON.stringify(result)), calls };
}

test('confirmed white lettering retains its mask without invoking fallback segmentation', async () => {
  const { result, calls } = await verify([{ whiteMask: true, whiteEvidence: japanese }]);
  assert.deepEqual(result.rejected, []);
  assert.deepEqual(result.masks.map(({ index, mask }) => [index, mask]), [[1, 'white']]);
  assert.equal(calls.inverseSegmentation, 0);
  assert.equal(calls.inverseOCR, 0);
});

test('a later unresolved region still gets the negative-mask fallback after white recovery', async () => {
  const { result, calls } = await verify([
    { whiteMask: true, whiteEvidence: japanese },
    { negativeMask: true, negativeEvidence: japanese },
  ]);
  assert.deepEqual(result.rejected, []);
  assert.deepEqual(result.masks.map(({ index, mask }) => [index, mask]), [[1, 'white'], [2, 'negative']]);
  assert.equal(calls.inverseSegmentation, 1);
  assert.equal(calls.inverseOCR, 2);
  assert.deepEqual(calls.tailMasks, ['white', 'negative']);
});

test('missing negative masks preserve unverified regions without unnecessary OCR', async () => {
  const { result, calls } = await verify([{ negativeEvidence: japanese }, { negativeEvidence: japanese }]);
  assert.deepEqual(result.rejected, [1, 2]);
  assert.deepEqual(result.masks, []);
  assert.equal(calls.inverseSegmentation, 1);
  assert.equal(calls.inverseOCR, 0);
  assert.deepEqual(calls.tailMasks, []);
});

test('a white mask without corroborated OCR does not authorize cleanup', async () => {
  const { result } = await verify([{ whiteMask: true, whiteEvidence: { ...japanese, confidence: .1 } }]);
  assert.deepEqual(result.rejected, [1]);
  assert.deepEqual(result.masks, []);
});

test('a model mask alone cannot authorize erasing low-confidence or Latin text', async () => {
  const { result, calls } = await verify([
    { negativeMask: true, negativeEvidence: { ...japanese, confidence: .1 }, maskedEvidence: true },
    { negativeMask: true, negativeEvidence: { text: 'KEEP THIS', confidence: .99 }, maskedEvidence: true },
  ]);
  assert.deepEqual(result.rejected, [1, 2]);
  assert.deepEqual(result.masks, []);
  assert.equal(calls.inverseSegmentation, 1);
  assert.equal(calls.inverseOCR, 4);
  assert.equal(calls.maskedOCR, 4);
});

test('independent scene evidence can still recover an original mask when the negative mask is missing', async () => {
  const { result, calls } = await verify([{ originalMask: true, sceneAccepted: true }]);
  assert.deepEqual(result.rejected, []);
  assert.deepEqual(result.masks.map(({ index, mask }) => [index, mask]), [[1, 'original']]);
  assert.equal(calls.inverseOCR, 0);
  assert.ok(calls.scene > 0);
});

test('failed negative segmentation is attempted once and does not disable independent scene recovery', async () => {
  const { result, calls } = await verify([
    { modelFails: true, originalMask: true, sceneAccepted: true },
    { modelFails: true },
  ]);
  assert.deepEqual(result.rejected, [2]);
  assert.deepEqual(result.masks.map(({ index, mask }) => [index, mask]), [[1, 'original']]);
  assert.equal(calls.inverseSegmentation, 1);
  assert.equal(calls.inverseOCR, 0);
});

module.exports = { verify, verificationCode };

test('SFX review retains dialogue already recognized inside a speech balloon', async () => {
  const { result } = await verify([{ entry: { kind: 'dialogue', balloon: box(.08,.18,.32,.32), recognizedDialogue: true } }]);
  assert.deepEqual(result.rejected, []);
});

test('recognized-dialogue hints cannot authorize SFX or text outside balloons', async () => {
  const { result } = await verify([{ entry: { recognizedDialogue: true } }, { entry: { kind: 'dialogue', recognizedDialogue: true } }]);
  assert.deepEqual(result.rejected, [1,2]);
});
