const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runInNewContext } = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const readerModule = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/reader-core.wasm')));
const bundle = bundleFrontend(`export * from './raw/scan-pro.ts';
  export { setupChapterScan } from './raw/chapter-scan.ts';
  export { assembleScans } from './raw/chapter-scan-capture.ts';
  export { setReaderCore } from './raw/reader-wasm.ts';`);
const html = readFileSync(join(__dirname, '../frontend/pages/chapter-scan.html'), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
const rows = (origin, count = 800) => Array.from({ length: count }, (_, i) => origin + i);
const random = (seed, count) => Uint8Array.from({ length: count }, () => (seed = seed * 16807 % 2147483647) % 256);
const photo = n => new File([JSON.stringify({ width: 600, height: 800, rows: rows(n) })], 'local.png', { type: 'image/png' });

// Each synthetic source row has a unique integer ID. Carry those IDs through
// crops and strip copies, independent of the pattern used in the match grid.
function canvas(phone = false) {
  return { rows: [], getContext() {
    const canvas = this;
    return { canvas, drawImage(src, ...args) {
      const [, y, , h, , dest] = args.length === 8 ? args : [0, 0, 0, src.rows.length, 0, 0];
      canvas.rows.splice(dest, h, ...src.rows.slice(y, y + h));
    }, getImageData(_, __, w, h) {
      const data = new Uint8ClampedArray(w * h * 4);
      random((canvas.rows[0] || 0) + 1, w * h).forEach((n, i) => data.fill(n, 4 * i, 4 * i + 3));
      if (phone && w >= 100) {
        // A 5% status bar with bright marks at both ends, plus a matching navigation strip.
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          const icon = y > h * .01 && y < h * .035 && (x < w * .045 || x > w * .955);
          const value = y < h * .05 || y >= h * .95 ? (icon ? 240 : 12) : 202;
          data.set([value, value, value, 255], (y * w + x) * 4);
        }
      }
      return { data };
    } };
  }, toBlob(done, type) { done(new Blob([JSON.stringify({ width: this.width, height: this.height, rows: this.rows.slice(0, this.height) })], { type })); } };
}
function node() {
  return { dataset: {}, style: {}, value: '', children: [], handlers: {},
    addEventListener(key, callback) { this.handlers[key] = callback; },
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 300, height: 400 }),
    append(...items) { this.children.push(...items); }, replaceChildren(...items) { this.children = items; },
    get firstElementChild() { return this.children[0]; },
    setAttribute(k, v) { this[k] = v; }, removeAttribute(k) { delete this[k]; }, focus() {},
    click() { if (!this.disabled && !this.hidden) this.onclick?.(); },
    showModal() { this.open = true; }, close() { this.open = false; this.handlers.close?.(); },
  };
}
function scanner(storage = new Map(), video = false) {
  class Recording extends EventTarget {
    videoWidth = 400; videoHeight = 800; readyState = 1; duration = .6; current = 0;
    set src(value) { queueMicrotask(() => this.dispatchEvent(new Event('loadedmetadata'))); }
    get currentTime() { return this.current; }
    set currentTime(t) {
      this.current = t; this.readyState = 2;
      this.rows = rows(t < .3 ? 0 : 900);
      queueMicrotask(() => this.dispatchEvent(new Event('seeked')));
    }
    removeAttribute() {} pause() {} load() {}
  }
  const dom = Object.fromEntries(Array.from(html.matchAll(/ id="([^"]+)"/g), ([, k]) => [k, node()]));
  const dialog = dom['chapter-scan'], el = id => dom['scan-' + id];
  el('crop').defaultChecked = true;
  el('rights').onclick = () => {
    assert.equal(el('rights').checked, false);
    el('rights').checked = true;
    el('rights').onchange();
  };
  dialog.querySelector = key => dom[key.slice(1)];
  const location = { hash: '#scan' }, urls = new Set(), requests = [], calls = [], decoded = [];
  let clock = 0, stream, track, bitmaps = 0;
  const window = { location, confirm: () => true, addEventListener() {},
    MediaStreamTrackProcessor: class { constructor({ track }) { this.readable = track.readable; } },
  };
  const env = { Blob, File, DOMException, setTimeout, clearTimeout, clearInterval, window, location, performance: { now: () => clock },
    history: { replaceState() { location.hash = ''; } },
    document: { addEventListener() {}, getElementById: id => dom[id], createElement: tag =>
      tag === 'video' ? new Recording() : tag === 'canvas' ? canvas(video) : node() },
    localStorage: { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v) },
    URL: { createObjectURL(blob) { urls.add(blob); return blob; }, revokeObjectURL(blob) { urls.delete(blob); } },
    async createImageBitmap(blob) {
      decoded.push(blob);
      const value = JSON.parse(await blob.text());
      bitmaps++;
      return { ...value, close() { bitmaps--; } };
    },
    navigator: { mediaDevices: { async getDisplayMedia(options) {
      requests.push(options);
      track = { ...node(), getSettings: () => ({ displaySurface: 'browser' }), stop() { this.readyState = 'ended'; },
        readable: new ReadableStream({ start(s) { stream = s; } }) };
      return { getVideoTracks: () => [track], getTracks: () => [track] };
    } } },
  };
  if (video) { delete env.navigator.mediaDevices; env.AbortController = AbortController; env.Event = Event; }
  const api = runInNewContext(bundle + '\nfrontend', env);
  api.setReaderCore(new WebAssembly.Instance(readerModule, {}).exports);
  api.setupChapterScan({ busy: () => false, provider: () => 'free', source: () => 'ja', open: async (...args) => calls.push(args) });
  const click = async id => { el(id).click(); await tick(); };
  async function frame(origin) {
    clock += 250;
    stream.enqueue({ rows: rows(origin), displayWidth: 600, displayHeight: 800, close() {} });
    await tick();
  }
  async function capture(...frames) {
    el('rights').click(); await click('share');
    for (const n of frames) await frame(n);
    await click('finish');
    assert.equal(dialog.dataset.phase, 'review');
  }
  return { api, el, calls, requests, click, frame, capture, urls, decoded, bitmaps: () => bitmaps, track: () => track };
}
const pointer = (clientX, clientY) => ({ clientX, clientY, button: 0, pointerId: 1 });
function drawBox(el) {
  const view = el('viewport');
  view.onpointerdown(pointer(280, 380));
  view.onpointermove(pointer(40, 60));
  view.onpointerup(pointer(40, 60));
  assert.equal(el('region-size').textContent, '480 × 640 px');
}

