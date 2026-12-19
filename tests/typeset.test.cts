const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const wasm = readFileSync(join(__dirname, '../dist/site/assets/koharu-page.wasm'));
const bundle = bundleFrontend(`export { layout, loadLetteringFont, typeset } from './core/index.js';`);
const room = { left: .1, top: .1, right: .55, bottom: .55 };
const source = { left: .25, top: .22, right: .39, bottom: .4 };
const dialogue = { kind: 'dialogue', ja: '', translation: 'Đợi tớ nhé!', source, room };
const original = new Blob(['original']);
const background = new Blob(['clean']);

// Exercise the actual browser entry point and generated Rust/WASM, recording
// Canvas operations rather than relying on machine-specific fonts or PNGs.
function browser({ installed = true, encode = true } = {}) {
  const events = [], fills = [], strokes = [], faces = new Set(), closed = [], canvases = [];
  class Canvas {
    constructor() { this.canvas = this; canvases.push(this); }
    getContext() { return this; }
    drawImage(bitmap) { events.push(bitmap.source ?? 'probe'); }
    clearRect() { events.push('clear'); }
    getImageData(x, y, w, h) {
      events.push('pixels');
      return { data: new Uint8ClampedArray(w * h * 4).fill(255) };
    }
    measureText(text) {
      const size = Number(this.font.match(/([\d.]+)px/)[1]);
      const width = [...text.normalize('NFC')].length * size * .52;
      return { width, actualBoundingBoxAscent: .55 * size, actualBoundingBoxDescent: .45 * size };
    }
    save() {}
    restore() {}
    translate() {}
    rotate(angle) { events.push(['rotate', angle]); }
    fillRect() {}
    createLinearGradient() { return { addColorStop: (at, color) => events.push([at, color]) }; }
    fillText(text, x, y) { fills.push({ text, x, y, font: this.font, align: this.textAlign }); events.push('fill'); }
    strokeText(text) { strokes.push([text, this.strokeStyle, this.lineWidth]); }
    toBlob(callback, type) {
      events.push(['encode', this.width, this.height, type]);
      callback(encode ? new Blob([], { type }) : null);
    }
  }
  const api = runInNewContext(bundle + '\nfrontend', {
    TextEncoder, TextDecoder, WebAssembly, Blob, OffscreenCanvas: Canvas,
    fetch: async path => {
      assert.match(path, /^\/assets\/koharu-page\.wasm\?v=/, 'lettering should never request a model or font');
      return new Response(wasm, { headers: { 'Content-Type': 'application/wasm' } });
    },
    document: { fonts: faces, createElement: tag => { assert.equal(tag, 'canvas'); return new Canvas(); } },
    FontFace: class {
      constructor(family, source) { this.family = family; this.source = source; }
      async load() {
        if (typeof this.source === 'string' && !installed) throw new Error('No installed fonts');
        return this;
      }
    },
    createImageBitmap: async source => ({
      width: source === 'mismatch' ? 1 : 1000, height: 800, source, close() { closed.push(source); },
    }),
  });
  return { api, events, fills, strokes, faces, closed, canvases };
}

test('typeset reads original contours before painting WildWords dialogue on a full-size restored PNG', async () => {
  const { api, events, fills, strokes, faces, closed, canvases } = browser();
  const entry = Object.freeze({ ...dialogue, balloon: room, translation: 'Đợi tớ\nnhé!' });
  const { png, positions: [pos], overflow } = await api.typeset(original, [entry], { background });
  assert.equal(overflow.length, 0);
  assert.equal(png.type, 'image/png');
  assert.equal(pos.font, '000 WildWords2 TB');
  assert.match([...faces][0].source, /local\("000WildWords2TB-Roman"\)/);
  assert.equal(pos.leading, pos.size * 1.31);
  assert.equal(pos.bold || pos.italic, false);
  assert.equal(strokes.length, 0);
  assert.deepEqual(fills.map(item => item.text), ['ĐỢI TỚ', 'NHÉ!']);
  assert.ok(fills.every(item => item.align === 'center' && item.x === pos.x));
  assert.equal(fills[1].y, pos.y + pos.leading);
  assert.equal(entry.translation, 'Đợi tớ\nnhé!');
  assert.equal(events[0], original);
  assert.ok(events.indexOf('pixels') > 0 && events.indexOf('pixels') < events.indexOf('clear'));
  assert.ok(events.indexOf('clear') < events.indexOf(background) && events.indexOf(background) < events.indexOf('fill'));
  assert.deepEqual(events.at(-1), ['encode', 1000, 800, 'image/png']);
  assert.deepEqual(closed, [original, background]);
  assert.equal(canvases[0].width, 0);
});

test('manual, edited, styled and English dialogue keep their casing and overrides', async () => {
  const { api, fills } = browser({ installed: false });
  for (const changes of [{ manual: true }, { roomEdited: true }, { fontRole: 'thought' }, { shape: 'block' }]) {
    const { positions: [pos] } = await api.typeset(original, [{ ...dialogue, ...changes }]);
    assert.equal(pos.lines.join(' '), dialogue.translation);
    assert.equal(fills.at(-1).text, pos.lines.at(-1));
  }
  await api.typeset(original, [{ ...dialogue, translation: 'Wait here' }], { language: 'en' });
  assert.equal(fills.at(-1).text, 'Wait here');
  const style = Object.freeze({ font: 'Example', size: 18, align: 'right', bold: true, leading: 1.5 });
  const { positions: [pos] } = await api.typeset(original, [{ ...dialogue, style }], { font: 'Other' });
  assert.deepEqual([pos.size, pos.leading, pos.font, pos.align], [18, 27, 'Example', 'right']);
  assert.match(fills.at(-1).font, /^bold 18px "Example"/);
  assert.equal(fills.at(-1).text, dialogue.translation);
});

