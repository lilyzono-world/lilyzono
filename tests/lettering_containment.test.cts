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

test('VI and EN dialogue keep full line bands inside rounded balloons, including block and manual-size styles', async () => {
  const balloon = box(.1, .1, .4, .4);
  const translations = {
    vi: 'Đừng lo lắng, chúng ta nhất định sẽ tìm được đường trở về nhà cùng mọi người!',
    en: 'Please do not worry. We will find the way back home together with everyone!',
  };
  for (const language of ['vi', 'en']) for (const shape of [undefined, 'block', 'ellipse']) {
    const entry = { kind: 'dialogue', ja: 'みんなで帰ろう', translation: translations[language], room: balloon, source: balloon, balloon, shape };
    const result = await layout({ width: 1000, height: 1000, language, entries: [entry], psdFont: 'Arial' });
    assert.deepEqual(result.overflow, []);
    const position = result.positions[0];
    assertEllipse(position, box(100, 100, 400, 400));
    assert.equal(position.lines.join(' ').replace(/- /g, ''), entry.translation);
    assert.equal(result.layers[0].text.text, position.lines.join('\n'));
    assert.equal(result.layers[0].text.style.fontSize, position.size);
  }
  const tooLarge = await layout({ width: 1000, height: 1000, language: 'en', entries: [{
    kind: 'dialogue', ja: 'こんにちは', translation: 'THIS MUST NOT SPILL OUT',
    room: balloon, source: balloon, balloon, style: { size: 150, stroke: 24 },
  }] });
  assert.deepEqual(tooLarge.overflow, [1]);
  assert.deepEqual(tooLarge.positions, []);
});

test('stroke, Vietnamese accents and italic overhang participate in containment for all alignments', async () => {
  const balloon = box(.1, .1, .42, .38);
  const metrics = { above: .85, below: .55, side: .2 };
  for (const align of ['left', 'center', 'right']) {
    const result = await layout({ width: 1000, height: 1000, language: 'vi', glyphMetrics: [metrics], entries: [{
      kind: 'dialogue', ja: '今日は', translation: 'Ấy, đừng vội! Chờ tớ với nhé!', room: balloon, source: balloon, balloon,
      shape: 'block', style: { italic: true, align, stroke: 14, leading: 1.4 },
    }] });
    assert.deepEqual(result.overflow, []);
    assertEllipse(result.positions[0], box(100, 100, 420, 380), metrics);
  }
});

test('irregular raster contours constrain every covered scanline, preserving manual line breaks and PSD text', async () => {
  const balloon = box(.1, .1, .5, .5);
  const contour = { top: 100, rows: Array.from({ length: 400 }, (_, y) => {
    const notch = y >= 120 && y < 180 ? 120 : 0;
    return [110 + notch, 490];
  }) };
  for (const language of ['vi', 'en']) {
    const translation = 'Wait for me\nPlease stay here with everyone';
    const result = await layout({ width: 1000, height: 1000, language, psdFont: 'Arial', balloonContours: [contour], entries: [{
      kind: 'dialogue', ja: '待って', translation, source: balloon, room: balloon, balloon, shape: 'block',
    }] });
    assert.deepEqual(result.overflow, []);
    const position = result.positions[0];
    assert.ok(position.lines.join('\n').includes('me\n'));
    assert.equal(result.layers[0].text.text, position.lines.join('\n'));
    for (const line of lineBoxes(position)) {
      assert.ok(line.top >= contour.top && line.bottom <= 500);
      for (let y = Math.floor(line.top); y < Math.ceil(line.bottom); y++) {
        const [left, right] = contour.rows[y - contour.top];
        assert.ok(line.left >= left && line.right <= right, `line crosses the inset contour at row ${y}`);
      }
    }
  }
});

test('Vietnamese manga dialogue uses the wider part of an asymmetric balloon without reducing the entire line block', async () => {
  const balloon = box(.1, .1, .46, .53);
  const translation = 'Sao người mình lại nóng bừng lên thế này… Mình đâu có uống nhiều đến mức đó.';
  const contour = { top: 100, rows: Array.from({ length: 430 }, (_, y) => {
    const width = y < 160 ? 100 : y < 290 ? 310 : 260;
    return [280 - width / 2, 280 + width / 2];
  }) };
  const result = await layout({ width: 1000, height: 1000, language: 'vi',
    balloonContours: [contour], entries: [{
      kind: 'dialogue', ja: '今日はやたらと酒が効くな', translation, room: balloon, balloon,
      source: box(.25, .2, .32, .43), style: { leading: 1.28 },
    }],
  });
  assert.deepEqual(result.overflow, []);
  const position = result.positions[0];
  assert.equal(position.lines.join(' '), translation);
  assert.ok(position.size >= 27);
  for (const line of lineBoxes(position)) {
    for (let y = Math.floor(line.top); y < Math.ceil(line.bottom); y++) {
      const [left, right] = contour.rows[y - contour.top];
      assert.ok(line.left >= left && line.right <= right);
    }
  }
});

test('shared balloon text remains within each share and the original curved outline', async () => {
  const balloon = box(.1, .1, .5, .5);
  const shares = [box(.1, .1, .3, .5), box(.3, .1, .5, .5)];
  for (const stroke of [0, 24]) {
    const result = await layout({ width: 1000, height: 1000, language: 'en', entries: shares.map((room, i) => ({
      kind: 'dialogue', ja: 'もう大丈夫', translation: i ? 'Yes, we will all be fine!' : 'Do you think everyone will be fine?',
      room, source: room, balloon, style: { stroke },
    })) });
    assert.deepEqual(result.overflow, []);
    for (const position of result.positions) {
      assertEllipse(position, box(100, 100, 500, 500));
      for (const line of lineBoxes(position)) {
        assert.ok(line.left >= shares[position.index].left * 1000);
        assert.ok(line.right <= shares[position.index].right * 1000);
      }
    }
  }
});

