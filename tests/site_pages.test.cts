const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { existsSync, readdirSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { bundle, loadFrontend } = require('./helpers/frontend-harness.cts');

test('docs/_headers limits immutable caching to hashed bundles/chunks/versioned paths and docs/index.html links live hashed bundles', () => {
  const { existsSync } = require('node:fs');
  const headersRaw = readFileSync(join(__dirname, '../dist/site/_headers'), 'utf8');
  const blocks = headersRaw.trim().split(/\r?\n\r?\n/);
  const allowedImmutable = new Set(['/assets/bundles/*', '/assets/chunks/*', '/assets/wllama/4.0.0/*']);
  for (const block of blocks) {
    const lines = block.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const route = lines[0];
    if (lines.some(line => /\bimmutable\b/i.test(line))) {
      assert.ok(allowedImmutable.has(route), `Disallowed immutable cache header on mutable route: ${route}`);
    }
  }

  const indexHtml = readFileSync(join(__dirname, '../dist/site/index.html'), 'utf8');
  const cssMatch = indexHtml.match(/href="(assets\/bundles\/app-[^"]+\.min\.css)"/);
  const jsMatch = indexHtml.match(/src="(assets\/bundles\/lilyzono-[^"]+\.js)"/);
  assert.ok(cssMatch, 'docs/index.html must reference content-hashed CSS bundle');
  assert.ok(jsMatch, 'docs/index.html must reference content-hashed JS bundle');
  assert.equal(existsSync(join(__dirname, '../dist/site', cssMatch[1])), true);
  assert.equal(existsSync(join(__dirname, '../dist/site', jsMatch[1])), true);
});

