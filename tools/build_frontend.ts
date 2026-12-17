import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { build, type BuildOptions } from 'esbuild';

// Hand-written static files live in site/; everything is assembled in dist/site/,
// which Cloudflare Pages deploys. build:editor writes koharu-page.wasm there first.
const docsDir = new URL('../dist/site/', import.meta.url);
cpSync(new URL('../site/', import.meta.url), docsDir, { recursive: true });
const bufferHash = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex').slice(0, 8);
const assetHash = (rel: string): string =>
  bufferHash(readFileSync(new URL(rel, docsDir)));

const options: BuildOptions = {
  bundle: true,
  target: 'es2020',
  minify: true,
  sourcemap: false,
  drop: ['debugger'],
  legalComments: 'eof',
};

await build({
  ...options,
  entryPoints: [fileURLToPath(new URL('../frontend/native-status.ts', import.meta.url))],
  outfile: fileURLToPath(new URL('../dist/site/assets/native-status.js', import.meta.url)),
  format: 'esm',
});

await build({
  ...options,
  entryPoints: [fileURLToPath(new URL('../frontend/theme.ts', import.meta.url))],
  outfile: fileURLToPath(new URL('../dist/site/assets/theme.js', import.meta.url)),
  format: 'iife',
});

await build({
  ...options,
  entryPoints: [fileURLToPath(new URL('../frontend/analytics.ts', import.meta.url))],
  outfile: fileURLToPath(new URL('../dist/site/assets/analytics.js', import.meta.url)),
  format: 'iife',
});

const bergamot = new URL('../dist/site/assets/bergamot/', import.meta.url);
const dependency = new URL('../node_modules/@browsermt/bergamot-translator/', import.meta.url);
mkdirSync(new URL('worker/', bergamot), { recursive: true });
for (const file of [
  'translator.js',
  'worker/translator-worker.js',
  'worker/bergamot-translator-worker.js',
  'worker/bergamot-translator-worker.wasm',
]) {
  copyFileSync(new URL(file, dependency), new URL(file, bergamot));
}

await build({
  ...options,
  entryPoints: [fileURLToPath(new URL('../frontend/local-typeset/scene-gpu-worker.ts', import.meta.url))],
  outfile: fileURLToPath(new URL('../dist/site/assets/scene-gpu-worker.js', import.meta.url)),
  format: 'esm',
});
await build({
  ...options,
  entryPoints: [fileURLToPath(new URL('../frontend/local-typeset/glyph-gpu-worker.ts', import.meta.url))],
  outfile: fileURLToPath(new URL('../dist/site/assets/glyph-gpu-worker.js', import.meta.url)),
  format: 'esm',
});
await build({
  ...options,
  entryPoints: [fileURLToPath(new URL('../frontend/local-typeset/lama-gpu-worker.ts', import.meta.url))],
  outfile: fileURLToPath(new URL('../dist/site/assets/lama-gpu-worker.js', import.meta.url)),
  format: 'esm',
});

await build({
  ...options,
  define: { __HASH_KOHARU_WASM__: JSON.stringify(assetHash('assets/koharu-page.wasm')) },
  entryPoints: [fileURLToPath(new URL('../frontend/translation/koharu-layout-worker.ts', import.meta.url))],
  outfile: fileURLToPath(new URL('../dist/site/assets/koharu-layout-worker.js', import.meta.url)),
  format: 'esm',
});
const baseDefine = {
  __HASH_KOHARU_LAYOUT_WORKER__: JSON.stringify(assetHash('assets/koharu-layout-worker.js')),
  __HASH_KOHARU_WASM__: JSON.stringify(assetHash('assets/koharu-page.wasm')),
  __HASH_SCENE_GPU_WORKER__: JSON.stringify(assetHash('assets/scene-gpu-worker.js')),
  __HASH_GLYPH_GPU_WORKER__: JSON.stringify(assetHash('assets/glyph-gpu-worker.js')),
  __HASH_LAMA_GPU_WORKER__: JSON.stringify(assetHash('assets/lama-gpu-worker.js')),
};

