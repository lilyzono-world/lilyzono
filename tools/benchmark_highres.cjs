// Compare exactly the same preprocessing work including RGB upload for mask fitting.
// Usage: npm run benchmark:highres [-- path/to/another.wasm]
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { performance } = require('node:perf_hooks');
const { runInThisContext } = require('node:vm');
const { bundleFrontend } = require('../tests/helpers/bundle-frontend.cjs');
const { highResInput, prepareHighResInput } = runInThisContext(`(() => {${bundleFrontend(`export * from './translation/highres-input.js';`)}; return frontend; })()`);
const bytes = readFileSync(process.argv[2] || join(__dirname, '../dist/site/assets/koharu-page.wasm'));
const core = new WebAssembly.Instance(new WebAssembly.Module(bytes), { canvas: { measure: () => 0 } }).exports;
const side = 1920;
const rounds = 7;
const median = times => [...times].sort((a, b) => a - b)[Math.floor(times.length / 2)];
console.log(`Node ${process.version} · ${bytes.length} WASM bytes · ${rounds} paired warm runs · FP32 side ${side}`);
for (const [w, h] of [[1411, 2000], [960, 1280], [800, 8000], [2800, 1520]]) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < rgba.length; ++i) rgba[i] = (i * 37 + i % 647) & 255;
  const reference = () => {
    const tensor = highResInput(rgba, w, h);
    const rgb = new Uint8Array(w * h * 3);
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
      rgb[j] = rgba[i]; rgb[j + 1] = rgba[i + 1]; rgb[j + 2] = rgba[i + 2];
    }
    const ptr = core.highres_page_input(rgb.length);
    new Uint8Array(core.memory.buffer, ptr, rgb.length).set(rgb);
    return tensor;
  };
  const rust = () => {
    const { tensor, engine } = prepareHighResInput(core, rgba, w, h);
    if (engine !== 'rust') throw Error('Expected the WASM engine');
    return tensor;
  };
  const timed = (run, times) => {
    const start = performance.now();
    const tensor = run();
    core.highres_release();
    times.push(performance.now() - start);
    return tensor;
  };
  const a = [], b = [];
  for (let i = 0; i <= rounds; ++i) {
    const first = i % 2 ? timed(rust, b) : timed(reference, a);
    const second = i % 2 ? timed(reference, a) : timed(rust, b);
    if (Buffer.compare(Buffer.from(first.buffer), Buffer.from(second.buffer))) throw Error(`FP32 mismatch ${w}x${h}`);
  }
  const before = median(a.slice(1)), after = median(b.slice(1));
  console.log(`${w}×${h}: TS ${before.toFixed(1)} ms → Rust ${after.toFixed(1)} ms · ${(before / after).toFixed(2)}x · identical ${3 * side * side} floats`);
}
