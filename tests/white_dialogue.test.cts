const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loadFrontend } = require('./helpers/frontend-harness.cts');

test('white dialogue cleanup keeps a curved outline that grazes the detector box', () => {
  const { app } = loadFrontend();
  const width = 48, height = 80;
  const pixels = new Uint8ClampedArray(width * height * 4).fill(255);
  const at = (x, y) => (y * width + x) * 4;
  const draw = (x, y, gray) => pixels.fill(gray, at(x, y), at(x, y) + 3);
  const border = [];
  for (let y = 0; y < 38; y++) {
    const x = Math.min(y, 38 - y, 14);
    draw(x, y, 20);
    border.push([x, y]);
  }
  const text = [];
  for (const top of [18, 34, 50]) {
    for (let y = top; y < top + 8; y++) {
      for (const x of [23, 24, 27, 28]) {
        draw(x, y, 60);
        text.push([x, y]);
      }
      draw(22, y, 237);
      text.push([22, y]);
    }
  }
  draw(22, 27, 235); // faint detached edge next to a glyph
  draw(35, 61, 225); // distant texture inside the detection
  draw(42, 45, 0); // outside the detection
  const mask = app.whiteDialogueInkMask(pixels, width, height, { left: 12, top: 10, right: 36, bottom: 66 });
  assert.ok(mask);
  for (const [x, y] of text) assert.equal(mask[at(x, y) + 3], 255);
  for (const [x, y] of border) assert.equal(mask[at(x, y) + 3], 0);
  assert.equal(mask[at(22, 27) + 3], 255);
  assert.equal(mask[at(35, 61) + 3], 0);
  assert.equal(mask[at(42, 45) + 3], 0);
});

test('white dialogue cleanup defers when a stroke connected to outside artwork crosses the text center', () => {
  const { app } = loadFrontend();
  const width = 56, height = 44;
  const pixels = new Uint8ClampedArray(width * height * 4).fill(255);
  const draw = (x, y) => {
    const at = (y * width + x) * 4;
    pixels.fill(0, at, at + 3);
  };
  for (let x = 0; x < width; x++) draw(x, 24);
  for (let y = 10; y <= 17; y++) draw(27, y);
  assert.equal(app.whiteDialogueInkMask(pixels, width, height, { left: 16, top: 8, right: 39, bottom: 38 }), null);
});