test('unplaceable long tokens are reported instead of truncated or drawn outside the balloon', async () => {
  const balloon = box(.1, .1, .2, .2);
  const result = await layout({ width: 1000, height: 1000, language: 'vi', entries: [{
    kind: 'dialogue', ja: 'こんにちは', translation: 'W'.repeat(200), room: balloon, source: balloon, balloon,
  }] });
  assert.deepEqual(result.overflow, [1]);
  assert.deepEqual(result.positions, []);
});

test('raster contour rows never bridge an exterior gap between separate interior components', () => {
  const context = { TextEncoder, TextDecoder };
  runInNewContext(bundleFrontend("export { setEditorCore } from './local-typeset/wasm.js'; export { contourRows } from './local-typeset/lettering-contour.js';"), context);
  const wasm = new WebAssembly.Instance(new WebAssembly.Module(bytes), { canvas: { measure: () => 0 } }).exports;
  context.frontend.setEditorCore(wasm);
  const width = 12, height = 3, mask = new Uint8Array(width * height * 4);
  for (const [row, left, right] of [[0, 1, 5], [0, 7, 10], [1, 2, 11]]) {
    for (let x = left; x < right; x++) mask[(row * width + x) * 4 + 3] = 255;
  }
  const result = context.frontend.contourRows(mask, width, height, 30, 40);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { top: 40, rows: [[31, 35], [32, 41], [30, 30]] });
});


test('Vietnamese manga keeps each connected balloon share inside its measured bands', async () => {
  let activeMeasure = () => 0;
  const { setEditorCore, balanceMangaVi } = runInNewContext(bundleFrontend(`export { setEditorCore } from './local-typeset/wasm.js'; export { balanceMangaVi } from './local-typeset/manga-vi.js'`) + ';frontend', { TextEncoder, TextDecoder });
  const wasm = new WebAssembly.Instance(new WebAssembly.Module(bytes), {
    canvas: { measure: (ptr, len) => activeMeasure(decoder.decode(new Uint8Array(wasm.memory.buffer, ptr, len))) },
  }).exports;
  setEditorCore(wasm);
  const balloon = box(.1, .1, .5, .5);
  const lines = ['HỰ... SAO NGƯỜI MÌNH LẠI NÓNG BỪNG LÊN THẾ NÀY...', 'NGƯỜI NẶNG HƠN LÚC NÃY... ĐI LẠI KHÓ KHĂN QUÁ...'];
  const rooms = [box(.1, .1, .3, .5), box(.3, .1, .5, .5)];
  const entries = rooms.map((room, i) => ({ kind: 'dialogue', ja: '原文', translation: lines[i], room, source: room, balloon,
    style: { mangaVi: true, align: 'center', leading: 1.31 } }));
  const result = await layout({ width: 1000, height: 1000, language: 'vi', entries });
  assert.equal(result.positions.length, 2);
  for (const p of result.positions) {
    assert.equal(p.rowWidths.length, p.lines.length);
    const width = s => measure(s, p.size);
    const text = lines[p.index];
    activeMeasure = width;
    p.lines = balanceMangaVi(text, p.lines, width, p.box.width, p.rowWidths);
    activeMeasure = () => 0;
    assert.equal(p.lines.join(' '), text);
    assertEllipse(p, box(100, 100, 500, 500));
    for (const band of lineBoxes(p)) {
      assert.ok(band.left >= rooms[p.index].left * 1000 && band.right <= rooms[p.index].right * 1000);
    }
  }
});

test('Vietnamese dialogue keeps two-syllable words on one line when the balloon allows it', async () => {
  const { setEditorCore, compoundGaps } = runInNewContext(bundleFrontend(`export { setEditorCore } from './local-typeset/wasm.js'; export { compoundGaps } from './local-typeset/vi-compounds.js'`) + ';frontend', { TextEncoder, TextDecoder });
  setEditorCore(new WebAssembly.Instance(new WebAssembly.Module(bytes), { canvas: { measure: () => 0 } }).exports);
  assert.deepEqual([...compoundGaps('CẢM GIÁC CÓ GÌ ĐÓ KHÔNG ỔN...!')], [0, 5]);
  assert.deepEqual([...compoundGaps('ĐÓ, LÀ "CẢM GIÁC"')], [2]);
  const text = 'NẾU CẬU MUỐN CHIẾN ĐẤU THÌ CỨ VIỆC, TÔI KHÔNG NGẠI ĐÂU.';
  const joins = [...compoundGaps(text)];
  assert.deepEqual(joins, [3, 6]);
  const balloon = box(.30, .10, .38, .30);
  const style = { mangaVi: true, uppercase: true, leading: 1.31, align: 'center' };
  const entry = { kind: 'dialogue', ja: '戦いたいなら', translation: text, room: balloon, source: balloon, balloon, style };
  const fitted = async extra => (await layout({ width: 1000, height: 1000, language: 'vi', entries: [{ ...entry, ...extra }], psdFont: 'Arial' })).positions[0];
  const loose = await fitted({}), kept = await fitted({ joins });
  const together = lines => lines.some(line => line.includes('CHIẾN ĐẤU')) && lines.some(line => line.includes('CỨ VIỆC'));
  assert.ok(!together(loose.lines), JSON.stringify(loose.lines));
  assert.ok(together(kept.lines), JSON.stringify(kept.lines));
  assert.ok(kept.size >= Math.floor(loose.size * 0.8), `${kept.size} vs ${loose.size}`);
});
