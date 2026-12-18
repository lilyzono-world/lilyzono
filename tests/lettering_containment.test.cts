const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');
const bytes = readFileSync(process.env.LETTERING_WASM || join(__dirname, '../dist/site/assets/koharu-page.wasm'));
const decoder = new TextDecoder();
const measure = (text, size) => Array.from(text).reduce((sum, char) => sum + (char === ' ' ? .3 : .55) * size, 0);
const box = (left, top, right, bottom) => ({ left, top, right, bottom });

async function layout(input) {
  let wasm;
  const { instance } = await WebAssembly.instantiate(bytes, { canvas: {
    measure: (ptr, len, size) => measure(decoder.decode(new Uint8Array(wasm.memory.buffer, ptr, len)), size),
  } });
  wasm = instance.exports;
  const data = Buffer.from(JSON.stringify(input));
  const pointer = wasm.prepare_json(data.length);
  new Uint8Array(wasm.memory.buffer, pointer, data.length).set(data);
  const length = wasm.page_json(2);
  assert.ok(length, 'layout must return a valid result');
  return JSON.parse(decoder.decode(new Uint8Array(wasm.memory.buffer, wasm.json_pointer(), length)));
}

function lineBoxes(position, metrics = { above: .6, below: .6, side: 0 }) {
  const air = (position.stroke || 0) / 2 + 1;
  return position.lines.flatMap((text, i) => {
    if (!text) return [];
    const width = measure(text, position.size);
    const left = position.align === 'left' ? position.x : position.align === 'right' ? position.x - width : position.x - width / 2;
    const y = position.y + i * position.leading;
    const side = air + (metrics.side || 0) * position.size;
    return [box(left - side, y - position.size * metrics.above - air,
      left + width + side, y + position.size * metrics.below + air)];
  });
}

function assertEllipse(position, ellipse, metrics) {
  const cx = (ellipse.left + ellipse.right) / 2, cy = (ellipse.top + ellipse.bottom) / 2;
  const rx = (ellipse.right - ellipse.left) / 2, ry = (ellipse.bottom - ellipse.top) / 2;
  for (const line of lineBoxes(position, metrics)) {
    for (const x of [line.left, line.right]) for (const y of [line.top, line.bottom]) {
      assert.ok(((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1.000001,
        `line ink including stroke must stay inside the ellipse: ${JSON.stringify({ line, position })}`);
    }
  }
}

test('WASM layout boundary marshals balloon geometry, contours, and PSD text specs', async () => {
  const balloon = box(.1, .1, .4, .4);
  const contour = { top: 100, rows: Array.from({ length: 300 }, () => [110, 390]) };
  const result = await layout({
    width: 1000, height: 1000, language: 'vi', psdFont: 'Arial', balloonContours: [contour],
    entries: [{
      kind: 'dialogue', ja: 'みんなで帰ろう',
      translation: 'Đừng lo lắng, chúng ta sẽ tìm được đường về nhà!',
      room: balloon, source: balloon, balloon, shape: 'block',
    }],
  });
  assert.deepEqual(result.overflow, []);
  const position = result.positions[0];
  assertEllipse(position, box(100, 100, 400, 400));
  assert.equal(result.layers[0].text.text, position.lines.join('\n'));
  assert.equal(result.layers[0].text.style.fontSize, position.size);
});

test('contourRows, balanceMangaVi, and compoundGaps TS wrappers marshal inputs and results across WASM', async () => {
  let activeMeasure = () => 0;
  const context = { TextEncoder, TextDecoder };
  runInNewContext(bundleFrontend(`
    export { setEditorCore } from './local-typeset/wasm.js';
    export { contourRows } from './local-typeset/lettering-contour.js';
    export { balanceMangaVi } from './local-typeset/manga-vi.js';
    export { compoundGaps } from './local-typeset/vi-compounds.js';
  `), context);
  const wasm = new WebAssembly.Instance(new WebAssembly.Module(bytes), {
    canvas: { measure: (ptr, len) => activeMeasure(decoder.decode(new Uint8Array(wasm.memory.buffer, ptr, len))) },
  }).exports;
  context.frontend.setEditorCore(wasm);

  const width = 12, height = 3, mask = new Uint8Array(width * height * 4);
  for (let x = 1; x < 5; x++) mask[x * 4 + 3] = 255;
  assert.deepEqual(JSON.parse(JSON.stringify(context.frontend.contourRows(mask, width, height, 30, 40))), {
    top: 40, rows: [[31, 35], [30, 30], [30, 30]],
  });

  const text = 'CÔ ẤY SẴN SÀNG TỪ BỎ';
  const lines = ['CÔ ẤY SẴN', 'SÀNG TỪ BỎ'];
  activeMeasure = s => measure(s, 20);
  const balanced = context.frontend.balanceMangaVi(text, lines, s => measure(s, 20), 220, [200, 200]);
  activeMeasure = () => 0;
  assert.equal(balanced.join(' '), text);

  assert.deepEqual([...context.frontend.compoundGaps('CẢM GIÁC KHÔNG ỔN')], [0, 2]);
});
