const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const bytes = readFileSync(join(__dirname, '../dist/site/assets/koharu-page.wasm'));

test('local paper repair leaves ink near a drawing line for LaMa', async () => {
  const wasm = await core();
  const width = 40, height = 26;
  const len = width * height * 4;
  const pixels = wasm.prepare_rgba(width * height);
  const selection = wasm.prepare_image_mask(width * height);
  const raw = new Uint8Array(wasm.memory.buffer, pixels, len).fill(255);
  const mask = new Uint8Array(wasm.memory.buffer, selection, len).fill(0);
  const at = (x, y) => (y * width + x) * 4;
  for (let y = 9; y < 15; y++) {
    for (const x of [9, 10, 24, 25]) {
      raw.fill(20, at(x, y), at(x, y) + 3);
      mask[at(x, y) + 3] = 255;
    }
  }
  for (let y = 0; y < height; y++) raw.fill(18, at(27, y), at(27, y) + 3);
  assert.equal(wasm.separate_flat_ink(width, height), pixels);
  const repaired = new Uint8Array(wasm.memory.buffer, pixels, len);
  const remaining = new Uint8Array(wasm.memory.buffer, selection, len);
  assert.deepEqual([...repaired.slice(at(9, 10), at(9, 10) + 4)], [255, 255, 255, 255]);
  assert.equal(remaining[at(9, 10) + 3], 0);
  assert.equal(remaining[at(24, 10) + 3], 255);
  assert.equal(repaired[at(27, 10) + 3], 0);
});

async function core() {
  const { instance } = await WebAssembly.instantiate(bytes, { canvas: { measure: (_ptr, len, size) => len * size / 2 } });
  return instance.exports;
}

function json(wasm, operation, input) {
  const data = Buffer.from(JSON.stringify(input));
  const ptr = wasm.prepare_json(data.length);
  new Uint8Array(wasm.memory.buffer, ptr, data.length).set(data);
  const len = wasm.page_json(operation);
  return len && JSON.parse(Buffer.from(wasm.memory.buffer, wasm.json_pointer(), len).toString());
}

test('Rust plans Bergamot translation in reading order and preserves glossary terms', async () => {
  const wasm = await core();
  const request = json(wasm, 0, { texts: ['凪、また明日。', '凪', '凪、また明日。'], language: 'vi', instructions: '凪 → Nagi' });
  assert.deepEqual([request.from, request.to], ['ja', 'vi']);
  assert.deepEqual(request.texts, ['、また明日。']);
  assert.deepEqual(json(wasm, 1, { rows: request.rows, translated: ['hẹn mai gặp lại'] }),
    ['Nagi hẹn mai gặp lại', 'Nagi', 'Nagi hẹn mai gặp lại']);
  assert.equal(json(wasm, 1, { rows: request.rows, translated: [] }), 0);
  assert.deepEqual(json(wasm, 7, {}).map(({ from, to }) => `${from}-${to}`), ['ja-en', 'en-vi']);
});

test('Rust assigns native Japanese OCR boxes without inventing unreadable regions', async () => {
  const wasm = await core();
  const box = (left, top, right, bottom) => ({ left, top, right, bottom });
  const regions = [{ source: box(.6, .05, .99, .5) }, { source: box(.1, .05, .4, .5) }];
  const detected = [
    { text: 'です', bounds: box(.64, .1, .74, .4) },
    { text: '日本', bounds: box(.8, .1, .9, .4) },
    { text: 'noise', bounds: box(.15, .1, .3, .35) },
  ];
  assert.deepEqual(json(wasm, 6, { rtl: true, regions, detected }).texts, ['日本です', '']);
  assert.deepEqual(json(wasm, 6, { rtl: true, regions: [], detected }).native.map(result => result.ja), ['日本', 'です']);
});

test('Rust layout wraps inside the lettering room and reports unplaceable translations', async () => {
  const wasm = await core();
  const room = { left: .1, top: .1, right: .4, bottom: .3 };
  const entry = { ja: '今日は', translation: 'Hello there', kind: 'dialogue', room, source: room };
  const result = json(wasm, 2, { width: 1000, height: 800, psdFont: 'Arial', entries: [
    entry, { ...entry, room: { ...room, right: .101 } }, { ...entry, translation: '' },
  ] });
  assert.deepEqual(result.overflow, [2]);
  assert.equal(result.positions.length, 1);
  assert.equal(result.positions[0].lines.join(' '), 'Hello there');
  const [position] = result.positions;
  const [layer] = result.layers;
  assert(layer.left >= 100);
  assert.equal(layer.text.text, position.lines.join('\n'));
  assert.equal(layer.text.style.font.name, 'ArialMT');
  assert.equal(layer.text.style.leading, position.leading);
  assert.equal(layer.text.transform[4] + layer.text.boxBounds[3] / 2, position.x);
});

test('opened dialogue rooms hug source lettering and automatic fonts follow the source pitch', async () => {
  const wasm = await core();
  const ptr = wasm.prepare_rooms(2, 1);
  const data = new Float64Array(wasm.memory.buffer, ptr, 14);
  data.set([100, 180, 154, 340, 1, 360, 180, 400, 340, 0, 30, 80, 320, 520]);
  wasm.assign_rooms(2);
  assert(data[2] - data[0] < 110);
  assert(data[3] - data[1] < 195);
  assert.deepEqual(Array.from(data.subarray(5, 9)), [360, 180, 400, 340]);

  const source = { left: .1, right: .16, top: .2, bottom: .4 };
  const room = { left: .02, right: .5, top: .1, bottom: .5 };
  const entry = { ja: '入るタイミングをうかがっておりました', translation: 'Em xin lỗi.', source, room, kind: 'dialogue' };
  const result = json(wasm, 2, { width: 900, height: 1100, uniform: false,
    entries: [entry, { ...entry, kind: 'free_text' }, { ...entry, style: { size: 38 } }] });
  assert(result.positions[0].size <= 26);
  assert(result.positions[1].size <= 28);
  assert.equal(result.positions[2].size, 38);
});

test('English lettering uses the balloon share and respects a manually adjusted frame', async () => {
  const wasm = await core();
  const balloon = { left: .1, top: .1, right: .4, bottom: .36 };
  const source = { left: .23, top: .16, right: .27, bottom: .30 };
  const room = { left: .2024, top: .1467, right: .2976, bottom: .3133 };
  const entry = { ja: 'こっちだよ！', translation: 'Come over here!', kind: 'dialogue', source, balloon, room };
  const input = { width: 1000, height: 1000, psdFont: 'Arial', entries: [entry] };
  const legacy = json(wasm, 2, input);
  const english = json(wasm, 2, { ...input, language: 'en' });
  assert.deepEqual(english.dialogueRooms[0], balloon);
  assert(english.positions[0].size >= 1.5 * legacy.positions[0].size);
  assert.equal(english.positions[0].lines.join(' '), entry.translation);
  assert.equal(english.layers[0].text.style.fontSize, english.positions[0].size);

  for (const override of [{ roomEdited: true }, { room: { ...room, right: .32 } }]) {
    const adjusted = json(wasm, 2, { ...input, language: 'en', entries: [
      { ...entry, ...override, style: { size: 14 } },
    ] });
    assert.equal(adjusted.dialogueRooms[0], null);
    assert.equal(adjusted.positions[0].size, 14);
  }
});

test('a box dragged out of its balloon keeps its text at the same size', async () => {
  const wasm = await core();
  const balloon = { left: .1, top: .1, right: .3, bottom: .3 };
  const entry = { ja: '攻撃が効かない!', translation: 'Đòn tấn công không có tác dụng!', kind: 'dialogue',
    source: { left: .15, top: .12, right: .25, bottom: .28 }, balloon, roomEdited: true };
  // The same spans as the rows of the balloon the box starts in.
  const contour = { top: 100, rows: Array.from({ length: 200 }, () => [100, 300]) };
  const lay = (left: number, top: number) => json(wasm, 2, { width: 1000, height: 1000, language: 'vi', font: 'Arial',
    balloonContours: [contour],
    entries: [{ ...entry, room: { left, top, right: left + .18, bottom: top + .18 } }] });
  const home = lay(.11, .11);
  assert.deepEqual(home.overflow, []);
  for (const [left, top] of [[.6, .6], [.29, .11], [.23, .2]]) {
    const away = lay(left, top);
    assert.deepEqual(away.overflow, [], `at ${left}, ${top}`);
    assert.equal(away.positions[0].size, home.positions[0].size);
    assert.deepEqual(away.positions[0].lines, home.positions[0].lines);
    assert.ok(Math.abs(away.positions[0].box.left - home.positions[0].box.left - (left - .11) * 1000) < 1.01);
  }
});

test('English lettering splits a shared balloon and hyphenates tight dialogue at a readable size', async () => {
  const wasm = await core();
  const balloon = { left: .1, top: .1, right: .5, bottom: .36 };
  const left = { ...balloon, right: .3 };
  const right = { ...balloon, left: .3 };
  const narrow = { left: .7, top: .1, right: .86, bottom: .35 };
  const entries = [
    { ja: '待て！', kind: 'dialogue', translation: 'Wait up!', room: left, source: left, balloon },
    { ja: 'だれ？', kind: 'dialogue', translation: 'Who is it?', room: right, source: right, balloon },
    { ja: '信じられない', kind: 'dialogue', translation: 'Incredible!', room: narrow, source: narrow },
  ];
  const { positions, layers, dialogueRooms, overflow } = json(wasm, 2, {
    width: 1000, height: 1000, language: 'en', psdFont: 'Arial', entries,
  });
  assert.deepEqual(dialogueRooms, [left, right, null]);
  assert.deepEqual(overflow, []);
  assert(positions[0].box.left + positions[0].box.width <= positions[1].box.left);
  assert(positions[2].lines[0].endsWith('-'));
  assert.equal(positions[2].lines.join('').replace('-', ''), entries[2].translation);
  assert.equal(layers[2].text.text, positions[2].lines.join('\n'));
});

