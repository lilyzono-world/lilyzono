const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cjs');

const api = runInNewContext(bundleFrontend("export * from './translation/highres-artwork.js';") + '\nfrontend', {});
const box = (left, top, right, bottom) => ({ left, top, right, bottom });

test('a panel stroke continuing outside a mask survives while isolated glyph ink stays masked', () => {
  const width = 80, height = 60;
  const image = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let x = 3; x < 77; x++) image.fill(0, (30 * width + x) * 4, (30 * width + x) * 4 + 3);
  for (let y = 19; y < 25; y++) image.fill(0, (y * width + 41) * 4, (y * width + 41) * 4 + 3);
  const mask = { box: box(30, 15, 50, 35), pixels: new Uint8Array(400).fill(255) };
  api.protectConnectedArtwork(mask, image, width, height);
  assert.equal(mask.pixels[(30 - 15) * 20 + 11], 0);
  assert.equal(mask.pixels[(32 - 15) * 20 + 11], 0);
  assert.equal(mask.pixels[(22 - 15) * 20 + 11], 255);
  mask.pixels.fill(255);
  const glyph = { box: box(40, 29, 43, 32), pixels: new Uint8Array(9).fill(255) };
  api.protectConnectedArtwork(mask, image, width, height, glyph);
  assert.equal(mask.pixels[(30 - 15) * 20 + 11], 255, 'keep confirmed glyph in the erase mask');
  assert.equal(mask.pixels[(30 - 15) * 20 + 8], 0, 'protect connected ink outside the glyph');
});

test('small islands of artwork separated from a horizontal SFX are excluded before dilation', () => {
  const mask = { box: box(0, 0, 190, 40), pixels: new Uint8Array(190 * 40) };
  for (let y = 0; y < 30; y++) {
    mask.pixels.fill(255, y * 190 + 5, y * 190 + 35);
    mask.pixels.fill(255, y * 190 + 44, y * 190 + 75);
  }
  for (let y = 22; y < 35; y++) mask.pixels.fill(255, y * 190 + 142, y * 190 + 172);
  api.trimDetachedEffectInk(mask, mask.box);
  assert.equal(mask.pixels[23 * 190 + 15], 255);
  assert.equal(mask.pixels[23 * 190 + 55], 255);
  assert.equal(mask.pixels[23 * 190 + 150], 0);
});

test('a broad SFX retains edge glyphs and nearby marks while removing isolated artwork from its mask', () => {
  const w = 180, h = 150;
  const mask = { box: box(0, 0, w, h), pixels: new Uint8Array(w * h) };
  const seed = (left, top, right, bottom) => {
    for (let y = top; y < bottom; y++) mask.pixels.fill(255, y * w + left, y * w + right);
  };
  seed(2, 0, 41, 47);
  seed(105, 78, 145, 133);
  seed(113, 67, 121, 73);
  seed(70, 21, 86, 45);
  api.trimLargeEffectIslands(mask, 300, 400);
  assert.equal(mask.pixels[20], 255);
  assert.equal(mask.pixels[100 * w + 125], 255);
  assert.equal(mask.pixels[70 * w + 118], 255);
  assert.equal(mask.pixels[30 * w + 77], 0);
});

test('white counters of a hollow SFX are included without covering open paper or enclosed linework', () => {
  const w = 72, h = 40;
  const pixels = new Uint8Array(w * h);
  const rgba = new Uint8ClampedArray(w * h * 4).fill(255);
  const ring = (x, y) => {
    for (let j = y; j <= y + 9; j++) for (let i = x; i <= x + 9; i++) {
      if (i === x || i === x + 9 || j === y || j === y + 9) pixels[j * w + i] = 255;
    }
  };
  ring(8, 12);
  ring(24, 12);
  ring(40, 12);
  pixels[12 * w + 28] = 0;
  for (let y = 14; y <= 19; y++) rgba.fill(0, (y * w + 43) * 4, (y * w + 47) * 4);
  api.fillOutlinedCounters({ box: box(0, 0, w, h), pixels }, rgba, w);
  assert.equal(pixels[15 * w + 12], 255);
  assert.equal(pixels[15 * w + 28], 0);
  assert.equal(pixels[15 * w + 45], 0);
});