test('HD preset and reverse rectangle drag do not process originals; seam drag uses actual cropped pixels, including odd rows', async () => {
  const { el, click, capture, calls, requests, decoded, urls, bitmaps } = scanner();
  el('hd').checked = false;
  await click('zoom');
  assert.equal(requests.length, 0);
  assert.equal(el('mode').value, 'scroll'); assert.equal(el('hd').checked, true);
  await capture(0, 409);
  assert.equal(requests[0].video.width.ideal, 3840);
  await click('region'); drawBox(el);
  assert.equal(el('crop').disabled, true);
  await click('seam');
  const view = el('seam-view');
  el('seam-zero').click();
  view.onpointerdown(pointer(50, 180)); view.onpointermove(pointer(50, 35.625)); view.onpointerup();
  assert.equal(el('overlap').value, '231');
  assert.equal(decoded.length, 0); assert.equal(calls.length, 0);
  assert.deepEqual(el('pages').children.map(n => n.children[0].src), [...urls]);
  await click('join');
  const [[files, translate]] = calls;
  assert.equal(translate, false); assert.equal(files.length, 1); assert.equal(files[0].type, 'image/png');
  assert.deepEqual(JSON.parse(await files[0].text()), { width: 480, height: 1049, rows: rows(80, 1049) });
  assert.equal(bitmaps(), 0); assert.equal(urls.size, 0);
});

test('keyboard region/reset and manual joins never affect Read original; stale seams do not follow reordered frames', async () => {
  const { el, click, capture, calls, decoded } = scanner();
  await capture(0, 400, 800);
  await click('region'); drawBox(el);
  await click('region-reset'); assert.equal(el('region-box').hidden, true);
  el('box-left').value = '20'; el('box-left').onchange();
  assert.equal(el('region-size').textContent, '480 × 800 px');
  await click('seam'); el('overlap').value = '101'; el('overlap').oninput();
  await click('right'); assert.notEqual(el('overlap').value, '101');
  el('seam-zero').click(); await click('read');
  assert.equal(decoded.length, 0);
  const originals = await Promise.all(calls[0][0].map(async f => JSON.parse(await f.text())));
  assert.deepEqual(originals.map(p => p.rows[0]), [400, 0, 800]);
  assert.ok(originals.every(p => p.width === 600 && p.height === 800));
});

