const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const bundle = bundleFrontend(`
  export { splitAfterKey, splitInView } from './local-typeset/compare-view.js';
`);
const { splitAfterKey, splitInView } = runInNewContext(`${bundle}; frontend`);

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
