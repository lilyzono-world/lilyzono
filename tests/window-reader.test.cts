const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

// The decisions are tested in crates/reader-core/src/window_reader.rs. This checks the values crossing the boundary.
const readerModule = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/reader-core.wasm')));
const bundle = bundleFrontend(`export * from './raw/window-frames.ts';
  export { setReaderCore } from './raw/reader-wasm.ts';`);

function load() {
  const api = runInNewContext(`${bundle}\nfrontend`, {});
  api.setReaderCore(new WebAssembly.Instance(readerModule, {}).exports);
  return api;
}

test('frame steps carry moved, cancelled and started jobs across the boundary', () => {
  const api = load();
  assert.equal(api.resetWindowFrames(), undefined);
  const still = new Uint8Array(96 * 96).fill(10);
  assert.deepEqual({ ...api.sampleWindowFrame(still, 0) }, { moved: true, cancel: undefined, start: undefined });
  const { start } = api.sampleWindowFrame(still, 240);
  assert.equal(typeof start, 'number');
  const forced = api.forceWindowFrame(still, 250);
  assert.equal(forced.cancel, start);
  assert.notEqual(forced.start, start);
  api.finishWindowFrame(start);
  assert.equal(api.resetWindowFrames(), forced.start);
});

test('the dragged area arrives in window pixels with its ready flag', () => {
  const { windowSelection } = load();
  assert.deepEqual({ ...windowSelection([0.75, 0.9], [0.2501, -0.3], 800, 600) }, { x: 200, y: 0, width: 400, height: 540, ready: true });
  assert.equal(windowSelection([0.1, 0.1], [0.13, 0.9], 1000, 1000).ready, false);
});