test('zero overlap stacks exactly; invalid row counts or page turns cannot cut unrelated frames', async () => {
  const { api, bitmaps } = scanner();
  const images = [0, 800].map(n => ({ width: 600, height: 800, grid: random(n + 1, 48 * 128), blob: photo(n) }));
  const join = (mode, n) => api.assembleScans(images, mode, () => {}, false, { overlaps: [n] });
  const result = await join('scroll', 0);
  assert.equal(result.length, 1); assert.deepEqual(JSON.parse(await result[0].text()).rows, rows(0, 1600));
  for (const n of [-1, 800, 5000, 20.5]) assert.equal((await join('scroll', n)).length, 2);
  assert.equal((await join('page', 30)).length, 2);
  assert.equal(bitmaps(), 0);
});

test('rescan requires a preview confirmation, preserves neighbors and can restore the first original', async () => {
  const { el, click, capture, frame, track, calls, urls } = scanner();
  await capture(10, 20, 30);
  const originals = [...urls];
  el('pages').children[1].click();
  assert.equal(el('rescan').disabled, true);
  el('rights').click(); await click('rescan');
  assert.equal(el('use-rescan').disabled, true);
  await frame(50); await click('pause'); await click('cancel-rescan');
  assert.equal(track().readyState, 'ended'); assert.deepEqual([...urls], originals);
  assert.equal(el('rescan').disabled, true);
  el('rights').click(); await click('rescan'); await frame(60); await click('pause');
  const chosen = el('preview-img').src;
  await click('use-rescan');
  assert.equal(calls.length, 0); assert.equal(urls.size, 4);
  assert.deepEqual(el('pages').children.map(n => n.children[0].src), [originals[0], chosen, originals[2]]);
  await click('restore'); assert.deepEqual([...urls], originals);
  await click('close'); assert.equal(urls.size, 0);
});

test('a late replacement decode cannot change another selection; invalid files preserve the previous image', async () => {
  const { el, click, capture, calls, bitmaps, urls } = scanner();
  await capture(12, 34);
  const original = [...urls];
  const pick = file => {
    assert.equal(el('replace').disabled, true);
    el('rights').click(); el('replace').click();
    el('replace-file').files = [file];
    return el('replace-file').onchange();
  };
  const delayed = pick(photo(58));
  el('pages').children[1].click(); await delayed;
  await pick(new File(['invalid'], 'no.svg', { type: 'image/svg+xml' }));
  assert.deepEqual([...urls], original); assert.equal(el('status').dataset.warn, 'true');
  const replacement = photo(67); await pick(replacement);
  assert.equal(el('pages').children[1].children[0].src, replacement);
  assert.equal(bitmaps(), 0); assert.equal(calls.length, 0);
  await click('read'); assert.equal(urls.size, 0);
  assert.equal(await calls[0][0][1].text(), await replacement.text());
});

test('review flags soft, incomplete, nearly repeated and missing frames without deleting them; next issue selects the suspect', async () => {
  const { api, el, click, capture } = scanner();
  const a = random(13, 48 * 128), partial = random(91, a.length); partial.fill(252, 48 * 70);
  const check = api.reviewScans([a, a.map((v, i) => i % 25 ? v : 255 - v), partial, new Uint8Array(a.length)]
    .map(grid => ({ grid, width: 600, height: 800 })), 'scroll');
  assert.equal(check[0].blur, false); assert.equal(check[1].duplicate, 0);
  assert.equal(check[2].incomplete, true); assert.equal(check[2].gap, true); assert.equal(check[3].blur, true);
  await click('zoom'); await capture(50, 150);
  assert.equal(el('pages').children[1]['data-warn'], 'true');
  await click('next-warning');
  assert.equal(el('pages').children[1]['aria-pressed'], 'true');
  assert.equal(el('issue').hidden, false);
  await click('seam'); await click('seam-zero'); assert.equal(el('issue').hidden, true);
  await click('seam-reset'); assert.equal(el('issue').hidden, false);
});

