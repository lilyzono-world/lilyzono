const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { spawn } = require('node:child_process');
const { readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { CdpClient, findBrowserExecutable } = require('./helpers/browser-support.cts');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

// Real Chromium Canvas + the freshly built Rust/WASM. No OCR/model mocks:
// compare every changed pixel with independently drawn balloon interiors.
const root = path.resolve(__dirname, '..');
const screenshot = path.join(root, 'build', 'lettering-containment.png');
const bundle = bundleFrontend("import '../tests/helpers/lettering-containment.page.ts';");
const browser = findBrowserExecutable();
assert.ok(browser, 'Set CHROME_PATH to a Chromium executable');

const html = `<!doctype html><meta charset="utf-8"><style>
body{font:15px Arial;background:#e9edf3;margin:20px;color:#172238}h1{font-size:23px}
main{display:grid;grid-template-columns:repeat(3,340px);gap:14px}article{background:white;padding:10px;border-radius:8px}
canvas{width:320px;height:304px}h2{font-size:15px;margin:5px}pre{white-space:pre-wrap;font-size:11px}
</style><h1>Kiểm tra dàn chữ trong bóng thoại — Canvas + Rust/WASM</h1><main></main><pre id="result">running</pre>
<script src="/bundle.js"></script>`;

(async () => {
  const server = createServer((request, response) => {
    const name = request.url.split('?')[0];
    const assets = { '/assets/koharu-page.wasm': 'application/wasm', '/assets/ShantellSans-SemiBold.ttf': 'font/ttf' };
    const body = name === '/bundle.js' ? bundle : assets[name] ? readFileSync(path.join(root, 'dist', 'site', name)) : html;
    response.setHeader('Content-Type', name === '/bundle.js' ? 'text/javascript' : assets[name] || 'text/html; charset=utf-8');
    response.end(body);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  mkdirSync(path.dirname(screenshot), { recursive: true });
  const profilePrefix = path.join(tmpdir(), 'lilyzono-typeset-');
  const profile = mkdtempSync(profilePrefix);
  let child, cdp, timer;
  try {
    // A virtual-time DOM dump can race real WASM compilation and canvas.toBlob().
    // Wait for this fixture's render promise instead, with a real wall-clock deadline.
    child = spawn(browser, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--user-data-dir=' + profile, '--window-size=1100,1500', '--remote-debugging-port=0', 'about:blank'],
      { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Chromium test timed out')), 60000);
      child.once('error', reject);
      child.once('exit', code => reject(new Error(`Chromium exited before completion: ${code}`)));
    });
    const run = async () => {
      const port = await new Promise(resolve => {
        let stderr = '';
        child.stderr.on('data', data => {
          stderr += data;
          const match = /DevTools listening on ws:\/\/[^:]+:(\d+)/.exec(stderr);
          if (match) resolve(Number(match[1]));
        });
      });
      const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      cdp = new CdpClient(pages.find(target => target.type === 'page').webSocketDebuggerUrl);
      await cdp.connect();
      await cdp.send('Page.enable');
      const loaded = new Promise(resolve => cdp.on('Page.loadEventFired', resolve));
      await cdp.send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
      await loaded;
      const result = await cdp.evaluate('window.renderDone');
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      writeFileSync(screenshot, Buffer.from(data, 'base64'));
      return result;
    };
    const result = await Promise.race([run(), deadline]);
    console.log(JSON.stringify(result, null, 2));
    assert.equal(result.ok, true, result.error);
    console.log('Screenshot: ' + screenshot);
  } finally {
    clearTimeout(timer);
    // Chromium writes to its profile until it is gone, so let it close by itself.
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const gone = new Promise(resolve => child.once('exit', resolve));
      const kill = setTimeout(() => child.kill(), 5000);
      cdp?.send('Browser.close').catch(() => {});
      await gone;
      clearTimeout(kill);
    }
    cdp?.close();
    server.close();
    // The profile was created by this test, strictly under its temp prefix.
    const resolved = path.resolve(profile);
    if (resolved.startsWith(path.resolve(profilePrefix)) && path.dirname(resolved) === path.resolve(tmpdir())) {
      rmSync(resolved, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
