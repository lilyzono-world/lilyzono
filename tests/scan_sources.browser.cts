const { assert, waitFor } = require('./helpers/browser-support.cts');

// A local canvas recording exercises a real browser decoder without sharing a tab.
module.exports = async function testScanSources(cdp) {
  const ready = () => cdp.evaluate(`document.getElementById('chapter-scan').dataset.phase !== 'importing'`);
  const close = async () => {
    await cdp.evaluate(`(() => {
      const original = window.confirm;
      window.confirm = () => true;
      document.getElementById('scan-close').click();
      window.confirm = original;
    })()`);
    await waitFor(() => cdp.evaluate(`location.hash !== '#scan'`), 'scanner dismissed');
    await cdp.evaluate(`location.hash = '#scan'`);
    await waitFor(() => cdp.evaluate(`document.querySelector('#chapter-scan[open]')?.dataset.phase === 'idle'`), 'scanner reopened');
  };
  await close();
  assert.ok(await cdp.evaluate(`!document.querySelector('#chapter-scan input[type="url"], #scan-url-toggle, #scan-fetch') &&
    !!document.getElementById('scan-video-toggle').getClientRects().length`), 'Video remains available without a chapter URL field');
  await cdp.evaluate(`(async () => {
    const el = id => document.getElementById('scan-' + id);
    const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 480;
    const ctx = canvas.getContext('2d');
    const stream = canvas.captureStream(12);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' });
    const parts = [];
    recorder.ondataavailable = event => parts.push(event.data);
    const done = new Promise(resolve => recorder.onstop = resolve);
    recorder.start();
    for (let n = 0; n < 24; n++) {
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 320, 480); ctx.fillStyle = '#111';
      for (let i = 0; i < 15; i++) ctx.fillRect(n < 12 ? 10 : 170, i*32, 140, 16);
      // A status strip with two short icons and a bottom navigation strip.
      ctx.fillStyle = '#101010'; ctx.fillRect(0,0,320,24); ctx.fillRect(0,456,320,24);
      ctx.fillStyle = '#fff'; ctx.fillRect(12,8,30,7); ctx.fillRect(270,8,34,7); ctx.fillRect(115,468,90,4);
      if (n >= 12) {
        // The next page has a different rectangle inside browser chrome and black padding.
        ctx.fillStyle = '#444'; ctx.fillRect(0,0,320,480);
        ctx.fillStyle = '#101010'; ctx.fillRect(0,48,320,384);
        ctx.fillStyle = '#fff'; ctx.fillRect(24,96,272,288);
        ctx.fillStyle = '#222';
        for (let i = 0; i < 8; i++) ctx.fillRect(160,112 + i * 32,120,16);
      }
      ctx.fillRect(0,n%2,2,2);
      await new Promise(resolve => setTimeout(resolve, 85));
    }
    recorder.stop(); await done; stream.getTracks().forEach(track => track.stop());
    const files = new DataTransfer(); files.items.add(new File(parts, 'fixture.webm', {type:'video/webm'}));
    el('video-toggle').click(); el('mode').value = 'page'; el('hd').checked = true;
    if (el('rights').checked || !el('pick-video').disabled) throw Error('Video import needs fresh confirmation');
    el('rights').click();
    if (el('pick-video').disabled) throw Error('Video picker stayed disabled after confirmation');
    el('video').files = files.files; el('video').dispatchEvent(new Event('change', {bubbles:true}));
  })()`);
  await waitFor(ready, 'WebM frame extraction', 30000);
  const video = await cdp.evaluate(`(() => ({ count: document.querySelectorAll('#scan-pages img').length,
    state: document.getElementById('chapter-scan').dataset.phase, message: document.getElementById('scan-status').textContent,
    original: document.getElementById('chapter-reader').hidden, resolution: document.getElementById('scan-stats').textContent }))()`);
  assert.equal(video.count, 2, JSON.stringify(video));
  assert.equal(video.state, 'review'); assert.ok(video.original); assert.match(video.resolution, /320 × 480 px/);
  console.log('✓ Mobile recording: real WebM decoded to two distinct original-size frames before translation');
  await waitFor(() => cdp.evaluate(`document.querySelector('#scan-result-img')?.naturalWidth === 320`), 'automatic video crop');
  const shown = await cdp.evaluate(`(() => {
    const el = id => document.getElementById('scan-' + id);
    const bounds = id => el(id).getBoundingClientRect();
    const frame = bounds('result-clip'), image = bounds('result-img'), area = bounds('content');
    const view = bounds('result-view');
    return { index: el('result-index').textContent, size: el('result-size').textContent,
      cropped: Math.abs(frame.height / frame.width - 432 / 320) < .01 && Math.abs(image.height - frame.height) < 1 &&
        el('result-img').naturalHeight === 432 && el('pages').querySelector('img').src === el('result-img').src,
      visible: el('region-panel').hidden && frame.width > 100 && frame.top >= area.top && frame.bottom <= area.bottom + 1,
      left: view.left + 24, right: view.right - 24, y: view.top + view.height / 2 };
  })()`);
  assert.ok(shown.visible && shown.cropped, JSON.stringify(shown));
  assert.equal(shown.index, '1/2'); assert.match(shown.size, /320 × 432 px/);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  for (const [x, index] of [[shown.right, '2/2'], [shown.left, '1/2']]) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: shown.y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await waitFor(() => cdp.evaluate(`document.querySelector('#scan-result-index').textContent === '${index}'`), 'touch video result ' + index);
  }
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  const keyOrder = await cdp.evaluate(`(() => {
    const press = (el, key) => {
      el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      return document.getElementById('scan-result-index').textContent;
    };
    const scan = document.getElementById('chapter-scan');
    return [press(scan, 'ArrowRight'), press(document.getElementById('scan-name'), 'ArrowLeft'), press(scan, 'ArrowLeft')];
  })()`);
  assert.deepEqual(keyOrder, ['2/2', '2/2', '1/2']);
  console.log('✓ Cropped video immediately visible with both touch directions, no confirmation or translation', shown.size);
  await cdp.evaluate(`document.querySelector('#scan-result-edit').click()`);
  await waitFor(() => cdp.evaluate(`document.querySelector('#scan-preview-img')?.naturalWidth === 320`), 'crop review preview');
  const crop = await cdp.evaluate(`(() => {
    const el = id => document.getElementById('scan-' + id);
    const dialog = document.getElementById('chapter-scan');
    const rect = el('viewport').getBoundingClientRect();
    const height = el('preview-img').getBoundingClientRect().height;
    const top = Number(el('box-top').value), bottom = Number(el('box-bottom').value);
    const open = !el('crop-head').hidden && !el('region-box').hidden && !el('read').hidden && el('preview-img').naturalHeight === 480;
    el('crop-next').click(); const index = el('crop-index').textContent;
    el('region-reset').click(); const full = el('region-size').textContent;
    el('region-auto').click(); const size = el('region-size').textContent;
    el('region-done').click(); const closed = el('preview').hidden && !el('region').hidden;
    const ratio = el('pages').querySelectorAll('.scan-crop-thumb')[1].style.aspectRatio;
    return { open, closed, index, top, bottom, full, size, ratio, aligned: rect.height === height && rect.width > 0,
      fits: dialog.scrollWidth <= dialog.clientWidth + 1 && el('content').scrollWidth <= el('content').clientWidth + 1 };
  })()`);
  assert.ok(crop.open && crop.closed && crop.aligned && crop.fits, JSON.stringify(crop));
  assert.ok(crop.top >= 4 && crop.top <= 6 && crop.bottom >= 94 && crop.bottom <= 96, JSON.stringify(crop));
  assert.equal(crop.index, '2/2'); assert.equal(crop.full, '320 × 480 px');
  assert.equal(crop.size, '272 × 288 px');
  assert.equal(crop.ratio, crop.size.replace(' × ', ' / ').replace(' px', ''));
  console.log('✓ Mobile crop preview: status and navigation bars trimmed, full frame and automatic crop reversible', crop.size);
  const saved = await cdp.evaluate(`(async () => {
    const click = HTMLAnchorElement.prototype.click;
    let downloaded;
    try {
      HTMLAnchorElement.prototype.click = function() { downloaded = { name: this.download, url: this.href }; };
      await document.querySelector('#scan-result-save').onclick();
      const image = new Image();
      image.src = downloaded.url;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      const paper = [[0,0],[canvas.width - 1,0],[0,canvas.height - 1],[canvas.width - 1,canvas.height - 1]]
        .every(([x,y]) => ctx.getImageData(x,y,1,1).data[0] > 180);
      return [downloaded.name, image.naturalWidth, image.naturalHeight, paper];
    } finally { HTMLAnchorElement.prototype.click = click; }
  })()`);
  assert.deepEqual(saved, ['Lilyzono-002.png', 272, 288, true]);
  await cdp.evaluate(`document.querySelector('#scan-read').click()`);
  await waitFor(() => cdp.evaluate(`!document.getElementById('chapter-reader').hidden &&
    document.querySelector('#chapter-reader-pages img')?.naturalHeight === 432`), 'reader receives a real cropped image instead of the full recording');
  console.log('✓ Saved PNG and reader both contain only the cropped comic pixels', saved);
};
