const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const wasm = readFileSync(process.env.LETTERING_WASM || join(__dirname, '../dist/site/assets/koharu-page.wasm'));
const DISPLAY_FONT = '000 ObelixPro TB';
const DISPLAY_POSTSCRIPT = '000ObelixProTB';
const box = (right, bottom) => ({ left: 0, top: 0, right, bottom });
const source = box(.07, .24);
const column = { kind: 'dialogue', ja: '大発見！！', translation: 'bam', source, room: source };

// Use the real layout engine with an in-memory canvas and deterministic font availability.
const studio = bundleFrontend(`
  export { renderPage } from './local-typeset/lettering.js';
  export { preparePresetFonts, importUserFonts } from './local-typeset/preset-fonts.js';
`);
function renderer(installed, { system = [], missing = [], web = [] } = {}) {
  const fonts = Object.assign(new Set(), { load: async font => web.filter(family => font.includes(`"${family}"`)) });
  return runInNewContext(studio + ';frontend', {
    __lilyzonoSystemFonts: system, TextEncoder, TextDecoder, Event, setTimeout, window: { location: { hostname: 'localhost' } },
    fetch: () => new Response(wasm, { headers: { 'Content-Type': 'application/wasm' } }),
    createImageBitmap: async image => ({ ...image, close() {} }),
    FontFace: class {
      constructor(family, src) { this.family = family; this.src = src; }
      async load() {
        if (missing.includes(this.family) && typeof this.src === 'string') throw Error('missing');
        if (this.family === DISPLAY_FONT && typeof this.src === 'string' &&
            (!installed || !this.src.includes(`local("${DISPLAY_POSTSCRIPT}")`))) throw Error('missing');
        return this;
      }
    },
    document: { fonts, addEventListener() {}, createElement() {
      const canvas = { getContext: () => ctx, strokes: [] };
      const ctx = { canvas, save() {}, restore() {}, fillRect() {}, drawImage() {}, translate() {}, fillText() {},
        getImageData: (_x, _y, width, height) => ({ data: new Uint8ClampedArray(width * height * 4).fill(255), width, height }),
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
  const modes = {
    local: ['000 ObelixPro TB', DISPLAY_POSTSCRIPT],
    imported: ['000 ObelixPro TB', DISPLAY_POSTSCRIPT],
    renamed: ['000 Obelix Pro', '000 Obelix Pro'],
    missing: ['Bangers', 'Bangers-Regular'],
    offline: ['Arial', 'ArialMT'],
  };
  for (const [mode, [family, postscript]] of Object.entries(modes)) {
    const api = renderer(mode === 'local', {
      system: mode === 'renamed' ? ['Arial', '000 Obelix Pro'] : [], web: mode === 'offline' ? [] : ['Bangers'],
    });
    assert.equal((await api.preparePresetFonts()).length, 5);
    if (mode === 'imported') {
      await api.importUserFonts([{ name: `${DISPLAY_FONT}.ttf`, size: 1, arrayBuffer: async () => new ArrayBuffer(1) }]);
    }
    for (const [kind, width] of [['dialogue', 1000], ['free_text', 300], ['free_text', 3000]]) {
      const entry = { ...column, kind };
      const input = { image: { width, height: width * 1.5 }, entries: [entry], language: 'vi', cleanupStrategy: 'koharu' };
      const { preview, children, fonts } = await api.renderPage(input, 'Arial', true);
      assert.equal(fonts[0], family);
      const layer = children.at(-1).children[0];
      const style = layer.text.style;
      const stroke = Math.max(2, Math.min(12, style.fontSize * .16));
      const fallback = mode === 'offline';
      assert.equal(style.font.name, postscript);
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

test('plain dialogue is drawn with the WildWords of this computer, whatever its name', async () => {
  const PROFILE_FONT = '000 WildWords2 TB';
  const place = box(.4, .2);
  const line = { kind: 'dialogue', ja: 'はい', translation: 'chào', source: place, room: place, balloon: place };
  const draw = async (api, language, entry = line) => {
    const page = await api.renderPage({ image: { width: 1000, height: 1500 }, entries: [entry], language }, 'Arial', true);
    const { style } = page.children.at(-1).children[0].text;
    return [page.fonts[0], style.font.name];
  };
  const missing = [PROFILE_FONT];
  for (const language of ['vi', 'en', 'fr']) {
    assert.deepEqual(await draw(renderer(true, { missing, system: ['Arial', '000 Wildword'] }), language), ['000 Wildword', '000 Wildword']);
    assert.deepEqual(await draw(renderer(true, { system: ['000 Wildword'] }), language), [PROFILE_FONT, '000WildWords2TB-Roman']);
    // An entry that asks for the profile's font, as the presets do, gets the same one.
    assert.deepEqual(await draw(renderer(true, { missing, system: ['000 Wildword'] }), language,
      { ...line, style: { font: PROFILE_FONT } }), ['000 Wildword', '000 Wildword']);
    const api = renderer(true, { missing });
    const [fallback] = await draw(api, language);
    assert.equal(fallback, language === 'vi' ? 'Shantell Sans' : 'Comic Neue');
    // A file added in Studio counts at once.
    await api.importUserFonts([{ name: '000 WildWords TB.ttf', size: 1, arrayBuffer: async () => new ArrayBuffer(1) }]);
    assert.deepEqual(await draw(api, language), ['000 WildWords TB', '000 WildWords TB']);
  }
  assert.equal(line.style, undefined);
});

test('a small effect is drawn in Bangers in every language when its own font is missing', async () => {
  const place = box(.05, .03);
  const effect = { kind: 'free_text', ja: 'てへ', translation: 'hihi', source: place, room: place };
  for (const language of ['vi', 'en', 'fr']) {
    const input = { image: { width: 1000, height: 1500 }, entries: [effect], language };
    assert.equal((await renderer(true, { missing: ['MTO augie'], web: ['Bangers'] }).renderPage(input, 'Arial', true)).fonts[0], 'Bangers');
    assert.equal((await renderer(true, { web: ['Bangers'] }).renderPage(input, 'Arial', true)).fonts[0], 'MTO augie');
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
