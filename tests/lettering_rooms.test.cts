const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');
const pageModule = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/koharu-page.wasm')));
const context = {};
runInNewContext(bundleFrontend("export { setEditorCore } from './local-typeset/wasm.js'; export { letteringRooms } from './local-typeset/geometry.js';"), context);
context.frontend.setEditorCore(new WebAssembly.Instance(pageModule, { canvas: { measure: () => 0 } }).exports);

// A tall balloon holding one narrow vertical Japanese column.
const balloon = { left: 380, top: 250, right: 640, bottom: 820 };
const column = { left: 490, top: 330, right: 535, bottom: 740 };

test('dialogue regions open a room into their balloon', async () => {
  for (const region of [{ ...column, dialogue: true }, { ...column, label: 1 }]) {
    const [room] = await context.frontend.letteringRooms([region], [balloon]);
    assert.ok(room.right - room.left > 2.5 * (column.right - column.left), JSON.stringify(room));
    assert.ok(room.left >= balloon.left && room.right <= balloon.right);
  }
});

test('HighRes dialogue (label 0) needs the explicit flag; other regions keep their box', async () => {
  for (const region of [{ ...column, label: 0 }, { ...column, dialogue: false, label: 1 }]) {
    const [room] = await context.frontend.letteringRooms([region], [balloon]);
    assert.deepEqual({ ...room }, column);
  }
});

test('the HighRes worker marks its dialogue regions', () => {
  const worker = readFileSync(join(__dirname, '../frontend/translation/koharu-layout-worker.ts'), 'utf8');
  assert.match(worker, /letteringRooms\(texts\.map\(d => \(\{ \.\.\.d\.box, dialogue: d\.label === 0 \}\)\)/);
});
