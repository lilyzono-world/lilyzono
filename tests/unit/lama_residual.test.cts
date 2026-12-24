const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { transformSync } = require('esbuild');

const source = readFileSync(join(__dirname, '../../frontend/cleanup/cleanup.ts'), 'utf8');
// Exercise cleanPage's last stage and the real redraw backend selection.
// A controlled review finds one mark after a first pass that never needed LaMa.
const start = '  if (original && budget?.allows(3_000)) {';
const end = '  for (const box of protectedBoxes)';
assert.equal(source.split(start).length, 2);
const section = source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
assert.ok(section.length > start.length);
const code = transformSync(source + `
export async function residualFixture(fixture) {
  const { paperFill, progress } = fixture;
  session = fixture.session;
  const context = new OffscreenCanvas(32, 32).getContext();
  const canvas = context.canvas;
  const original = context, layer = context, patches = context;
  const entries = [], groups = [], skipped = [], modelRegions = [], rejected = [];
  const verifiedMasks = new Map(), capture = undefined;
  const strategy = 'safe', keepScreentone = true;
  const budget = { allows: () => true, redrawTime: () => 1 };
  let lamaPass;
  const timedRedraw = (art, win, regions, pass) => redraw(art, win, regions, pass, new OffscreenCanvas(8, 8), progress);
  ${section}
}
`, { loader: 'ts', format: 'cjs', logLevel: 'silent' }).code;

async function residual({ ready, loading = false, fails = false, warm = false }) {
  const calls = { engine: 0, browserLoad: 0, browserRun: 0, paints: 0, errors: [] };
  const module = { exports: {} };
  const box = { left: 4, top: 4, right: 12, bottom: 12 };
  const item = { box, kind: 'free_text', index: 0, drawMask() {} };
  const window = { box, regions: [item] };
  const bytes = new Uint8ClampedArray(8 * 8 * 4).fill(255);
  class Canvas {
    constructor(width, height) { this.width = width; this.height = height; }
    getContext() {
      return {
        canvas: this, drawImage() {}, putImageData() {}, fillRect() {}, scale() {}, translate() {},
        getImageData: () => ({ data: bytes }),
      };
    }
  }
  const downloads = async () => { calls.browserLoad++; throw Error('unexpected weights'); };
  const imports = {
    'onnxruntime-web': { Tensor: class { dispose() {} } },
    '../models/native-engine.js': {
      engineReady: async model => {
        assert.ok(!loading, `optional review waited for ${model} to load`);
        return model === 'lama' && ready;
      },
      engineLamaIsReady: async () => ready && !loading,
      engineLama: async () => { calls.engine++; if (fails) throw Error('engine failure'); return new Float32Array(8 * 8 * 3); },
      disableEngine: () => {},
    },
    '../types/dom.js': { requireOffscreen2d: c => c.getContext() },
    './redraw-windows.js': { overlaps: () => true, compactRedrawWindows: () => [window], redrawInputSize: () => ({ width: 8, height: 8 }) },
    './cleanup-plan.js': { remainingPaperTolerance: () => 0, residualSeamOk: () => true },
    './cleanup-review.js': {
      reviewResiduals: async () => [item], regionPixels: () => bytes, residualImproved: () => true,
      seamError: () => 0, rasterMask: () => ({ data: bytes, width: 8, height: 8 }),
    },
    './masked-patch.js': { maskedPatch: (_box, _mask, paint) => context => { paint(context); calls.paints++; } },
    '../core/imaging.js': {
      uploadPixels: async () => ({ prepare_rgba: () => 0, prepare_model_output: () => 0, finish_inpaint: () => 1 }),
      uploadMask: () => {},
      tensors: () => ({ rgb: new Float32Array(8 * 8 * 3), mask: new Float32Array(8 * 8) }),
    },
    '../types/wasm.js': { wasmU8: () => bytes, wasmF32: () => new Float32Array(8 * 8 * 3) },
    '../models/inference-weights.js': { inferenceWeights: downloads, saveWeights: downloads },
  };
  runInNewContext(code, {
    module, location: { search: '' }, OffscreenCanvas: Canvas, navigator: {},
    console: { warn(_message, error) { calls.errors.push(error.message); } },
    require: name => imports[name] ?? {},
  });
  await module.exports.residualFixture({
    progress() {}, paperFill: async () => null,
    session: warm ? { run: async () => {
      calls.browserRun++;
      return { output: { data: new Float32Array(8 * 8 * 3), dispose() {} } };
    } } : undefined,
  });
  return calls;
}

test('the residual review uses a ready native engine when WebView LaMa is cold', async () => {
  assert.deepEqual(await residual({ ready: true }), { engine: 1, browserLoad: 0, browserRun: 0, paints: 3, errors: [] });
});
test('the residual review leaves a mark alone without an engine or a warm WebView model', async () => {
  assert.deepEqual(await residual({ ready: false }), { engine: 0, browserLoad: 0, browserRun: 0, paints: 0, errors: [] });
});
test('an already warm browser backend is used if the engine is absent', async () => {
  assert.deepEqual(await residual({ ready: false, warm: true }), { engine: 0, browserLoad: 0, browserRun: 1, paints: 3, errors: [] });
});
test('an engine error during a cold residual review does not download another model', async () => {
  assert.deepEqual(await residual({ ready: true, fails: true }), { engine: 1, browserLoad: 0, browserRun: 0, paints: 0, errors: ['engine failure'] });
});
test('a residual review skips LaMa while the engine is preparing and the browser is cold', async () => {
  assert.deepEqual(await residual({ ready: false, loading: true }), { engine: 0, browserLoad: 0, browserRun: 0, paints: 0, errors: [] });
});
test('a ready engine is preferred, but a failed call can use a warm browser model', async () => {
  assert.deepEqual(await residual({ ready: true, warm: true, fails: true }), { engine: 1, browserLoad: 0, browserRun: 1, paints: 3, errors: [] });
});
