const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('../helpers/bundle-frontend.cts');

const wasm = readFileSync(process.env.LETTERING_WASM || join(__dirname, '../../dist/site/assets/koharu-page.wasm'));
const DISPLAY_FONT = '000 ObelixPro TB';
const DISPLAY_POSTSCRIPT = '000ObelixProTB';
const box = (right, bottom) => ({ left: 0, top: 0, right, bottom });
const source = box(.07, .24);
const column = { kind: 'dialogue', ja: '大発見！！', translation: 'bam', source, room: source };

// Use the real layout engine with an in-memory canvas and deterministic font availability.
const studio = bundleFrontend(`
  export { renderPage } from './lettering/lettering.js';
  export { BUILTIN_VI_FONTS, preparePresetFonts, importUserFonts, withDialogueFont } from './lettering/preset-fonts.js';
`);
function renderer(installed, { system = [], missing = [], web = [], chosen = '' } = {}) {
  // Like a browser: a face of a style sheet is there only after load() asked for that weight and slant.
  const loaded = new Set();
  const face = font => font.replace(/[\d.]+px /, '').replace(/,.*/, '');
  const fonts = Object.assign(new Set(), { load: async font => {
    const found = web.filter(family => font.includes(`"${family}"`));
    await new Promise(resolve => setTimeout(resolve, 1));
    if (found.length) loaded.add(face(font));
    return found;
  } });
  const early = new Set();
  const use = font => {
    if (!loaded.has(face(font)) && ![...fonts].some(({ family }) => font.includes(`"${family}"`))) early.add(face(font));
  };
  const api = runInNewContext(studio + ';frontend', {
    __lilyzonoSystemFonts: system, localStorage: { getItem: key => key === 'lilyzono.lettering.font' ? chosen : null }, TextEncoder, TextDecoder, Event, setTimeout, window: { location: { hostname: 'localhost' } },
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
      const ctx = { canvas, save() {}, restore() {}, fillRect() {}, drawImage() {}, translate() {}, fillText() { use(this.font); },
        getImageData: (_x, _y, width, height) => ({ data: new Uint8ClampedArray(width * height * 4).fill(255), width, height }),
        strokeText(text) { canvas.strokes.push([text, this.lineWidth, this.strokeStyle, this.font]); },
        measureText(text) {
          use(this.font);
          const size = parseFloat(this.font.match(/([\d.]+)px/)[1]);
          const width = text.length * size / 2;
          return { width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width,
            actualBoundingBoxAscent: size / 2, actualBoundingBoxDescent: size / 2 };
        },
      };
      return canvas;
    } },
  });
  /** The fonts that letters were measured or drawn with before they were loaded, when a browser takes Arial. */
  const added = family => [...fonts].filter(font => font.family === family).map(({ src }) => typeof src === 'string' ? src : 'file');
  return { ...api, early, added };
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