test('English and Vietnamese SFX fit horizontally inside a tall Japanese region', async () => {
  const wasm = await core();
  const source = { left: .887, top: .61, right: .935, bottom: .678 };
  const entry = { kind: 'free_text', ja: 'ゴホ…', source, room: source };
  const translations = ['Cough...', 'Khụ...'];
  const result = json(wasm, 2, { width: 836, height: 1200, psdFont: 'Arial',
    entries: translations.map(translation => ({ ...entry, translation })) });
  assert.deepEqual(result.overflow, []);
  for (const [index, position] of result.positions.entries()) {
    const layer = result.layers[index];
    assert.deepEqual(position.lines, [translations[index]]);
    assert(position.size >= 6);
    assert.equal(layer.text.text, translations[index]);
    assert.deepEqual(layer.text.transform.slice(0, 4), [1, 0, 0, 1]);
    assert.equal(position.stroke, 3);
    assert.deepEqual(position.strokeFill, [255, 255, 255]);
    assert.equal(layer.effects.stroke[0].size.value, position.stroke);
    assert(layer.left >= 748 && layer.right <= 775);
    assert(layer.top >= 732 && layer.bottom <= 814);
  }
});

test('SFX stays at the source and uses the span between continuous panel rules', async () => {
  const wasm = await core();
  const width = 36, height = 14;
  const ptr = wasm.prepare_rgba(width * height);
  const rgba = new Uint8Array(wasm.memory.buffer, ptr, width * height * 4);
  rgba.fill(255);
  const put = (x, y, gray) => rgba.fill(gray, (y * width + x) * 4, (y * width + x) * 4 + 3);
  assert.equal(wasm.sfx_panel_span(width, height, 20), 36 << 16);
  for (let y = 0; y < height; y++) {
    put(5, y, 30);
    put(30, y, 50);
    put(17 + Math.floor(y / 3), y, 40);
  }
  assert.equal(wasm.sfx_panel_span(width, height, 20), 6 | (30 << 16));
  assert.equal(wasm.sfx_panel_span(width, height, 32), 31 | (36 << 16));
  assert.equal(wasm.sfx_panel_span(width, height, 30), 0);
});

test('an enlarged SFX still fits its room and respects a hand-set font size', async () => {
  const wasm = await core();
  const source = { left: .88, right: .925, top: .61, bottom: .68 };
  const room = { left: .82, right: .925, top: .625, bottom: .665 };
  const sfx = { kind: 'free_text', ja: 'ゴホ', translation: 'Cough...', source, room };
  const layout = json(wasm, 2, { width: 836, height: 1200, psdFont: 'Arial',
    entries: [sfx, { ...sfx, style: { size: 13 } }], sfxSizeLimits: [18, 20] });
  assert.deepEqual(layout.overflow, []);
  assert.deepEqual(layout.positions.map(position => position.size), [18, 13]);
  assert.deepEqual(layout.layers.map(layer => layer.text.style.fontSize), [18, 13]);
});

test('redraw distinguishes interrupted and crossing outlines from flat paper and intact panel rules', async () => {
  const wasm = await core();
  const width = 48, height = 42;
  const ptr = wasm.prepare_rgba(width * height);
  const rgba = new Uint8Array(wasm.memory.buffer, ptr, width * height * 4);
  rgba.fill(255);
  const stroke = (x, y, gray = 30) => rgba.fill(gray, (y * width + x) * 4, (y * width + x) * 4 + 3);
  const needsRedraw = () => Boolean(wasm.scene_outline(width, height, 4, 4, 44, 38));
  for (let y = 12; y < 27; y++) stroke(22, y);
  assert.equal(needsRedraw(), false);
  for (let y = 0; y < height; y++) stroke(42, y);
  assert.equal(needsRedraw(), false);
  for (let y = 8; y < 24; y++) stroke(42, y, 255);
  assert.equal(needsRedraw(), true);
  rgba.fill(255);
  for (const x of [0, 1, 2, 3, 4]) stroke(x, 15);
  for (const y of [37, 38, 39, 40, 41]) stroke(27, y);
  assert.equal(needsRedraw(), true);
});

test('Rust keeps per-room lettering styles and hidden text layers in PSD layout', async () => {
  const wasm = await core();
  const room = { left: .1, top: .1, right: .5, bottom: .4 };
  const styled = { ja: '', translation: 'Hello', kind: 'dialogue', room, source: room,
    style: { font: 'Georgia', size: 24, leading: 1.25, fill: '#205080', stroke: 2.5,
      strokeFill: '#aaccee', align: 'right', bold: true, italic: true } };
  const input = { width: 1000, height: 800, font: 'Arial', entries: [
    styled, { ...styled, translation: 'Hidden', visible: false },
    { ...styled, room: { ...room, right: .105 } },
  ] };
  const preview = json(wasm, 2, input);
  const layered = json(wasm, 2, { ...input, psdFont: 'Arial' });
  assert.deepEqual(preview.overflow, [3]);
  assert.equal(preview.positions.length, 1);
  const [position] = preview.positions;
  assert.deepEqual([position.font, position.size, position.leading, position.fill, position.strokeFill, position.align],
    ['Georgia', 24, 30, [32, 80, 128], [170, 204, 238], 'right']);
  assert.equal(position.x, position.box.left + position.box.width);
  assert.deepEqual(layered.positions, [position, { ...position, index: 1, lines: ['Hidden'], visible: false }]);
  const [layer, hidden] = layered.layers;
  assert.equal(hidden.visible, false);
  assert.deepEqual(layer.text.style, { font: { name: 'Georgia' }, fontSize: 24, leading: 30,
    fauxBold: true, fauxItalic: true, fillColor: { r: 32, g: 80, b: 128 } });
  assert.equal(layer.text.paragraphStyle.justification, 'right');
  assert.equal(layer.effects.stroke[0].size.value, 2.5);
});

test('a dragged lettering box and its lifted text cross the WASM boundary', async () => {
  const wasm = await core();
  const read = (ptr: number) => Array.from(new Float64Array(wasm.memory.buffer, ptr, 13));
  const room = [.25, .25, .5, .5];
  const editor = wasm.room_drag_editor();
  assert.notEqual(wasm.room_drag_editor(), editor);
  new Float64Array(wasm.memory.buffer, wasm.room_drag_peers(1), 4).set([.75, 0, 1, .125]);
  wasm.room_drag_press(editor, 1, 3, ...room, .375, .375, 800, 800);
  const [lift, ...moved] = [9, 0, 1, 2, 3, 4, 5, 6, 10, 11, 12].map(i => read(wasm.room_drag_move(editor, .625, .5, true))[i]);
  assert.ok(lift > 0);
  assert.deepEqual(moved, [.5, .375, .75, .625, 1, .5, 1, .25, .125, 3]);
  assert.equal(read(wasm.room_drag_release(editor, .625, .5, true))[8], 1);
  assert.equal(read(wasm.room_drag_rest(editor, false, true, .5, .375, .75, .625))[9], lift);
  assert.equal(read(wasm.room_drag_rest(editor, true, true, .5, .375, .75, .625))[9], 0);
  wasm.room_drag_press(editor, 5, 3, ...room, .5, .5, 800, 800);
  assert.deepEqual(read(wasm.room_drag_release(editor, 0, 1, true)).slice(0, 4), [.25, .25, .26, 1]);
});

test('Gái Băng chooses fonts for dialogue, rectangular narration, thought and SFX', async () => {
  const wasm = await core();
  const width = 320;
  const height = 320;
  const ptr = wasm.prepare_rgba(width * height);
  const rgba = new Uint8Array(wasm.memory.buffer, ptr, width * height * 4).fill(255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const rectangular = x >= 15 && x <= 128 && y >= 20 && y <= 120 &&
        (x < 19 || x > 124 || y < 24 || y > 116);
      const horizontal = x - 227;
      const vertical = y - 69;
      const cloud = Math.abs(Math.hypot(horizontal, vertical) -
        (44 + 7 * Math.cos(8 * Math.atan2(vertical, horizontal)))) < 2.2;
      const elliptical = Math.abs(Math.hypot((x - 70) / 47, (y - 227) / 53) - 1) < .045;
      if (rectangular || cloud || elliptical) rgba.fill(0, 4 * (y * width + x), 4 * (y * width + x) + 3);
    }
  }
  function region(left, top, kind = 'dialogue', fontRole) {
    const source = { left: left / width, right: (left + 36) / width,
      top: top / height, bottom: (top + 29) / height };
    return { source, room: source, kind, fontRole, ja: '', translation: 'Chào!' };
  }
  const entries = json(wasm, 8, { width, height, entries: [
    region(52, 55), region(209, 54), region(52, 212), region(209, 211, 'free_text'), region(52, 55, 'dialogue', 'thought'),
  ] });
  assert.deepEqual(entries.map(entry => entry.fontRole), ['square', 'thought', 'normal', 'sfx', 'thought']);
  assert.deepEqual(entries.map(entry => entry.style.font), ['00 CE Scriptorama Markdown JF', '000 AnimeAce3 [TeddyBear]',
    '000 WildWords2 TB', 'MTO augie', '000 AnimeAce3 [TeddyBear]']);
  assert.deepEqual(entries.map(entry => entry.style.italic), [false, true, false, false, true]);
  const psd = json(wasm, 2, { width, height, entries, psdFont: 'Arial' });
  assert.equal(psd.layers[0].text.style.font.name, '00CEScriptoramaMarkdownJF-Reg');
  assert.equal(psd.layers[1].text.style.fauxItalic, true);
});

