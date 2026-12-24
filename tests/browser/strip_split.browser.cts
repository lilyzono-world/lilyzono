const { assert, mkdtempSync, rmSync, tmpdir, path, startStaticDocsServer, CdpClient, launchBrowser, waitFor } = require('../helpers/browser-support.cts');
const { bundleFrontend } = require('../helpers/bundle-frontend.cts');
// Run with: node tests/browser/strip_split.browser.cts (needs Chrome and a built site).
(async () => {
  const server = await startStaticDocsServer();
  const profile = mkdtempSync(path.join(tmpdir(), 'lilyzono-strip-'));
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
      ${bundleFrontend("export { splitLongStrips } from './project/strip-split.js';")}
      const width = 800, height = 20000;
      const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
      // Panels of hatching between gutters that fade from white to blue, the way webtoons are laid out.
      const sky = ctx.createLinearGradient(0, 0, 0, height);
      sky.addColorStop(0, '#fff'); sky.addColorStop(1, '#7090d0');
      ctx.fillStyle = sky; ctx.fillRect(0, 0, width, height);
      const panels = [];
      for (let top = 60, i = 0; top + 700 < height; i++) {
        const tall = 420 + (i * 173) % 380;
        ctx.fillStyle = '#fff'; ctx.fillRect(40, top, 720, tall);
        ctx.fillStyle = '#222';
        for (let y = top; y < top + tall; y += 9) for (let x = 40; x < 760; x += 14) ctx.fillRect(x + (y % 5), y, 6, 5);
        panels.push([top, top + tall]);
        top += tall + 60 + (i * 97) % 200;
      }
      const file = async (name, type) => new File([await ctx.canvas.convertToBlob({ type, quality: 0.8 })], name, { type });
      const strip = await file('chapter 12.png', 'image/png');
      const photo = await file('chapter 13.jpg', 'image/jpeg');
      const small = new OffscreenCanvas(700, 1000); small.getContext('2d').fillRect(0, 0, 700, 1000);
      const page = new File([await small.convertToBlob()], 'cover.png', { type: 'image/png' });
      const broken = new File(['not a picture'], 'broken.png', { type: 'image/png' });

      const started = performance.now();
      const out = await frontend.splitLongStrips([page, strip, broken], () => {});
      const ms = performance.now() - started;
      const pages = out.files.slice(1, -1), sizes = [];
      let top = 0, different = 0, inPanel = 0;
      for (const part of pages) {
        const bitmap = await createImageBitmap(part);
        const copy = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d', { willReadFrequently: true });
        copy.drawImage(bitmap, 0, 0);
        const a = new Uint32Array(copy.getImageData(0, 0, bitmap.width, bitmap.height).data.buffer);
        const b = new Uint32Array(ctx.getImageData(0, top, width, bitmap.height).data.buffer);
        for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) different++;
        top += bitmap.height;
        if (panels.some(([from, to]) => top > from && top < to)) inPanel++;
        sizes.push([bitmap.width, bitmap.height]);
      }
      const jpeg = await frontend.splitLongStrips([photo], () => {});

      window.pick = (...picked) => {
        const files = new DataTransfer(); for (const file of picked) files.items.add(file);
        const input = document.getElementById('file-input'); input.files = files.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      };
      // 14 open pages, then 100 pages and one more strip: 115 images, but 128 pages.
      window.tooMany = () => pick(...Array.from({ length: 100 }, (_, i) => new File([page], i + '.png', { type: 'image/png' })), strip);
      // Hatching from top to bottom leaves nowhere to cut.
      ctx.fillStyle = '#222';
      for (let y = 0; y < 4000; y += 9) for (let x = 0; x < width; x += 14) ctx.fillRect(x + (y % 5), y, 6, 5);
      const dense = new OffscreenCanvas(width, 4000); dense.getContext('2d').drawImage(ctx.canvas, 0, 0);
      const packed = new File([await dense.convertToBlob()], 'dense.png', { type: 'image/png' });
      window.noGap = () => pick(packed);
      pick(strip);
      return { ms, order: [out.files[0] === page, out.files.at(-1) === broken], names: pages.map(p => p.name), sizes, total: top, different, inPanel,
        strips: out.strips, rough: out.rough, jpeg: [jpeg.files.length, jpeg.strips, jpeg.rough] };
    })()`);
    assert.deepEqual(result.order, [true, true], 'ordinary and unreadable images stay as they are, in place');
    assert.equal(result.names[0], 'chapter 12-01.png');
    assert.equal(result.total, 20000);
    assert.equal(result.different, 0, 'the pages stacked again are the strip, pixel for pixel');
    assert.equal(result.inPanel, 0, 'no cut goes through a panel');
    assert.deepEqual([result.strips, result.rough], [1, 0]);
    assert.ok(result.sizes.every(([w, h]) => w === 800 && h >= 800 && h <= 2000), JSON.stringify(result.sizes));
    assert.deepEqual(result.jpeg, [result.names.length, 1, 0], 'JPEG noise does not hide the gaps');

    const studio = await waitFor(() => cdp.evaluate(`(() => {
      const count = document.querySelectorAll('#file-list .page-select').length;
      return count && document.getElementById('status-banner')?.textContent.includes('${result.names.length}') ? count : 0;
    })()`), 'Studio opens the pages of a strip');
    assert.equal(studio, result.names.length);
    await cdp.evaluate('tooMany()');
    const refused = await waitFor(() => cdp.evaluate(`(() => {
      const banner = document.getElementById('status-banner');
      return banner.classList.contains('error') && { text: banner.textContent, pages: document.querySelectorAll('#file-list .page-select').length };
    })()`), 'Studio refuses more than 120 pages after splitting');
    assert.match(refused.text, /128 trang/);
    assert.equal(refused.pages, result.names.length, 'the open pages stay');
    await cdp.evaluate('noGap()');
    const rough = await waitFor(() => cdp.evaluate(`(() => {
      const banner = document.getElementById('status-banner'), pages = document.querySelectorAll('#file-list .page-select').length;
      return pages > ${result.names.length} && { text: banner.textContent, height: banner.getBoundingClientRect().height };
    })()`), 'Studio opens a strip without gaps');
    assert.match(rough.text, /[1-3] chỗ cắt .* đi qua tranh/);
    assert.ok(rough.height > 10, 'the warning is on screen');
    console.log(result);
  } finally {
    cdp?.close();
    chrome?.kill();
    server.close();
    await new Promise(resolve => setTimeout(resolve, 500));
    try { rmSync(profile, { recursive: true, force: true }); } catch {}
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