await build({
  ...options,
  define: baseDefine,
  entryPoints: [fileURLToPath(new URL('../frontend/translation/japanese-worker.ts', import.meta.url))],
  outfile: fileURLToPath(new URL('../dist/site/assets/ja-en-worker.js', import.meta.url)),
  format: 'esm',
});

const appDefine = {
  ...baseDefine,
  __HASH_JA_EN_WORKER__: JSON.stringify(assetHash('assets/ja-en-worker.js')),
};

rmSync(new URL('assets/chunks/', docsDir), { recursive: true, force: true });
rmSync(new URL('assets/bundles/', docsDir), { recursive: true, force: true });
mkdirSync(new URL('assets/bundles/', docsDir), { recursive: true });
for (const legacy of ['assets/app.min.css', 'assets/lilyzono.js', 'assets/local-typeset.js']) {
  rmSync(new URL(legacy, docsDir), { force: true });
}

const appBuild = await build({
  ...options,
  metafile: true,
  define: appDefine,
  entryPoints: { lilyzono: fileURLToPath(new URL('../frontend/app.ts', import.meta.url)) },
  outdir: fileURLToPath(new URL('../dist/site/assets', import.meta.url)),
  entryNames: 'bundles/[name]-[hash]',
  chunkNames: 'chunks/[name]-[hash]',
  format: 'esm',
  splitting: true,
});
const lilyzonoOut = Object.keys(appBuild.metafile.outputs).find(p =>
  /assets[\\/]bundles[\\/]lilyzono-[^\\/]+\.js$/.test(p),
);
if (!lilyzonoOut) throw new Error('Missing hashed lilyzono bundle output');
const lilyzonoBundleRel = `assets/bundles/${lilyzonoOut.split(/[\\/]/).at(-1)}`;

const cssBuild = await build({
  stdin: {
    contents: [
      "@import './styles.css';",
      "@import './assets/local-typeset.css';",
      "@import './assets/workbench.css';",
      "@import './assets/canvas-tools.css';",
      "@import './assets/reader-home.css';",
      "@import './assets/studio-desk.css';",
      "@import './assets/studio-layers.css';",
      "@import './assets/reader-desk.css';",
      "@import './assets/library-plus.css';",
      "@import './assets/smart-reader.css';",
      "@import './assets/bubble-translate.css';",
      "@import './assets/series-memory.css';",
      "@import './assets/offline.css';",
      "@import './assets/studio-batch.css';",
      "@import './assets/studio-quality.css';",
      "@import './assets/quick-guide.css';",
      "@import './assets/chapter-scan.css';",
      "@import './assets/personal-library.css';",
      "@import './assets/reader-enhance.css';",
      "@import './assets/reader-queue.css';",
      "@import './assets/reader-review.css';",
      "@import './assets/app-shell.css';",
    ].join('\n'),
    resolveDir: fileURLToPath(docsDir),
    loader: 'css',
  },
  bundle: true,
  minify: true,
  write: false,
});
const cssBytes = cssBuild.outputFiles[0].contents;
const appCssRel = `assets/bundles/app-${bufferHash(cssBytes)}.min.css`;
writeFileSync(new URL(appCssRel, docsDir), cssBytes);

const localBuild = await build({
  ...options,
  metafile: true,
  define: appDefine,
  entryPoints: { 'local-typeset': fileURLToPath(new URL('../frontend/local-typeset/workspace.ts', import.meta.url)) },
  outdir: fileURLToPath(new URL('../dist/site/assets', import.meta.url)),
  entryNames: 'bundles/[name]-[hash]',
  format: 'esm',
});
const localOut = Object.keys(localBuild.metafile.outputs).find(p =>
  /assets[\\/]bundles[\\/]local-typeset-[^\\/]+\.js$/.test(p),
);
if (!localOut) throw new Error('Missing hashed local-typeset bundle output');
const localTypesetBundleRel = `assets/bundles/${localOut.split(/[\\/]/).at(-1)}`;

