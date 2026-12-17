const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');
const context = {};
runInNewContext(bundleFrontend("export { chooseVisionThreads } from './translation/vision-runtime.js';"), context);
const choose = context.frontend.chooseVisionThreads;
test('vision threads scale with CPU capacity while reserving resources for the reader', () => {
  assert.equal(choose({ cores: 16, memory: 8, isolated: true }), 8);
  assert.equal(choose({ cores: 8, memory: 8, isolated: true }), 6);
  assert.equal(choose({ cores: 4, memory: 8, isolated: true }), 2);
  assert.equal(choose({ cores: 8, memory: 4, isolated: true }), 2);
});
test('unsupported isolation and safe retry retain single-thread inference', () => {
  assert.equal(choose({ cores: 16 }), 1);
  assert.equal(choose({ cores: 16, isolated: true, safe: true }), 1);
  assert.equal(choose({ cores: NaN, isolated: true }), 1);
});
