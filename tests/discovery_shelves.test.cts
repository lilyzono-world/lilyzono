const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const bundle = bundleFrontend(`
  export * from './raw/discovery-data.ts';
  export { displayGenres, OFFICIAL_GENRES } from './raw/official-directory.ts';
  export { OFFICIAL_FEED_HOSTS } from './raw/publisher-feeds.ts';
`);
const load = (globals = {}) => runInNewContext(`${bundle}; frontend`, { URL, Date, ...globals });
const ids = items => Array.from(items, item => item.id);

test('Vietnamese discovery preserves familiar manga tags without changing filter values', () => {
  const { displayGenres, OFFICIAL_GENRES } = load();
  const tags = ['Isekai', 'Shounen', 'Shoujo', 'Seinen', 'Slice of Life', 'Drama', 'Mahou Shoujo'];
  assert.deepEqual(Array.from(displayGenres([...tags, 'Shonen', 'Shojo', 'Action'], false)),
    [...tags, 'Shounen', 'Shoujo', 'Hành động']);
  assert.equal(OFFICIAL_GENRES.find(g => g.value === 'Slice of Life').label, 'Slice of Life');
  assert.deepEqual(Array.from(displayGenres(['Shonen', 'Action'], true)), ['Shonen', 'Action']);
});

function row(id, countryOfOrigin = 'JP', extra = {}) {
  return { id, countryOfOrigin, format: 'MANGA', type: 'MANGA', isAdult: false, title: { english: `Title ${id}` }, ...extra };
}

function title(id, homeGenres, extra = {}) {
  return { id, title: `Title ${id}`, nativeTitle: '', subtitle: '', synonyms: [], homeGenres, ...extra };
}

test('discovery requests only category-wide public metadata and drops invalid / out-of-category rows', async () => {
  const api = load({ fetch: async (url, options) => {
    assert.equal(url, 'https://graphql.anilist.co');
    assert.equal(options.credentials, 'omit');
    const { query, variables } = JSON.parse(options.body);
    assert.match(query, /query LilyzonoHome/);
    assert.match(query, /tag: "Isekai"/);
    assert.match(query, /status: FINISHED/);
    assert.deepEqual(variables, { origins: ['CN', 'TW', 'HK'] });
    return { ok: true, json: async () => ({ data: {
      trending: { media: [row(1, 'TW', { genres: ['Action', 'Fantasy', 'Romance', 'Drama'] }), row(1, 'TW'), row(2), row(3, 'CN', { isAdult: true }), row(4, 'CN', { format: 'NOVEL' }), row(5, 'HK')] },
      finished: { media: [row(6, 'CN', { status: 'FINISHED' }), row(7, 'CN', { status: 'RELEASING' })] },
      isekai: { media: [row(8, 'TW')] },
    } }) };
  } });
  const result = await api.fetchHomeCatalog('Manhua', new AbortController().signal);
  assert.deepEqual(ids(result.trending), [1, 5]);
  assert.deepEqual(ids(result.finished), [6]);
  assert.deepEqual(ids(result.isekai), [8]);
  assert.deepEqual(Array.from(result.trending[0].homeGenres), ['Action', 'Fantasy', 'Romance', 'Drama']);
});

test('continue reading is recent-first and does not show completed chapters', () => {
  const api = load();
  const records = [
    { id: 1, position: 2, total: 5, time: 2 },
    { id: 2, position: 0, total: 1, time: 9 },
    { id: 3, position: 3, total: 4, time: 7 },
    { id: 4, position: 1, time: 5 },
  ];
  assert.deepEqual(ids(api.getContinueReading(records)), [4, 1]);
  assert.deepEqual(ids(records), [1, 2, 3, 4]);
});

test('recommendations rank favorite genres and locally matched reading without counting every chapter', () => {
  const api = load();
  const pool = [title(1, ['Action']), title(2, ['Fantasy']), title(3, ['Romance']), title(4, ['Fantasy', 'Romance']), title(5, ['Action'], { nativeTitle: 'マンガ .A' })];
  const favorites = [{ id: 3, favorite: true, genres: ['Romance'] }];
  const history = Array.from({ length: 8 }, () => ({ title: 'マンガA' }));
  const recommended = api.rankHomeRecommendations(pool, favorites, history);
  assert.equal(recommended.personalized, true);
  assert.deepEqual(ids(recommended.items), [4, 1]);
  const fallback = api.rankHomeRecommendations(pool, [], []);
  assert.equal(fallback.personalized, false);
  assert.deepEqual(ids(fallback.items), [1, 2, 3, 4, 5]);
});

test('a title page matches only the full original title or an alias from local history', () => {
  const api = load();
  const official = title(1, [], { title: 'The Great Train', nativeTitle: '終電', subtitle: 'Saishū Densha', synonyms: ['Night-Train'] });
  const records = [
    { id: 1, title: 'Ｔｈｅ GREAT TRAIN', time: 1 },
    { id: 2, title: 'Night Train', time: 2 },
    { id: 3, title: '終電 裏', time: 4 },
    { id: 4, title: '終電', time: 3 },
    { id: 5, title: 'Train', time: 5 },
  ];
  assert.deepEqual(ids(api.matchingLocalChapters(official, records)), [4, 2, 1]);
});

test('release shelf uses actual public release dates, not future, undated or outdated chapters', () => {
  const api = load();
  const now = Date.parse('2026-01-12T12:00:00Z');
  const chapters = [
    { chapterNumber: '70', publishedAt: '2025-10-01' },
    { chapterNumber: '71', publishedAt: '2026-01-03' },
    { chapterNumber: '100', publishedAt: '' },
    { chapterNumber: '72', publishedAt: '2026-01-06' },
    { chapterNumber: '73', publishedAt: '2026-01-15' },
  ];
  assert.equal(api.newestHomeChapter({ chapters }, now).chapterNumber, '72');
  assert.equal(api.newestHomeChapter({ chapters, unsupported: true }, now), undefined);
});

test('release shelf bounds publisher requests and deduplicates public chapter links', async () => {
  const api = load();
  const pool = Array.from({ length: 13 }, (_, i) => title(i, [], {
    directLinks: [{ url: `https://shonenjumpplus.com/episode/${i}`, kind: i ? 'direct' : 'search' }],
  }));
  let started = 0;
  let active = 0;
  let peak = 0;
  const now = Date.now();
  const disabled = await api.fetchHomeReleases(pool, new AbortController().signal, async () => { started++; });
  assert.equal(disabled.releases.length, 0);
  assert.equal(started, 0);
  // Exercise the bounded loader only with a simulated approval in this VM.
  api.OFFICIAL_FEED_HOSTS.push({ host: 'shonenjumpplus.com', kind: 'gigaviewer', label: 'Jump+', region: 'jp' });
  const result = await api.fetchHomeReleases(pool, new AbortController().signal, async link => {
    started++;
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    const id = Number(link.url.split('/').at(-1));
    if (id === 6) throw new Error('temporary failure');
    return { publisher: 'Jump+', chapters: [{ url: `https://shonenjumpplus.com/episode/${id < 3 ? 99 : id}`, publishedAt: new Date(now - id * 1000).toISOString() }] };
  });
  assert.equal(peak, 2);
  assert.equal(started, 6);
  assert.equal(result.failed, true);
  assert.deepEqual(ids(result.releases.map(entry => entry.item)), [1, 3, 4, 5]);
});
