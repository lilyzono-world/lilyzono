const assert = require('node:assert/strict');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { buildSync } = require('esbuild');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

// A legacy series URL must not provide a route back into the retired catalog.
// Check transitive imports as well as the visible reader (reader_release.test.cts).
test('production app graph excludes catalog clients, remote detail routes and search indexes', () => {
  const { metafile } = buildSync({
    absWorkingDir: join(__dirname, '..'), entryPoints: ['frontend/app.ts'],
    bundle: true, write: false, metafile: true, packages: 'external', external: ['*.wasm'],
  });
  const modules = Object.keys(metafile.inputs).map(p => p.replaceAll('\\', '/'));
  for (const name of ['catalog', 'official-library', 'library-ui', 'library-presentation', 'chapter-scan']) {
    assert.ok(modules.includes(`frontend/raw/${name}.ts`), name);
  }
  const retired = ['official-directory', 'official-ui', 'official-chapters', 'official-search-intel',
    'series-page', 'series-local', 'discovery-data', 'discovery-shelves', 'weekly-shelf', 'synopsis'];
  for (const name of retired) assert.ok(!modules.includes(`frontend/raw/${name}.ts`), name);
});

const code = bundleFrontend(`export * from './raw/official-library.js';`);
function legacyLibrary() {
  const key = 'lilyzono.official.library';
  const saved = [{ id: 42, title: 'Legacy title', currentChapter: 'Chap 9', note: 'Bookmark', favorite: true,
    readingStatus: 'reading', lastReadAt: 123, addedAt: 10, updatedAt: 150,
    coverUrl: 'https://s4.anilist.co/cover.jpg', bannerUrl: 'https://s4.anilist.co/banner.jpg',
    preferredUrl: 'https://www.viz.com/series/42', preferredLabel: 'VIZ',
    links: [{ url: 'https://www.viz.com/series/42', label: 'VIZ' }], fullSynopsis: 'Remote description',
  }];
  const storage = new Map([[key, JSON.stringify(saved)]]);
  const app = runInNewContext(`${code}; frontend`, {
    localStorage: { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v) },
  });
  return { app, storage, key, saved };
}

test('opening a previously followed series retains personal fields without overwriting original storage', () => {
  const { app, storage, key, saved } = legacyLibrary();
  const [entry] = app.loadFollowedManga();
  for (const field of ['title', 'currentChapter', 'note', 'favorite', 'readingStatus', 'lastReadAt', 'addedAt', 'updatedAt']) {
    assert.equal(entry[field], saved[0][field], field);
  }
  assert.doesNotMatch(JSON.stringify(entry), /https:|Remote description|VIZ/);
  assert.equal(storage.get(key), JSON.stringify(saved));
});

test('editing an old title keeps private progress but never resaves remote metadata', () => {
  const { app, storage, key } = legacyLibrary();
  app.updateFollowedChapter(42, { currentChapter: 'Chap 10', preferredUrl: 'https://www.viz.com/series/42' });
  const [entry] = app.loadFollowedManga();
  assert.equal(entry.currentChapter, 'Chap 10');
  assert.equal(entry.note, 'Bookmark');
  assert.equal(entry.favorite, true);
  assert.doesNotMatch(storage.get(key), /https:|Remote description|VIZ/);
});