test('LaMa planar masks and decoded output use the same RGBA tile in Rust', async () => {
  const wasm = await core();
  const area = 64;
  const ptr = wasm.prepare_rgba(area);
  new Uint8Array(wasm.memory.buffer, ptr, area * 4).fill(255);
  const floats = wasm.image_tensor(8, 2, 2, 6, 6);
  const input = new Float32Array(wasm.memory.buffer, floats, area * 4);
  assert.equal(input[0], 1);
  assert.equal(input[18], 0);
  assert.equal(input[3 * area + 18], 1);
  const mask = new Uint8Array(wasm.memory.buffer, wasm.prepare_image_mask(area), area * 4).fill(0);
  for (let y = 2; y < 6; y++) for (let x = 2; x < 6; x++) {
    mask[(y * 8 + x) * 4 + 3] = 255;
    for (let channel = 0; channel < 3; channel++) input[channel * area + y * 8 + x] = .5;
  }
  wasm.prepare_model_output(area);
  assert.equal(new Uint8Array(wasm.memory.buffer, wasm.finish_inpaint(8, 8), area * 4)[18 * 4], 128);
});

test('paper fill reconstructs a gradient under the mask and sends patterned backgrounds to LaMa', async () => {
  const wasm = await core();
  const width = 36, height = 30, area = width * height;
  const image = wasm.prepare_rgba(area);
  const selected = wasm.prepare_image_mask(area);
  const pixels = new Uint8Array(wasm.memory.buffer, image, area * 4);
  const mask = new Uint8Array(wasm.memory.buffer, selected, area * 4);
  const picked = (x, y) => x >= 13 && x < 22 && y >= 10 && y < 20;
  const gradient = (x, y) => 40 + 2 * x + 3 * y;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = 4 * (y * width + x);
      const color = picked(x, y) ? 0 : gradient(x, y);
      pixels.set([color, color, color, 255], offset);
      mask.set([0, 0, 0, picked(x, y) ? 255 : 0], offset);
    }
  }
  assert.equal(wasm.paper_fill(width, height, 14), image);
  assert.equal(pixels[4 * (14 * width + 15)], gradient(15, 14));
  assert.equal(pixels[4 * (14 * width + 12)], gradient(12, 14));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      pixels.fill(x % 2 ? 255 : 50, 4 * (y * width + x), 4 * (y * width + x) + 3);
    }
  }
  assert.equal(wasm.paper_fill(width, height, 14), 0);
});

test('white dialogue accepts faint ink and rejects artwork entering the box', async () => {
  const wasm = await core();
  const width = 48, height = 34, area = width * height;
  const ptr = wasm.prepare_rgba(area);
  const raw = new Uint8Array(wasm.memory.buffer, ptr, area * 4).fill(255);
  const mark = (x, y, shade) => raw.fill(shade, 4 * (y * width + x), 4 * (y * width + x) + 3);
  for (let y = 10; y < 24; y++) mark(20, y, 12);
  mark(28, 16, 230);
  const patch = wasm.white_balloon_fill(width, height, 6, 4, 42, 30);
  assert(patch > 0);
  const fill = new Uint8Array(wasm.memory.buffer, patch, area * 4);
  assert.deepEqual(Array.from(fill.slice(4 * (16 * width + 28), 4 * (16 * width + 29))), [255, 255, 255, 255]);
  assert.equal(fill[4 * (16 * width + 5) + 3], 0);
  for (let x = 0; x < width; x++) mark(x, 19, 226);
  assert.equal(wasm.white_balloon_fill(width, height, 6, 4, 42, 30), 0);
  assert.equal(wasm.white_balloon_fill(width, height, 0, 4, 42, 30), 0);
});

test('enclosed paper follows the real frame and declines open lines and patterned interiors', async () => {
  const wasm = await core();
  for (const scale of [1, 2]) {
    const w = 80 * scale, h = 64 * scale;
    const bytes = w * h * 4;
    const ptr = wasm.prepare_rgba(w*h);
    const draw = (l,t,r,b,v) => {
      const pixels = new Uint8Array(wasm.memory.buffer, ptr, bytes);
      for (let y=t*scale; y<b*scale; y++) for (let x=l*scale; x<r*scale; x++)
        pixels.fill(v,4*(y*w+x),4*(y*w+x)+3);
    };
    const fill = () => wasm.white_balloon_fill(w,h,15*scale,14*scale,65*scale,49*scale,true);
    new Uint8Array(wasm.memory.buffer, ptr, bytes).fill(255);
    draw(16,8,64,54,0);
    draw(18,10,62,52,255);
    draw(24,21,26,36,0);
    draw(57,25,60,28,60);
    const mask = fill();
    assert(mask);
    const alpha = (x,y) => new Uint8Array(wasm.memory.buffer,mask,bytes)[4*(y*scale*w+x*scale)+3];
    assert.equal(alpha(59,26),255);
    assert.equal(alpha(16,26),0);
    // The same sheet of paper contains another column above this OCR box.
    draw(30,11,35,13,30);
    const joined = fill();
    assert(joined);
    assert.equal(new Uint8Array(wasm.memory.buffer,joined,bytes)[4*(12*scale*w+32*scale)+3],0);
    draw(16,8,19,12,255);
    assert.equal(fill(),0);
    draw(16,8,19,10,0);
    draw(16,10,18,12,0);
    draw(32,18,42,43,203);
    assert.equal(fill(),0);
  }
});

test('cleanup finds a closed panel but rejects a disconnected artwork rule', async () => {
  const wasm = await core();
  const width = 144;
  const height = 106;
  const pixels = wasm.prepare_rgba(width * height);
  const rgba = new Uint8Array(wasm.memory.buffer, pixels, width * height * 4);
  rgba.fill(255);
  const row = (y, start, end, shade = 0) => {
    for (let x = start; x <= end; x++) rgba.fill(shade, 4*(y*width+x), 4*(y*width+x)+3);
  };
  for (let y = 9; y <= 94; y++) {
    row(y, 10, 10);
    row(y, 109, 109);
  }
  row(9, 10, 109);
  row(94, 10, 109);
  // A furniture edge passes the text box but does not form a panel.
  for (let y = 30; y < 70; y++) row(y, 45, 45);
  const ptr = wasm.cleanup_panel(width, height, 50, 30, 72, 69);
  assert(ptr);
  assert.deepEqual(Array.from(new Uint32Array(wasm.memory.buffer, ptr, 4)), [12, 11, 108, 93]);
  row(94, 17, 42, 255);
  assert.equal(wasm.cleanup_panel(width, height, 50, 30, 72, 69), 0);
  row(94, 10, 109);
  row(9, 11, 108, 255);
  for (let y = 0; y < 9; y++) {
    row(y, 10, 10);
    row(y, 109, 109);
  }
  const cropped = wasm.cleanup_panel(width, height, 50, 30, 72, 69);
  assert(cropped);
  assert.deepEqual(Array.from(new Uint32Array(wasm.memory.buffer, cropped, 4)), [12, 0, 108, 93]);
});

test('a pointed caption retains the textured corners of its rectangular detection', async () => {
  const wasm = await core();
  const size = 100;
  const bytes = size * size * 4;
  const image = wasm.prepare_rgba(size * size);
  const raw = new Uint8Array(wasm.memory.buffer, image, bytes);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const distance = Math.abs(x - 50) + Math.abs(y - 50);
      const shade = distance < 40 ? 255 : distance <= 42 ? 0 : (x + y) % 80;
      raw.set([shade, shade, shade, 255], 4 * (y * size + x));
    }
  }
  for (let x = 40; x < 60; x++) raw.fill(0, 4 * (50 * size + x), 4 * (50 * size + x) + 3);
  const result = wasm.white_balloon_fill(size, size, 9, 9, 92, 92, true);
  assert(result);
  const mask = new Uint8Array(wasm.memory.buffer, result, bytes);
  assert.equal(mask[4 * (50 * size + 50) + 3], 255);
  assert.equal(mask[4 * (16 * size + 16) + 3], 0);
  const interior = wasm.cleanup_balloon(size, size, 9, 9, 92, 92);
  assert(interior);
  const clip = new Uint8Array(wasm.memory.buffer, interior, bytes);
  assert.equal(clip[4 * (50 * size + 50) + 3], 255);
  assert.equal(clip[4 * (16 * size + 16) + 3], 0);
});

test('repeated outlined strokes confirm a weak proposal while a single stroke does not', async () => {
  const wasm = await core();
  const w = 48, h = 112;
  const addr = wasm.prepare_rgba(w*h);
  const draw = (left,top,right,bottom,v) => {
    const data = new Uint8Array(wasm.memory.buffer,addr,4*w*h);
    for (let y=top;y<bottom;y++) for (let x=left;x<right;x++)
      data.fill(v,4*(w*y+x),4*(w*y+x)+3);
  };
  draw(0,0,w,h,250);
  const glyph = y => { draw(17,y,20,y+19,10); draw(20,y+5,30,y+8,10); };
  glyph(10);
  assert.equal(wasm.printed_ink_mask(w,h,4),0);
  glyph(40);
  glyph(70);
  draw(0,0,2,h,20);
  // This corner crosses the crop boundary and approaches the second glyph.
  draw(32,47,w,49,20);
  draw(32,47,34,70,20);
  const ptr = wasm.printed_ink_mask(w,h,4);
  assert(ptr);
  const mask = new Uint8Array(wasm.memory.buffer,ptr,w*h*4);
  assert.equal(mask[4*(43*w+16)+3],255);
  assert.equal(mask[4*(43*w+1)+3],0);
  assert.equal(mask[4*(48*w+32)+3],0);
});

