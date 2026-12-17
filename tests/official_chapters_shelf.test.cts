const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const bundleCode = bundleFrontend(`
  export {
    decodeXmlText,
    deriveDirectFeedUrl,
    extractChapterNumber,
    extractGigaViewerFeedUrl,
    matchOfficialFeedHost,
    parseOfficialFeedXml,
  } from '../functions/api/official/_rss.js';
  export { onRequestGet } from '../functions/api/official/chapters.js';
  export {
    formatOfficialChapterDate,
    isOfficialFeedUrl,
    loadReadOfficialChapterUrls,
    markOfficialChapterUrlRead,
    pickOfficialFeedLinks,
  } from './raw/official-chapters.js';
  export { classifyOfficialLinks, OFFICIAL_PUBLISHER_HOSTS } from './raw/official-directory.js';
  export { OFFICIAL_FEED_HOSTS } from './raw/publisher-feeds.js';
  export { fetchOfficialChapters } from './raw/official-chapters.js';
  export {
    groupArchiveSeriesName,
    mergeLocalChapterBundles,
    unpackLocalFileBundles,
  } from './raw/local-files.js';
`, ['@wllama/wllama', 'onnxruntime-web']);

function createEnv({ fetchImpl, storageMap = new Map(), caches } = {}) {
  const ctx = {
    URL,
    Request,
    Response,
    Headers,
    AbortController,
    AbortSignal,
    TextDecoder,
    Blob,
    File,
    Date,
    Math,
    Uint8Array,
    window: {
      dataLayer: [],
      location: { href: 'https://lilyzono.pages.dev/', hostname: 'lilyzono.pages.dev' },
      addEventListener() {},
    },
    document: {
      referrer: '',
      head: { append() {}, appendChild() {} },
      createElement: () => ({}),
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      dispatchEvent() {},
    },
    localStorage: {
      getItem: k => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: k => storageMap.delete(k),
    },
    caches,
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  };
  return runInNewContext(`${bundleCode}\nfrontend;`, ctx);
}

test('publisher referrals never read old caches or request HTML or RSS from the catalog', async () => {
  let calls = 0;
  const unexpected = async () => { calls++; throw new Error('Unexpected access'); };
  const mod = createEnv({ fetchImpl: unexpected, caches: { default: { match: unexpected, put: unexpected } } });
  assert.equal(mod.OFFICIAL_FEED_HOSTS.length, 0);
  const hosts = [...mod.OFFICIAL_PUBLISHER_HOSTS.map(rule => rule.host), 'mangacross.jp'];
  for (const host of hosts) {
    for (const path of ['/en/action/example/list?title_no=1', '/rss/series/1']) {
      const url = `https://${host}${path}`;
      assert.equal(mod.isOfficialFeedUrl(url), false);
      const link = { url, label: 'Publisher', region: 'jp', kind: 'direct' };
      assert.equal((await mod.fetchOfficialChapters(link)).unsupported, true);
      const request = new Request(`https://catalog.example/api/official/chapters?url=${encodeURIComponent(url)}`);
      const res = await mod.onRequestGet({ request });
      assert.equal(res.headers.get('cache-control'), 'no-store');
      const data = await res.json();
      assert.equal(data.unsupported, true);
      assert.deepEqual(data.chapters, []);
    }
  }
  assert.equal(calls, 0);
});

// Simulate explicit approvals in a new, isolated VM for parser and transport tests.
function withFixtureFeeds(options) {
  const mod = createEnv(options);
  mod.OFFICIAL_FEED_HOSTS.push(
    { host: 'shonenjumpplus.com', label: 'Shonen Jump+', region: 'jp', kind: 'gigaviewer' },
    { host: 'comic-days.com', label: 'Comic Days', region: 'jp', kind: 'gigaviewer' },
    { host: 'webtoons.com', label: 'WEBTOON', region: 'global', kind: 'webtoon' },
  );
  return mod;
}

