const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const wasm = readFileSync(process.env.LETTERING_WASM || join(__dirname, '../dist/site/assets/koharu-page.wasm'));
const { isDisplayLettering, DISPLAY_FONT, DISPLAY_POSTSCRIPT, setEditorCore } = runInNewContext(
  bundleFrontend(`export * from './local-typeset/display-lettering.js'; export { setEditorCore } from './local-typeset/wasm.js';`) + ';frontend',
  { TextEncoder, TextDecoder });
setEditorCore(new WebAssembly.Instance(new WebAssembly.Module(wasm), { canvas: { measure: () => 0 } }).exports);
const box = (right, bottom) => ({ left: 0, top: 0, right, bottom });
const source = box(.07, .24);
const column = { kind: 'dialogue', ja: '大発見！！', translation: 'bam', source, room: source };
const matches = (extra, width = 1000, height = 1500) => isDisplayLettering({ ...column, ...extra }, width, height);

test('display detection uses source pixels and Unicode glyph pitch, not the fitted room', () => {
  assert.ok(matches({ fontRole: 'normal', style: {}, room: box(.01, .01) }));
  assert.ok(matches({ source: box(.01, .01), layoutSource: source }));
  assert.ok(!matches({ layoutSource: box(.01, .01) }));
  assert.ok(matches({ source: box(.12, .042), ja: '雨…２!' }, 1000, 1000));
  assert.ok(!matches({ source: box(.12, .042), ja: '雨…２A!' }, 1000, 1000));
  assert.ok(matches({ source: box(.09, .07) }, 2000, 1000));
  assert.ok(!matches({ ja: 'あ'.repeat(15) }));
});

test('explicit SFX can be square but must still be large', () => {
  const square = box(.15, .1);
  assert.ok(!matches({ source: square }));
  for (const hint of [{ kind: 'free_text' }, { fontRole: 'sfx' }, { label: 1 }, { outlinedEffect: true }]) {
    assert.ok(matches({ ...hint, source: square }));
    assert.ok(!matches({ ...hint, source: box(.041, .2) }));
    assert.ok(!matches({ ...hint, source: box(.119, .07) }));
  }
});

test('a moved box keeps its display lettering', () => {
  assert.ok(matches({ roomEdited: true }));
});

test('balloons, edits, other roles and malformed geometry opt out', () => {
  for (const extra of [{ balloon: source }, { manual: true }, { shape: 'block' },
    { style: { bold: false } }, { fontRole: 'square' }, { fontRole: 'thought' }, { source: null },
    { layoutSource: box(NaN, .24) }, { source: box(1.2, .05) }, { source: { ...source, top: .6 } }]) {
    assert.ok(!matches(extra));
  }
  assert.ok(!matches({}, 0));
  assert.ok(!matches({}, 1000, Infinity));
});

// Use the real layout engine with an in-memory canvas and deterministic font availability.
const studio = bundleFrontend(`
  export { renderPage } from './local-typeset/lettering.js';
  export { preparePresetFonts, importUserFonts } from './local-typeset/preset-fonts.js';
`);
function renderer(installed) {
  return runInNewContext(studio + ';frontend', {
    TextEncoder, TextDecoder, Event, window: { location: { hostname: 'localhost' }, dataLayer: [] },
    fetch: () => new Response(wasm, { headers: { 'Content-Type': 'application/wasm' } }),
    createImageBitmap: async image => ({ ...image, close() {} }),
    FontFace: class {
      constructor(family, src) { this.family = family; this.src = src; }
      async load() {
        if (this.family === DISPLAY_FONT && typeof this.src === 'string' &&
            (!installed || !this.src.includes(`local("${DISPLAY_POSTSCRIPT}")`))) throw Error('missing');
        return this;
      }
    },
    document: { fonts: new Set(), addEventListener() {}, createElement() {
      const canvas = { getContext: () => ctx, strokes: [] };
      const ctx = { canvas, save() {}, restore() {}, fillRect() {}, drawImage() {}, translate() {}, fillText() {},
        strokeText(text) { canvas.strokes.push([text, this.lineWidth, this.strokeStyle, this.font]); },
        measureText(text) {
          const size = parseFloat(this.font.match(/([\d.]+)px/)[1]);
          const width = text.length * size / 2;
          return { width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width,
            actualBoundingBoxAscent: size / 2, actualBoundingBoxDescent: size / 2 };
        },
      };
      return canvas;
    } },
  });
}

test('Studio and editable PSD layers agree on display font, case and final-size white stroke', async () => {
  for (const mode of ['local', 'missing', 'imported']) {
    const api = renderer(mode === 'local');
    assert.equal((await api.preparePresetFonts()).length, 4);
    if (mode === 'imported') {
      await api.importUserFonts([{ name: `${DISPLAY_FONT}.ttf`, size: 1, arrayBuffer: async () => new ArrayBuffer(1) }]);
    }
    for (const [kind, width] of [['dialogue', 1000], ['free_text', 300], ['free_text', 3000]]) {
      const entry = { ...column, kind };
      const input = { image: { width, height: width * 1.5 }, entries: [entry], language: 'vi', cleanupStrategy: 'koharu' };
      const { preview, children } = await api.renderPage(input, 'Arial', true);
      const layer = children.at(-1).children[0];
      const style = layer.text.style;
      const stroke = Math.max(2, Math.min(12, style.fontSize * .16));
      const fallback = mode === 'missing';
      assert.equal(style.font.name, fallback ? 'ArialMT' : DISPLAY_POSTSCRIPT);
      assert.equal(style.fauxBold, fallback);
      assert.deepEqual(Object.values(style.fillColor), [0, 0, 0]);
      assert.equal(layer.text.text, 'BAM');
      assert.equal(layer.effects.stroke[0].size.value, stroke);
      assert.deepEqual(Object.values(layer.effects.stroke[0].color), [255, 255, 255]);
      assert.deepEqual(preview.strokes, layer.canvas.strokes);
      assert.deepEqual(preview.strokes[0].slice(0, 3), ['BAM', stroke, 'rgb(255,255,255)']);
      assert.equal(preview.strokes[0][3].startsWith('bold '), fallback);
      assert.deepEqual(entry, { ...column, kind });
    }
  }
});

test('explicit page or entry font bypasses automatic display lettering', async () => {
  const api = renderer(true);
  const input = { image: { width: 1000, height: 1500 }, entries: [column], language: 'en' };
  const page = await api.renderPage(input, 'Custom', true);
  assert.equal(page.children.at(-1).children[0].text.style.font.name, 'Custom');
  const styled = { ...column, style: { font: 'Manual', stroke: 1 } };
  const result = await api.renderPage({ ...input, entries: [styled] }, 'Arial', true);
  const layer = result.children.at(-1).children[0];
  assert.equal(layer.text.style.font.name, 'Manual');
  assert.equal(layer.text.text, 'bam');
  assert.equal(layer.effects.stroke[0].size.value, 1);
});