test('disclaimer presents the six Vietnamese sections without technical or license lists', () => {
  const disclaimer = readFileSync(join(__dirname, '../dist/site/disclaimer.html'), 'utf8');
  assert.match(disclaimer, /<h1>Miễn trừ trách nhiệm và bản quyền<\/h1>/);
  assert.deepEqual(Array.from(disclaimer.matchAll(/<h2\b[^>]*>([^<]+)<\/h2>/g), match => match[1]), [
    '1. Quyền sở hữu trí tuệ',
    '2. Trách nhiệm của người dùng',
    '3. Quyền riêng tư và dữ liệu',
    '4. Độ chính xác của nội dung',
    '5. Giới hạn trách nhiệm',
    '6. Tôn trọng tác giả và tác phẩm',
  ]);
  assert.match(disclaimer, /© 2026 Lilyzono\. Bảo lưu mọi quyền\./);
  assert.doesNotMatch(disclaimer, /BYO Files|id="licenses"|href="licenses\/|giấy phép của bên thứ ba|AniList|Jikan|getDisplayMedia|localStorage/i);
});

test('header links to the public Lilyzono guide and feedback repo in a separate tab', () => {
  const html = readFileSync(join(__dirname, '../dist/site/index.html'), 'utf8');
  const actions = html.match(/<div class="header-actions">([\s\S]*?)<\/div>/)?.[1] ?? '';
  const link = actions.match(/<a id="about-feedback"[\s\S]*?<\/a>/)?.[0] ?? '';
  assert.ok(link.includes('href="https://github.com/lilyzono-world/lilyzono/issues"'));
  assert.match(link, /target="_blank" rel="noopener noreferrer"/);
  assert.match(link, /data-i18n-aria="header.feedbackTitle"/);
  assert.match(link, /<svg class="github-mark"[^>]*fill="currentColor"/);
  assert.match(link, /<span>Feedback<\/span>/);
});

test('footer links only to the disclaimer and retired notices still redirect', () => {
  const docs = join(__dirname, '../dist/site');
  const index = readFileSync(join(docs, 'index.html'), 'utf8');
  const footer = index.match(/<footer class="site-footer">[\s\S]*?<\/footer>/)?.[0] ?? '';
  assert.deepEqual(Array.from(footer.matchAll(/href="([^"]+)"/g), match => match[1]), ['disclaimer.html']);
  assert.doesNotMatch(index, /dmca\.com|dmca-badge/i);
  assert.ok(!readdirSync(docs).includes('dmca-validation.html'));
  assert.doesNotMatch(index, /footer_notices|footer\.notices|Thông tin kỹ thuật|notices\.html/);
  assert.ok(!readdirSync(docs).includes('notices.html'));
  const redirects = readFileSync(join(docs, '_redirects'), 'utf8').split(/\r?\n/);
  for (const path of ['/notices', '/notices.html', '/notices/']) {
    assert.ok(redirects.includes(`${path} /disclaimer 301`), `Missing redirect for ${path}`);
  }
});

test('Studio license page preserves all licenses without the technical overview', () => {
  const docs = join(__dirname, '../dist/site');
  const licenses = readFileSync(join(docs, 'software-licenses.html'), 'utf8');
  assert.doesNotMatch(licenses, /Thông tin kỹ thuật|Xử lý dữ liệu|getDisplayMedia|localStorage/);
  const linked = Array.from(licenses.matchAll(/href="licenses\/([^"]+)"/g), match => match[1]);
  assert.deepEqual(linked.sort(), readdirSync(join(docs, 'licenses')).filter(file => file.endsWith('.txt')).sort());
});

test('i18n switcher toggles DOM text/placeholders cleanly between VI and EN with localStorage persistence', () => {
  const storage = new Map();
  const htmlEl = { lang: 'vi', dataset: {} };
  const tabRead = { dataset: { i18n: 'nav.read' }, textContent: 'Đọc truyện' };
  const searchInput = { dataset: { i18nPlaceholder: 'home.searchPlaceholder' }, placeholder: 'Tìm manga…' };
  const toggleBtn = {
    textContent: 'EN',
    title: '',
    attrs: new Map(),
    setAttribute(k, v) { this.attrs.set(k, String(v)); },
  };
  const fakeDoc = {
    documentElement: htmlEl,
    title: 'Lilyzono – Đọc & Dịch Truyện Tranh',
    getElementById: id => (id === 'ui-lang-toggle' ? toggleBtn : null),
    querySelectorAll: selector => {
      if (selector === '[data-i18n]') return [tabRead];
      if (selector === '[data-i18n-placeholder]') return [searchInput];
      return [];
    },
  };
  const { app } = loadFrontend({
    Event,
    localStorage: {
      getItem: key => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: key => storage.delete(key),
    },
  });

  app.setUiLanguage('en', fakeDoc);
  assert.equal(app.getUiLanguage(), 'en');
  assert.equal(storage.get('lilyzono.ui.lang'), 'en');
  assert.equal(htmlEl.lang, 'en');
  assert.equal(tabRead.textContent, app.EN_UI_STRINGS['nav.read']);
  assert.equal(searchInput.placeholder, app.EN_UI_STRINGS['home.searchPlaceholder']);
  assert.equal(toggleBtn.textContent, 'VI');

  app.toggleUiLanguage(fakeDoc);
  assert.equal(app.getUiLanguage(), 'vi');
  assert.equal(storage.get('lilyzono.ui.lang'), 'vi');
  assert.equal(htmlEl.lang, 'vi');
  assert.equal(tabRead.textContent, 'Đọc truyện');
  assert.equal(searchInput.placeholder, 'Tìm manga…');
  assert.equal(toggleBtn.textContent, 'EN');
});

test('i18n tf, onUiLanguageChange, all HTML data-i18n keys, and live DialogueInspector updates work cleanly', () => {
  const created = [];
  const docListeners = new Map();
  const makeNode = tag => {
    const listeners = new Map();
    const attrs = new Map();
    const node = {
      tagName: String(tag).toUpperCase(),
      style: { setProperty() {}, removeProperty() {} },
      dataset: {},
      children: [],
      options: [],
      hidden: false,
      disabled: false,
      textContent: '',
      value: '',
      lang: '',
      className: '',
      append(...items) {
        for (const item of items) {
          if (item && typeof item === 'object') {
            this.children.push(item);
            if (item.tagName === 'OPTION') this.options.push(item);
          }
        }
      },
      prepend(...items) {
        this.children.unshift(...items.filter(x => x && typeof x === 'object'));
      },
      replaceChildren(...items) {
        this.children = [];
        this.options = [];
        this.append(...items);
      },
      get firstElementChild() {
        return this.children[0] ?? null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.get(k) ?? null;
      },
      querySelectorAll() {
        return [];
      },
      querySelector() {
        return null;
      },
    };
    created.push(node);
    return node;
  };
  const htmlEl = { lang: 'vi', dataset: {} };
  const fakeDoc = {
    documentElement: htmlEl,
    title: 'Lilyzono – Test',
    getElementById: () => null,
    querySelectorAll: () => [],
    addEventListener(type, fn) {
      docListeners.set(type, fn);
    },
    createElement: makeNode,
    body: makeNode('body'),
  };
  const { app } = loadFrontend({
    Event,
    Option: function Option(text, value) {
      const opt = makeNode('option');
      opt.textContent = text;
      opt.value = value ?? '';
      return opt;
    },
    document: fakeDoc,
  });

  // 1. tf() interpolates Vietnamese default & English overrides without leaking placeholders
  app.setUiLanguage('vi', fakeDoc);
  assert.equal(app.tf('dyn.reader.scrubPage', 'Trang {current} / {total}', { current: 2, total: 5 }), 'Trang 2 / 5');
  app.setUiLanguage('en', fakeDoc);
  assert.equal(app.tf('dyn.reader.scrubPage', 'Trang {current} / {total}', { current: 2, total: 5 }), 'Page 2 / 5');
  assert.equal(app.t('dyn.btn.start', 'Dịch và dàn chữ'), 'Translate & Typeset');

  // 2. onUiLanguageChange notifies subscribers and unsubscribes cleanly
  app.setUiLanguage('vi', fakeDoc);
  const log = [];
  const off = app.onUiLanguageChange(lang => log.push(lang));
  app.setUiLanguage('en', fakeDoc);
  app.setUiLanguage('vi', fakeDoc);
  off();
  app.setUiLanguage('en', fakeDoc);
  assert.deepEqual(log, ['en', 'vi']);

  // 3. Every static data-i18n* attribute in docs/index.html must exist in EN_UI_STRINGS
  const builtHtml = readFileSync(join(__dirname, '../dist/site/index.html'), 'utf8');
  const attrRegex = /\bdata-i18n(?:-(?:placeholder|title|aria))?="([^"]+)"/g;
  const usedKeys = new Set();
  for (let m = attrRegex.exec(builtHtml); m; m = attrRegex.exec(builtHtml)) {
    usedKeys.add(m[1]);
  }
  assert.ok(usedKeys.size >= 80, `Expected >= 80 static data-i18n keys, found ${usedKeys.size}`);
  const missing = Array.from(usedKeys).filter(k => !Object.hasOwn(app.EN_UI_STRINGS, k));
  assert.deepEqual(missing, [], `Missing EN_UI_STRINGS keys: ${missing.join(', ')}`);
  assert.equal(
    /<label\b[^>]*\bdata-i18n=[^>]*>[^<]*<(?:input|select|textarea)\b/i.test(builtHtml),
    false,
    'data-i18n must not wrap a <label> containing child <input>/<select>/<textarea>',
  );

  // 4. DialogueInspector updates dynamic controls immediately on EN <-> VI switch
  app.setUiLanguage('vi', fakeDoc);
  const inspector = app.createDialogueInspector(
    { font: 'Arial', entries: [{ kind: 'dialogue', ja: 'こんにちは', translation: 'Xin chào' }], unplaced: [] },
    { onChange() {}, onSelect() {}, notify() {} },
  );
  assert.equal(created.find(n => n.tagName === 'BUTTON' && n.textContent === 'Thêm vùng chữ')?.dataset.gaButton, 'dialogue_add');
  app.setUiLanguage('en', fakeDoc);
  assert.equal(created.find(n => n.dataset?.gaButton === 'dialogue_add')?.textContent, 'Add box');
  assert.equal(created.find(n => n.dataset?.gaButton === 'dialogue_undo')?.textContent, 'Undo');
  assert.equal(created.find(n => n.dataset?.gaButton === 'dialogue_remove')?.textContent, 'Delete box');
  assert.ok(inspector.wrapper);
  app.setUiLanguage('vi', fakeDoc);
  assert.equal(created.find(n => n.dataset?.gaButton === 'dialogue_add')?.textContent, 'Thêm vùng chữ');
});

