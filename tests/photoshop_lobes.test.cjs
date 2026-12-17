const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cjs');

const { balloonLobe } = runInNewContext(
  `${bundleFrontend("export { balloonLobe } from './photoshop-lobes.js';")}; frontend`,
);

const width = 240;
const height = 180;
const ellipse = (x, y, cx, cy, rx, ry) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;

function maskFor(inside) {
  return Uint8Array.from({ length: width * height }, (_, i) =>
    inside(i % width, Math.floor(i / width)) ? 2 : 255);
}

test('uneven diagonal lobes use their own cores and leave space between text blocks', () => {
  const large = { left: 96, top: 83, right: 125, bottom: 125 };
  const small = { left: 140, top: 53, right: 166, bottom: 91 };
  const mask = maskFor((x, y) => ellipse(x, y, 85, 110, 44, 53) ||
    ellipse(x, y, 163, 68, 33, 37) || (x >= 113 && x <= 151 && Math.abs(y - (153 - x / 2)) < 8));

  const first = balloonLobe(mask, width, height, 0, 0, large, [small]);
  const second = balloonLobe(mask, width, height, 0, 0, small, [large]);
  assert.ok(first && second);
  assert.ok(Math.hypot(first.x - 85, first.y - 110) <= 6, JSON.stringify([first.x, first.y]));
  assert.ok(Math.hypot(second.x - 163, second.y - 68) <= 6, JSON.stringify([second.x, second.y]));

  const secondRows = new Map(second.rows.map(([y, left, right]) => [y, [left, right]]));
  for (const [y, left, right] of first.rows) {
    const other = secondRows.get(y);
    if (other) assert.ok(right <= other[0] || other[1] <= left);
  }
});

test('two source regions inside one broad oval do not imply a neck', () => {
  const source = { left: 82, top: 66, right: 109, bottom: 109 };
  const peer = { left: 124, top: 66, right: 153, bottom: 109 };
  const mask = maskFor((x, y) => ellipse(x, y, 116, 90, 80, 52));
  assert.equal(balloonLobe(mask, width, height, 0, 0, source, [peer]), null);
});
