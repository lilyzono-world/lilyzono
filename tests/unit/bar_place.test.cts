const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('../helpers/bundle-frontend.cts');

const { barPlace } = runInNewContext(`${bundleFrontend("export { barPlace } from './editor/bar-place.js';")}; frontend`);
const place = (...args) => JSON.parse(JSON.stringify(barPlace(...args)));
const bar = { width: 600, height: 90 };

test('the bar goes under the box, or above it when there is no room below', () => {
  const board = { left: 50, top: 0, right: 1000, bottom: 800 };
  assert.deepEqual(place(bar, { left: 400, top: 100, right: 500, bottom: 200 }, board), { left: 150, top: 210 });
  assert.deepEqual(place(bar, { left: 400, top: 600, right: 500, bottom: 750 }, board), { left: 150, top: 500 });
  // Beside the left edge the bar stays clear of the tools.
  assert.deepEqual(place(bar, { left: 60, top: 100, right: 120, bottom: 200 }, board), { left: 60, top: 210 });
});

test('a board with no room above or below puts the bar beside the box', () => {
  const board = { left: 0, top: 0, right: 1000, bottom: 200 };
  assert.deepEqual(place(bar, { left: 100, top: 50, right: 200, bottom: 150 }, board), { left: 210, top: 55 });
  assert.deepEqual(place(bar, { left: 800, top: 50, right: 900, bottom: 150 }, board), { left: 190, top: 55 });
});

test('a bar that fits nowhere hides as few corners as it can', () => {
  const board = { left: 0, top: 0, right: 700, bottom: 260 };
  const tall = { left: 300, top: 20, right: 400, bottom: 240 };
  const { left, top } = place(bar, tall, board);
  assert.deepEqual({ left, top }, { left: 50, top: 85 });
  for (const y of [tall.top, tall.bottom]) assert.ok(y < top || y > top + bar.height);
});
