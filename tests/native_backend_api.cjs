// Run against a local Lilyzono Native process; does not initialize/download models.
const assert = require('node:assert/strict');
(async () => {
  const url = 'http://127.0.0.1:16344';
  const health = await fetch(url + '/health', { headers: { Origin: 'https://lilyzono.pages.dev' } });
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('access-control-allow-origin'), 'https://lilyzono.pages.dev');
  assert.equal((await health.json()).protocol, 1);
  for (const Origin of ['null', 'https://evil.test', 'https://lilyzono.pages.dev.evil.test']) {
    assert.equal((await fetch(url + '/health', { headers: { Origin } })).status, 403);
  }
  const preflight = await fetch(url + '/layout', { method: 'OPTIONS', headers: { Origin: 'https://lilyzono.pages.dev', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-lilyzono-native' } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-private-network'), 'true');
  assert.equal((await fetch(url + '/layout', { method: 'POST', body: 'invalid' })).status, 403);
  const image = new FormData(); image.append('image', new Blob(['invalid']), 'page.png');
  const bad = await fetch(url + '/layout', { method: 'POST', headers: { 'X-Lilyzono-Native': '1' }, body: image });
  assert.equal(bad.status, 422);
  assert.ok((await bad.json()).error);
  const missing = await fetch(url + '/inpaint', { method: 'POST', headers: { 'X-Lilyzono-Native': '1' }, body: image });
  assert.equal(missing.status, 400);
  console.log('Native API: health, origin restrictions, preflight, custom header, invalid image and missing mask passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
