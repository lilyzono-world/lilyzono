const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

// Synthetic media and in-memory DOM only; never request a real screen, site or translator.
const readerModule = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/reader-core.wasm')));
const bundle = bundleFrontend(`export { setupChapterScan } from './raw/chapter-scan.ts';
  export { setReaderCore } from './raw/reader-wasm.ts';`);
const markup = readFileSync(join(__dirname, '../frontend/pages/chapter-scan.html'), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
function mockElement() {
  return {
    children: [], dataset: {}, handlers: {}, value: '', hidden: false, disabled: false,
    addEventListener(key, fn) { this.handlers[key] = fn; },
    append(...els) { this.children.push(...els); },
    replaceChildren(...els) { this.children = els; },
    removeAttribute(key) { delete this[key]; }, setAttribute(key, val) { this[key] = val; },
    getBoundingClientRect() { return { left: 0 }; }, focus() {},
    showModal() { this.open = true; }, close() { this.open = false; this.handlers.close?.(); },
    click() { if (!this.disabled && !this.hidden) return this.onclick(); },
  };
}
function confirmRights(ctrl) {
  const rights = ctrl('rights');
  assert.equal(rights.disabled, false);
  assert.equal(rights.checked, false);
  rights.checked = true;
  rights.onchange();
}
function scanner(surface = 'browser', storage = new Map()) {
  const dom = Object.fromEntries([...markup.matchAll(/ id="([^"]+)"/g)].map(([, key]) => [key, mockElement()]));
  const dialog = dom['chapter-scan'];
  dialog.querySelector = sel => dom[sel.slice(1)];
  const ctrl = name => dom[`scan-${name}`];
  const location = { pathname: '/', search: '', hash: '#scan' };
  const calls = [], requests = [], decoded = [], urls = new Set();
  const document = {
    addEventListener() {}, getElementById: id => dom[id],
    createElement: tag => {
      if (tag !== 'canvas') return mockElement();
      const canvas = { width: 1, height: 1, seed: 0,
        getContext() { return {
          canvas,
          drawImage(src) { canvas.seed = src.seed; canvas.top = src.top ?? 0; },
          getImageData(_, __, w, h) {
            const data = new Uint8ClampedArray(w * h * 4);
            let s = canvas.seed;
            for (let i = 0; i < canvas.top * w; i++) s = (s * 16807) % 2147483647;
            for (let i = 0; i < data.length; i += 4) {
              s = (s * 16807) % 2147483647;
              data[i] = data[i + 1] = data[i + 2] = s % 256;
            }
            return { data };
          },
        }; },
        toBlob(fn, type) { fn(new Blob([String(canvas.seed + canvas.top)], { type })); },
      };
      return canvas;
    },
  };
  let now = 0, stream, sink, closed = 0;
  const window = { ...mockElement(), location, confirm: () => true,
    MediaStreamTrackProcessor: class { constructor({ track }) { this.readable = track.readable; } },
  };
  const navigator = { mediaDevices: { async getDisplayMedia(options) {
    requests.push(options);
    const track = { ...mockElement(), readyState: 'live',
      readable: new ReadableStream({ start(c) { sink = c; } }),
      getSettings: () => ({ displaySurface: surface }), stop() { this.readyState = 'ended'; },
    };
    stream = { getTracks: () => [track], getVideoTracks: () => [track] };
    return stream;
  } } };
  if (surface === 'unsupported') delete navigator.mediaDevices;
  const env = { window, document, navigator, location, Math, setTimeout, clearTimeout, clearInterval, AbortController,
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    Blob, File, DOMException, performance: { now: () => now },
    history: { replaceState(_, __, path) { location.hash = path.slice(1); } },
    MessageChannel: class {
      port1 = { close() {} };
      port2 = { postMessage: data => this.port1.onmessage({ data }) };
    },
    async createImageBitmap(blob) {
      decoded.push(blob);
      // The scroll fixture moves 64 of 128 sample rows, i.e. 400 actual pixels.
      const top = blob.size > 16 ? 0 : (Number(await blob.text()) - 1) * 800 / 128;
      return { width: 600, height: 800, seed: 1, top, close() {} };
    },
    URL: { createObjectURL(blob) { urls.add(blob); return blob; }, revokeObjectURL(blob) { urls.delete(blob); } },
  };
  const { setupChapterScan, setReaderCore } = runInNewContext(bundle + '\nfrontend', env);
  setReaderCore(new WebAssembly.Instance(readerModule, {}).exports);
  setupChapterScan({ busy: () => false, source: () => 'ja', provider: () => 'free', open: async (...args) => calls.push(args) });
  const frame = async (seed, top = 0, displayWidth = 600, displayHeight = 800) => {
    now += 190;
    sink.enqueue({ seed, top, displayHeight, displayWidth, close: () => closed++ });
    await tick();
  };
  const navigate = hash => { location.hash = hash; window.handlers.hashchange(); return location.hash; };
  return { dialog, ctrl, calls, requests, decoded, frame, navigator, navigate, track: () => stream.getTracks()[0], urls, closed: () => closed };
}

test('home scan shortcuts stay available but publisher referrals do not prompt scanning', () => {
  const html = readFileSync(join(__dirname, '../dist/site/index.html'), 'utf8');
  assert.doesNotMatch(html, /open-live-tab-btn|official-detail-live-tab|live-tab-panel|live_tab_start|official_live_tab/i);
  assert.match(html, /class="scan-mobile-label" data-i18n="scan.mobile">Dịch tab<\/span>/);
  assert.doesNotMatch(html, /id="scan-(?:url|fetch)|data-ga-button="scan_url_/);
  assert.match(html, /id="scan-video-toggle"/);
  assert.doesNotMatch(html, /series_scan|official-detail-scan/);
  assert.doesNotMatch(html.match(/<section id="series-publishers-section"[\s\S]*?<\/section>/)?.[0] ?? '', /#scan|Quét chương/);
  for (const action of ['scan_open', 'scan_banner']) {
    const entry = html.match(new RegExp(`<a [^>]*data-ga-button="${action}"[^>]*>[\\s\\S]*?</a>`))?.[0];
    assert.ok(entry, action);
    assert.match(entry, /href="#scan"/);
    assert.match(entry, /aria-controls="chapter-scan"/);
    assert.match(entry, /data-i18n="scan\.title"[^>]*>Quét chương</);
  }
});

test('rights confirmation is explicit, revocable and never saved or carried across scanner sessions', () => {
  const storage = new Map();
  const { ctrl, navigate, requests } = scanner('browser', storage);
  assert.match(markup, /<input type="checkbox" id="scan-rights" autocomplete="off" \/>/);
  assert.match(markup, /data-scan-en="I confirm I have the right to process [^"]+">Tôi xác nhận mình có quyền xử lý/);
  assert.equal(ctrl('share').disabled, true);
  ctrl('share').onclick();
  confirmRights(ctrl);
  assert.equal(ctrl('share').disabled, false);
  ctrl('rights').checked = false; ctrl('rights').onchange();
  assert.equal(ctrl('share').disabled, true);
  ctrl('share').onclick();
  confirmRights(ctrl); ctrl('close').click();
  navigate('#scan');
  assert.equal(ctrl('rights').checked, false);
  assert.equal(ctrl('share').disabled, true);
  assert.equal(requests.length, 0); assert.equal(storage.size, 0);
});

test('a cancelled picker and an empty capture both require new consent, without delaying getDisplayMedia', async () => {
  const { ctrl, dialog, requests, navigator } = scanner();
  const original = navigator.mediaDevices.getDisplayMedia;
  navigator.mediaDevices.getDisplayMedia = async options => {
    requests.push(options);
    throw new DOMException('Cancelled', 'NotAllowedError');
  };
  confirmRights(ctrl); ctrl('share').click();
  assert.equal(requests.length, 1, 'requests sharing in the click handler before yielding');
  assert.equal(ctrl('rights').checked, false);
  await tick();
  assert.equal(dialog.dataset.phase, 'idle');
  assert.equal(ctrl('share').disabled, true);
  navigator.mediaDevices.getDisplayMedia = original;
  ctrl('share').onclick();
  assert.equal(requests.length, 1);
  confirmRights(ctrl); ctrl('share').click(); await tick();
  assert.equal(ctrl('rights-field').hidden, true);
  ctrl('pause').click(); ctrl('pause').click(); ctrl('finish').click(); await tick();
  assert.equal(dialog.dataset.phase, 'idle');
  assert.equal(ctrl('share').disabled, true);
  ctrl('share').onclick(); assert.equal(requests.length, 2);
});

test('scan route requires an explicit share, preserves final frame, deduplicates and hands ordered images to translation only on request', async () => {
  const { dialog, ctrl, calls, requests, frame, track, urls, closed } = scanner();
  assert.equal(dialog.open, true);
  assert.equal(dialog.dataset.phase, 'idle');
  assert.equal(ctrl('translate').hidden, true);
  assert.equal(requests.length, 0);
  assert.equal(calls.length, 0);
  ctrl('mode').value = 'page';
  confirmRights(ctrl); ctrl('share').click(); await tick();
  assert.equal(requests[0].audio, false);
  assert.equal(dialog.dataset.phase, 'live');
  await frame(0); await frame(1); await frame(2); await frame(1);
  ctrl('pause').click(); await frame(5); ctrl('pause').click(); await frame(4);
  ctrl('finish').click(); await tick();
  assert.equal(track().readyState, 'ended');
  assert.equal(closed(), 6);
  assert.equal(dialog.dataset.phase, 'review');
  assert.equal(ctrl('join').hidden, true);
  assert.equal(ctrl('pages').children.length, 3);
  assert.equal(calls.length, 0);
  ctrl('total').value = '4'; ctrl('total').oninput();
  assert.equal(ctrl('status').dataset.warn, 'true');
  ctrl('pages').children[1].click();
  assert.equal(ctrl('add').disabled, true);
  assert.equal(ctrl('rescan').disabled, true);
  ctrl('add').onclick(); ctrl('rescan').onclick();
  assert.equal(requests.length, 1, 'review controls cannot start another capture without fresh confirmation');
  confirmRights(ctrl); ctrl('add').click();
  assert.equal(requests.length, 2);
  await tick();
  await frame(3); track().handlers.ended(); await tick();
  assert.equal(ctrl('pages').children.length, 4);
  ctrl('left').click(); ctrl('right').click();
  ctrl('translate').click(); await tick();
  assert.equal(calls.length, 1);
  const [files, translated, source] = calls[0];
  assert.equal(translated, true); assert.equal(source, 'ja');
  assert.deepEqual(await Promise.all(files.map(f => f.text())), ['1','2','3','4']);
  assert.equal(urls.size, 0); assert.equal(dialog.open, false);
});

function screenshot(seed, width = 600) {
  const header = new DataView(new ArrayBuffer(25));
  header.setUint32(0, 0x89504e47); header.setUint32(16, width); header.setUint32(20, 800);
  header.setUint8(24, seed);
  return new File([header.buffer], 'screenshot.png', { type: 'image/png' });
}

test('an incoming share ticket replaces prior consent and waits for an explicit import before requesting files', async () => {
  const { ctrl, dialog, navigator, navigate, decoded } = scanner('unsupported');
  const ticket = 'a'.repeat(32), messages = [];
  navigator.serviceWorker = { controller: { postMessage(message, [port]) {
    messages.push(message.ticket); port.postMessage([screenshot(5)]);
  } } };
  confirmRights(ctrl);
  assert.equal(navigate('#scan-share=' + ticket), '#scan');
  assert.equal(ctrl('import-shared').hidden, false);
  assert.equal(ctrl('import-shared').disabled, true);
  ctrl('import-shared').onclick();
  confirmRights(ctrl);
  assert.deepEqual(messages, []);
  ctrl('import-shared').click(); await tick();
  assert.deepEqual(messages, [ticket]);
  assert.equal(dialog.dataset.phase, 'review'); assert.equal(decoded.length, 1);
  assert.equal(ctrl('rights').checked, false);
  assert.equal(ctrl('import-shared').hidden, true);
});

test('cancelling a file picker revokes confirmation and late file selections are not processed', async () => {
  const { ctrl, dialog, decoded } = scanner();
  const input = ctrl('images'); input.hidden = true;
  confirmRights(ctrl); ctrl('pick-images').click();
  input.handlers.cancel({ stopPropagation() {} });
  input.files = [screenshot(5)]; input.onchange(); await tick();
  assert.equal(ctrl('share').disabled, true);
  assert.equal(dialog.dataset.phase, 'idle'); assert.equal(decoded.length, 0);
});

test('phone without capture accepts ordered screenshots and inserts more without automatically translating', async () => {
  const { dialog, ctrl, calls, requests, decoded, urls } = scanner('unsupported');
  assert.equal(ctrl('share').hidden, true);
  assert.equal(ctrl('phone').hidden, false);
  assert.equal(ctrl('pick-images').hidden, false);
  assert.equal(ctrl('paste').hidden, true);
  const input = ctrl('images');
  input.hidden = true;
  assert.equal(ctrl('pick-images').disabled, true);
  confirmRights(ctrl); ctrl('pick-images').click();
  input.files = [screenshot(1), screenshot(3)]; input.onchange(); await tick();
  assert.equal(dialog.dataset.phase, 'review');
  assert.equal(ctrl('add').hidden, true);
  assert.equal(ctrl('rescan').hidden, true);
  assert.equal(ctrl('pages').children.length, 2);
  assert.equal(ctrl('more-images').disabled, true);
  confirmRights(ctrl); ctrl('more-images').click();
  input.files = [screenshot(2), screenshot(4, 50000), new File(['bad'], 'bad.svg', { type: 'image/svg+xml' })];
  input.onchange(); await tick();
  assert.equal(decoded.length, 3, 'invalid and oversized files rejected before decoding');
  assert.equal(ctrl('pages').children.length, 3);
  assert.equal(ctrl('status').dataset.warn, 'true');
  assert.equal(calls.length, 0); assert.equal(requests.length, 0);
  ctrl('mode').value = 'page';
  ctrl('translate').click(); await tick();
  assert.equal(calls.length, 1); assert.equal(calls[0][1], true);
  assert.deepEqual(await Promise.all(calls[0][0].map(async file => new Uint8Array(await file.arrayBuffer())[24])), [1, 2, 3]);
  assert.equal(urls.size, 0);
});

test('image paste in scanner stays in review, ignores text inputs and discards late clipboard reads', async () => {
  const { dialog, ctrl, calls, navigator, urls } = scanner('unsupported');
  let prevented = 0;
  const event = { clipboardData: { files: [screenshot(1)] }, preventDefault: () => prevented++ };
  dialog.handlers.paste({ ...event, target: { closest: () => true } });
  assert.equal(prevented, 0);
  let resolve;
  navigator.clipboard = { read: () => new Promise(accept => { resolve = accept; }) };
  dialog.handlers.paste(event); ctrl('paste').onclick(); await tick();
  assert.equal(dialog.dataset.phase, 'idle'); assert.equal(resolve, undefined);
  confirmRights(ctrl);
  dialog.handlers.paste({ ...event, target: ctrl('rights') }); await tick();
  assert.equal(prevented, 2); assert.equal(dialog.dataset.phase, 'review');
  assert.equal(ctrl('paste').hidden, false);
  confirmRights(ctrl); ctrl('paste').click(); assert.equal(dialog.dataset.phase, 'importing');
  ctrl('close').click();
  resolve([{ types: ['image/png'], getType: async () => screenshot(2) }]); await tick();
  assert.equal(dialog.open, false); assert.equal(urls.size, 0); assert.equal(calls.length, 0);
});

test('HD requests detail and preserves the actual tab size, even above 2160 or below HD', async () => {
  const { ctrl, calls, frame, requests, track } = scanner();
  assert.equal(ctrl('hd').checked, true);
  assert.equal(ctrl('hd').disabled, false);
  assert.equal(requests.length, 0);
  ctrl('mode').value = 'page';
  confirmRights(ctrl); ctrl('share').click(); await tick();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].video.width.ideal, 3840);
  assert.equal(requests[0].video.height.ideal, 2160);
  assert.equal(track().contentHint, 'detail');
  assert.equal(ctrl('hd').disabled, true);
  await frame(1, 0, 3840, 2160);
  await frame(2, 0, 700, 999);
  ctrl('finish').click(); await tick();
  const [wide, portrait] = ctrl('pages').children.map(item => item.children[0]);
  assert.deepEqual([wide.width, wide.height], [3840, 2160]);
  assert.deepEqual([portrait.width, portrait.height], [700, 999]);
  assert.match(ctrl('stats').textContent, /HD · PNG · 3840 × 2160 px/);
  ctrl('pages').children[1].click();
  assert.match(ctrl('stats').textContent, /700 × 999 px/);
  assert.equal(calls.length, 0);
  ctrl('read').click(); await tick();
  assert.ok(calls[0][0].every(file => file.type === 'image/png' && file.name.endsWith('.png')));
  assert.equal(calls[0][1], false);
});

test('turning HD off persists without requesting a share and retains the lightweight JPEG cap', async () => {
  const storage = new Map();
  const first = scanner('browser', storage);
  first.ctrl('hd').checked = false;
  first.ctrl('hd').onchange();
  assert.equal(first.requests.length, 0);
  const { ctrl, calls, frame, requests } = scanner('browser', storage);
  assert.equal(ctrl('hd').checked, false);
  confirmRights(ctrl); ctrl('share').click(); await tick();
  assert.equal(requests[0].video.width, undefined);
  await frame(1, 0, 3840, 2160);
  ctrl('finish').click(); await tick();
  const img = ctrl('pages').children[0].children[0];
  assert.deepEqual([img.width, img.height], [2160, 1215]);
  ctrl('read').click(); await tick();
  assert.equal(calls[0][0][0].name, '001.jpg');
  assert.equal(calls[0][0][0].type, 'image/jpeg');
});

test('a monitor share is stopped, never sampled or submitted', async () => {
  const { ctrl, dialog, calls, track } = scanner('monitor');
  confirmRights(ctrl); ctrl('share').click(); await tick();
  assert.equal(track().readyState, 'ended'); assert.equal(dialog.dataset.phase, 'idle');
  assert.equal(ctrl('status').dataset.warn, 'true'); assert.equal(calls.length, 0);
});

test('review changes the actual order, deletion frees its image and original view does not translate', async () => {
  const { ctrl, calls, frame, urls } = scanner();
  confirmRights(ctrl); ctrl('share').click(); await tick();
  await frame(1); await frame(2); await frame(3);
  ctrl('finish').click(); await tick();
  ctrl('pages').children[2].click();
  ctrl('left').click(); ctrl('delete').click(); ctrl('left').click();
  assert.equal(urls.size, 2);
  ctrl('read').click(); await tick();
  assert.equal(calls[0][1], false);
  assert.deepEqual(await Promise.all(calls[0][0].map(f => f.text())), ['2','1']);
  assert.equal(urls.size, 0);
});

test('review stays raw; joining without translation and processing both require explicit actions', async () => {
  for (const action of ['read', 'join', 'translate']) {
    const { ctrl, calls, urls, decoded, frame, track } = scanner();
    ctrl('mode').value = 'scroll';
    confirmRights(ctrl); ctrl('share').click(); await tick();
    await frame(1); await frame(1, 64);
    if (action === 'translate') track().handlers.ended(); else ctrl('finish').click();
    await tick();
    assert.equal(ctrl('title').textContent, 'Chương vừa quét');
    assert.equal(ctrl('pages').hidden, false);
    assert.equal(ctrl('name-field').hidden, false);
    ctrl('name').value = '  Mùa hè / Chap 2  ';
    assert.equal(ctrl('pages').dataset.layout, 'scroll');
    assert.equal(ctrl('content').scrollTop, 0);
    const items = ctrl('pages').children;
    assert.equal(items.length, 2);
    assert.equal(items[0]['aria-pressed'], 'true');
    assert.deepEqual(items.map(item => item.children[0].src), Array.from(urls));
    assert.ok(items.every(item => item.children[0].loading === 'lazy'));
    ctrl('layout').click();
    assert.equal(ctrl('pages').dataset.layout, 'grid');
    items[1].click();
    assert.equal(ctrl('pages').dataset.layout, 'scroll');
    assert.equal(items[1]['aria-pressed'], 'true');
    assert.equal(calls.length, 0);
    assert.equal(decoded.length, 0);
    assert.equal(ctrl('join').hidden, false);
    ctrl(action).click(); await tick();
    assert.equal(calls.length, 1);
    assert.equal(decoded.length, action === 'read' ? 0 : 2);
    assert.equal(calls[0][1], action === 'translate');
    assert.equal(calls[0][3], 'Mùa hè / Chap 2');
    assert.equal(ctrl('name').value, '');
    assert.equal(calls[0][0].length, action === 'read' ? 2 : 1);
    assert.ok(calls[0][0].every(file => file.type === 'image/png' && file.name.endsWith('.png')));
    if (action === 'read') assert.deepEqual(await Promise.all(calls[0][0].map(f => f.text())), ['1', '65']);
    assert.equal(urls.size, 0);
  }
});

test('closing during capture drops the pending page and stops sharing', async () => {
  const { ctrl, dialog, track, frame, calls, urls } = scanner();
  confirmRights(ctrl); ctrl('share').click(); await tick(); await frame(1); await frame(2);
  ctrl('close').click(); await tick();
  assert.equal(track().readyState, 'ended'); assert.equal(urls.size, 0);
  assert.equal(dialog.open, false); assert.equal(calls.length, 0);
});
