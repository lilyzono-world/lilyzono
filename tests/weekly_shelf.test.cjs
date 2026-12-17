const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cjs');
const context = { URL };
runInNewContext(bundleFrontend(`export { rankWeekly } from './raw/official-directory.js'`), context);
const { rankWeekly } = context.frontend;
const now = Date.UTC(2026, 11, 12, 15);
const day = 86400;
const row = id => ({
  id, title: { romaji: `Title ${id}` },
  trends: { nodes: Array.from({ length: 7 }, (_, i) => ({ date: now / 1000 - i * day, trending: id })) },
});
const candidates = () => Array.from({ length: 14 }, (_, i) => row(i + 1));

test('weekly shelf sums seven daily reports, rejects adult and duplicate titles, and ignores old and future spikes', () => {
  const rows = candidates();
  rows[13].isAdult = true;
  rows[11].trends.nodes[6].trending = 1000;
  for (const offset of [-7, 0, 1]) rows[0].trends.nodes.push({ date: now / 1000 + offset * day, trending: 99999 });
  const result = rankWeekly([...rows, row(13), row(12)], now);
  assert.equal(result.weekly, true);
  assert.deepEqual(Array.from(result.items, x => x.id), [12, 13, 11, 10, 9, 8, 7, 6, 5, 4]);
});

test('weekly spotlight keeps creator credits and uses only safe banner images', () => {
  const rows = candidates();
  rows[13].bannerImage = 'https://s4.anilist.co/banner.webp';
  rows[11].bannerImage = 'https://example.org/banner.webp';
  rows[10].bannerImage = 'https://s4.anilist.co.example.org/banner.webp';
  rows[13].staff = { nodes: [{ name: { full: ' Aki ' } }, null, { name: { full: 'Aki' } }, { name: { full: 'Yuki' } }] };
  rows[12].bannerImage = 'javascript:alert(1)';
  const { items } = rankWeekly(rows, now);
  assert.equal(items[0].bannerUrl, 'https://s4.anilist.co/banner.webp');
  assert.equal(items[2].bannerUrl, '');
  assert.equal(items[3].bannerUrl, '');
  assert.deepEqual(Array.from(items[0].creators), ['Aki', 'Yuki']);
  assert.equal(items[1].bannerUrl, '');
  assert.equal(items[1].creators.length, 0);
});

test('weekly shelf uses yesterday as the last day until a new report is published', () => {
  const result = rankWeekly(candidates(), now + day * 1000);
  assert.equal(result.weekly, true);
  assert.equal(result.items[0].id, 14);
});

test('sparse or stale weekly data falls back to current order, not a mislabeled weekly chart', () => {
  const rows = candidates();
  rows.slice(0, 5).forEach(entry => entry.trends.nodes.pop());
  const result = rankWeekly(rows, now);
  assert.equal(result.weekly, false);
  assert.deepEqual(Array.from(result.items, x => x.id), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(rankWeekly(candidates(), now + 2 * day * 1000).weekly, false);
});
