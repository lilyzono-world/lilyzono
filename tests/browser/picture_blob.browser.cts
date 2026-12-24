const { assert, mkdtempSync, rmSync, tmpdir, path, startStaticDocsServer, CdpClient, launchBrowser } = require('../helpers/browser-support.cts');
const { bundleFrontend } = require('../helpers/bundle-frontend.cts');
// Run with: node tests/browser/picture_blob.browser.cts (needs Chrome and a built site).
(async () => {
  const server = await startStaticDocsServer();
  const profile = mkdtempSync(path.join(tmpdir(), 'lilyzono-picture-'));
  let chrome, cdp;
  try {
    let port;
    ({ proc: chrome, port } = await launchBrowser(profile));
    const target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page');
    cdp = new CdpClient(target.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    const ready = new Promise(resolve => cdp.on('Page.loadEventFired', resolve));
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
    await ready;

    const result = await cdp.evaluate(`(async () => {
      const NativeWorker = window.Worker, opened = [];
      window.Worker = class extends NativeWorker {
        constructor(url, options) { super(window.brokenWorker ? '/assets/no-such-worker.js' : url, options); opened.push(String(url)); }
      };
      ${bundleFrontend("export { pictureBlob } from './core/picture-blob.js';")}
      const bytes = async blob => new Uint8Array(await blob.arrayBuffer());
      const same = (a, b) => a.length === b.length && a.every((value, i) => value === b[i]);
      const draw = (canvas, options) => {
        canvas.width = 800; canvas.height = 1149;
        const ctx = canvas.getContext('2d', options);
        // Every alpha beside every shade: cleaned areas are saved with soft edges.
        const data = ctx.createImageData(800, 1149), at = data.data;
        for (let i = 0, p = 0; p < at.length; i++, p += 4) { at[p] = i * 7; at[p + 1] = i >> 3; at[p + 2] = i * 31; at[p + 3] = Math.floor(i / 800); }
        ctx.putImageData(data, 0, 0);
        ctx.fillStyle = 'rgba(200, 40, 90, 0.35)'; ctx.fillRect(100, 300, 333, 500);
        return canvas;
      };
      const canvases = {
        html: draw(document.createElement('canvas')),
        read: draw(document.createElement('canvas'), { willReadFrequently: true }),
        offscreen: draw(new OffscreenCanvas(1, 1)),
      };
      const out = {};
      for (const [name, canvas] of Object.entries(canvases)) {
        for (const [type, quality] of [['image/png'], ['image/jpeg', 0.92], ['image/webp', 0.8]]) {
          const direct = canvas.toBlob ? await new Promise(done => canvas.toBlob(done, type, quality)) : await canvas.convertToBlob({ type, quality });
          const blob = await frontend.pictureBlob(canvas, type, quality);
          out[name + ' ' + type] = [blob.type, same(await bytes(direct), await bytes(blob))];
        }
      }
      // The picture is the canvas at the time of the call, and answers do not get mixed up.
      const canvas = canvases.html, ctx = canvas.getContext('2d');
      const shades = await Promise.all(['#ff0000', '#00ff00', '#0000ff'].map(shade => {
        ctx.fillStyle = shade; ctx.fillRect(0, 0, 800, 1149);
        return frontend.pictureBlob(canvas);
      }));
      const first = [];
      for (const blob of shades) {
        const copy = new OffscreenCanvas(1, 1).getContext('2d');
        copy.drawImage(await createImageBitmap(blob), 0, 0);
        first.push([...copy.getImageData(0, 0, 1, 1).data].join());
      }
      const workers = opened.filter(url => url.includes('picture-worker'));

      // Without the worker the page still gets its picture.
      window.brokenWorker = true;
      const other = (() => { ${bundleFrontend("export { pictureBlob } from './core/picture-blob.js';")} return frontend; })();
      const fallback = same(await bytes(await other.pictureBlob(canvas)), await bytes(shades[2]));
      return { out, first, workers: workers.length, fallback };
    })()`);
    for (const [name, [type, equal]] of Object.entries(result.out)) {
      assert.equal(type, name.split(' ')[1]);
      assert.equal(equal, true, `${name}: the worker's file is the one the canvas gives`);
    }
    assert.deepEqual(result.first, ['255,0,0,255', '0,255,0,255', '0,0,255,255']);
    assert.equal(result.workers, 1, 'one worker makes all the pictures');
    assert.equal(result.fallback, true);
    console.log(result);
  } finally {
    cdp?.close();
    chrome?.kill();
    server.close();
    await new Promise(resolve => setTimeout(resolve, 500));
    try { rmSync(profile, { recursive: true, force: true }); } catch {}
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