test('repeated glyph cleanup keeps drawing contours at varied positions and scales', async () => {
  const wasm = await core();
  for (const scale of [1, 2]) for (const mirrored of [false, true]) {
    for (const shift of [-3, 0, 6]) for (const detached of [false, true]) {
      const w = 64 * scale, h = 120 * scale, bytes = w * h * 4;
      const addr = wasm.prepare_rgba(w * h);
      const input = new Uint8Array(wasm.memory.buffer, addr, bytes).fill(255);
      const letters = new Set(), contours = new Set();
      const pixel = (x, y) => y * w + (mirrored ? w - 1 - x : x);
      const draw = (left, top, right, bottom, group) => {
        for (let y = top * scale; y < bottom * scale; y++) {
          for (let x = left * scale; x < right * scale; x++) {
            const at = pixel(x, y);
            input.fill(16, at * 4, at * 4 + 3);
            group.add(at);
          }
        }
      };
      for (const [i, y] of [12, 43, 74].entries()) {
        const x = 18 + shift - i * 2;
        draw(x, y, x + 3, y + 19, letters);
        draw(x + 3, y + 6, x + 13, y + 9, letters);
      }
      const x = 34 + shift;
      if (detached) {
        draw(x, 53, x + 4, 54, contours);
      } else {
        draw(x, 52, 64, 54, contours);
        draw(x, 52, x + 2, 65, contours);
      }
      const result = wasm.printed_ink_mask(w, h, 4);
      assert(result);
      const mask = new Uint8Array(wasm.memory.buffer, result, bytes);
      for (const at of letters) assert.equal(mask[at * 4 + 3], 255);
      for (const at of contours) assert.equal(mask[at * 4 + 3], 0);
    }
  }
});

test('balloon fill removes enclosed lettering but leaves a stroke connected to the art', async () => {
  const wasm = await core();
  const width = 48, height = 34, area = width * height;
  const ptr = wasm.prepare_rgba(area);
  const raw = new Uint8Array(wasm.memory.buffer, ptr, area * 4).fill(255);
  const mark = (x, y, shade = 0) => raw.fill(shade, 4 * (y * width + x), 4 * (y * width + x) + 3);
  for (let y = 10; y < 23; y++) {
    mark(18, y);
    mark(24, y);
    mark(26, y, 243);
  }
  for (let y = 14; y < 18; y++) {
    for (let x = 0; x < 11; x++) mark(x, y);
  }
  const patch = wasm.balloon_fill(width, height, 6, 4, 42, 30);
  assert(patch > 0);
  const out = new Uint8Array(wasm.memory.buffer, patch, area * 4);
  const alpha = (x, y) => out[4 * (y * width + x) + 3];
  assert.equal(alpha(18, 15), 255);
  assert.equal(alpha(26, 15), 255);
  assert.equal(alpha(9, 15), 0);
  assert.equal(alpha(0, 15), 0);
});

test('an oval balloon clears pale residue inside the text box while protecting its dark corners', async () => {
  const wasm = await core();
  const side = 54;
  const area = side * side;
  const address = wasm.prepare_rgba(area);
  const raw = new Uint8Array(wasm.memory.buffer, address, area * 4);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const frame = Math.hypot(x - 26.5, y - 26.5) >= 29;
      const text = x >= 15 && x < 35 && y >= 20 && y < 29;
      const shade = frame || text ? 0 : x === 27 && y === 11 ? 245 : 255;
      raw.set([shade, shade, shade, 255], 4 * (y * side + x));
    }
  }
  const found = wasm.balloon_fill(side, side, 4, 4, 50, 50, true);
  assert(found > 0);
  const clean = new Uint8Array(wasm.memory.buffer, found, area * 4);
  assert.equal(clean[4 * (11 * side + 27) + 3], 255);
  assert.equal(clean[4 * (23 * side + 25) + 3], 255);
  assert.equal(clean[4 * (4 * side + 4) + 3], 0);

  raw.set([239, 239, 239, 255], 4 * (15 * side + 27));
  const white = wasm.white_balloon_fill(side, side, 4, 4, 50, 50);
  assert(white > 0);
  const patch = new Uint8Array(wasm.memory.buffer, white, area * 4);
  assert.equal(patch[4 * (15 * side + 27)], 255);
  assert.equal(patch[4 * (4 * side + 4) + 3], 0);
});

test('a narrow SFX next to a continuous panel edge can be isolated without erasing the edge', async () => {
  const wasm = await core();
  const width = 64, height = 80;
  const addr = wasm.prepare_rgba(width * height);
  const raw = new Uint8Array(wasm.memory.buffer, addr, width * height * 4).fill(255);
  for (let y = 0; y < height; y++) raw.fill(0, 4 * (y * width + 52), 4 * (y * width + 52) + 3);
  for (let y = 23; y < 29; y++) {
    for (let x = 37; x < 52; x++) raw.fill(0, 4 * (y * width + x), 4 * (y * width + x) + 3);
  }
  const patch = wasm.balloon_fill(width, height, 4, 4, 60, 76, false);
  assert(patch > 0);
  const rgba = new Uint8Array(wasm.memory.buffer, patch, width * height * 4);
  assert.equal(rgba[4 * (25 * width + 51) + 3], 255);
  assert.equal(rgba[4 * (25 * width + 52) + 3], 0);
});

test('LaMa receives only pixels inside the freehand mask', async () => {
  const wasm = await core();
  const area = 4;
  const rgba = wasm.prepare_rgba(area);
  const alphaMask = wasm.prepare_image_mask(area);
  new Uint8Array(wasm.memory.buffer, rgba, area * 4).fill(255);
  new Uint8Array(wasm.memory.buffer, alphaMask, area * 4).set([
    0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 0, 127, 0, 0, 0, 128,
  ]);
  const address = wasm.masked_image_tensor();
  const data = Array.from(new Float32Array(wasm.memory.buffer, address, area * 4));
  assert.deepEqual(data, [0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 1, 0, 0, 1]);
});

test('automatic glyph masks expand source ink and exclude padded model columns', async () => {
  const wasm = await core();
  const modelSize = 6 * 4;
  const ptr = wasm.prepare_model_output(modelSize);
  const probabilities = new Float32Array(wasm.memory.buffer, ptr, modelSize);
  probabilities.fill(0);
  probabilities[1 * 6 + 1] = .8;
  probabilities[2 * 6 + 5] = .9;
  const rgba = wasm.glyph_mask(5, 4, 6);
  const mask = new Uint8Array(wasm.memory.buffer, rgba, 5 * 4 * 4);
  assert.deepEqual(Array.from(mask.filter((_, index) => index % 4 === 3)), [
    255, 255, 255, 0, 0,
    255, 255, 255, 0, 0,
    255, 255, 255, 0, 0,
    0, 0, 0, 0, 0,
  ]);
});

test('glyph mask includes a connected low-confidence edge and rejects isolated low-confidence marks', async () => {
  const wasm = await core();
  const width = 12, height = 6, area = width * height;
  const ptr = wasm.prepare_model_output(area);
  const input = new Float32Array(wasm.memory.buffer, ptr, area);
  input.fill(0);
  input.set([.9, .3, .3], 2 * width + 2);
  input[2 * width + 9] = .43;
  const rgba = wasm.glyph_mask(width, height, width);
  const mask = new Uint8Array(wasm.memory.buffer, rgba, area * 4);
  assert.equal(mask[4 * (2 * width + 5) + 3], 255);
  assert.equal(mask[4 * (2 * width + 9) + 3], 0);
});

test('fast scene mask follows outlined glyphs, leaves detached art and declines ambiguous crops', async () => {
  const wasm = await core();
  const width = 54, height = 86, area = width * height;
  const ptr = wasm.prepare_rgba(area);
  const source = new Uint8Array(area * 4);
  function dot(x, y, v) { source.set([v, v, v, 255], 4 * (y * width + x)); }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) dot(x, y, 194 + ((x + y) % 2) * 12);
  }
  for (const top of [10, 32, 54]) {
    for (let y = top - 3; y < top + 14; y++) {
      for (let x = 18; x < 35; x++) dot(x, y, 254);
    }
    for (let n = 0; n < 10; n++) { dot(21, top + n, 20); dot(21 + n, top + 9, 20); }
  }
  dot(4, 78, 20); dot(5, 78, 20);
  const segment = () => {
    new Uint8Array(wasm.memory.buffer, ptr, source.length).set(source);
    return wasm.isolated_scene_ink(width, height);
  };
  const at = segment();
  assert(at > 0);
  const mask = new Uint8Array(wasm.memory.buffer, at, source.length);
  assert.equal(mask[4 * (35 * width + 20) + 3], 255);
  assert.equal(mask[4 * (78 * width + 4) + 3], 0);
  source.set([200, 70, 70, 255], 0);
  assert.equal(segment(), 0);
  source.fill(90);
  assert.equal(segment(), 0);
});

test('an isolated balloon fill requires plain paper between the lettering and nearby line art', async () => {
  const wasm = await core();
  const width = 60, height = 60;
  const ptr = wasm.prepare_rgba(width * height);
  const source = new Uint8Array(width * height * 4).fill(255);
  const draw = (x, y) => source.fill(0, 4 * (y * width + x), 4 * (y * width + x) + 3);
  const fill = () => {
    new Uint8Array(wasm.memory.buffer, ptr, source.length).set(source);
    return wasm.isolated_balloon_fill(width, height, 6, 6, 54, 54);
  };
  for (let y = 20; y <= 38; y++) { draw(22, y); draw(30, y); }
  assert(fill() > 0);
  for (let x = 0; x < width; x++) draw(x, 17);
  assert.equal(fill(), 0);
});

