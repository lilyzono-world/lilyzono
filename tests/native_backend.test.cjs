const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cjs');
const code = bundleFrontend("export { nativeBackend } from './translation/native-backend.js';") + '\nfrontend';
const client = (fetch, search = '') => runInNewContext(code, { fetch, location: { search }, AbortSignal, Date });

test('native probing is lazy, bounded and shares simultaneous health checks', async () => {
  let calls = 0;
  const api = client(async (url, options) => {
    calls++;
    assert.equal(url, 'http://127.0.0.1:16344/health');
    assert.equal(options.credentials, 'omit');
    assert.ok(options.signal);
    return Response.json({ server: 'lilyzono-native', protocol: 1, revision: 'test' });
  });
  assert.equal(calls, 0);
  const results = await Promise.all([api.nativeBackend(), api.nativeBackend()]);
  assert.equal(calls, 1);
  assert.equal(results[0].revision, 'test');
});
test('missing or incompatible native service keeps browser processing available', async () => {
  for (const fetch of [async () => { throw Error('offline'); }, async () => Response.json({ server: 'other', protocol: 1 }), async () => new Response('', { status: 503 })]) {
    assert.equal(await client(fetch).nativeBackend(), null);
  }
});
test('explicit CPU and browser-only runs never send the image to native', async () => {
  for (const search of ['?cpu=1', '?native=0', '?test=1&cpu=1']) {
    let calls = 0;
    assert.equal(await client(async () => { calls++; }, search).nativeBackend(), null);
    assert.equal(calls, 0);
  }
});
