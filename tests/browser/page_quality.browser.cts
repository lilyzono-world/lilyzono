// Measures detection, reading and cleanup on the drawn pages in tests/page-quality.
// Not part of CI: the first run downloads the models, and a page takes minutes on a CPU.
// tests/page-quality/README.md explains the numbers and how to draw the pages again.
const { readFileSync, path, ROOT, DOCS_DIR, startStaticDocsServer, CdpClient, launchBrowser } = require('../helpers/browser-support.cts');
const { buildSync } = require('esbuild');
const { createHash, randomUUID } = require('node:crypto');
const { mkdirSync, rmSync, writeFileSync } = require('node:fs');

const PAGES = path.join(__dirname, '../page-quality', 'pages');
// Outside dist/site, so a build does not remove the downloaded models.
const OUTPUT = path.join(ROOT, 'dist', 'page-quality');
const KINDS = { balloon: 'Balloons', caption: 'Captions', free: 'Text on art', effect: 'Sound effects' };

/** As in the build, so that a changed core or worker is not answered from the pages the browser kept. */
const HASHED = {
  __HASH_KOHARU_WASM__: 'koharu-page.wasm',
  __HASH_KOHARU_LAYOUT_WORKER__: 'koharu-layout-worker.js',
  __HASH_SCENE_GPU_WORKER__: 'scene-gpu-worker.js',
  __HASH_GLYPH_GPU_WORKER__: 'glyph-gpu-worker.js',
  __HASH_LAMA_GPU_WORKER__: 'lama-gpu-worker.js',
  __HASH_PICTURE_WORKER__: 'picture-worker.js',
};
const assetHash = file => createHash('sha256').update(readFileSync(path.join(DOCS_DIR, 'assets', file))).digest('hex').slice(0, 8);

function report(results) {
  const all = Object.values(results);
  const lines = all.flatMap(page => page.lines);
  const percent = (part, whole) => whole ? `${Math.round((part / whole) * 100)}%` : '–';
  const rows = Object.entries(KINDS).map(([kind, name]) => {
    const own = lines.filter(line => line.kind === kind);
    const read = own.filter(line => line.found);
    const characters = read.reduce((sum, line) => sum + [...line.text].length, 0);
    const wrong = read.reduce((sum, line) => sum + line.wrongCharacters, 0);
    return `| ${name} | ${own.length} | ${read.length} | ${percent(characters - wrong, characters)} | ${own.filter(line => line.left <= 2).length} |`;
  });
  const pages = Object.entries(results).map(([name, page]) =>
    `| ${name} | ${page.falseRegions} | ${page.damage}% | ${page.repair} | ${page.detectSeconds} s | ${page.cleanSeconds} s |`);
  const misses = Object.entries(results).flatMap(([name, page]) => page.lines
    .filter(line => !line.found || line.wrongCharacters || line.left > 2)
    .map(line => `- ${name}: ${line.text}${line.found ? '' : ', not found'}${line.found && line.wrongCharacters ? `, read as ${line.read || 'nothing'}` : ''}${line.left > 2 ? `, ${line.left}% of its pixels left` : ''}`));
  return [
    '| Text | Lines | Found | Characters read correctly | Removed |', '| --- | --- | --- | --- | --- |', ...rows, '',
    '| Page | False regions | Pixels changed outside the text | Difference where text was | Detect & OCR | Clean text |', '| --- | --- | --- | --- | --- | --- |', ...pages, '',
    ...misses,
  ].join('\n');
}

