const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { stripTypes } = require('../tools/strip_types.ts');

const origin = 'https://lilyzono.pages.dev';
const accessPath = '/__lilyzono_maintenance/access';
const key = 'a'.repeat(64);
const hash = createHash('sha256').update(key).digest('hex');
const persistentCookie = `__Host-lilyzono-maintenance=${key}; Path=/; Max-Age=34560000; Secure; HttpOnly; SameSite=Lax`;
const notice = 'Lilyzono đang bảo trì. Vui lòng quay lại sau.';
const routes = { include: ['/api/translate/*', '/app.js'], exclude: ['/api/health'] };
const accessScript = stripTypes(resolve(__dirname, '../deploy/maintenance/access.ts'));
const unexpected = () => assert.fail('Request reached the wrong handler');

async function send(path, init, { next = unexpected, asset = unexpected } = {}) {
  const { maintenance } = await import('../deploy/maintenance/gate.ts');
  return maintenance(hash, routes, accessScript)({ request: new Request(origin + path, init), next, env: { ASSETS: { fetch: asset } } });
}

function enroll(accessKey, requestOrigin = origin) {
  return send(accessPath, {
    method: 'POST',
    headers: { Origin: requestOrigin },
    body: new URLSearchParams({ key: accessKey }),
  });
}

test('guests receive the maintenance notice on pages, assets and API paths', async () => {
  for (const path of ['/', '/local-typeset', '/assets/lilyzono.js', '/api/translate/ja-en']) {
    const response = await send(path);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.ok((await response.text()).includes(notice));
  }
  const response = await send('/', { method: 'HEAD' });
  assert.equal(response.status, 503);
  assert.equal(await response.text(), '');
});

test('only enrollment using the correct code and same origin issues an access cookie', async () => {
  const form = await send(accessPath);
  assert.equal(form.status, 200);
  assert.equal(form.headers.get('Referrer-Policy'), 'same-origin');
  assert.ok((await form.text()).includes('type="password"'));

  const badKey = await enroll('b'.repeat(64));
  assert.equal(badKey.status, 403);
  assert.equal(badKey.headers.get('Set-Cookie'), null);
  const crossOrigin = await enroll(key, 'https://example.com');
  assert.equal(crossOrigin.status, 503);
  assert.equal(crossOrigin.headers.get('Set-Cookie'), null);

  const response = await enroll(key);
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('Location'), '/');
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('Set-Cookie'), persistentCookie);
});

test('an enrolled browser reaches the original app without caching its response', async () => {
  const cookie = (await enroll(key)).headers.get('Set-Cookie').split(';')[0];
  const response = await send('/assets/lilyzono.js', { headers: { Cookie: `other=value; ${cookie}` } },
    { asset: () => new Response('original asset', { headers: { 'Content-Type': 'application/javascript' } }) });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Type'), 'application/javascript');
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(response.headers.get('Set-Cookie'), null);
  assert.equal(await response.text(), 'original asset');

  const init = { headers: { Cookie: cookie } };
  const home = await send('/', init, { asset: () => new Response('original home') });
  assert.equal(home.headers.get('Set-Cookie'), persistentCookie);
  const api = await send('/api/translate/ja-en', init, { next: () => new Response('original API') });
  assert.equal(await api.text(), 'original API');
  const excluded = await send('/api/health', init, { asset: () => new Response('excluded asset') });
  assert.equal(await excluded.text(), 'excluded asset');
  const retired = await send('/app.js', init, { next: () => new Response(null, { status: 404 }) });
  assert.equal(retired.status, 404);

  const forged = await send('/', { headers: { Cookie: cookie.replace(key, 'b'.repeat(64)) } });
  assert.equal(forged.status, 503);
});

test('the access page takes the key out of the address and sends it only when it is well formed', async () => {
  const html = await (await send(accessPath)).text();
  const script = /<script nonce="[^"]+">([\s\S]*)<\/script>/.exec(html)[1];
  const open = (hashText) => {
    const input = { value: '' };
    const calls = [];
    runInNewContext(script, {
      location: { hash: hashText, pathname: accessPath },
      history: { replaceState: (_state, _title, url) => calls.push(url) },
      document: { getElementById: () => input, querySelector: () => ({ requestSubmit: () => calls.push('submit') }) },
    });
    return { value: input.value, calls };
  };
  assert.deepEqual(open(`#${key}`), { value: key, calls: [accessPath, 'submit'] });
  assert.deepEqual(open('#wrong'), { value: '', calls: [accessPath] });
  assert.deepEqual(open(''), { value: '', calls: [] });
});
