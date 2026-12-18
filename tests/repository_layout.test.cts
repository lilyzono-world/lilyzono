const assert = require('node:assert/strict');
const { existsSync, readFileSync, statSync } = require('node:fs');
const { dirname, isAbsolute, resolve } = require('node:path');
const { test } = require('node:test');

const root = resolve(__dirname, '..');
const read = relative => readFileSync(resolve(root, relative), 'utf8');
const assertFile = relative => {
  const file = resolve(root, relative);
  assert.ok(existsSync(file) && statSync(file).isFile(), `Missing file: ${relative}`);
};

// These tests check the build's actual path declarations instead of relying on
// generated bundles or an already-populated Cargo cache to hide missing inputs.
test('Cargo entry points and local dependencies resolve after source moves', () => {
  for (const manifest of [
    'Cargo.toml',
    'crates/psd/Cargo.toml',
    'crates/script-core/Cargo.toml',
    'crates/wasm-editor/Cargo.toml',
    'crates/wasm-reader/Cargo.toml',
    'crates/reader-core/Cargo.toml',
    'crates/pipeline/Cargo.toml',
    'crates/translation-core/Cargo.toml',
    'crates/js-text/Cargo.toml',
    'crates/engine/Cargo.toml',
    'desktop/Cargo.toml',
    'native/Cargo.toml',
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
  assertFile('native/Cargo.lock');
  // One workspace at the root; native/ keeps its own.
  assert.match(read('Cargo.toml'), /^\[workspace\]$/m);
  assert.match(read('native/Cargo.toml'), /^\[workspace\]$/m);
  for (const crate of ['crates/engine', 'crates/js-text', 'crates/pipeline', 'crates/reader-core', 'crates/translation-core', 'crates/wasm-editor', 'crates/wasm-reader', 'crates/xtask', 'desktop']) {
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
  for (const config of ['tsconfig.json', 'tsconfig.tools.json']) {
    for (const pattern of JSON.parse(read(config)).include) {
      const prefix = pattern.split('*')[0].replace(/\/$/, '');
      assert.ok(existsSync(resolve(root, dirname(config), prefix)), `${config}: missing ${prefix}`);
    }
  }
});

test('CI and WASM build reference real crate manifests', () => {
  const paths = [...read('.github/workflows/ci.yml').matchAll(/--manifest-path\s+(\S+\/Cargo\.toml)/g)];
  assert.ok(paths.length >= 1, 'Expected the Native manifest reference in CI');
  for (const [, manifest] of paths) assertFile(manifest);
  const build = read('tools/build_wasm_editor.ts');
  const editor = build.match(/editor:\s*\['([^']+)',\s*'lilyzono_page',\s*'([^']+)'\]/);
  assert.ok(editor, 'WASM editor build declaration missing');
  assertFile(`${editor[1]}/Cargo.toml`);
  assert.equal(editor[2], 'dist/site/assets/koharu-page.wasm');
  const reader = build.match(/reader:\s*\['([^']+)',\s*'lilyzono_reader_wasm',\s*'([^']+)'\]/);
  assert.ok(reader, 'WASM reader build declaration missing');
  assertFile(`${reader[1]}/Cargo.toml`);
  assert.equal(reader[2], 'dist/site/assets/reader-core.wasm');
});

test('Docker packaging and compile-time includes retain valid source inputs', () => {
  for (const line of read('Dockerfile').split(/\r?\n/)) {
    if (!line.startsWith('COPY ') || line.startsWith('COPY --from=')) continue;
    const parts = line.trim().split(/\s+/);
    for (const source of parts.slice(1, -1)) {
      assert.ok(existsSync(resolve(root, source)), `Docker COPY source missing: ${source}`);
    }
  }
  assertFile('crates/psd/LICENSE-KOHARU');
  // Both compile-time includes must stay valid when the server directory moves.
  for (const source of ['server/src/desktop.rs', 'server/src/psd_manifest.rs']) {
    for (const [, include] of read(source).matchAll(/include_str!\("([^"]+)"\)/g)) {
      assert.ok(existsSync(resolve(root, dirname(source), include)), `${source}: missing ${include}`);
    }
  }
});

test('Cloudflare public output and routes stay at their established locations', () => {
  assert.match(read('wrangler.toml'), /^pages_build_output_dir\s*=\s*"\.\/dist\/site"$/m);
  for (const file of [
    'site/_headers',
    'site/_routes.json',
    'site/styles.css',
    'functions/[[retiredAsset]].ts',
    'functions/api/translate/ja-en.ts',
    'functions/api/official/chapters.ts',
  ]) assertFile(file);
});

test('developer navigation has no broken local documentation links', () => {
  for (const document of [
    'README.md',
    'README.vi.md',
    'CONTRIBUTING.md',
    'NOTICE.md',
    'docs/README.md',
    'docs/engine.md',
    'docs/guides/huong-dan-su-dung.md',
    'docs/architecture/repository-layout.md',
    'docs/guides/koharu-pipeline.md',
    'docs/guides/native-benchmark.md',
    'docs/guides/web-gpu-benchmark.md',
    'docs/research/balloon-research.md',
    'desktop/README.md',
    'native/README.md',
    'deploy/maintenance/README.md',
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