test('live region selection survives finish and a single portrait can be cropped explicitly, without translation', async () => {
  const { el, frame, click, calls, decoded } = scanner();
  el('mode').value = 'page';
  el('rights').click(); await click('share'); await frame(110); await click('pause'); drawBox(el);
  await click('finish');
  assert.equal(el('join').hidden, false);
  assert.equal(el('pages').children[0].children[0].width, 600);
  assert.equal(decoded.length, 0); assert.equal(calls.length, 0);
  await click('join');
  assert.equal(calls[0][1], false);
  assert.deepEqual(JSON.parse(await calls[0][0][0].text()), { width: 480, height: 640, rows: rows(190, 640) });
});

async function openRecording(storage = new Map()) {
  const app = scanner(storage, true);
  await app.click('video-toggle');
  app.el('mode').value = 'page';
  app.el('video').files = [new File(['recording'], 'phone.mp4', { type: 'video/mp4' })];
  assert.equal(app.el('pick-video').disabled, true);
  app.el('rights').click(); app.el('video').onchange(); await tick();
  assert.equal(app.el('rights').checked, false);
  assert.equal(app.el('result-index').textContent, '1/2');
  assert.equal(app.el('result').hidden, false);
  assert.equal(app.el('preview-img').hidden, true);
  assert.equal(app.el('region-panel').hidden, true);
  assert.equal(app.el('result-clip').style.aspectRatio, '400 / 720');
  assert.match(app.el('result-size').textContent, /400 × 720 px/);
  assert.equal(app.el('result-img').src, app.el('pages').children[0].firstElementChild.firstElementChild.src);
  assert.equal(app.calls.length, 0); assert.equal(app.decoded.length, 0);
  return app;
}

test('video shows the cropped first frame immediately and turns in the saved direction without reordering', async () => {
  for (const side of ['right', 'left']) {
    const { el, click, calls, decoded } = await openRecording(new Map([['lilyzono.reader.nextKey', side]]));
    const prev = side === 'right' ? 'left' : 'right';
    const first = el('result-img').src;
    assert.equal(el('result-' + prev).disabled, true);
    await click('result-' + side);
    assert.equal(el('result-index').textContent, '2/2');
    assert.equal(el('result-' + side).disabled, true);
    assert.notEqual(el('result-img').src, first);
    assert.equal(el('result-clip').style.aspectRatio, '400 / 720');
    await click('result-' + prev);
    assert.equal(el('result-img').src, first);
    assert.equal(decoded.length, 0);
    assert.deepEqual(JSON.parse(await first.text()), { width: 400, height: 720, rows: rows(40, 720) });
    await click('read');
    assert.equal(calls[0][1], false);
    for (const [i, file] of calls[0][0].entries()) {
      assert.deepEqual(JSON.parse(await file.text()), { width: 400, height: 720, rows: rows(i * 900 + 40, 720) });
    }
  }
});

test('phone video automatically previews a common crop, with reversible touch edits and exact HD results', async () => {
  const { click, el, calls, urls, bitmaps } = await openRecording();
  const view = el('viewport');
  await click('result-edit');
  assert.equal(el('result').hidden, true);
  assert.equal(el('crop-index').textContent, '1/2');
  assert.equal(el('preview-img').hidden, false);
  assert.equal(el('region-auto').hidden, false);
  await click('crop-next'); assert.equal(el('crop-index').textContent, '2/2');
  assert.equal(el('crop-next').disabled, true);
  view.onpointerdown(pointer(150, 45)); view.onpointermove(pointer(150, 85)); view.onpointercancel();
  assert.equal(el('box-top').value, '5');
  view.onpointerdown(pointer(150, 45)); view.onpointerup(pointer(150, 85));
  assert.equal(el('box-top').value, '15');
  assert.equal(el('region-size').textContent, '400 × 640 px');
  await click('region-reset'); assert.equal(el('region-size').textContent, '400 × 800 px');
  assert.equal(el('join').hidden, true);
  await click('region-auto'); await click('crop-prev');
  view.onpointerdown(pointer(12, 41)); view.onpointerup(pointer(42, 61));
  assert.equal(el('region-size').textContent, '360 × 680 px');
  await click('region-done'); assert.equal(el('preview-img').hidden, true);
  assert.equal(el('pages').children[1].firstElementChild.style.aspectRatio, '360 / 680');
  assert.equal(el('result').hidden, false);
  assert.equal(el('result-clip').style.aspectRatio, '360 / 680');
  await click('region'); assert.equal(el('region-size').textContent, '360 × 680 px');
  await click('read'); assert.equal(calls[0][1], false);
  assert.equal(calls[0][0].length, 2);
  for (const [i, file] of calls[0][0].entries()) {
    assert.equal(file.type, 'image/png');
    assert.deepEqual(JSON.parse(await file.text()), { width: 360, height: 680, rows: rows(80 + i * 900, 680) });
  }
  assert.equal(urls.size, 0); assert.equal(bitmaps(), 0);
});

