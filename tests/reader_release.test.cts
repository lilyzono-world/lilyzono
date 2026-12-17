const assert = require('node:assert/strict');
const { existsSync, readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const docs = join(__dirname, '../dist/site');
const read = path => readFileSync(join(docs, path), 'utf8');

test('Reader keeps one library and retires the sample route', () => {
  const main = read('index.html');
  const retired = read('read/index.html');
  assert.equal(main.match(/id="home-tab-library"/g)?.length, 1);
  assert.doesNotMatch(main, /Tủ minh họa|Đọc thử|reader_sample_open|shelf-grid|href="\/read\//i);
  assert.match(retired, /http-equiv="refresh" content="0; url=\/#library"/);
  assert.match(retired, /href="\/#library"/);
  assert.doesNotMatch(retired, /<script|<img/);
  assert.deepEqual(readdirSync(join(docs, 'read')), ['index.html']);
  assert.equal(existsSync(join(docs, 'read/img')), false);
  assert.doesNotMatch(main, /<link[^>]*pre(?:load|fetch)[^>]*studio-sample/i);
});

test('shipped reader starts from files, without a public catalog, chapter calls or AniList data', () => {
  const html = read('index.html');
  assert.match(html, /id="home-tab-local"[^>]+aria-selected="true"/);
  assert.match(html, /id="home-panel-local"[^>]+data-home-panel="local">/);
  assert.doesNotMatch(html, /id="(?:home-tab-official|official-detail-dialog|weekly-shelf|official-search-form|discovery-shelves)"/);
  assert.match(html, /id="scan-rights"/);
  assert.match(html, /id="scan-share"[^>]*disabled/);
  const blocked = /anilist\.co|api\.jikan\.moe|myanimelist\.net|\/api\/official\/chapters|shonenjumpplus\.com|mangaplus\.shueisha\.co\.jp/i;
  assert.doesNotMatch(html, blocked);
  for (const dir of ['assets/bundles', 'assets/chunks']) {
    for (const name of readdirSync(join(docs, dir)).filter(file => file.endsWith('.js'))) {
      assert.equal(read(`${dir}/${name}`).match(blocked)?.[0], undefined, name);
    }
  }
});

test('offline library includes the full static module graph without preloading translation runtimes', () => {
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
  assert.ok(urls.every(path => !/\.wasm$|reader-review-trial-|index-page-|\/wllama\//.test(path)));
});

test('installed mobile scan accepts images only, never forwards POST, and hands each batch off once', async () => {
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.deepEqual(manifest.share_target, { action: './share-scan', method: 'POST', enctype: 'multipart/form-data',
    params: { files: [{ name: 'screenshots', accept: ['image/png', 'image/jpeg', 'image/webp'] }] } });
  const origin = 'https://lilyzono.example', listeners = new Map();
  const timers = [];
  runInNewContext(read('sw.js'), {
    URL, File, crypto: require('node:crypto').webcrypto, Response, setTimeout: fn => timers.push(fn),
    self: { location: { origin }, addEventListener: (key, fn) => listeners.set(key, fn) },
    fetch: () => assert.fail('no network transfer'),
  });
  const post = async files => {
    let result;
    const request = { url: origin + '/share-scan', method: 'POST', mode: 'navigate', headers: new Headers(),
      formData: async () => ({ getAll: key => key === 'screenshots' ? files : [] }) };
    listeners.get('fetch')({ request, respondWith: value => { result = value; } });
    const redirect = await result;
    assert.equal(redirect.status, 303);
    const dest = new URL(redirect.headers.get('location'));
    assert.equal(dest.origin + dest.pathname + dest.search, origin + '/');
    return dest.hash.slice('#scan-share='.length);
  };
  const receive = (ticket, site = origin) => {
    let result;
    listeners.get('message')({ origin: site, data: { type: 'take-scan', ticket }, ports: [{ postMessage: v => { result = v; } }] });
    return result;
  };
  const file = new File(['fixture'], 'private-name.png', { type: 'image/png' });
  assert.equal(await post(['https://example.test/']), 'invalid');
  assert.equal(await post([new File(['x'], 'x.svg', { type: 'image/svg+xml' })]), 'invalid');
  const first = await post([file]), second = await post([file, file]);
  assert.match(first, /^[0-9a-f]{32}$/); assert.notEqual(first, second);
  assert.equal(receive(first, 'https://other.example'), undefined);
  assert.equal(receive(first)[0], file);
  assert.equal(receive(first).length, 0);
  assert.equal(receive(second).length, 2);
  const last = await post([file]); timers.at(-1)();
  assert.equal(receive(last).length, 0);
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
