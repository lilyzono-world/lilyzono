const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const docs = join(__dirname, '../../dist/site');
const read = path => readFileSync(join(docs, path), 'utf8');

test('the offline cache includes the full static module graph without preloading translation runtimes', () => {
  const urls = JSON.parse(read('sw.js').match(/const PRECACHE_URLS = (\[[\s\S]*?\]);/)[1]);
  const entry = urls.find(path => path.startsWith('./assets/bundles/lilyzono-'));
  const visited = new Set();
  function check(path) {
    if (visited.has(path)) return;
    visited.add(path);
    assert.ok(urls.includes(path), `offline module missing: ${path}`);
    for (const [, name] of read(path).matchAll(/(?:from\s*|import\s*)["'](?:\.\.\/chunks\/|\.\/)([^"'/]+\.js)["']/g)) {
      check(`./assets/chunks/${name}`);
    }
  }
  check(entry);
  assert.ok(visited.size > 1);
  assert.ok(urls.every(path => !/\.wasm$|index-page-|\/wllama\//.test(path)));
});

test('the service worker takes over a page that asks for it', () => {
  const listeners = new Map();
  let claimed = 0;
  runInNewContext(read('sw.js'), {
    self: { clients: { claim: async () => { claimed++; } }, addEventListener: (name, fn) => listeners.set(name, fn) },
  });
  const waited = [];
  for (const data of ['other', 'claim']) listeners.get('message')({ data, waitUntil: promise => waited.push(promise) });
  assert.equal(claimed, 1);
  assert.equal(waited.length, 1);
});

test('the generated service worker keeps legacy redirects separate from the app shell', async () => {
  const source = read('sw.js');
  const precacheUrls = JSON.parse(source.match(/const PRECACHE_URLS = (\[[\s\S]*?\]);/)[1]);
  assert.ok(precacheUrls.includes('./index.html'));
  assert.ok(precacheUrls.every(path => !/\/read\/|studio-sample|sample-manga/.test(path)));

  const origin = 'https://lilyzono.example';
  const listeners = new Map();
  const cached = new Map([['./index.html', 'precache shell']]);
  let online = true;
  runInNewContext(source, {
    URL,
    self: { location: { origin }, addEventListener: (name, fn) => listeners.set(name, fn) },
    caches: { open: async () => ({
      put: async (key, value) => cached.set(key, value),
      match: async key => cached.get(key),
    }) },
    fetch: async request => {
      if (!online) throw new Error('offline');
      return { ok: true, type: 'basic', clone: () => new URL(request.url).pathname };
    },
    Response: { error: () => 'offline miss' },
  });
  function navigate(path) {
    let response;
    listeners.get('fetch')({
      request: { url: origin + path, method: 'GET', mode: 'navigate' },
      respondWith: value => { response = value; },
    });
    return response;
  }
  online = false;
  assert.equal(await navigate('/'), 'precache shell');
  assert.equal(await navigate('/read/'), 'offline miss');
  online = true;
  await navigate('/index.html');
  await navigate('/read/?from=hero');
  online = false;
  assert.equal(await navigate('/'), '/index.html');
  assert.equal(await navigate('/read/'), '/read/');
  assert.equal(await navigate('/missing/'), 'offline miss');
});
