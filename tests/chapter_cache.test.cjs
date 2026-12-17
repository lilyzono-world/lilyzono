const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cjs');

const bundle = bundleFrontend(`
  export { fetchOfficialChapters } from './raw/official-chapters.js';
  export { OFFICIAL_FEED_HOSTS } from './raw/publisher-feeds.js';
  export { onRequestGet } from '../functions/api/official/chapters.js';
`);
const minute = 60_000;
const start = Date.UTC(2026, 0, 1);
const link = { url: 'https://shonenjumpplus.com/episode/1', label: 'Shonen Jump+', region: 'jp', kind: 'direct' };
const feedUrl = 'https://shonenjumpplus.com/rss/series/1';
const chapter = { title: 'Chapter 1', url: 'https://shonenjumpplus.com/episode/101' };
const xml = `<rss><channel><item><title>${chapter.title}</title><link>${chapter.url}</link>
  <description>not metadata</description></item></channel></rss>`;
const success = () => Response.json({ chapters: [chapter] });

function fixture(fetch, cache) {
  let now = start;
  const app = runInNewContext(`${bundle}\nfrontend;`, {
    URL, Request, Response, AbortController, AbortSignal, TextDecoder, fetch,
    caches: { default: cache }, Date: class extends Date { static now() { return now; } },
  });
  // Only this isolated VM treats the mocked publisher as approved.
  app.OFFICIAL_FEED_HOSTS.push({ host: 'shonenjumpplus.com', label: link.label, region: 'jp', kind: 'gigaviewer' });
  const work = [];
  return {
    at(minutes) { now = start + minutes * minute; },
    load: app.fetchOfficialChapters,
    work,
    async get(source = feedUrl) {
      const request = new Request(`https://catalog.example/api/official/chapters?url=${encodeURIComponent(source)}`);
      const res = await app.onRequestGet({ request, waitUntil: task => work.push(task) });
      await Promise.all(work);
      return res;
    },
  };
}

test('Pages keeps metadata only, limits fresh TTL and never renews a stale fallback', async () => {
  const stored = new Map();
  const cache = {
    async match(key) { return stored.get(key.url)?.clone(); },
    async put(key, response) { stored.set(key.url, response); },
  };
  let calls = 0;
  let status = 200;
  const edge = fixture(async () => {
    calls++;
    return new Response(status === 200 ? xml : '', { status });
  }, cache);
  const first = await edge.get();
  const original = await first.json();
  assert.equal(original.chapters[0].title, chapter.title);
  assert.equal(original.stale, undefined);
  assert.equal(first.headers.get('X-Chapters-Fetched-At'), String(start));
  assert.equal(edge.work.length, 1);
  const copy = [...stored.values()][0];
  assert.match(copy.headers.get('Cache-Control'), /max-age=86400/);
  assert.doesNotMatch(await copy.clone().text(), /not metadata/);

  edge.at(29);
  status = 502;
  const hit = await edge.get();
  assert.deepEqual(await hit.json(), original);
  assert.match(hit.headers.get('Cache-Control'), /max-age=60\b/);
  assert.equal(calls, 1);
  edge.at(30);
  const stale = await edge.get();
  assert.equal(stale.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await stale.clone().json(), { ...original, stale: true, fetchedAt: start });
  assert.equal(calls, 2);
  const client = fixture(async () => Response.json({ ...await stale.json(), sourceUrl: link.url }));
  client.at(30);
  assert.equal((await client.load(link)).fetchedAt, start);
  assert.equal((await edge.get(`${feedUrl}2`)).status, 502);
  status = 404;
  assert.equal((await edge.get()).status, 502, 'a permanent publisher error is not hidden');
  status = 502;
  edge.at(24 * 60);
  const expired = await edge.get();
  assert.equal(expired.status, 502);
  assert.match((await expired.json()).error, /HTTP 502/);
  assert.equal(edge.work.length, 1);
});

test('Pages skips empty feeds and tolerates failed cache reads and writes', async () => {
  const cache = {
    async match() { throw new Error('unavailable'); },
    async put() { throw new Error('full'); },
  };
  let body = '<rss/>';
  const edge = fixture(async () => new Response(body), cache);
  assert.equal((await (await edge.get()).json()).total, 0);
  assert.equal(edge.work.length, 0);
  body = xml;
  assert.equal((await (await edge.get()).json()).total, 1);
  assert.equal(edge.work.length, 1);
});

test('simultaneous readers abort independently; abandoning a request permits immediate retry', async () => {
  const requests = [];
  const { load } = fixture((_, { signal }) => new Promise((resolve, reject) => {
    requests.push({ signal, resolve });
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  const a = new AbortController();
  const b = new AbortController();
  const first = load(link, a.signal);
  const second = load(link, b.signal);
  assert.equal(requests.length, 1);
  a.abort();
  await assert.rejects(first, { name: 'AbortError' });
  assert.equal(requests[0].signal.aborted, false);
  b.abort();
  const retry = load(link);
  await assert.rejects(second, { name: 'AbortError' });
  assert.equal(requests[0].signal.aborted, true);
  const c = new AbortController();
  const joined = load(link, c.signal);
  assert.equal(requests.length, 2);
  c.abort();
  await assert.rejects(joined, { name: 'AbortError' });
  assert.equal(requests[1].signal.aborted, false);
  requests[1].resolve(success());
  assert.equal((await retry).total, 1);
  assert.equal((await load(link)).total, 1);
  await assert.rejects(load(link, a.signal), { name: 'AbortError' });
  assert.equal(requests.length, 2);
});

test('frontend retries stale metadata and expires it from the original publisher fetch', async () => {
  let reply = () => Response.json({ chapters: [chapter] }, { headers: { 'X-Chapters-Fetched-At': String(start) } });
  const client = fixture(async () => reply());
  client.at(10);
  assert.equal((await client.load(link)).total, 1);
  reply = () => new Response('Bad gateway', { status: 502 });
  assert.equal((await client.load(link)).stale, undefined);
  client.at(16);
  const stale = await client.load(link);
  assert.equal(stale.stale, true);
  assert.equal(stale.fetchedAt, start);
  reply = () => { throw new TypeError('offline'); };
  assert.equal((await client.load(link)).stale, true);
  reply = () => Response.json({ error: 'publisher rejected' }, { status: 502, headers: { 'X-Chapters-Retryable': '0' } });
  await assert.rejects(client.load(link), /publisher rejected/);
  reply = () => Response.json({ error: 'bad request' }, { status: 400 });
  await assert.rejects(client.load(link), /bad request/);
  client.at(24 * 60);
  reply = () => new Response('', { status: 502 });
  await assert.rejects(client.load(link), /HTTP 502/);
  reply = success;
  assert.equal((await client.load(link)).stale, undefined);
});

test('frontend does not promote stale responses to fresh and evicts old sources', async () => {
  let calls = 0;
  const client = fixture(async () => ++calls === 1
    ? Response.json({ chapters: [chapter], stale: true, fetchedAt: start }) : success());
  client.at(60);
  assert.equal((await client.load(link)).stale, true);
  assert.equal((await client.load(link)).stale, undefined);
  for (let i = 0; i < 32; i++) await client.load({ ...link, url: link.url + i });
  await client.load(link);
  assert.equal(calls, 35);
});
