const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const code = bundleFrontend('export { onRequest } from "../functions/api/translate/_middleware.ts";');
const hostname = 'lilyzono.pages.dev';
const origin = `https://${hostname}`;
const valid = { success: true, hostname, action: 'translate' };

async function check({ token = 'sample', secret = 'fixture', result = valid, offline = false } = {}) {
  const calls = [];
  const { onRequest } = runInNewContext(`${code}; frontend`, {
    URL, URLSearchParams, Response, AbortSignal,
    fetch: async (url, options) => {
      calls.push([url, options.method, Object.fromEntries(options.body)]);
      if (offline) throw new Error('Unavailable');
      return Response.json(result);
    },
  });
  const request = new Request(`${origin}/api/translate/ja-en`, {
    method: 'POST', headers: { origin, 'cf-turnstile-response': token }, body: 'private image',
  });
  const response = await onRequest({ request, env: { TURNSTILE_SECRET_KEY: secret },
    next: () => new Response('translation handler') });
  return { calls, status: response.status, body: await response.text(), readImage: request.bodyUsed };
}

test('server translation rejects missing configuration and bad tokens before processing images', async () => {
  for (const [options, status] of [[{ secret: '' }, 503], [{ token: '' }, 403], [{ token: 'a'.repeat(2049) }, 403]]) {
    const r = await check(options);
    assert.equal(r.status, status);
    assert.equal(r.readImage, false);
    assert.equal(r.calls.length, 0);
  }
  for (const result of [{ success: false }, { ...valid, action: 'other' }, { ...valid, hostname: 'other.example' }]) {
    assert.equal((await check({ result })).status, 403);
  }
  assert.equal((await check({ offline: true })).status, 503);
});

test('translation middleware verifies only the token and passes the untouched request onward', async () => {
  const r = await check();
  assert.equal(r.body, 'translation handler');
  assert.equal(r.readImage, false);
  assert.deepEqual(r.calls, [['https://challenges.cloudflare.com/turnstile/v0/siteverify', 'POST', { secret: 'fixture', response: 'sample' }]]);
});
