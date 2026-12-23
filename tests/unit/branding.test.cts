const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');

const docs = join(__dirname, '../../dist/site');
const read = file => readFileSync(join(docs, file));
const hash = bytes => createHash('sha256').update(bytes).digest('hex').slice(0, 8);
const icon = 'assets/icon.png';
const versioned = asset => `${asset}?v=${hash(read(asset))}`;

test('the header logo and the app icon come from the brand files', () => {
  assert.equal(read(icon)[25], 6, 'Header icon should support transparency');
  assert.deepEqual(read(icon), readFileSync(join(__dirname, '../../site', icon)));

  const ico = readFileSync(join(__dirname, '../../desktop/Lilyzono.ico'));
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  const sizes = Array.from({ length: ico.readUInt16LE(4) }, (_, i) => {
    const pos = 6 + 16 * i;
    const width = ico[pos] || 256;
    assert.equal(ico[pos + 1] || 256, width);
    assert.ok(ico.readUInt32LE(pos + 12) + ico.readUInt32LE(pos + 8) <= ico.length);
    return width;
  });
  assert.ok([16, 32, 48, 256].every(size => sizes.includes(size)), sizes.join(', '));
  const master = readFileSync(join(__dirname, '../../docs/brand/logo.svg'), 'utf8');
  assert.match(master, /<title(?: id="title")?>Lilyzono - Neural Lily Energy Core<\/title>/);
  assert.match(master, /<linearGradient\b/);
});

test('every logo reference and the shell cache use the logo revision', () => {
  for (const page of ['index.html', 'disclaimer.html', 'software-licenses.html']) {
    const markup = read(page).toString('utf8');
    assert.ok(markup.includes(`href="${versioned(icon)}"`));
    assert.ok(markup.includes(`src="${versioned(icon)}"`));
    assert.doesNotMatch(markup, /(?:src|href)="[^"\s]*assets\/icon\.png"/);
  }
  const sw = read('sw.js').toString('utf8');
  const precacheUrls = JSON.parse(sw.match(/const PRECACHE_URLS = (\[[\s\S]*?\]);/)[1]);
  assert.ok(precacheUrls.includes(`./${versioned(icon)}`));
  assert.ok(sw.includes(`const CACHE_NAME = "lilyzono-shell-${hash(Buffer.from(JSON.stringify(precacheUrls)))}";`));
});