test('scene cleanup masks the printed halo and leaves nearby unselected screentone intact', async () => {
  const wasm = await core();
  const width = 23, height = 13, area = width * height;
  const ptr = wasm.prepare_rgba(area);
  const maskPtr = wasm.prepare_image_mask(area);
  const pixels = new Uint8Array(wasm.memory.buffer, ptr, area * 4);
  const mask = new Uint8Array(wasm.memory.buffer, maskPtr, area * 4).fill(0);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = x === 0 ? 0 : x <= 3 ? 255 : (x + y) % 2 ? 180 : 205;
      const i = 4 * (y * width + x);
      pixels.set([value, value, value, 255], i);
      if (x === 0 && y > 2 && y < 10) mask[i + 3] = 255;
    }
  }
  assert.equal(wasm.scene_glyph_mask(width, height), maskPtr);
  const alpha = (x, y) => mask[4 * (y * width + x) + 3];
  assert.equal(alpha(3, 6), 255);
  assert.equal(alpha(8, 6), 0);
  assert.equal(alpha(width - 1, 5), 0);
});

test('a chiefly black mask protects isolated coloured art and retains coloured text outlines', async () => {
  const wasm = await core();
  const width = 48, height = 24, area = width * height;
  const ptr = wasm.prepare_rgba(area);
  const maskPtr = wasm.prepare_image_mask(area);
  const pixels = new Uint8Array(wasm.memory.buffer, ptr, area * 4).fill(255);
  const mask = new Uint8Array(wasm.memory.buffer, maskPtr, area * 4).fill(255);
  for (let y = 5; y < 15; y++) {
    for (let x = 5; x < 17; x++) pixels.set([0, 0, 0, 255], 4 * (y * width + x));
    pixels.set([30, 50, 160, 255], 4 * (y * width + 17));
    pixels.set([30, 50, 160, 255], 4 * (y * width + 35));
  }
  assert.equal(wasm.scene_glyph_mask(width, height), maskPtr);
  assert.equal(mask[4 * (10 * width + 35) + 3], 0);
  assert.equal(mask[4 * (10 * width + 17) + 3], 255);
  assert.equal(mask[4 * (10 * width + 16) + 3], 255);
});

test('PSD round trip restores nested layers, visibility, text and RGBA in Rust', async () => {
  const wasm = await core();
  const rgba = Buffer.from([20, 40, 80, 255, 10, 30, 70, 128]);
  function write(operation, value, pixels = Buffer.alloc(0)) {
    const metadata = value === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(value));
    const ptr = wasm.psd_prepare(metadata.length + pixels.length);
    new Uint8Array(wasm.memory.buffer, ptr, metadata.length + pixels.length).set(Buffer.concat([metadata, pixels]));
    assert.equal(wasm.psd_operation(operation, metadata.length), 1);
  }
  assert.equal(wasm.psd_begin(2, 1), 1);
  write(4, { name: 'Nhóm thoại', visible: true, opacity: 215, blend: 'pass' });
  write(0, { name: 'Mặt nạ', left: 0, top: 0, width: 2, height: 1, visible: false, opacity: 137, blend: 'mul ' }, rgba);
  write(0, { name: 'Chữ', width: 2, height: 1, text: {
    text: 'Ngủ ngon\nおやすみ', font: 'ArialMT', size: 12, leading: 14, bounds: [0, 0, 2, 1], fill: [0, 0, 0],
  } }, rgba);
  write(2);
  write(3, undefined, rgba);

  const bytes = Buffer.from(new Uint8Array(wasm.memory.buffer, wasm.psd_output_ptr(), wasm.psd_output_len()));
  const ptr = wasm.psd_read_input(bytes.length);
  new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes);
  assert.equal(wasm.psd_read_open(), 1);
  const read = () => Buffer.from(wasm.memory.buffer, wasm.psd_read_pointer(), wasm.psd_read_length());
  const [group] = JSON.parse(read()).layers;
  assert.equal(group.name, 'Nhóm thoại');
  assert.equal(group.opacity, 215);
  const [pixel, type] = group.children;
  assert.equal(pixel.visible, false);
  assert.equal(pixel.opacity, 137);
  assert.equal(pixel.blend, 'mul ');
  assert.equal(type.text, 'Ngủ ngon\nおやすみ');
  assert.equal(wasm.psd_read_layer(pixel.index, false), 1);
  assert.deepEqual(read(), rgba);
  assert.equal(wasm.psd_read_layer(type.index, true), 1);
  assert(read().length > 52);
});

test('Rust stamps erase and clone the selected pixels without changing neighbors', async () => {
  const wasm = await core();
  const pixels = Buffer.from([20, 40, 80, 255, 10, 30, 70, 255]);
  const input = wasm.paint_input(pixels.length * 2);
  const output = new Uint8Array(wasm.memory.buffer, input, pixels.length * 2);
  output.set(pixels);
  output.set([1, 2, 3, 255, 7, 8, 9, 255], pixels.length);
  assert.equal(wasm.paint_segment(2, 1, .5, .5, .5, .5, .5, 0, 2), 1);
  assert.deepEqual([...output.subarray(0, 8)], [1, 2, 3, 255, 10, 30, 70, 255]);
  wasm.paint_input(8);
  assert.equal(wasm.paint_segment(2, 1, 1.5, .5, 1.5, .5, .5, 0, 1), 1);
  assert.equal(output[7], 0);
  wasm.paint_input(16);
  output.set([0, 0, 0, 0, 0, 0, 0, 255], 8);
  assert.equal(wasm.paint_selection(8, 0x1648aeff, 0), 1);
  assert.deepEqual([...output.subarray(0, 8)], [1, 2, 3, 255, 22, 72, 174, 255]);
});

test('printed mask preserves a light drawing crossing black dialogue and declines plain paper', async () => {
  const wasm = await core();
  const width = 70, height = 64;
  const raw = new Uint8Array(width * height * 4).fill(255);
  const put = (x, y, value) => raw.fill(value, 4*(y*width+x), 4*(y*width+x)+3);
  for (let y = 10; y < 52; y++) for (const x of [24, 25, 45, 46]) put(x, y, 12);
  const ptr = wasm.prepare_rgba(width * height);
  function segment() {
    new Uint8Array(wasm.memory.buffer, ptr, raw.length).set(raw);
    return wasm.printed_ink_mask(width, height, 1);
  }
  assert.equal(segment(), 0);
  for (let y = 30; y <= 32; y++) for (let x = 0; x < width; x++) {
    if (![24, 25, 45, 46].includes(x)) put(x, y, 165);
  }
  // Separate strokes, as in two vertical rows of glyphs.
  for (let y = 23; y < 27; y++) for (const x of [24, 25, 45, 46]) put(x, y, 255);
  const addr = segment();
  assert(addr);
  const mask = new Uint8Array(wasm.memory.buffer, addr, raw.length);
  assert.equal(mask[4*(30*width+24)+3], 255);
  assert.equal(mask[4*(30*width+35)+3], 0);
});

test('effect detection ignores an ink line entering the box but keeps isolated punctuation', async () => {
  const wasm = await core();
  const width = 108, height = 18;
  const ptr = wasm.prepare_rgba(width * height);
  const pixels = new Uint8Array(wasm.memory.buffer, ptr, width * height * 4).fill(255);
  const stroke = (x, length, y, value) => {
    for (let i = x; i < x + length; i++) pixels.fill(value, 4*(y*width+i), 4*(y*width+i)+3);
  };
  for (const x of [20, 42, 64]) stroke(x, 8, 9, 8);
  assert.equal(wasm.effect_is_line(width, height, 16, 92, false), 0);
  stroke(0, 36, 9, 8);
  assert.equal(wasm.effect_is_line(width, height, 16, 92, false), 1);
  stroke(36, 14, 0, 8);
  assert.equal(wasm.effect_is_line(width, height, 16, 92, false), 0);
});

test('ruled screentone is rejected in both directions unless lettering interrupts it', async () => {
  const wasm = await core();
  for (const vertical of [true, false]) {
    const width = vertical ? 68 : 150;
    const height = vertical ? 150 : 68;
    const ptr = wasm.prepare_rgba(width * height);
    const pixels = new Uint8Array(wasm.memory.buffer, ptr, width * height * 4).fill(255);
    const put = (across, along, value) => {
      const i = 4 * (vertical ? along * width + across : across * width + along);
      pixels.fill(value, i, i + 3);
    };
    for (let y = 12; y < 135; y++) {
      for (let x = 16; x < 52; x++) put(x, y, (x + y) % 2 ? 158 : 99);
      put(15, y, 14);
      put(52, y, 30);
    }
    const probe = () => wasm.effect_is_ruled_tone(width, height, 17, 51, 24, 126, vertical);
    assert.equal(probe(), 1);
    for (let y = 58; y < 78; y++) for (let x = 28; x < 31; x++) put(x, y, 18);
    assert.equal(probe(), 0);
    for (let y = 58; y < 78; y++) for (let x = 28; x < 31; x++) put(x, y, (x + y) % 2 ? 158 : 99);
    for (let y = 12; y < 135; y++) put(15, y, 255);
    assert.equal(probe(), 0);
  }
});

test('white side notes can be filled at every page edge while the adjoining rule is preserved', async () => {
  const wasm = await core();
  for (const edge of [0, 1, 2, 3]) {
    const width = edge < 2 ? 80 : 112;
    const height = edge < 2 ? 112 : 80;
    const ptr = wasm.prepare_rgba(width * height);
    const bytes = width * height * 4;
    let pixels = new Uint8Array(wasm.memory.buffer, ptr, bytes).fill(255);
    const at = (x, y) => 4 * [
      y * width + x, y * width + width - 1 - x, x * width + y, (height - 1 - x) * width + y,
    ][edge];
    const put = (x, y, value) => pixels.fill(value, at(x, y), at(x, y) + 3);
    for (let y = 3; y < 105; y++) {
      for (let x = 46; x < 50; x++) put(x, y, 24);
    }
    for (const row of [24, 44, 70]) {
      for (let y = row; y < row + 9; y++) {
        for (const x of [4, 5, 12, 13, 26, 27, 40, 41]) put(x, y, 35);
        put(42, y, 250);
      }
    }
    const rect = [[0, 16, 49, 90], [31, 16, 80, 90], [16, 0, 90, 49], [16, 31, 90, 80]][edge];
    const probe = () => wasm.white_margin_fill(width, height, ...rect, edge);
    const address = probe();
    assert(address);
    const mask = new Uint8Array(wasm.memory.buffer, address, bytes);
    assert.deepEqual([...mask.subarray(at(42, 24), at(42, 24) + 4)], [255, 255, 255, 255]);
    assert.equal(mask[at(47, 56) + 3], 0);
    pixels = new Uint8Array(wasm.memory.buffer, ptr, bytes);
    put(0, 32, 130);
    assert.equal(probe(), 0);
  }
});

