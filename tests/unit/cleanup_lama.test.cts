const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { transformSync } = require('esbuild');

// Exercise the actual LaMa coordinator and redraw dispatch with stand-in transports.
// Pixel and window planning are covered by Rust and the page-quality suite.
const source = readFileSync(join(__dirname, '../../frontend/cleanup/cleanup.ts'), 'utf8');
const code = transformSync(`${source}\nexport { startLaMa, prefetchBrowserLaMa, redraw, renderLaMa };`, {
  loader: 'ts', format: 'cjs', target: 'es2022',
}).code;

function fixture({ available = true, gpu = true, failEngine = false, failGpu = false, failAdaptive = false } = {}) {
  const events: string[] = [];
  const bitmap = { width: 64, height: 64 };
  const core = { prepare_rgba: () => 1, prepare_model_output: () => 1, finish_inpaint: () => 1 };
  const box = { left: 0, top: 0, right: 64, bottom: 64 };
  const window = { box, regions: [] };
  const pixels = (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h });
  class Canvas {
    constructor(width: number, height: number) { this.width = width; this.height = height; }
    getContext() {
      return { fillRect() {}, drawImage() {}, scale() {}, translate() {}, putImageData() {}, getImageData: (_x: number, _y: number, w: number, h: number) => pixels(w, h) };
    }
  }
  class Tensor {
    constructor(_type: string, data: Float32Array) { this.data = data; }
    dispose() {}
  }
  class Worker {
    onmessage: (message: unknown) => void;
    postMessage({ width, height }) {
      events.push('webgpu');
      this.onmessage({ data: failGpu ? { error: 'GPU failed' } : { output: new Float32Array(width * height * 3) } });
    }
    terminate() { events.push('terminate'); }
  }
  const imports = {
    'onnxruntime-web': {
      Tensor, InferenceSession: {
        async create(bytes: ArrayBuffer) {
          const fixed = bytes.byteLength === 1;
          events.push(fixed ? 'wasm/fixed/init' : 'wasm/adaptive/init');
          return {
            async run({ image }) {
              events.push(fixed ? 'wasm/fixed' : 'wasm/adaptive');
              if (!fixed && failAdaptive) throw new Error('Adaptive inference failed');
              return { output: new Tensor('float32', new Float32Array(image.data.length)) };
            },
            async release() { events.push('release'); },
          };
        },
      },
    },
    '../models/native-engine.js': {
      async engineReady(name: string) { assert.equal(name, 'lama'); events.push('status'); return available; },
      disableEngine() { available = false; events.push('disable'); },
      async engineLama(rgb, mask, w, h, cpuOnly) {
        assert.equal(rgb.length, w * h * 3);
        assert.equal(mask.length, w * h);
        events.push(cpuOnly ? 'engine/cpu' : 'engine/gpu');
        if (failEngine) throw new Error('Native inference failed');
        return new Float32Array(rgb.length);
      },
    },
    '../models/inference-weights.js': {
      async saveWeights() { events.push('save'); },
      async inferenceWeights() { events.push('read'); return new ArrayBuffer(1); },
    },
    './lama-shape.js': { MODEL_URL: 'fixture/lama.onnx', allowLamaWindows: () => new ArrayBuffer(2) },
    '../models/gpu-device.js': {
      async preferredGpuAdapter() { events.push('adapter'); return {}; },
      preferParallelCpu: () => false,
    },
    '../types/dom.js': { requireOffscreen2d: canvas => canvas.getContext() },
    '../core/imaging.js': {
      uploadPixels: async () => core,
      uploadMask() {},
      tensors: (_core, _width, area) => ({ rgb: new Float32Array(area * 3), mask: new Float32Array(area) }),
    },
    '../types/wasm.js': {
      wasmU8: (_core, _ptr, len) => new Uint8Array(len),
      wasmF32: (_core, _ptr, len) => new Float32Array(len),
    },
    './redraw-windows.js': {
      MODEL_SIDE: 512,
      redrawInputSize: (_box, fixed) => { events.push(fixed ? 'window/fixed' : 'window/adaptive'); return bitmap; },
    },
  };
  const module = { exports: {} };
  runInNewContext(code, {
    module, require: name => imports[name] ?? {},
    Worker, OffscreenCanvas: Canvas,
    navigator: { gpu: gpu ? {} : undefined },
    setTimeout, clearTimeout, setInterval, clearInterval, console: { warn() {} },
  });
  const progress = () => {};
  const { startLaMa, prefetchBrowserLaMa, redraw, renderLaMa } = module.exports as any;
  const run = pass => redraw(new Canvas(64, 64), window, [], pass, new Canvas(64, 64), progress);
  return {
    events, prefetchBrowserLaMa,
    start: (cpu = false, browserCpu = cpu) => startLaMa(cpu, progress, browserCpu),
    run,
    render: (pass, perform) => renderLaMa(pass, progress, perform),
  };
}

test('native LaMa suppresses browser prefetch and stays scoped to each cleanup pass', async () => {
  const f = fixture({ gpu: false });
  await f.prefetchBrowserLaMa();
  const cpu = await f.start(true);
  await f.run(cpu);
  const gpu = await f.start();
  await f.run(gpu);
  await f.run(gpu);
  await f.run(cpu);
  assert.deepEqual(f.events, ['status', 'status', 'window/adaptive', 'engine/cpu',
    'status', 'window/adaptive', 'engine/gpu', 'window/adaptive', 'engine/gpu', 'window/adaptive', 'engine/cpu']);
});

test('an engine failure switches the failing window and remaining windows to WebView2', async () => {
  const f = fixture({ failEngine: true });
  const pass = await f.start(true, false);
  await f.run(pass);
  await f.run(pass);
  assert.deepEqual(f.events, ['status', 'window/adaptive', 'engine/cpu', 'disable', 'save', 'adapter',
    'window/adaptive', 'webgpu', 'window/adaptive', 'webgpu']);
});

test('without the engine, WebGPU failure still falls back to WASM and fixed windows', async () => {
  const f = fixture({ available: false, failGpu: true, failAdaptive: true });
  const pass = await f.start();
  await f.render(pass, () => f.run(pass));
  assert.deepEqual(f.events, ['status', 'save', 'adapter', 'window/adaptive', 'webgpu', 'terminate', 'save', 'read',
    'wasm/adaptive/init', 'window/adaptive', 'wasm/adaptive', 'release', 'save', 'read', 'wasm/fixed/init', 'window/fixed', 'wasm/fixed']);
});

test('browser CPU mode may prefetch weights and never starts WebGPU', async () => {
  const f = fixture({ available: false });
  await f.prefetchBrowserLaMa();
  const pass = await f.start(true);
  await f.run(pass);
  assert.deepEqual(f.events, ['status', 'read', 'status', 'save', 'wasm/adaptive/init', 'window/adaptive', 'wasm/adaptive']);
});
