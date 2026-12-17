const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');

const docs = join(__dirname, '../dist/site');
const read = file => readFileSync(join(docs, file));
const hash = bytes => createHash('sha256').update(bytes).digest('hex').slice(0, 8);
const brandPaths = ['assets/icon.png', 'assets/icon-192.png', 'assets/icon-512.png', 'assets/icon.ico', 'assets/og-preview.png'];
const versioned = asset => `${asset}?v=${hash(read(asset))}`;

function pngSize(bytes) {
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(bytes.toString('ascii', 12, 16), 'IHDR');
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

test('branding assets provide new header, share card and installable icons', () => {
  const manifest = JSON.parse(read('manifest.webmanifest'));
  for (const entry of [...manifest.icons, ...manifest.screenshots]) {
    const asset = entry.src.split('?')[0];
    assert.ok(brandPaths.includes(asset));
    assert.equal(entry.src, versioned(asset));
    assert.deepEqual(pngSize(read(asset)), entry.sizes.split('x').map(Number));
  }
  assert.deepEqual(pngSize(read('assets/og-preview.png')), [1200, 630]);
  for (const size of [192, 512]) {
    assert.ok(manifest.icons.some(i => i.purpose === 'maskable' && i.sizes === `${size}x${size}`));
    assert.equal(read(`assets/icon-${size}.png`)[25], 2, 'Maskable icon should have an opaque RGB background');
  }
  assert.equal(read('assets/icon.png')[25], 6, 'Header icon should support transparency');

  const ico = read('assets/icon.ico');
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  const sizes = Array.from({ length: ico.readUInt16LE(4) }, (_, i) => {
    const pos = 6 + 16 * i;
    const width = ico[pos] || 256;
    assert.equal(ico[pos + 1] || 256, width);
    assert.ok(ico.readUInt32LE(pos + 12) + ico.readUInt32LE(pos + 8) <= ico.length);
    return width;
  });
  assert.deepEqual(sizes.sort((a, b) => a - b), [16, 24, 32, 48, 64, 128, 256]);
  for (const name of ['icon.png', 'icon.ico']) {
    assert.deepEqual(read(`assets/${name}`), readFileSync(join(__dirname, '../assets', name)));
  }
  const master = readFileSync(join(__dirname, '../assets/branding/energy-core.svg'), 'utf8');
  assert.match(master, /<title>Lilyzono - Neural Lily Energy Core<\/title>|<title id="title">Lilyzono - Neural Lily Energy Core<\/title>/);
  assert.match(master, /<linearGradient\b/);
});

test('every public logo reference and the shell cache use the branding revision', () => {
  for (const page of ['index.html', 'local-typeset.html', 'disclaimer.html', 'software-licenses.html', '404.html', 'read/index.html']) {
    const markup = read(page).toString('utf8');
    const icon = versioned('assets/icon.png');
    if (page === '404.html' || page === 'read/index.html') assert.ok(markup.includes(`href="/${icon}"`));
    else {
      assert.ok(markup.includes(`href="${icon}"`));
      assert.ok(markup.includes(`src="${icon}"`));
      assert.ok(markup.includes(`content="https://lilyzono.pages.dev/${versioned('assets/og-preview.png')}"`));
    }
    assert.doesNotMatch(markup, /(?:src|href|content)="[^"\s]*assets\/(?:icon(?:-192|-512)?\.png|icon\.ico|og-preview\.png)"/);
  }
  const sw = read('sw.js').toString('utf8');
  const precacheUrls = JSON.parse(sw.match(/const PRECACHE_URLS = (\[[\s\S]*?\]);/)[1]);
  assert.ok(precacheUrls.includes('./manifest.webmanifest'));
  for (const asset of brandPaths.slice(0, 3)) assert.ok(precacheUrls.includes(`./${versioned(asset)}`));
  const revision = { precacheUrls, branding: brandPaths.map(path => [path, hash(read(path))]), manifest: hash(read('manifest.webmanifest')) };
  assert.ok(sw.includes(`const CACHE_NAME = "lilyzono-shell-${hash(Buffer.from(JSON.stringify(revision)))}";`));
});
