const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');
const readerModule = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/reader-core.wasm')));

// Entire training source for the embedded reader SR network. No files, images or external
// models are used. Reproduce weights: set RETRAIN_READER_SR=1 and run this test with Node.
function random(seed) {
  return () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296);
}

// Area sample a random curved stroke or contour at 2x, then box downsample to 1x.
// Inputs are the eight neighbours minus the centre. Targets are the four original
// subpixels minus that same centre, in raster order. Black/white polarity varies.
function example(rand) {
  const angle = rand() * Math.PI * 2, u = Math.cos(angle), v = Math.sin(angle);
  const curve = (rand() - 0.5) * 0.45, offset = rand() * 2 - 1;
  const width = rand() < 0.44 ? 0.15 + rand() * 1.1 : Infinity;
  const contrast = (rand() < 0.5 ? 1 : -1) * (0.25 + 0.75 * rand());
  const blur = 0.08 + rand() ** 2 * 0.55;
  const low = new Float64Array(9), target = new Float64Array(4);
  for (let i = 0; i < 9; i++) {
    for (let p = 0; p < 4; p++) {
      let val = 0;
      for (let j = 0; j < 4; j++) {
        const x = (i % 3) - 1.375 + (p & 1) * 0.5 + (j & 1) * 0.25;
        const y = Math.floor(i / 3) - 1.375 + (p >> 1) * 0.5 + (j >> 1) * 0.25;
        const d = u * x + v * y + curve * (u * y - v * x) ** 2 + offset;
        val += Math.min(1, Math.max(0, 0.5 + Math.min(d, width - d) / blur)) * contrast * 0.25;
      }
      low[i] += val * 0.25;
      if (i === 4) target[p] = val;
    }
  }
  const input = low.filter((_, i) => i !== 4).map(n => n - low[4]);
  return { input, target: target.map(n => n - low[4]) };
}

// Two hidden ReLU layers, linear output, no biases (flat colours stay flat).
// Backpropagate squared error; Adam with deterministic initialisation and batches.
function train() {
  const rand = random(23844);
  const dims = [8, 12, 8, 4];
  const acts = dims.map(n => new Float64Array(n));
  const errors = dims.map(n => new Float64Array(n));
  const weights = dims.slice(1).map((n, i) => Float64Array.from({ length: n * dims[i] },
    () => (rand() * 2 - 1) * Math.sqrt(3 / dims[i])));
  const zeros = () => weights.map(w => new Float64Array(w.length));
  const gradients = zeros(), m = zeros(), v = zeros();
  const examples = Array.from({ length: 16384 }, () => example(rand));
  for (let step = 1; step <= 6500; step++) {
    for (const gradient of gradients) gradient.fill(0);
    for (let b = 0; b < 48; b++) {
      const { input, target } = examples[Math.floor(rand() * examples.length)];
      acts[0] = input;
      for (let l = 0; l < weights.length; l++) {
        const x = acts[l], y = acts[l + 1], w = weights[l];
        for (let j = 0; j < y.length; j++) {
          let sum = 0;
          for (let i = 0; i < x.length; i++) sum += x[i] * w[j * x.length + i];
          y[j] = l === 2 ? sum : Math.max(0, sum);
        }
      }
      for (let i = 0; i < 4; i++) errors[3][i] = acts[3][i] - target[i];
      for (let l = 2; l >= 0; l--) {
        const x = acts[l], delta = errors[l + 1], prev = errors[l];
        prev.fill(0);
        for (let j = 0; j < delta.length; j++) {
          for (let i = 0; i < x.length; i++) {
            const k = j * x.length + i;
            gradients[l][k] += delta[j] * x[i];
            if (x[i] > 0) prev[i] += delta[j] * weights[l][k];
          }
        }
      }
    }
    const rate = 0.006 * Math.sqrt(1 - 0.999 ** step) / (1 - 0.9 ** step) * (1.02 - step / 6500);
    weights.forEach((w, l) => {
      for (let i = 0; i < w.length; i++) {
        const g = gradients[l][i] / 48;
        m[l][i] = 0.9 * m[l][i] + 0.1 * g;
        v[l][i] = 0.999 * v[l][i] + 0.001 * g * g;
        w[i] -= rate * m[l][i] / (Math.sqrt(v[l][i]) + 1e-8);
      }
    });
  }
  return weights.map(w => Array.from(w, n => Number(n.toFixed(6))));
}

if (process.env.RETRAIN_READER_SR === '1') {
  test('reproduce embedded reader model', t => {
    for (const layer of train()) t.diagnostic(JSON.stringify(layer));
  });
} else {
  test('embedded model reconstructs held-out synthetic strokes better than bilinear', t => {
    const ctx = {};
    runInNewContext(bundleFrontend("export { makePredictor } from './raw/reader-enhance-model.js'; export { setReaderCore } from './raw/reader-wasm.js';"), ctx);
    ctx.frontend.setReaderCore(new WebAssembly.Instance(readerModule, {}).exports);
    const predict = ctx.frontend.makePredictor();
    const rand = random(1985);
    let neural = 0, bilinear = 0;
    for (let n = 0; n < 1500; n++) {
      const { input, target } = example(rand);
      const result = predict(input);
      for (let p = 0; p < 4; p++) {
        const x = input[p & 1 ? 4 : 3], y = input[p & 2 ? 6 : 1];
        const corner = input[[0, 2, 5, 7][p]];
        neural += (result[p] - target[p]) ** 2;
        bilinear += ((3 * x + 3 * y + corner) / 16 - target[p]) ** 2;
      }
    }
    t.diagnostic(`Relative MSE: ${(neural / bilinear).toFixed(3)} on 1500 synthetic patches`);
    assert.ok(neural < 0.7 * bilinear);
  });
}
