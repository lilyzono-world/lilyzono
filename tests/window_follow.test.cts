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

test('requests carry the window, area, session and job, and pictures their size', async () => {
  const pixels = new Response(new Uint8Array(8), { headers: { 'X-Width': '2', 'X-Height': '1' } });
  const a = load(pixels);
  const image = await a.api.framePicture(3, 9);
  assert.deepEqual([image.width, image.height, image.data.length], [2, 1, 8]);
  const b = load(Response.json({ session: 4 }));
  assert.equal(await b.api.followWindow(7, [0, 0.25], [1, 0.5]), 4);
  const c = load(Response.json({ shown: true }));
  assert.equal(await c.api.finishFrame(4, 1, image), true);
  assert.deepEqual([...a.calls, ...b.calls, ...c.calls].map(([method, url]) => `${method} ${url}`), [
    'GET /frame?session=3&job=9', 'POST /follow?id=7&x0=0&y0=0.25&x1=1&y1=0.5', 'POST /finish?session=4&job=1',
  ]);
  assert.equal(c.calls[0][2], image.data);
});

test('a refused request is an error with its reason', async () => {
  const { api } = load(new Response('The window is closed', { status: 410 }));
  await assert.rejects(api.windowPicture(7), /410: The window is closed/);
});