test('unclaimed model glyphs group by nearby strokes and exclude mask specks and rules', async () => {
  const wasm = await core();
  const width = 144, height = 120;
  const ptr = wasm.prepare_rgba(width * height);
  const pixels = new Uint8Array(wasm.memory.buffer, ptr, width * height * 4).fill(0);
  const stroke = (left, top, right, bottom) => {
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) pixels[4 * (y * width + x) + 3] = 255;
    }
  };
  stroke(18, 20, 29, 37);
  stroke(31, 27, 35, 34);
  stroke(20, 44, 31, 62);
  stroke(92, 42, 107, 65);
  stroke(6, 95, 125, 97);
  stroke(138, 104, 140, 106);
  const groups = wasm.unclaimed_glyph_groups(width, height);
  assert.deepEqual([...new Uint32Array(wasm.memory.buffer, groups, 9)],
    [2, 18, 20, 35, 62, 92, 42, 107, 65]);
});

test('a model seed completes its outlined stroke and leaves adjoining artwork attached to the edge', async () => {
  const wasm = await core();
  const side = 100;
  const length = side * side * 4;
  const source = wasm.prepare_rgba(side * side);
  const mask = wasm.prepare_image_mask(side * side);
  const raw = new Uint8Array(wasm.memory.buffer, source, length).fill(255);
  const selected = new Uint8Array(wasm.memory.buffer, mask, length).fill(0);
  const at = (x, y) => 4 * (y * side + x);
  const draw = (x, y) => raw.fill(22, at(x, y), at(x, y) + 3);
  for (let y = 16; y < 51; y++) {
    for (let x = 22; x < 31; x++) {
      draw(x, y);
      if (y <= 30) selected[at(x, y) + 3] = 255;
    }
  }
  for (let y = 0; y < 45; y++) {
    for (let x = 56; x < 65; x++) {
      draw(x, y);
      if (y > 26) selected[at(x, y) + 3] = 255;
    }
  }
  draw(41, 34);
  assert.equal(wasm.complete_outlined_glyphs(side, side), mask);
  assert.equal(selected[at(27, 48) + 3], 255);
  assert.equal(selected[at(60, 12) + 3], 0);
  assert.equal(selected[at(41, 34) + 3], 0);
});

test('tight_scene_mask follows white keyline halos and stops at connected dark artwork', async () => {
  const wasm = await core();
  const width = 28, height = 20, area = width * height;
  const rgbaPtr = wasm.prepare_rgba(area);
  const maskPtr = wasm.prepare_image_mask(area);
  const pixels = new Uint8Array(wasm.memory.buffer, rgbaPtr, area * 4);
  const mask = new Uint8Array(wasm.memory.buffer, maskPtr, area * 4).fill(0);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let v = 180;
      if (x >= 8 && x <= 13 && y >= 4 && y <= 16) v = 255;
      if (x >= 10 && x <= 11 && y >= 6 && y <= 14) v = 15;
      if (x === 14) v = 20;
      const i = 4 * (y * width + x);
      pixels.set([v, v, v, 255], i);
      if (x >= 10 && x <= 11 && y >= 6 && y <= 14) mask[i + 3] = 255;
    }
  }
  assert.equal(wasm.tight_scene_mask(width, height, 2, 5), maskPtr);
  const alpha = (x, y) => mask[4 * (y * width + x) + 3];
  assert.equal(alpha(10, 10), 255);
  assert.equal(alpha(9, 10), 255);
  assert.equal(alpha(13, 10), 255);
  assert.equal(alpha(14, 10), 0);
  assert.equal(alpha(4, 10), 0);
});

test('tighten_mask_on_page carves outside-connected art lines while preserving interior glyphs', async () => {
  const wasm = await core();
  const side = 48, area = side * side;
  const rgbaPtr = wasm.prepare_rgba(area);
  const maskPtr = wasm.prepare_image_mask(area);
  const pixels = new Uint8Array(wasm.memory.buffer, rgbaPtr, area * 4).fill(250);
  const mask = new Uint8Array(wasm.memory.buffer, maskPtr, area * 4).fill(0);
  const at = (x, y) => 4 * (y * side + x);
  for (let y = 18; y < 30; y++) {
    for (let x = 20; x < 23; x++) pixels.fill(20, at(x, y), at(x, y) + 3);
  }
  for (let x = 0; x < 16; x++) pixels.fill(20, at(x, 24), at(x, 24) + 3);
  for (let y = 14; y < 34; y++) {
    for (let x = 10; x < 30; x++) mask[at(x, y) + 3] = 255;
  }
  assert.equal(wasm.tighten_mask_on_page(side, side, 2), maskPtr);
  assert.equal(mask[at(21, 24) + 3], 255);
  assert.equal(mask[at(12, 24) + 3], 0);
});

test('non-repeated outlined SFX mask protects adjacent connected drawing lines', async () => {
  const wasm = await core();
  const w = 48, h = 48, area = w * h;
  const ptr = wasm.prepare_rgba(area);
  const data = new Uint8Array(wasm.memory.buffer, ptr, area * 4).fill(250);
  const draw = (l, t, r, b, v) => {
    for (let y = t; y < b; y++) for (let x = l; x < r; x++) data.fill(v, 4 * (y * w + x), 4 * (y * w + x) + 3);
  };
  draw(0, 0, w, h, 170);
  draw(14, 12, 30, 36, 250);
  draw(18, 16, 21, 32, 15);
  draw(21, 21, 27, 24, 15);
  draw(31, 0, 33, h, 20);
  const res = wasm.printed_ink_mask(w, h, 3);
  assert(res > 0);
  const mask = new Uint8Array(wasm.memory.buffer, res, area * 4);
  assert.equal(mask[4 * (22 * w + 19) + 3], 255);
  assert.equal(mask[4 * (22 * w + 31) + 3], 0);
});

test('a LaMa window takes the tone around its mask, and an invalid one is refused', async () => {
  const wasm = await core();
  const side = 32, area = side * side;
  const window = (value, length = area) => {
    const rgbaPtr = wasm.prepare_rgba(area), maskPtr = wasm.prepare_image_mask(area), outputPtr = wasm.prepare_model_output(length);
    const rgba = new Uint8Array(wasm.memory.buffer, rgbaPtr, area * 4);
    const mask = new Uint8Array(wasm.memory.buffer, maskPtr, area * 4).fill(0);
    const output = new Float32Array(wasm.memory.buffer, outputPtr, length * 3).fill(200 / 255);
    for (let i = 0; i < area; i++) {
      rgba.set([220, 220, 220, 255], i * 4);
      const x = i % side, y = Math.floor(i / side);
      if (x >= 10 && x < 22 && y >= 10 && y < 22) mask[i * 4 + 3] = 255;
    }
    output[1] = value;
    return wasm.finish_inpaint(side, side);
  };
  const ptr = window(200 / 255);
  assert(ptr > 0);
  const out = new Uint8Array(wasm.memory.buffer, ptr, area * 4);
  for (const [x, y] of [[16, 16], [4, 4], [9, 10]]) assert.equal(out[4 * (y * side + x)], 220);
  assert.equal(window(NaN), 0);
  assert.equal(window(Infinity), 0);
  assert.equal(window(0, area - 1), 0);
});

test('separate_flat_ink uses smooth Telea repair on gradients and skips strokes beside art lines', async () => {
  const wasm = await core();
  const w = 48, h = 30, area = w * h;
  const ptr = wasm.prepare_rgba(area);
  const maskPtr = wasm.prepare_image_mask(area);
  const raw = new Uint8Array(wasm.memory.buffer, ptr, area * 4);
  const mask = new Uint8Array(wasm.memory.buffer, maskPtr, area * 4).fill(0);
  const at = (x, y) => 4 * (y * w + x);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const shade = 120 + x * 2;
      raw.set([shade, shade, shade, 255], at(x, y));
    }
  }
  for (let y = 10; y < 17; y++) {
    for (const x of [10, 11, 34, 35]) {
      raw.fill(20, at(x, y), at(x, y) + 3);
      mask[at(x, y) + 3] = 255;
    }
  }
  for (let y = 0; y < h; y++) raw.fill(15, at(38, y), at(38, y) + 3);
  assert.equal(wasm.separate_flat_ink(w, h), ptr);
  const out = new Uint8Array(wasm.memory.buffer, ptr, area * 4);
  const rem = new Uint8Array(wasm.memory.buffer, maskPtr, area * 4);
  assert(Math.abs(out[at(10, 13)] - (120 + 20)) <= 4);
  assert.equal(rem[at(10, 13) + 3], 0);
  assert.equal(rem[at(34, 13) + 3], 255);
  assert.equal(out[at(38, 13) + 3], 0);
});