test('modularized raw/local-files helpers and SEO / offline PWA artifacts are complete', async () => {
  const { app } = loadFrontend({ atob: b64 => Buffer.from(b64, 'base64').toString('binary'), File, Blob });

  // 1. local-files helpers + catalog re-exports
  assert.equal(app.inferSharedSeriesTitle(['Solo Leveling Chap 1.cbz', 'Solo Leveling Chap 2.cbz']), 'Solo Leveling');
  const grouped = app.groupArchiveSeriesName([
    { name: 'Vol1_01.cbz', relPath: 'My Series/Vol1_01.cbz' },
    { name: 'Vol1_02.cbz', relPath: 'My Series/Vol1_02.cbz' },
  ]);
  assert.equal(grouped.get(0), 'My Series');
  assert.equal(grouped.get(1), 'My Series');
  assert.equal(app.dataUrlToImageFile('not-a-data-url', 'a.png'), null);
  const decodedImg = app.dataUrlToImageFile(
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'capture.png',
  );
  assert.ok(decodedImg instanceof File);
  assert.equal(decodedImg.name, 'capture.png');
  assert.equal(decodedImg.type, 'image/png');

  const pngBlob = new File([Buffer.from('89504e470d0a1a0a', 'hex')], 'page10.png', { type: 'image/png' });
  const pngBlob2 = new File([Buffer.from('89504e470d0a1a0a', 'hex')], 'page2.png', { type: 'image/png' });
  const unpacked = await app.unpackLocalFileBundles([pngBlob, pngBlob2], f => `Test Manga/Ch01/${f.name}`);
  assert.equal(unpacked.bundles.length, 1);
  assert.equal(unpacked.totalPages, 2);
  assert.equal(unpacked.bundles[0].entries[0].filename, 'page2.png');
  assert.equal(unpacked.bundles[0].entries[1].filename, 'page10.png');

  // 2. SEO + PWA generated files in docs/
  const robots = readFileSync(join(__dirname, '../dist/site/robots.txt'), 'utf8');
  assert.match(robots, /Sitemap:\s*https:\/\/lilyzono\.pages\.dev\/sitemap\.xml/);

  const sitemap = readFileSync(join(__dirname, '../dist/site/sitemap.xml'), 'utf8');
  assert.match(sitemap, /https:\/\/lilyzono\.pages\.dev\//);
  assert.match(sitemap, /https:\/\/lilyzono\.pages\.dev\/disclaimer\.html/);

  const manifest = JSON.parse(readFileSync(join(__dirname, '../dist/site/manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.id, './');
  assert.ok(Array.isArray(manifest.categories) && manifest.categories.includes('utilities'));
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 1);

  const ogPng = readFileSync(join(__dirname, '../dist/site/assets/og-preview.png'));
  assert.equal(ogPng.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(ogPng.subarray(12, 16).toString('ascii'), 'IHDR');
  assert.equal(ogPng.readUInt32BE(16), 1200);
  assert.equal(ogPng.readUInt32BE(20), 630);

  const indexHtml = readFileSync(join(__dirname, '../dist/site/index.html'), 'utf8');
  assert.match(indexHtml, /<link rel="canonical" href="https:\/\/lilyzono\.pages\.dev\/" \/>/);
  const ogVersion = createHash('sha256').update(ogPng).digest('hex').slice(0, 8);
  assert.ok(indexHtml.includes(`<meta property="og:image" content="https://lilyzono.pages.dev/assets/og-preview.png?v=${ogVersion}" />`));
  assert.match(indexHtml, /<meta name="twitter:card" content="summary_large_image" \/>/);

  const sw = readFileSync(join(__dirname, '../dist/site/sw.js'), 'utf8');
  assert.match(sw, /const CACHE_NAME = "lilyzono-shell-[a-f0-9]+"/);
  assert.match(sw, /PRECACHE_URLS = \[/);
  assert.match(sw, /url\.pathname\.startsWith\('\/api\/'\)/);
  assert.match(sw, /key\.startsWith\(SHELL_PREFIX\) && key !== CACHE_NAME/);

  // 3. Secondary HTML SEO tags
  for (const [fileName, expectedUrl] of [
    ['disclaimer.html', 'https://lilyzono.pages.dev/disclaimer.html'],
    ['software-licenses.html', 'https://lilyzono.pages.dev/software-licenses.html'],
    ['local-typeset.html', 'https://lilyzono.pages.dev/local-typeset.html'],
  ]) {
    const html = readFileSync(join(__dirname, '../dist/site', fileName), 'utf8');
    assert.ok(html.includes(`<link rel="canonical" href="${expectedUrl}" />`), `Missing canonical on ${fileName}`);
    assert.ok(html.includes('https://lilyzono.pages.dev/assets/og-preview.png'), `Missing og:image on ${fileName}`);
    assert.ok(html.includes('name="twitter:card"'), `Missing twitter:card on ${fileName}`);
  }
});