test('matchOfficialFeedHost & deriveDirectFeedUrl enforce HTTPS allowlist and derive WEBTOON RSS', () => {
  const mod = withFixtureFeeds();
  assert.equal(mod.matchOfficialFeedHost('https://other.shonenjumpplus.com/episode/123'), null);
  assert.equal(mod.matchOfficialFeedHost('https://shonenjumpplus.com:444/episode/123'), null);

  assert.equal(mod.matchOfficialFeedHost('http://shonenjumpplus.com/episode/123'), null);
  assert.equal(mod.matchOfficialFeedHost('https://user:pass@shonenjumpplus.com/episode/123'), null);
  assert.equal(mod.matchOfficialFeedHost('https://evil-pirate.example.com/manga'), null);

  const jump = mod.matchOfficialFeedHost('https://shonenjumpplus.com/episode/10834108156650024834');
  assert.ok(jump);
  assert.equal(jump.rule.host, 'shonenjumpplus.com');
  assert.equal(mod.deriveDirectFeedUrl(jump.url, jump.rule), null);

  const jumpRss = mod.matchOfficialFeedHost('https://shonenjumpplus.com/rss/series/10834108156650024830');
  assert.equal(
    mod.deriveDirectFeedUrl(jumpRss.url, jumpRss.rule),
    'https://shonenjumpplus.com/rss/series/10834108156650024830',
  );

  const wt = mod.matchOfficialFeedHost('https://www.webtoons.com/en/action/omniscient-reader/list?title_no=2154');
  assert.ok(wt);
  assert.equal(
    mod.deriveDirectFeedUrl(wt.url, wt.rule),
    'https://www.webtoons.com/en/action/omniscient-reader/rss?title_no=2154',
  );

  assert.equal(
    mod.isOfficialFeedUrl('https://www.webtoons.com/en/action/omniscient-reader/list?title_no=2154'),
    true,
  );
  assert.equal(mod.isOfficialFeedUrl('https://www.webtoons.com/en/action/omniscient-reader/list'), false);
});