test('effect_is_speedlines rejects continuous parallel speedlines while preserving broken lettering strokes', async () => {
  const wasm = await core();
  const w = 48, h = 96, area = w * h;
  const ptr = wasm.prepare_rgba(area);
  const raw = new Uint8Array(wasm.memory.buffer, ptr, area * 4).fill(255);
  const put = (x, y, v) => raw.fill(v, (y * w + x) * 4, (y * w + x) * 4 + 3);
  for (let y = 0; y < h; y++) {
    for (const x of [6, 7, 14, 15, 22, 23, 30, 31, 38, 39]) put(x, y, 20);
  }
  assert.equal(wasm.effect_is_speedlines(w, h, 0, 0, w, h), 1);

  raw.fill(255);
  for (let y = 0; y < h; y++) {
    for (const x of [6, 39]) put(x, y, 20);
  }
  for (let band = 0; band < 6; band++) {
    const y0 = 6 + band * 15;
    for (let dy = 0; dy < 4; dy++) {
      for (let x = 10; x < 34; x++) put(x, y0 + dy, 15);
    }
  }
  assert.equal(wasm.effect_is_speedlines(w, h, 0, 0, w, h), 0);
});

test('screentone_fill reconstructs periodic 45-degree halftone dots and rejects dark line art', async () => {
  const wasm = await core();
  const w = 64, h = 64, area = w * h;
  const rgbaPtr = wasm.prepare_rgba(area);
  const maskPtr = wasm.prepare_image_mask(area);
  const rgba = new Uint8Array(wasm.memory.buffer, rgbaPtr, area * 4);
  const mask = new Uint8Array(wasm.memory.buffer, maskPtr, area * 4).fill(0);
  const toneAt = (x, y) => {
    const u = (((x - y) % 10) + 10) % 10;
    const v = (((x + y) % 10) + 10) % 10;
    return u <= 2 && v <= 2 ? 216 : 252;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const masked = x >= 22 && x < 42 && y >= 22 && y < 42;
      const val = masked ? 20 : toneAt(x, y);
      rgba.set([val, val, val, 255], i);
      if (masked) mask[i + 3] = 255;
    }
  }
  const ptr = wasm.screentone_fill(w, h);
  assert.equal(ptr, rgbaPtr);
  const out = new Uint8Array(wasm.memory.buffer, ptr, area * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      assert(Math.abs(out[i] - toneAt(x, y)) <= 2, `(${x},${y}) got=${out[i]} want=${toneAt(x, y)}`);
      assert.equal(out[i + 3], 255);
    }
  }

  for (let x = 0; x < 42; x++) {
    for (let dx = 0; dx < 3 && x + dx < w; dx++) {
      const i = (x * w + x + dx) * 4;
      out.set([10, 10, 10, 255], i);
    }
  }
  assert.equal(wasm.screentone_fill(w, h), 0);
});

test('order_detections_in_direction reads right page before left page on RTL spreads', async () => {
  const wasm = await core();
  const entries = [
    [100, 40, 200, 90, 0.9, 1],
    [100, 400, 200, 450, 0.9, 1],
    [700, 50, 820, 100, 0.9, 1],
    [700, 410, 820, 460, 0.9, 1],
  ];
  const ptr = wasm.prepare_detections(entries.length);
  const input = new Float64Array(wasm.memory.buffer, ptr, entries.length * 6);
  entries.forEach((row, index) => input.set(row, index * 6));
  assert.equal(wasm.order_detections_in_direction(1000, 700, false, true), 4);
  assert.deepEqual(
    [0, 1, 2, 3].map(i => [input[i * 6], input[i * 6 + 1]]),
    [[700, 50], [700, 410], [100, 40], [100, 400]],
  );

  entries.forEach((row, index) => input.set(row, index * 6));
  assert.equal(wasm.order_detections_in_direction(1000, 700, false, false), 4);
  assert.deepEqual(
    [0, 1, 2, 3].map(i => [input[i * 6], input[i * 6 + 1]]),
    [[100, 40], [100, 400], [700, 50], [700, 410]],
  );
});

test('screentone_fill rejects a white narration box framed by black borders and grey exterior, while separate_flat_ink fills it white', async () => {
  const wasm = await core();
  const w = 120, h = 140, area = w * h;
  const rgbaPtr = wasm.prepare_rgba(area);
  const maskPtr = wasm.prepare_image_mask(area);
  const cols = [[32, 39], [46, 53], [60, 67], [74, 81]];
  const inBox = (x, y) => x >= 20 && x < 100 && y >= 15 && y < 125;
  const isBorder = (x, y) =>
    inBox(x, y) && (x < 22 || x >= 98 || y < 17 || y >= 123);
  const inGlyph = (x, y) =>
    y >= 28 && y < 108 && cols.some(([x0, x1]) => x >= x0 && x < x1);
  {
    const rgba = new Uint8Array(wasm.memory.buffer, rgbaPtr, area * 4);
    const mask = new Uint8Array(wasm.memory.buffer, maskPtr, area * 4).fill(0);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const val = isBorder(x, y) || inGlyph(x, y)
          ? 0
          : inBox(x, y)
            ? 255
            : ((x + y) % 4 === 0 ? 120 : 180);
        rgba.set([val, val, val, 255], i);
        if (inGlyph(x, y)) mask[i + 3] = 255;
      }
    }
  }
  assert.equal(wasm.screentone_fill(w, h), 0);

  const repairPtr = wasm.separate_flat_ink(w, h);
  assert.notEqual(repairPtr, 0);
  const repaired = new Uint8Array(wasm.memory.buffer, repairPtr, area * 4);
  const remainingMask = new Uint8Array(wasm.memory.buffer, maskPtr, area * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (inGlyph(x, y)) {
        assert(repaired[i] >= 252 && repaired[i + 1] >= 252 && repaired[i + 2] >= 252, `(${x},${y}) RGB=${repaired[i]},${repaired[i + 1]},${repaired[i + 2]}`);
        assert.equal(repaired[i + 3], 255);
        assert.equal(remainingMask[i + 3], 0);
      }
    }
  }
});

test('enclosed_paper fills WebP-ringed white narration boxes and resists light-grey border halos into furigana', async () => {
  const wasm = await core();
  const w = 90, h = 120, bytes = w * h * 4;
  const ptr = wasm.prepare_rgba(w * h);
  const paint = (x, y, v) => {
    const px = new Uint8Array(wasm.memory.buffer, ptr, bytes);
    px.set([v, v, v, 255], 4 * (y * w + x));
  };
  new Uint8Array(wasm.memory.buffer, ptr, bytes).fill(255);
  // Dark artwork outside box
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (x < 15 || x >= 75 || y < 12 || y >= 108) paint(x, y, (x + y) % 2 === 0 ? 110 : 165);
    }
  }
  // 2px black box frame at x=15..75, y=12..108
  for (let y = 12; y < 108; y++) {
    for (let x = 15; x < 75; x++) {
      if (x < 17 || x >= 73 || y < 14 || y >= 106) paint(x, y, 0);
    }
  }
  // 15% WebP-ringing interior pixels (244..247) so >=250 ratio < 90%
  let k = 0;
  for (let y = 18; y < 102; y++) {
    for (let x = 20; x < 70; x++) {
      if (++k % 7 === 0) paint(x, y, 245);
    }
  }
  // Kanji & furigana inside box near the right border, with a 1px light-grey WebP halo (205..235) pinching a white pocket
  for (let y = 26; y < 56; y++) {
    paint(72, y, 215);
    paint(71, y, y >= 32 && y < 44 ? 220 : 246);
    if (y >= 30 && y < 46) {
      paint(70, y, 25);
      paint(69, y, 225);
    }
    paint(64, y, 20);
    paint(52, y, 20);
  }

  const filledPtr = wasm.white_balloon_fill(w, h, 18, 16, 76, 104, true);
  assert.notEqual(filledPtr, 0);
  const filled = new Uint8Array(wasm.memory.buffer, filledPtr, bytes);
  for (const [gx, gy] of [[70, 36], [64, 36], [52, 36]]) {
    assert.equal(filled[4 * (gy * w + gx) + 3], 255, `Expected interior glyph (${gx},${gy}) to be filled`);
  }
  for (const [bx, by] of [[15, 40], [74, 40], [73, 40]]) {
    assert.equal(filled[4 * (by * w + bx) + 3], 0, `Expected frame pixel (${bx},${by}) to stay untouched`);
  }

  const clipPtr = wasm.cleanup_balloon(w, h, 18, 16, 76, 104);
  assert.notEqual(clipPtr, 0);
  const clip = new Uint8Array(wasm.memory.buffer, clipPtr, bytes);
  for (const [gx, gy] of [[70, 36], [64, 36], [52, 36]]) {
    assert.equal(clip[4 * (gy * w + gx) + 3], 255, `Expected cleanup_balloon (${gx},${gy}) to remain interior`);
  }
});

test('dark_balloon_fill fills enclosed black narration boxes with white lettering and rejects open dark skies', async () => {
  const wasm = await core();
  const w = 80, h = 100, bytes = w * h * 4;
  const ptr = wasm.prepare_rgba(w * h);
  const paint = (x, y, v) => {
    const px = new Uint8Array(wasm.memory.buffer, ptr, bytes);
    px.set([v, v, v, 255], 4 * (y * w + x));
  };
  new Uint8Array(wasm.memory.buffer, ptr, bytes).fill(220);
  // White outer border around black box (x=14..66, y=12..88)
  for (let y = 12; y < 88; y++) {
    for (let x = 14; x < 66; x++) paint(x, y, 255);
  }
  // Solid black narration box (x=16..64, y=14..86)
  for (let y = 14; y < 86; y++) {
    for (let x = 16; x < 64; x++) paint(x, y, (x + y) % 5 === 0 ? 12 : 4);
  }
  // White lettering strokes inside + WebP dark halo near right edge
  for (let y = 26; y < 74; y++) {
    paint(63, y, 50);
    if (y >= 32 && y < 60) {
      paint(56, y, 248);
      paint(55, y, 245);
      paint(40, y, 246);
      paint(39, y, 246);
    }
  }

  const darkPtr = wasm.dark_balloon_fill(w, h, 18, 16, 62, 84);
  assert.notEqual(darkPtr, 0);
  const darkFill = new Uint8Array(wasm.memory.buffer, darkPtr, bytes);
  for (const [gx, gy] of [[56, 40], [40, 45]]) {
    const off = 4 * (gy * w + gx);
    assert.equal(darkFill[off + 3], 255);
    assert(darkFill[off] <= 24 && darkFill[off + 1] <= 24 && darkFill[off + 2] <= 24);
  }
  for (const [wx, wy] of [[14, 40], [65, 40]]) {
    assert.equal(darkFill[4 * (wy * w + wx) + 3], 0);
  }

  // Opening black box to crop edge simulates an open dark night panel -> must reject!
  for (let y = 40; y < 50; y++) {
    for (let x = 0; x <= 20; x++) paint(x, y, 4);
  }
  assert.equal(wasm.dark_balloon_fill(w, h, 18, 16, 62, 84), 0);
});