test('artwork dialogue has the same contrasting stroke on the page and editable PSD layer', async () => {
  const api = renderer(true);
  const place = box(.35, .22);
  const line = { kind: 'dialogue', ja: 'はい', translation: 'Hi', source: place, room: place, balloon: place };
  const draw = async (change, style = {}) => {
    const entry = { ...line, ...change, style: { size: 20, font: 'Arial', ...style } };
    const input = { image: { width: 1000, height: 1500 }, entries: [entry], language: 'vi' };
    const flat = await api.renderPage(input, 'Arial');
    const { preview, children } = await api.renderPage(input, 'Arial', true);
    const layer = children.at(-1).children[0];
    assert.deepEqual(flat.preview.strokes, preview.strokes);
    assert.deepEqual(preview.strokes, layer.canvas.strokes);
    const effect = layer.effects?.stroke?.[0];
    if (!effect) { assert.equal(preview.strokes.length, 0); return null; }
    const color = Object.values(effect.color);
    assert.equal(preview.strokes[0][1], effect.size.value);
    assert.equal(preview.strokes[0][2], `rgb(${color.join(',')})`);
    return [effect.size.value, color];
  };
  assert.equal(await draw({}), null);
  assert.deepEqual(await draw({ onArtwork: true }), [4.4, [255, 255, 255]]);
  assert.deepEqual(await draw({ fontRole: 'sfx' }, { fill: [255, 255, 255] }), [4.4, [0, 0, 0]]);
  assert.deepEqual(await draw({ kind: 'free_text' }, { fill: [255, 255, 255] }), [5, [0, 0, 0]]);
  assert.deepEqual(await draw({ onArtwork: true }, { stroke: 1.5, strokeFill: [20, 30, 40] }), [1.5, [20, 30, 40]]);
  assert.equal(await draw({ onArtwork: true }, { stroke: 0 }), null);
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

test('the default font the user chose takes the place of WildWords in plain dialogue', async () => {
  const place = box(.4, .2);
  const line = { kind: 'dialogue', ja: 'はい', translation: 'chào', source: place, room: place, balloon: place };
  const draw = async (options, entry, language = 'vi') => {
    const api = renderer(true, { web: ['Patrick Hand', 'Bangers'], ...options });
    const input = { image: { width: 1000, height: 1500 }, entries: [entry], language };
    // The way a page translated in Studio is drawn too.
    const pages = [await api.renderPage(input, 'Arial', true), await api.renderPage({ ...input, cleanupStrategy: 'koharu' }, 'Arial', true)];
    return pages.map(page => `${page.fonts[0]}: ${page.children.at(-1).children[0].text.text}`);
  };
  for (const missing of [[], ['000 WildWords2 TB']]) {
    for (const language of ['vi', 'en']) {
      assert.deepEqual(await draw({ missing, chosen: 'Patrick Hand' }, line, language), Array(2).fill('Patrick Hand: CHÀO'));
      assert.deepEqual(await draw({ missing, chosen: 'My Hand', system: ['my hand'] }, line, language), Array(2).fill('my hand: CHÀO'));
    }
  }
  // A font that is no longer here counts as none, and other text keeps the font of its kind.
  assert.match((await draw({ chosen: 'Gone' }, line))[0], /^000 WildWords2 TB: /);
  assert.match((await draw({ chosen: 'Patrick Hand' }, { ...line, fontRole: 'thought' }))[0], /^000 AnimeAce3/);
  assert.match((await draw({ chosen: 'Patrick Hand' }, { ...line, style: { font: '000 WildWords2 TB' } }))[0], /^000 WildWords2 TB: /);
});

test('changing the default leaves other roles alone even when they share the old font', () => {
  const { withDialogueFont } = renderer(true);
  const from = '00 CE Scriptorama Markdown JF';
  const line = { kind: 'dialogue', style: { font: from } };
  const others = ['square', 'thought', 'sfx'].map(fontRole => ({ ...line, fontRole }));
  others.push({ ...line, kind: 'free_text' });
  assert.equal(withDialogueFont(others, from, 'Arial'), undefined);
  const changed = withDialogueFont([...others, line, { ...line, fontRole: 'normal' }], from, 'Arial');
  others.forEach((entry, i) => assert.equal(changed[i], entry));
  assert.equal(changed.at(-2).style.font, 'Arial');
  assert.equal(changed.at(-1).style.font, 'Arial');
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

test('every font of the list is loaded before a page is drawn with it, with WildWords or without', async () => {
  const place = box(.4, .2);
  const line = { kind: 'dialogue', ja: 'はい', translation: 'chào', source: place, room: place, balloon: place };
  const web = ['Patrick Hand', 'Pangolin', 'Be Vietnam Pro', 'Lora', 'Bangers'];
  const families = Array.from(renderer(true).BUILTIN_VI_FONTS).filter(family => family !== 'Arial');
  assert.equal(families.length, web.length + 2);
  const early = [];
  for (const missing of [[], ['000 WildWords2 TB']]) {
    for (const family of families) {
      for (const style of [{}, { bold: true }, { italic: true }, { bold: true, italic: true }]) {
        for (const [entry, pageFont] of [[{ ...line, style: { ...style, font: family } }, 'Arial'], [{ ...line, style }, family]]) {
          const api = renderer(true, { missing, web });
          const page = await api.renderPage({ image: { width: 1000, height: 1500 }, entries: [entry], language: 'en' }, pageFont);
          assert.deepEqual([...page.fonts], [family]);
          for (const font of api.early) early.push(`${font}, ${missing.length ? 'without' : 'with'} WildWords, page font ${pageFont}`);
        }
      }
    }
  }
  assert.deepEqual(early, []);
});

test('a font of the list that the user added as a file is not replaced by the one of the app', async () => {
  const place = box(.4, .2);
  const entry = { kind: 'dialogue', fontRole: 'normal', ja: 'はい', translation: 'yes', source: place, room: place, balloon: place };
  for (const family of ['Comic Neue', 'Shantell Sans']) {
    const api = renderer(true);
    await api.importUserFonts([{ name: `${family}.ttf`, size: 1, arrayBuffer: async () => new ArrayBuffer(1) }]);
    await api.renderPage({ image: { width: 1000, height: 1500 }, entries: [{ ...entry, style: { font: family } }], language: 'en' }, 'Arial');
    assert.deepEqual(api.added(family), ['file']);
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