test('extractGigaViewerFeedUrl & parseOfficialFeedXml parse Jump+ and WEBTOON RSS metadata without leaking images', () => {
  const mod = withFixtureFeeds();

  const html = `
    <html><head>
      <link rel="alternate" type="application/atom+xml" href="https://evil.com/atom/series/999" />
      <link href="/atom/series/10834108156650024830" rel="alternate" />
      <link rel="alternate" type="application/rss+xml" href="https://shonenjumpplus.com/rss/series/10834108156650024830" />
    </head></html>
  `;
  const jump = mod.matchOfficialFeedHost('https://shonenjumpplus.com/episode/10834108156650024834');
  assert.equal(
    mod.extractGigaViewerFeedUrl(html, jump.url, jump.rule),
    'https://shonenjumpplus.com/rss/series/10834108156650024830',
  );

  const jumpRss = `<?xml version="1.0"?>
    <rss version="2.0"><channel>
      <item>
        <title>[第97話]チェンソーマン</title>
        <link>https://shonenjumpplus.com/episode/3269632237283798494</link>
        <pubDate>Sun, 21 Mar 2021 15:00:00 +0000</pubDate>
        <description>Secret image description</description>
        <enclosure url="https://cdn-ak-img.shonenjumpplus.com/thumb.jpg" length="0" type="image/jpeg" />
      </item>
      <item>
        <title>Spoofed External</title>
        <link>https://evil.example.com/ep/1</link>
      </item>
    </channel></rss>
  `;
  const jumpChapters = mod.parseOfficialFeedXml(jumpRss, jump.rule);
  assert.equal(jumpChapters.length, 1);
  assert.deepEqual(Object.keys(jumpChapters[0]).sort(), ['chapterNumber', 'publishedAt', 'title', 'url']);
  assert.equal(jumpChapters[0].title, '[第97話]チェンソーマン');
  assert.equal(jumpChapters[0].chapterNumber, '97');
  assert.equal(jumpChapters[0].publishedAt, '2021-03-21T15:00:00.000Z');

  const wt = mod.matchOfficialFeedHost('https://www.webtoons.com/en/action/omniscient-reader/list?title_no=2154');
  const wtRss = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0"><channel>
      <item>
        <title><![CDATA[(S2) Ep. 314 - Chapter 51, Colossal Story &amp; Fate]]></title>
        <link>https://www.webtoons.com/en/action/omniscient-reader/ep-314/viewer?title_no=2154&amp;episode_no=316</link>
        <description><![CDATA[<img src="https://swebtoon-phinf.pstatic.net/secret_panel.jpg"/>]]></description>
        <pubDate>Tue, 08 Dec 2026 14:01:32 GMT</pubDate>
      </item>
    </channel></rss>
  `;
  const wtChapters = mod.parseOfficialFeedXml(wtRss, wt.rule);
  assert.equal(wtChapters.length, 1);
  assert.equal(wtChapters[0].chapterNumber, '314');
  assert.equal(wtChapters[0].title, '(S2) Ep. 314 - Chapter 51, Colossal Story & Fate');
  assert.equal(
    wtChapters[0].url,
    'https://www.webtoons.com/en/action/omniscient-reader/ep-314/viewer?title_no=2154&episode_no=316',
  );
  assert.equal(JSON.stringify(wtChapters).includes('pstatic.net'), false);
});

test('onRequestGet Pages Function validates URLs, discovers Jump+ RSS, caches 1800s, and blocks cross-host redirects', async () => {
  const requests = [];
  const mod = withFixtureFeeds({
    fetchImpl: async url => {
      requests.push(url);
      if (url === 'https://shonenjumpplus.com/episode/1083') {
        return new Response('<link rel="alternate" type="application/rss+xml" href="/rss/series/99" />', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        });
      }
      if (url === 'https://shonenjumpplus.com/rss/series/99') {
        return new Response(
          '<rss><channel><item><title>[第1話]ダンダダン</title><link>https://shonenjumpplus.com/episode/1083</link><pubDate>Tue, 06 Apr 2021 15:00:00 +0000</pubDate></item></channel></rss>',
          { status: 200, headers: { 'Content-Type': 'application/rss+xml' } },
        );
      }
      if (url.startsWith('https://comic-days.com/')) {
        const res = new Response('redirected', { status: 200 });
        Object.defineProperty(res, 'url', { value: 'https://malicious.example.com/rss' });
        return res;
      }
      throw new Error(`Unexpected fetch ${url}`);
    },
  });

  const badRes = await mod.onRequestGet({
    request: new Request('https://lilyzono.pages.dev/api/official/chapters?url=http://shonenjumpplus.com/x'),
  });
  assert.equal(badRes.status, 400);

  const unsupRes = await mod.onRequestGet({
    request: new Request('https://lilyzono.pages.dev/api/official/chapters?url=https://mangaplus.shueisha.co.jp/titles/100037'),
  });
  assert.equal(unsupRes.status, 200);
  const unsupJson = await unsupRes.json();
  assert.equal(unsupJson.unsupported, true);

  const okRes = await mod.onRequestGet({
    request: new Request('https://lilyzono.pages.dev/api/official/chapters?url=https%3A%2F%2Fshonenjumpplus.com%2Fepisode%2F1083'),
  });
  assert.equal(okRes.status, 200);
  assert.match(okRes.headers.get('Cache-Control'), /max-age=1800/);
  const okJson = await okRes.json();
  assert.equal(okJson.publisher, 'Shonen Jump+');
  assert.equal(okJson.total, 1);
  assert.equal(okJson.chapters[0].chapterNumber, '1');
  assert.deepEqual(requests, [
    'https://shonenjumpplus.com/episode/1083',
    'https://shonenjumpplus.com/rss/series/99',
  ]);

  const redirRes = await mod.onRequestGet({
    request: new Request('https://lilyzono.pages.dev/api/official/chapters?url=https%3A%2F%2Fcomic-days.com%2Fepisode%2F1'),
  });
  assert.equal(redirRes.status, 502);
});

test('classifyOfficialLinks prefers English WEBTOON & read tracker persists clean official URLs', () => {
  const mod = withFixtureFeeds();
  const links = mod.classifyOfficialLinks([
    { url: 'https://www.webtoons.com/fr/action/omniscient-reader/list?title_no=2175', site: 'WEBTOON' },
    { url: 'https://www.webtoons.com/en/action/omniscient-reader/list?title_no=2154', site: 'WEBTOON' },
    { url: 'https://shonenjumpplus.com/episode/1083', site: 'Shonen Jump Plus' },
  ]);
  assert.equal(links[0].label, 'Shonen Jump+');
  assert.equal(links[1].url, 'https://www.webtoons.com/en/action/omniscient-reader/list?title_no=2154');

  const feedLinks = mod.pickOfficialFeedLinks(links);
  assert.equal(feedLinks.length, 2);

  mod.markOfficialChapterUrlRead('https://shonenjumpplus.com/episode/1083');
  mod.markOfficialChapterUrlRead('https://not-official.invalid/ep/1');
  const saved = mod.loadReadOfficialChapterUrls();
  assert.equal(saved.has('https://shonenjumpplus.com/episode/1083'), true);
  assert.equal(saved.has('https://not-official.invalid/ep/1'), false);
  assert.equal(mod.formatOfficialChapterDate('2026-12-08T14:01:32.000Z', 'vi'), '08/12/2026');
  assert.equal(mod.formatOfficialChapterDate('2026-12-08T14:01:32.000Z', 'en'), '2026-12-08');
});

test('local-files supports multi-series 4-level folders, natural chapter sort, and non-destructive merge', async () => {
  const mod = createEnv();

  const grouped = mod.groupArchiveSeriesName([
    { name: 'Ch01.cbz', relPath: 'MangaLibrary/Frieren/Ch01.cbz' },
    { name: 'Ch02.cbz', relPath: 'MangaLibrary/Frieren/Ch02.cbz' },
    { name: 'Ch01.cbz', relPath: 'MangaLibrary/Dandadan/Ch01.cbz' },
  ]);
  assert.equal(grouped.get(0), 'Frieren');
  assert.equal(grouped.get(1), 'Frieren');
  assert.equal(grouped.get(2), 'Dandadan');

  const makePng = name => new File([new Uint8Array([137, 80, 78, 71])], name, { type: 'image/png' });
  const paths = new Map();
  const f1 = makePng('02.png');
  const f2 = makePng('01.png');
  const f3 = makePng('01.png');
  paths.set(f1, 'Library/Frieren/Chap 10/02.png');
  paths.set(f2, 'Library/Frieren/Chap 2/01.png');
  paths.set(f3, 'Library/Dandadan/Chap 1/01.png');

  const first = await mod.unpackLocalFileBundles([f1, f2], f => paths.get(f));
  assert.equal(first.bundles.length, 2);
  assert.equal(first.seriesTitles.get('local:Frieren'), 'Frieren');
  assert.equal(first.bundles[0].chapter, 'Chap 2');
  assert.equal(first.bundles[1].chapter, 'Chap 10');

  const second = await mod.unpackLocalFileBundles([f3], f => paths.get(f));
  const merged = mod.mergeLocalChapterBundles(first.bundles, second.bundles);
  assert.equal(merged.bundles.length, 3);
  assert.equal(merged.seriesTitles.size, 2);
  assert.equal(merged.bundles[0].seriesTitle, 'Dandadan');
  assert.equal(merged.bundles[1].chapter, 'Chap 2');
  assert.equal(merged.bundles[2].chapter, 'Chap 10');
});