const pages = new URL('../frontend/pages/', import.meta.url);
// ORT's pthread workers load their module from the same origin as the editor.
for (const file of ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.asyncify.mjs']) {
  copyFileSync(
    new URL(`../node_modules/onnxruntime-web/dist/${file}`, import.meta.url),
    new URL(`../dist/site/assets/${file}`, import.meta.url),
  );
}
const stampedAssets = [
  'assets/theme.js',
  'styles.css',
  'assets/local-typeset.css',
  'assets/workbench.css',
  'assets/canvas-tools.css',
  'assets/reader-home.css',
];
const brandAssets = [
  'assets/icon.png',
  'assets/icon-192.png',
  'assets/icon-512.png',
  'assets/icon.ico',
  'assets/og-preview.png',
];
const brandVersions = new Map(brandAssets.map(asset => [asset, assetHash(asset)]));
const brandUrl = (asset: string): string => `${asset}?v=${brandVersions.get(asset)}`;
const stampBrandAssets = (markup: string): string => markup.replace(
  /(src|href|content)=(['"])((?:https:\/\/lilyzono\.pages\.dev)?\/?)(assets\/[\w.-]+)(?:\?v=[^'"#]*)?\2/g,
  (match: string, attribute: string, quote: string, prefix: string, asset: string) =>
    brandVersions.has(asset) ? `${attribute}=${quote}${prefix}${brandUrl(asset)}${quote}` : match,
);
const stampAssets = (markup: string): string => {
  let out = stampBrandAssets(markup);
  for (const asset of stampedAssets) {
    const escaped = asset.replaceAll('.', '\\.');
    out = out.replace(
      new RegExp(`(src|href)=(["'])${escaped}(?:\\?v=[^"']*)?\\2`, 'g'),
      `$1=$2${asset}?v=${assetHash(asset)}$2`,
    );
  }
  out = out.replace(
    /(href)=(["'])assets\/(?:app\.min\.css|bundles\/app-[^"']+\.min\.css)(?:\?v=[^"']*)?\2/g,
    `$1=$2${appCssRel}$2`,
  );
  out = out.replace(
    /(src)=(["'])assets\/(?:lilyzono\.js|bundles\/lilyzono-[^"']+\.js)(?:\?v=[^"']*)?\2/g,
    `$1=$2${lilyzonoBundleRel}$2`,
  );
  out = out.replace(
    /(src)=(["'])assets\/(?:local-typeset\.js|bundles\/local-typeset-[^"']+\.js)(?:\?v=[^"']*)?\2/g,
    `$1=$2${localTypesetBundleRel}$2`,
  );
  return out;
};
const readHtml = (name: string): string => readFileSync(new URL(`${name}.html`, pages), 'utf8').replaceAll('\r\n', '\n');
const html = stampAssets(
  readHtml('index')
    .replace('<!DOCTYPE html>', '<!DOCTYPE html>\n<!-- Generated by npm run build:web from frontend/pages/index.html. -->')
    .replace(/^([ \t]*)<!-- include: ([a-z-]+) -->$/gm, (_, indent: string, name: string) =>
      readHtml(name).trimEnd().split('\n').map(line => (line ? indent + line : '')).join('\n')),
);
writeFileSync(new URL('../dist/site/index.html', import.meta.url), html);

const localTypesetUrl = new URL('local-typeset.html', docsDir);
const localTypesetHtml = stampAssets(readFileSync(localTypesetUrl, 'utf8').replaceAll('\r\n', '\n'));
writeFileSync(localTypesetUrl, localTypesetHtml);

for (const name of ['disclaimer.html', 'software-licenses.html', '404.html', 'read/index.html']) {
  const url = new URL(name, docsDir);
  writeFileSync(url, stampBrandAssets(readFileSync(url, 'utf8').replaceAll('\r\n', '\n')));
}
const manifestUrl = new URL('manifest.webmanifest', docsDir);
const manifest = JSON.parse(readFileSync(manifestUrl, 'utf8')) as {
  icons?: { src: string }[];
  screenshots?: { src: string }[];
};
for (const entry of [...(manifest.icons ?? []), ...(manifest.screenshots ?? [])]) {
  const asset = entry.src.replace(/\?v=[^#]*$/, '');
  if (brandVersions.has(asset)) entry.src = brandUrl(asset);
}
writeFileSync(manifestUrl, `${JSON.stringify(manifest, null, 2)}\n`);

// Versioned local WASM assets; no runtime CDN dependency for the inference engine.
const llmAssets = new URL('../dist/site/assets/wllama/4.0.0/', import.meta.url);
mkdirSync(llmAssets, { recursive: true });
copyFileSync(new URL('../node_modules/@wllama/wllama/esm/wasm/wllama.wasm', import.meta.url), new URL('wllama.wasm', llmAssets));
copyFileSync(new URL('../node_modules/@wllama/wllama-compat/wasm/wllama.wasm', import.meta.url), new URL('compat.wasm', llmAssets));
copyFileSync(new URL('../node_modules/@wllama/wllama/LICENCE', import.meta.url), new URL('LICENSE.txt', llmAssets));

// A fresh service worker may not control the page that installed it. Cache the
// full static import graph so the library can start offline on the next visit.
// Dynamic imports (including model runtimes) still require a user action.
const shellChunks = new Set<string>();
function includeImports(path: string): void {
  for (const dependency of appBuild.metafile.outputs[path].imports) {
    if (dependency.external || dependency.kind !== 'import-statement') continue;
    const relative = dependency.path.replaceAll('\\', '/').match(/(?:^|\/)(assets\/chunks\/[^/]+\.js)$/)?.[1];
    if (!relative || shellChunks.has(relative)) continue;
    shellChunks.add(relative);
    includeImports(dependency.path);
  }
}
includeImports(lilyzonoOut);
const precacheUrls = [
  './',
  './index.html',
  './manifest.webmanifest',
  `./${appCssRel}`,
  `./${lilyzonoBundleRel}`,
  ...[...shellChunks].sort().map(path => `./${path}`),
  `./assets/theme.js?v=${assetHash('assets/theme.js')}`,
  './assets/analytics.js',
  './assets/guide-train.svg',
  './assets/ComicNeue-Bold.ttf',
  './assets/PatrickHand-Regular.ttf',
  `./${brandUrl('assets/icon.png')}`,
  `./${brandUrl('assets/icon-192.png')}`,
  `./${brandUrl('assets/icon-512.png')}`,
];

// Include the whole branding revision so even a social-card/ICO-only change updates the shell.
const shellRevision = { precacheUrls, branding: [...brandVersions], manifest: assetHash('manifest.webmanifest') };
const shellCacheName = `lilyzono-shell-${bufferHash(Buffer.from(JSON.stringify(shellRevision)))}`;
const swSource = `// Auto-generated by tools/build_frontend.ts.
const CACHE_NAME = ${JSON.stringify(shellCacheName)};
const SHELL_PREFIX = 'lilyzono-shell-';
const PRECACHE_URLS = ${JSON.stringify(precacheUrls, null, 2)};

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await Promise.allSettled(PRECACHE_URLS.map((url) => cache.add(url)));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((key) => key.startsWith(SHELL_PREFIX) && key !== CACHE_NAME)
        .map((key) => caches.delete(key)),
    );
    await self.clients.claim();
  })());
});

// Installed PWA: consume the Web Share Target POST locally, not via fetch().
// No image cache or persistent inbox. A new navigation gets a one-use random ticket.
const scanShares = new Map();
async function receiveScan(req) {
  const redirect = ticket => Response.redirect(self.location.origin + '/#scan-share=' + ticket, 303);
  try {
    if (req.mode !== 'navigate' || Number(req.headers.get('content-length')) > 100 * 1024 * 1024) return redirect('invalid');
    const files = (await req.formData()).getAll('screenshots');
    if (!files.length || files.length > 120 || files.some(file => !(file instanceof File) || !file.size ||
        !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 32 * 1024 * 1024) ||
        files.reduce((size, file) => size + file.size, 0) > 96 * 1024 * 1024) return redirect('invalid');
    const ticket = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
    if (scanShares.size >= 2) scanShares.delete(scanShares.keys().next().value);
    scanShares.set(ticket, { files, expires: Date.now() + 60000 });
    setTimeout(() => scanShares.delete(ticket), 60000);
    return redirect(ticket);
  } catch { return redirect('invalid'); }
}
self.addEventListener('message', event => {
  if (event.origin !== self.location.origin || event.data?.type !== 'take-scan' || !event.ports[0]) return;
  const { ticket } = event.data;
  const entry = scanShares.get(ticket);
  scanShares.delete(ticket);
  event.ports[0].postMessage(entry && entry.expires > Date.now() ? entry.files : []);
});
self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.method === 'POST' && url.pathname === '/share-scan') {
    event.respondWith(receiveScan(req));
    return;
  }
  if (req.method !== 'GET' || req.cache === 'no-store') return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/downloads/')) return;

  if (req.mode === 'navigate') {
    const isAppShell = url.pathname === '/' || url.pathname === '/index.html';
    const navigationKey = isAppShell ? './' : url.pathname;
    event.respondWith((async () => {
      try {
        const network = await fetch(req);
        if (network && network.ok && network.type === 'basic') {
          const cache = await caches.open(CACHE_NAME);
          cache.put(navigationKey, network.clone()).catch(() => {});
        }
        return network;
      } catch {
        const cache = await caches.open(CACHE_NAME);
        return (await cache.match(navigationKey)) ||
          (isAppShell ? await cache.match('./index.html') : undefined) || Response.error();
      }
    })());
    return;
  }

  const versionedWorkerOrWasm =
    url.searchParams.has('v') &&
    (url.pathname === '/assets/koharu-page.wasm' ||
      url.pathname === '/assets/ort-wasm-simd-threaded.wasm' ||
      url.pathname === '/assets/ja-en-worker.js' ||
      url.pathname === '/assets/scene-gpu-worker.js' ||
      url.pathname === '/assets/glyph-gpu-worker.js' ||
      url.pathname === '/assets/lama-gpu-worker.js' ||
      url.pathname === '/assets/koharu-layout-worker.js');

  const immutable =
    url.pathname.startsWith('/assets/bundles/') ||
    url.pathname.startsWith('/assets/chunks/') ||
    url.pathname.startsWith('/assets/wllama/') ||
    versionedWorkerOrWasm;

  if (immutable) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(req);
      if (cached) return cached;
      const network = await fetch(req);
      if (network && network.ok && network.type === 'basic' &&
          (!url.pathname.endsWith('.wasm') || network.headers.get('Content-Type')?.startsWith('application/wasm'))) {
        cache.put(req, network.clone()).catch(() => {});
      }
      return network;
    })());
    return;
  }

  event.respondWith((async () => {
    try {
      const network = await fetch(req);
      if (network && network.ok && network.type === 'basic') {
        const cache = await caches.open(CACHE_NAME);
        cache.put(req, network.clone()).catch(() => {});
      }
      return network;
    } catch {
      const cache = await caches.open(CACHE_NAME);
      return (await cache.match(req)) || Response.error();
    }
  })());
});
`;
writeFileSync(new URL('../dist/site/sw.js', import.meta.url), swSource);
