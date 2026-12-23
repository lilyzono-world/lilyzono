const assert = require('node:assert/strict');
const { existsSync, readFileSync, statSync } = require('node:fs');
const { dirname, isAbsolute, resolve } = require('node:path');
const { test } = require('node:test');

const root = resolve(__dirname, '../..');
const read = relative => readFileSync(resolve(root, relative), 'utf8');
const assertFile = relative => {
  const file = resolve(root, relative);
  assert.ok(existsSync(file) && statSync(file).isFile(), `Missing file: ${relative}`);
};

// These tests check the build's actual path declarations instead of relying on
// generated bundles or an already-populated Cargo cache to hide missing inputs.
test('Cargo entry points and local dependencies resolve after source moves', () => {
  for (const manifest of [
    'crates/psd/Cargo.toml',
    'crates/script-core/Cargo.toml',
    'crates/wasm-editor/Cargo.toml',
    'crates/pipeline/Cargo.toml',
    'crates/translation-core/Cargo.toml',
    'crates/js-text/Cargo.toml',
    'crates/engine/Cargo.toml',
    'desktop/Cargo.toml',
  ]) {
    for (const match of read(manifest).matchAll(/\bpath\s*=\s*"([^"]+)"/g)) {
      const input = resolve(root, dirname(manifest), match[1]);
      assert.ok(existsSync(input), `${manifest}: missing ${match[1]}`);
      if (statSync(input).isDirectory()) {
        assert.ok(existsSync(resolve(input, 'Cargo.toml')), `${manifest}: dependency is not a crate`);
      }
    }
  }
  assertFile('Cargo.lock');
  // One workspace at the root.
  assert.match(read('Cargo.toml'), /^\[workspace\]$/m);
  for (const crate of ['crates/engine', 'crates/js-text', 'crates/pipeline', 'crates/translation-core', 'crates/wasm-editor', 'crates/xtask', 'desktop']) {
    assert.ok(!existsSync(resolve(root, crate, 'Cargo.lock')), `${crate} must use the workspace lockfile`);
  }
});

test('frontend build entries and TypeScript include roots exist', () => {
  for (const tool of ['tools/build_frontend.ts']) {
    const entries = [...read(tool).matchAll(/new URL\('([^']*frontend\/[^']*)', import\.meta\.url\)/g)];
    assert.ok(entries.length > 0, `${tool}: no frontend input paths found`);
    for (const [, entry] of entries) {
      assert.ok(existsSync(resolve(root, dirname(tool), entry)), `${tool}: missing ${entry}`);
    }
  }
  for (const config of ['tsconfig.json', 'tools/tsconfig.json', 'desktop/pages/tsconfig.json']) {
    for (const pattern of JSON.parse(read(config)).include) {
      const prefix = pattern.split('*')[0].replace(/\/$/, '');
      assert.ok(existsSync(resolve(root, dirname(config), prefix)), `${config}: missing ${prefix}`);
    }
  }
});

test('the WASM build references a real crate manifest', () => {
  const build = read('tools/build_wasm_editor.ts');
  const manifest = build.match(/'--manifest-path', '([^']+)'/);
  assert.ok(manifest, 'WASM build manifest missing');
  assertFile(manifest[1]);
  assert.match(build, /'dist\/site\/assets\/koharu-page\.wasm'/);
});

test('the licenses that go into the Windows package are there', () => {
  const added = [...read('desktop/notices.py').matchAll(/\broot \/ '([^']+)' \/ '([^']+\.txt)'/g)];
  assert.ok(added.length > 0, 'desktop/notices.py adds no license of its own');
  for (const [, folder, file] of added) assertFile(`desktop/${folder}/${file}`);
  for (const [, from] of read('.github/workflows/desktop.yml').matchAll(/Copy-Item (desktop\/\S+)/g)) {
    assert.ok(existsSync(resolve(root, from.replace(/\/\*\.txt$/, ''))), `desktop.yml: missing ${from}`);
  }
});

test('developer navigation has no broken local documentation links', () => {
  for (const document of [
    'README.md',
    'README.vi.md',
    'README.fr.md',
    'CONTRIBUTING.md',
    'NOTICE.md',
    'docs/README.md',
    'docs/guides/huong-dan-su-dung.md',
    'docs/guides/user-guide.md',
    'docs/architecture/repository-layout.md',
    'docs/architecture/repository-layout.en.md',
    'docs/guides/koharu-pipeline.md',
    'docs/guides/koharu-pipeline.en.md',
    'desktop/README.md',
    'tests/page-quality/README.md',
    'SECURITY.md',
    'CHANGELOG.md',
  ]) {
    for (const [, href] of read(document).matchAll(/\]\(([^)]+)\)/g)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#')) continue;
      const path = decodeURIComponent(href.split(/[?#]/)[0]);
      assert.ok(!isAbsolute(path), `${document}: use portable relative links`);
      assert.ok(existsSync(resolve(root, dirname(document), path)), `${document}: broken link ${href}`);
    }
  }
});

test('the CSP allows the onnxruntime-web CDN build that package.json installs', () => {
  const version = JSON.parse(read('package.json')).devDependencies['onnxruntime-web'];
  assert.ok(read('site/_headers').includes(`https://cdn.jsdelivr.net/npm/onnxruntime-web@${version}/dist/`),
    `site/_headers must allow onnxruntime-web@${version} (workers load its asyncify WASM from jsdelivr)`);
});
