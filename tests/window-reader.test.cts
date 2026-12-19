const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const bundle = bundleFrontend(`export { WindowFrames } from './raw/window-frames.js';`);
const { WindowFrames } = runInNewContext(`${bundle}\nfrontend`, { AbortController });

test('wait for a stable window and translate a stationary selection only once', () => {
  const queue = new WindowFrames();
  assert.equal(queue.sample(true, 0), undefined);
  assert.equal(queue.sample(true, 180), undefined);
  assert.equal(queue.sample(false, 300), undefined);
  const signal = queue.sample(false, 430);
  assert.equal(signal.aborted, false);
  queue.finish(signal);
  assert.equal(queue.sample(false, 30430), undefined);
});

test('scroll invalidates old work and keeps only the latest stable frame', () => {
  const queue = new WindowFrames();
  queue.sample(true, 0);
  const old = queue.sample(false, 250);
  for (const now of [300, 430, 580]) assert.equal(queue.sample(true, now), undefined);
  assert.equal(old.aborted, true);
  assert.equal(queue.sample(false, 900), undefined);
  queue.finish(old);
  const latest = queue.sample(false, 1000);
  assert.equal(latest.aborted, false);
  queue.reset();
  assert.equal(latest.aborted, true);
  queue.finish(latest);
  assert.equal(queue.sample(false, 4000), undefined);
});
