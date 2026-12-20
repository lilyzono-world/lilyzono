const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const bundle = bundleFrontend("export * from './local-typeset/window-follow.ts';");

function load(reply) {
  const calls = [];
  const api = runInNewContext(bundle + ';frontend', {
    URLSearchParams, Uint8ClampedArray,
    ImageData: class { constructor(data, width, height) { Object.assign(this, { data, width, height }); } },
    fetch: async (url, options) => {
      calls.push([options.method, url.replace('https://lilyzono-windows.localhost', ''), options.body]);
      return reply;
    },
  });
  return { api, calls };
}

test('requests carry the session and job, and pictures their size', async () => {
  const pixels = new Response(new Uint8Array(8), { headers: { 'X-Width': '2', 'X-Height': '1' } });
  const a = load(pixels);
  const image = await a.api.framePicture(3, 9);
  assert.deepEqual([image.width, image.height, image.data.length], [2, 1, 8]);
  const b = load(Response.json({}));
  await b.api.showCompanion('en');
  await b.api.reportStep(4, 1, 'translating', '2/5');
  await b.api.finishFrame(4, 1, image);
  await b.api.finishFrame(4, 2);
  await b.api.failFrame(4, 3, 'no network');
  assert.deepEqual([...a.calls, ...b.calls].map(([method, url]) => `${method} ${url}`), [
    'GET /frame?session=3&job=9', 'POST /companion?lang=en', 'POST /report?session=4&job=1&step=translating',
    'POST /finish?session=4&job=1', 'POST /finish?session=4&job=2', 'POST /fail?session=4&job=3',
  ]);
  assert.deepEqual(b.calls.map(([, , body]) => body), [undefined, '2/5', image.data, undefined, 'no network']);
});

test('a refused request is an error with its reason', async () => {
  const { api } = load(new Response('The window has moved on', { status: 410 }));
  await assert.rejects(api.framePicture(7, 1), /410: The window has moved on/);
});