test('reading and translation use the isolated pages unless full frame is explicitly restored', async () => {
  for (const action of ['read', 'translate', 'full']) {
    const { click, calls, decoded, urls } = await openRecording();
    const original = action === 'full';
    if (original) { await click('result-edit'); await click('region-reset'); await click('region-done'); }
    await click(original ? 'read' : action);
    assert.equal(calls[0][1], action === 'translate');
    assert.equal(decoded.length, 0);
    for (const [i, file] of calls[0][0].entries()) {
      const height = original ? 800 : 720;
      assert.deepEqual(JSON.parse(await file.text()), { width: 400, height, rows: rows(i * 900 + (original ? 0 : 40), height) });
    }
    assert.equal(urls.size, 0);
  }
});

test('site profiles carry only safe settings, not titles, URLs, or images; loading never starts sharing', async () => {
  const storage = new Map();
  const { api, el, capture, click } = scanner(storage);
  assert.equal(api.profileName('https://host.invalid/path?private'), '');
  assert.equal(api.profileName('  Tủ   sách  '), 'Tủ sách');
  assert.equal(api.dragRegion(.2, .2, .2, .5), undefined);
  await click('zoom'); await capture(40); await click('region'); drawBox(el);
  el('name').value = 'not stored'; el('lang').value = 'ko'; el('profile').value = 'Comics.invalid';
  await click('profile-save');
  const [saved] = JSON.parse(storage.get('lilyzono.scan.profiles.v1'));
  assert.deepEqual(saved, { name: 'Comics.invalid', mode: 'scroll', hd: true, crop: true, lang: 'ko', region: { left: 100, top: 100, right: 900, bottom: 900 } });
  const next = scanner(storage);
  next.el('profile').value = 'comics.invalid'; await next.click('profile-load');
  assert.equal(next.el('lang').value, 'ko'); assert.equal(next.el('box-top').value, '10');
  assert.equal(next.el('mode').value, 'scroll'); assert.equal(next.requests.length, 0);
  assert.equal(next.el('rights').checked, false); assert.equal(next.el('share').disabled, true);
  await next.click('profile-delete'); assert.equal(next.api.readProfiles().length, 0);
  storage.set('lilyzono.scan.profiles.v1', JSON.stringify([{ ...saved, region: { ...saved.region, left: 1800 } }]));
  assert.equal(next.api.readProfiles().length, 0);
});

test('opening scan dialog before reader WASM loads waits safely and reports failure without throwing', async () => {
  const dom = Object.fromEntries(Array.from(html.matchAll(/ id="([^"]+)"/g), ([, k]) => [k, node()]));
  const dialog = dom['chapter-scan'], el = id => dom['scan-' + id];
  el('crop').defaultChecked = true;
  dialog.querySelector = key => dom[key.slice(1)];
  const location = { hash: '#scan' };
  const env = {
    Blob, File, DOMException, setTimeout, clearTimeout, clearInterval,
    navigator: {},
    window: { location, confirm: () => true, addEventListener() {} },
    location,
    history: { replaceState() { location.hash = ''; } },
    document: { addEventListener() {}, getElementById: id => dom[id], createElement: () => node() },
    fetch: async () => { throw new Error('offline'); },
  };
  const api = runInNewContext(bundle + '\nfrontend', env);
  api.setupChapterScan({ busy: () => false, provider: () => 'free', source: () => 'ja', open: async () => {} });
  await tick();
  await tick();
  assert.equal(dialog.open, true);
  assert.match(el('stats').textContent + el('notice').textContent + el('status').textContent, /Không tải được lõi xử lý|Could not load/);
  el('profile').value = 'Comics.invalid';
  el('profile-load').click();
  assert.match(el('profile-status').textContent, /chưa sẵn sàng|not ready/);
});
