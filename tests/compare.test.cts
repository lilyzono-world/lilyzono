const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const bundle = bundleFrontend(`
  export { splitAfterKey, splitInView } from './local-typeset/compare-view.js';
  export { comparePicture, comparePlan } from './local-typeset/compare-picture.js';
`);
const { splitAfterKey, splitInView, comparePlan } = runInNewContext(`${bundle}; frontend`);
const plain = value => JSON.parse(JSON.stringify(value));

test('arrow keys move the divider within the page, and other keys are left alone', () => {
  assert.equal(splitAfterKey(50, 'ArrowLeft'), 49);
  assert.equal(splitAfterKey(50, 'ArrowRight', true), 60);
  assert.equal(splitAfterKey(3, 'ArrowLeft', true), 0);
  assert.equal(splitAfterKey(99.5, 'ArrowRight'), 100);
  assert.equal(splitAfterKey(33.3, 'Home'), 0);
  assert.equal(splitAfterKey(33.3, 'End'), 100);
  // These scroll the page and change pages.
  for (const key of ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Enter', ' ']) assert.equal(splitAfterKey(50, key), undefined);
});

test('the divider stays on the visible part of a zoomed page', () => {
  const canvas = { left: 100, right: 1100 };
  const clear = { left: 160, right: 1040 };
  // The whole page is in view: every position can be seen.
  for (const percent of [0, 50, 100]) assert.equal(splitInView(percent, { left: 300, right: 800 }, canvas, clear), percent);
  // Four times as wide as the view, scrolled to its middle and then to its ends.
  const page = left => ({ left, right: left + 4000 });
  assert.equal(splitInView(50, page(-1400), canvas, clear), 50);
  assert.equal(splitInView(10, page(-1400), canvas, clear), 39);
  assert.equal(splitInView(90, page(-1400), canvas, clear), 61);
  assert.equal(splitInView(0, page(100), canvas, clear), 0);
  assert.equal(splitInView(100, page(-2900), canvas, clear), 100);
  // A page that is not laid out yet, or scrolled out of view, changes nothing.
  assert.equal(splitInView(30, { left: 0, right: 0 }, canvas, clear), 30);
  assert.equal(splitInView(30, { left: 2000, right: 3000 }, canvas, clear), 30);
});

test('a comparison picture keeps both pages at full size', () => {
  assert.deepEqual(plain(comparePlan(1200, 1800, 'side', 30)), {
    width: 2420, height: 1800, original: 1200, result: { from: 0, at: 1220 }, strip: { left: 1200, width: 20 },
  });
  assert.deepEqual(plain(comparePlan(1200, 1800, 'split', 30)), {
    width: 1200, height: 1800, original: 360, result: { from: 360, at: 360 }, strip: { left: 357, width: 6 },
  });
});

function picture(sizes, layout, percent) {
  const drawn = [];
  let closed = 0;
  const context = {
    drawImage: (page, ...box) => drawn.push([page.name, ...box]),
    fillRect: (...box) => drawn.push(['fill', ...box]),
  };
  const { comparePicture } = runInNewContext(`${bundle}; frontend`, {
    createImageBitmap: async name => ({ name, width: sizes[name][0], height: sizes[name][1], close() { closed++; } }),
    document: { createElement: () => ({ getContext: () => context }) },
  });
  return comparePicture('raw', 'done', layout, percent).then(canvas => ({ canvas, drawn }), error => ({ error }))
    .then(result => ({ ...result, closed }));
}

test('each side of a comparison picture is drawn from one page only', async () => {
  const sizes = { raw: [900, 1200], done: [900, 1200] };
  const split = await picture(sizes, 'split', 40);
  assert.deepEqual([split.canvas.width, split.canvas.height, split.closed], [900, 1200, 2]);
  assert.deepEqual(split.drawn.filter(([name]) => name !== 'fill'), [
    ['raw', 0, 0, 360, 1200, 0, 0, 360, 1200],
    ['done', 360, 0, 540, 1200, 360, 0, 540, 1200],
  ]);
  // At the edges only one page is left to draw.
  assert.deepEqual((await picture(sizes, 'split', 0)).drawn.map(([name]) => name).filter(name => name !== 'fill'), ['done']);
  assert.deepEqual((await picture(sizes, 'split', 100)).drawn.map(([name]) => name).filter(name => name !== 'fill'), ['raw']);
});

test('pages that cannot be compared fail with a reason', async () => {
  const other = await picture({ raw: [900, 1200], done: [900, 1201] }, 'side', 50);
  assert.match(other.error.message, /khác kích thước/);
  const large = await picture({ raw: [12_000, 12_000], done: [12_000, 12_000] }, 'side', 50);
  assert.match(large.error.message, /quá lớn/);
  assert.equal(large.closed, 2);
  // One page of that size still fits.
  assert.equal((await picture({ raw: [12_000, 12_000], done: [12_000, 12_000] }, 'split', 50)).canvas.width, 12_000);
});