test('non-repeated outlined SFX keeps nearby dakuten dot and excludes far-away debris dots', async () => {
  const wasm = await core();
  const w = 120, h = 120, area = w * h;
  const ptr = wasm.prepare_rgba(area);
  const data = new Uint8Array(wasm.memory.buffer, ptr, area * 4);
  const fill = (l, t, r, b, v) => {
    for (let y = t; y < b; y++) for (let x = l; x < r; x++) data.fill(v, 4 * (y * w + x), 4 * (y * w + x) + 3);
  };
  data.fill(160);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  // Outlined letter mark around (20..44, 20..48) with bright 250 halo
  fill(14, 14, 54, 54, 250);
  fill(20, 20, 26, 46, 15);
  fill(26, 30, 38, 36, 15);
  // Nearby dakuten dot within reach (x=42..46, y=20..24)
  fill(42, 20, 46, 24, 15);
  // Far-away rock debris dot with light ring (x=96..101, y=96..101)
  fill(92, 92, 105, 105, 240);
  fill(97, 97, 101, 101, 15);

  const res = wasm.printed_ink_mask(w, h, 3);
  assert(res > 0);
  const mask = new Uint8Array(wasm.memory.buffer, res, area * 4);
  assert.equal(mask[4 * (22 * w + 44) + 3], 255, 'Expected nearby dakuten dot to remain masked');
  assert.equal(mask[4 * (99 * w + 99) + 3], 0, 'Expected far debris dot to stay unmasked');
});

test('Gái Băng auto-matches white fill and black stroke on dark balloons and dark SFX', async () => {
  const wasm = await core();
  const width = 220, height = 220;
  const ptr = wasm.prepare_rgba(width * height);
  const rgba = new Uint8Array(wasm.memory.buffer, ptr, width * height * 4);
  rgba.fill(255);
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
  const fillRect = (l, t, r, b, v) => {
    for (let y = t; y < b; y++) for (let x = l; x < r; x++) rgba.fill(v, 4 * (y * width + x), 4 * (y * width + x) + 3);
  };
  // Dark dialogue balloon at (10..95, 10..95)
  fillRect(10, 10, 95, 95, 8);
  // Dark scene/SFX background at (115..205, 10..95)
  fillRect(115, 10, 205, 95, 12);
  const entry = (l, t, r, b, kind = 'dialogue') => ({
    ja: 'あ', translation: 'Chào', kind,
    source: { left: l / width, top: t / height, right: r / width, bottom: b / height },
    room: { left: l / width, top: t / height, right: r / width, bottom: b / height },
  });
  const styled = json(wasm, 8, {
    width, height,
    entries: [
      entry(24, 24, 80, 80, 'dialogue'),
      entry(130, 24, 190, 80, 'free_text'),
      entry(24, 130, 80, 190, 'dialogue'),
    ],
  });
  assert.equal(styled[0].style.fill, '#ffffff');
  assert.equal(styled[0].style.strokeFill, '#000000');
  assert.equal(styled[1].style.fill, '#ffffff');
  assert.equal(styled[1].style.strokeFill, '#000000');
  assert.equal(styled[2].style.fill, undefined);
});

test('Vietnamese dialogue layout uses ellipse contour wrapping when balloon bounds exist', async () => {
  const wasm = await core();
  const balloon = { left: 0.1, top: 0.1, right: 0.45, bottom: 0.42 };
  const room = { left: 0.14, top: 0.14, right: 0.41, bottom: 0.38 };
  const result = json(wasm, 2, {
    width: 1000, height: 1000, language: 'vi', font: 'Arial',
    entries: [{
      ja: 'おはよう、今日もいい天気だね！',
      translation: 'Chào buổi sáng, hôm nay trời đẹp thật đấy nhé!',
      kind: 'dialogue',
      source: room,
      room,
      balloon,
    }],
  });
  assert.deepEqual(result.overflow, []);
  assert.equal(result.positions.length, 1);
  assert(result.positions[0].lines.length >= 2);
});

test('Rust/WASM exports cleanup review and band repair kernels', async () => {
  const wasm = await core();
  // seam_error + continue_background_bands
  const w = 40, h = 40, area = w * h, len = area * 4;
  const rgbaPtr = wasm.prepare_rgba(area * 2);
  const maskPtr = wasm.prepare_image_mask(area);
  const rgba = new Uint8Array(wasm.memory.buffer, rgbaPtr, len * 2).fill(180);
  const mask = new Uint8Array(wasm.memory.buffer, maskPtr, len).fill(0);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const v = y >= 15 && y <= 18 ? 30 : 180;
      rgba[i] = rgba[i + 1] = rgba[i + 2] = v;
      rgba[i + 3] = 255;
      rgba[len + i] = rgba[len + i + 1] = rgba[len + i + 2] = (y >= 10 && y <= 30 && x >= 10 && x <= 25) ? 230 : v;
      rgba[len + i + 3] = 255;
      if (y >= 10 && y <= 30 && x >= 10 && x <= 25) mask[i + 3] = 255;
    }
  }
  assert(wasm.seam_error(w, h) > 10);
  const bandPtr = wasm.continue_background_bands(w, h);
  assert(bandPtr > 0);
  const patched = new Uint8Array(wasm.memory.buffer, bandPtr, len);
  assert.equal(patched[(16 * w + 18) * 4], 30);
});



test('a dialogue that cannot fill its half of a double balloon falls back to its own room', async () => {
  const wasm = await core();
  // Chapter 10 page 7: one detected balloon box holds an upper-right and a lower-left lobe.
  const balloon = { left: .6727, top: .7167, right: .9042, bottom: .9608 };
  const style = { mangaVi: true, uppercase: true, leading: 1.31, align: 'center', font: 'X' };
  const upper = { kind: 'dialogue', ja: '...上等じゃない', translation: 'ĐƯỢC LẮM.', balloon, style,
    source: { left: .8167, top: .7386, right: .8843, bottom: .8130 },
    room: { left: .8039, top: .7316, right: .8972, bottom: .8201 } };
  const lower = { kind: 'dialogue', ja: '最近いいとこなかったし', translation: 'CẬU CÓ THẤY NGÔI SAO KIA KHÔNG?', balloon, style,
    source: { left: .7091, top: .8338, right: .8140, bottom: .9277 },
    room: { left: .6891, top: .8283, right: .8339, bottom: .9366 } };
  const contour = { top: 1150, rows: [] };
  for (let y = 1150; y < 1535; y++) {
    let left = Infinity, right = -Infinity;
    for (const [cx, cy, rx, ry] of [[965, 1240, 60, 93], [865, 1410, 98, 123]]) {
      const t = 1 - ((y - cy) / ry) ** 2;
      if (t > 0) { left = Math.min(left, cx - rx * Math.sqrt(t)); right = Math.max(right, cx + rx * Math.sqrt(t)); }
    }
    contour.rows.push(left < right ? [left, right] : [0, 0]);
  }
  const result = json(wasm, 2, { width: 1136, height: 1600, language: 'vi', font: 'Arial',
    entries: [upper, lower], balloonContours: [contour, contour] });
  assert.deepEqual(result.overflow, []);
  const drawn = result.positions.find(position => position.index === 0);
  assert.ok(drawn, 'the short line must still be lettered');
  assert.ok(drawn.box.left >= 1136 * upper.room.left - 1 && drawn.box.left + drawn.box.width <= 1136 * upper.room.right + 1);
  assert.equal(result.dialogueRooms[0], null);
});

test('a short line in a large balloon stays close to the page dialogue size', async () => {
  const wasm = await core();
  const style = { mangaVi: true, uppercase: true, leading: 1.31, align: 'center', font: 'X' };
  const entry = (x, translation, y = .1) => ({ kind: 'dialogue', ja: 'あいうえおかきくけこ', translation, style,
    balloon: { left: x, top: y, right: x + .2, bottom: y + .3 },
    source: { left: x + .07, top: y + .05, right: x + .13, bottom: y + .25 },
    room: { left: x + .05, top: y + .04, right: x + .15, bottom: y + .26 } });
  const entries = [entry(.02, 'NẾU CẬU MUỐN ĐÁNH THÌ CỨ VIỆC, TÔI KHÔNG NGẠI ĐÂU.'),
    entry(.27, 'TÔI SẼ KHÔNG ĐỂ CÁC NGƯỜI CẢN TRỞ NGƯỜI ẤY ĐÂU.'),
    entry(.52, 'ĐỪNG ĐÙA NỮA, MAU CHẠY ĐI KẺO KHÔNG KỊP ĐÂU!'), entry(.77, 'ĐƯỢC LẮM.'),
    entry(.02, 'CẬU CÓ THẤY NGÔI SAO KIA KHÔNG? NÓ SÁNG LẮM ĐẤY.', .5)];
  const result = json(wasm, 2, { width: 1136, height: 1600, language: 'vi', font: 'Arial', entries });
  const sizes = result.positions.map(position => position.size).sort((a, b) => a - b);
  const short = result.positions.find(position => position.index === 3).size;
  assert.ok(short <= Math.ceil(sizes[2] * 1.1), JSON.stringify(sizes));
});