(async () => {
  const args = process.argv.slice(2);
  const draw = args.includes('--draw');
  const truth = draw ? {} : JSON.parse(readFileSync(path.join(PAGES, 'lines.json'), 'utf8'));
  const unknown = args.find(name => !draw && !truth[name]);
  if (unknown) throw new Error(`No page named ${unknown}. Pages: ${Object.keys(truth).join(', ')}`);
  const bundle = `page-quality-${randomUUID()}.js`;
  const artifact = path.join(DOCS_DIR, 'assets', bundle);
  buildSync({
    stdin: { contents: draw ? "export * from './draw.js';" : "export * from './measure.js';", resolveDir: path.join(__dirname, '../page-quality') },
    bundle: true, format: 'esm', outfile: artifact,
    define: Object.fromEntries(Object.entries(HASHED).map(([name, file]) => [name, JSON.stringify(assetHash(file))])),
  });
  mkdirSync(OUTPUT, { recursive: true });
  // The browser keeps the downloaded models by the site's address, so that stays the same between runs.
  const server = await startStaticDocsServer(4179);
  let chrome, cdp;
  try {
    let port;
    // The profile stays, with the downloaded models. The port that the last run left in it must not.
    rmSync(path.join(OUTPUT, 'profile-1', 'DevToolsActivePort'), { force: true });
    ({ proc: chrome, port } = await launchBrowser(OUTPUT));
    const target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page');
    cdp = new CdpClient(target.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    const ready = new Promise(resolve => cdp.on('Page.loadEventFired', resolve));
    await cdp.send('Page.navigate', { url: 'http://127.0.0.1:4179/' });
    await ready;
    await cdp.evaluate(`import('/assets/${bundle}').then(api => { globalThis.api = api; })`);
    await cdp.evaluate(`globalThis.toBase64 = async blob => { let text = ''; const bytes = new Uint8Array(await blob.arrayBuffer()); for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768)); return btoa(text); }`);
    if (draw) {
      await cdp.evaluate('api.loadFonts()');
      const names = await cdp.evaluate('api.PAGES.map(page => page.name)');
      mkdirSync(PAGES, { recursive: true });
      for (const [index, name] of names.entries()) {
        const page = await cdp.evaluate(`(async () => {
          const { raw, art, lines } = api.drawPage(api.PAGES[${index}], ${index + 1});
          // Quality 1 is lossless in Chromium.
          const encode = canvas => new Promise(resolve => canvas.toBlob(blob => resolve(toBase64(blob)), 'image/webp', 1));
          return { lines, raw: await encode(raw), art: await encode(art) };
        })()`);
        truth[name] = page.lines;
        for (const kind of ['raw', 'art']) writeFileSync(path.join(PAGES, `${name}-${kind}.webp`), Buffer.from(page[kind], 'base64'));
      }
      writeFileSync(path.join(PAGES, 'lines.json'), JSON.stringify(truth, null, 1) + '\n');
      return;
    }
    const results = {};
    for (const [name, lines] of Object.entries(truth)) {
      if (args.length && !args.includes(name)) continue;
      const image = kind => readFileSync(path.join(PAGES, `${name}-${kind}.webp`)).toString('base64');
      const { result, clean } = await cdp.evaluate(`(async () => {
        const blob = text => new Blob([Uint8Array.from(atob(text), c => c.charCodeAt(0))], { type: 'image/webp' });
        const { result, clean } = await api.measurePage(${JSON.stringify(name)}, blob('${image('raw')}'), blob('${image('art')}'), ${JSON.stringify(lines)});
        return { result, clean: await toBase64(clean) };
      })()`);
      results[name] = result;
      writeFileSync(path.join(OUTPUT, `${name}-clean.png`), Buffer.from(clean, 'base64'));
      writeFileSync(path.join(OUTPUT, 'results.json'), JSON.stringify(results, null, 1) + '\n');
      console.log(`${name}: ${result.lines.filter(line => line.found).length}/${lines.length} lines found, ${result.detectSeconds} s + ${result.cleanSeconds} s`);
    }
    console.log(`\n${report(results)}`);
  } finally {
    // Closing it this way lets the browser finish writing the models to the profile.
    await cdp?.send('Browser.close').catch(() => {});
    cdp?.close();
    chrome?.kill();
    server.close();
    rmSync(artifact, { force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