test('a missing preset uses a fallback; imported font bytes stay local and retain automatic balancing', async () => {
  const { api, faces, fills } = browser({ installed: false });
  await api.typeset(original, [dialogue]);
  assert.match(fills.at(-1).font, /"Shantell Sans", Arial, sans-serif/);
  const face = await api.loadLetteringFont(new Blob(['sample']));
  assert.ok(faces.has(face));
  assert.equal(face.source.byteLength, 6);
  const { positions: [pos] } = await api.typeset(original, [dialogue], { font: face.family });
  assert.equal(pos.font, face.family);
  assert.equal(pos.leading, 1.31 * pos.size);
  assert.equal(pos.lines.join(' '), 'ĐỢI TỚ NHÉ!');
});

test('vertical and curved lettering keep graphemes, RGB tuples, tracking, stroke and gradient', async () => {
  for (const shape of [{ vertical: true }, { curve: 40 }]) {
    const { api, fills, strokes, events } = browser();
    const style = { ...shape, font: 'Example', size: 22, letterSpacing: 2, rotate: 10, shadow: true,
      stroke: 3, strokeFill: [10, 20, 30], fill: [11, 22, 33], fillEnd: [99, 88, 77] };
    const { positions: [pos] } = await api.typeset(original, [{ ...dialogue, translation: 'A\u0301B', style }]);
    assert.deepEqual(fills.map(item => item.text), ['A\u0301', 'B']);
    assert.deepEqual(strokes[0], ['A\u0301', 'rgb(10,20,30)', 3]);
    assert.deepEqual(events.slice(1, 3), [[0, 'rgb(11,22,33)'], [1, 'rgb(99,88,77)']]);
    assert.ok(events.some(event => event[0] === 'rotate'));
    assert.equal(pos.letterSpacing, 2);
    assert.equal(pos.shadow, true);
  }
});

test('hidden and empty entries are skipped; a visible overflow uses the original one-based index', async () => {
  const { api, fills } = browser();
  const { positions, overflow } = await api.typeset(original, [
    { ...dialogue, visible: false }, { ...dialogue, translation: '' },
    { ...dialogue, translation: 'THIS IS TOO LARGE', balloon: room, style: { size: 250 } },
  ]);
  assert.deepEqual([...overflow], [3]);
  assert.equal(positions.length, 0);
  assert.equal(fills.length, 0);
});

test('automatic sound effects probe the restored panel and render once', async () => {
  const { api, events, fills } = browser();
  const room = { left: .45, right: .54, top: .1, bottom: .7 };
  const entry = { kind: 'free_text', ja: '', translation: 'Tap', source: room, room };
  const { overflow } = await api.typeset(original, [entry], { background });
  assert.equal(overflow.length, 0);
  assert.ok(events.indexOf('probe') > events.indexOf(background));
  assert.deepEqual(fills.map(item => item.text), ['TAP']);
});

test('mismatched backgrounds and PNG failures release bitmaps and canvases', async () => {
  const { api, closed, canvases, fills } = browser({ encode: false });
  await assert.rejects(api.typeset(original, [dialogue], { background: 'mismatch' }), /dimensions/);
  assert.equal(fills.length, 0);
  await assert.rejects(api.typeset(original, []), /encode/);
  assert.deepEqual(closed, [original, 'mismatch', original]);
  assert.ok(canvases.every(canvas => !canvas.width && !canvas.height));
});

const column = { left: .22, top: .12, right: .29, bottom: .42 };
const display = { ...dialogue, source: column, room: column, ja: '聖騎士スキル', translation: 'Bùm!' };

test('large unboxed text uses ObelixPro with a final-size white stroke, even when classified as dialogue', async () => {
  for (const kind of ['dialogue', 'free_text']) {
    const { api, strokes, faces } = browser();
    const { positions: [pos] } = await api.typeset(original, [{ ...display, kind }]);
    assert.equal(pos.font, '000 ObelixPro TB');
    assert.match([...faces][0].source, /local\("000ObelixProTB"\)/);
    assert.equal(pos.bold, false);
    assert.deepEqual(strokes[0], ['BÙM!', 'rgb(255,255,255)', Math.max(2, Math.min(12, pos.size * .16))]);
  }
});

test('display detection ignores balloons, small glyphs, long passages and manual boxes', async () => {
  const { api } = browser();
  for (const changes of [{ balloon: room }, { manual: true },
      { ja: '話'.repeat(36) }, { style: { stroke: 0 } }, { fontRole: 'square' },
      { layoutSource: { ...column, right: .24 } }]) {
    const { positions: [pos] } = await api.typeset(original, [{ ...display, room, ...changes }]);
    assert.notEqual(pos.font, '000 ObelixPro TB');
    // Dialogue on the picture has an outline of its own, unless it was turned off.
    if (changes.balloon || changes.style) assert.equal(pos.stroke, null);
    else assert.ok(pos.stroke >= 2);
  }
});

test('missing display fonts fall back to bold type and can be supplied independently of dialogue', async () => {
  const { api } = browser({ installed: false });
  const { positions: [fallback] } = await api.typeset(original, [display]);
  assert.equal(fallback.font, 'Arial');
  assert.equal(fallback.bold, true);
  assert.ok(fallback.stroke >= 2);
  const { positions: [effect, speech] } = await api.typeset(original, [display, dialogue], {
    font: 'Dialogue', displayFont: 'Special',
  });
  assert.equal(effect.font, 'Special');
  assert.equal(speech.font, 'Dialogue');
});
