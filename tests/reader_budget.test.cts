const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { transformSync } = require('esbuild');
const readerCore = new WebAssembly.Instance(
  new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/reader-core.wasm'))),
  {},
).exports;
const readerWasmStub = {
  requireReaderCore: () => readerCore,
  loadedReaderCore: () => readerCore,
  readerCore: async () => readerCore,
};
const wasmStub = {
  wasmU8: (core, ptr, len) => new Uint8Array(core.memory.buffer, ptr, len),
  wasmI32: (core, ptr, len) => new Int32Array(core.memory.buffer, ptr, len),
};

function load(name, context = {}) {
  const source = readFileSync(join(__dirname, '../frontend/raw', name), 'utf8');
  const { code } = transformSync(source, { loader: 'ts', format: 'cjs' });
  const module = { exports: {} };
  runInNewContext(code, { module, ...context });
  return module.exports;
}
const budget = load('reader-budget.ts');
const { readerBudget, readerDecodeWindow } = budget;
const input = Array.from({ length: 120 }, (_, i) => ({ image: new Blob([String(i)]), filename: `${i}.png` }));

test('budget accounts for measured pixels, not file size, and never drops visible strips or a spread', () => {
  const pages = input.map(page => ({ ...page, dimensions: { width: 2048, height: 2048 } }));
  const low = readerBudget(120, false, 2);
  assert.equal(low.prefetchOcr, false);
  assert.equal(readerBudget(120, true).prefetchOcr, false);
  assert.equal(readerBudget(120, false).prefetchOcr, true);
  assert.ok(readerBudget(8, false).radius > readerBudget(120, false).radius);
  assert.deepEqual([...readerDecodeWindow(pages, 60, new Set(), low)], [60, 61]);
  pages[60].dimensions.height = 12000;
  assert.deepEqual([...readerDecodeWindow(pages, 60, new Set([59]), low)], [60, 59]);
});

// Run the actual reader with fixed page geometry and instrumented local object URLs.
function fixture(memory) {
  const nodes = new Map(), active = new Map();
  let serial = 0, peak = 0, scroll = 0;
  function element() {
    const attrs = new Map(), handlers = new Map();
    return {
      children: [], style: { setProperty() {}, removeProperty() {} }, classList: { toggle() {} },
      addEventListener(type, fn) { handlers.set(type, fn); }, emit(type) { handlers.get(type)?.({}); },
      setAttribute(k, v) { attrs.set(k, v); }, getAttribute(k) { return attrs.get(k); },
      removeAttribute(k) { attrs.delete(k); if (k === 'src') this.src = ''; },
      append(...items) { this.children.push(...items); }, replaceChildren(...items) { this.children = items; },
      focus() {}, scrollIntoView() { if (attrs.has('data-page-index')) scroll = Number(attrs.get('data-page-index')); },
      getBoundingClientRect() {
        const top = (Number(attrs.get('data-page-index')) - scroll) * 1000;
        return { top, bottom: top + 1000 };
      },
    };
  }
  for (const id of ['chapter-reader', 'chapter-reader-heading', 'chapter-reader-pages', 'chapter-reader-jump',
    'chapter-reader-version', 'chapter-reader-retry', 'chapter-reader-fit', 'chapter-reader-lookahead']) nodes.set(id, element());
  const noop = () => {};
  const stubs = {
    byId: id => nodes.get(id), maybeById: id => nodes.get(id), onUiLanguageChange: noop,
    createTypesetSession: () => ({ reset: noop }), altWheelZoom: noop, attachTouchZoom: noop,
    saveChapterHistory: async () => {}, readerCacheSignature: noop, formatChapterTitle: noop,
    t: noop, tf: noop, readerText: noop, trackVisibleAppScreen: noop, setStatus: noop, trackFeatureUse: noop,
  };
  const window = { ...element(), innerHeight: 800, innerWidth: 1280 };
  const document = { ...element(), createElement: element, visibilityState: 'visible' };
  const fit = load('reader-fit.ts', {
    document,
    require: id => id === './reader-wasm.js' ? readerWasmStub : id === '../types/wasm.js' ? wasmStub : stubs,
  });
  const { createChapterReader } = load('reader.ts', {
    window, document, navigator: { deviceMemory: memory }, localStorage: { getItem: k => k.endsWith('layout') ? 'vertical' : null },
    Image: element, Option: element, setTimeout: noop, clearTimeout: noop,
    require: id => id === './reader-budget.js' ? budget : id === './reader-fit.js' ? fit :
      id === './reader-wasm.js' ? readerWasmStub :
      id === './page-turn.js' ? load('page-turn.ts') : stubs,
    URL: {
      createObjectURL(blob) {
        const url = `blob:${++serial}`;
        active.set(url, blob);
        peak = Math.max(peak, active.size);
        return url;
      },
      revokeObjectURL(url) { assert.ok(active.delete(url), 'each live URL is revoked once'); },
    },
  });
  const reader = createChapterReader();
  reader.open(input.length, { title: 'Local' });
  reader.setOriginals(input);
  reader.show(false);
  const picker = nodes.get('chapter-reader-jump');
  return { reader, active, window, document, peak: () => peak,
    figure: i => nodes.get('chapter-reader-pages').children[i],
    image(i) { return this.figure(i).children[0].children[0]; },
    jump(i) { picker.value = String(i); picker.emit('change'); },
  };
}

for (const [memory, limit] of [[2, 3], [undefined, 5]]) {
  test(`120 unmeasured pages: at most ${limit} attached originals, including rapid jumps`, () => {
    const env = fixture(memory);
    const first = env.image(0).src;
    for (let i = 0; i < input.length; i++) {
      const index = (i * 37) % input.length;
      env.jump(index);
      assert.equal(env.active.get(env.image(index).src), input[index].image);
    }
    assert.equal(env.peak(), limit);
    assert.equal(env.image(0).src, '');
    env.jump(0);
    assert.notEqual(env.image(0).src, first);
    assert.equal(env.active.get(env.image(0).src), input[0].image);
    env.reader.reset();
    assert.equal(env.active.size, 0);
  });
}

test('a late measurement above a jump preserves the target when native scroll anchoring is absent', () => {
  const env = fixture(2);
  env.jump(80);
  let offset = 0;
  env.figure(80).getBoundingClientRect = () => ({ top: offset, bottom: offset + 1000 });
  env.figure(79).children[0].style.setProperty = key => {
    if (key === '--reader-page-ratio') offset = 1500;
  };
  env.window.scrollBy = (_, delta) => { offset -= delta; };
  Object.assign(env.image(79), { naturalWidth: 800, naturalHeight: 3600 }).emit('load');
  assert.equal(offset, 0);
  assert.equal(env.active.get(env.image(80).src), input[80].image);
  env.reader.reset();
});

test('hiding sheds speculative images and print temporarily wakes the chapter without losing the current URL', () => {
  const env = fixture(2);
  env.jump(80);
  const url = env.image(80).src;
  env.document.visibilityState = 'hidden';
  env.document.emit('visibilitychange');
  assert.deepEqual([...env.active.keys()], [url]);
  env.document.visibilityState = 'visible';
  env.document.emit('visibilitychange');
  assert.equal(env.active.size, 3);
  env.window.emit('beforeprint');
  assert.equal(env.active.size, 120);
  env.window.emit('afterprint');
  assert.equal(env.active.size, 3);
  assert.equal(env.image(80).src, url);
  env.reader.reset();
  assert.equal(env.active.size, 0);
});
