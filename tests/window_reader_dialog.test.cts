const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const bundle = bundleFrontend(
  "export { openWindowReader } from './local-typeset/window-reader.js';",
  ['../i18n.js', './wasm.js', './window-frames.js', './window-translation.js'],
);

function harness({ surface = 'window', supported = true, getMedia, settingsError } = {}) {
  const node = () => ({ hidden: false, disabled: false, setAttribute() {} });
  const context = {
    drawImage() {}, fillRect() {}, clearRect() {}, strokeRect() {},
    getImageData: () => ({}),
  };
  const preview = Object.assign(node(), {
    getContext: () => context,
    classList: { toggle() {} },
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 200, height: 150 }),
    setPointerCapture() {},
  });
  const result = Object.assign(node(), { removeAttribute: key => delete result[key] });
  const nodes = {
    choose: node(), auto: node(), once: node(), pause: node(), close: node(),
    help: node(), message: node(),
  };
  const elements = {
    ...Object.fromEntries(Object.entries(nodes).map(([key, value]) => ['#window-' + key, value])),
    '.window-stage': node(), '.window-actions': node(), canvas: preview, img: result,
  };
  const dialog = {
    open: false,
    querySelector: key => elements[key],
    showModal() { this.open = true; },
    close() { this.open = false; this.onclose(); },
  };
  const video = { videoWidth: 800, videoHeight: 600, readyState: 2, play: async () => {} };
  let stopped = 0;
  const track = { getSettings: () => ({ displaySurface: surface }), stop: () => stopped++ };
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
  let captureOptions;
  let active;
  let nextJob = 0;
  let nextSample = {};
  let tick;
  const translations = [];
  const finished = [];
  const revoked = [];
  const listeners = new Map();
  const deps = {
    '../i18n.js': { t: key => key },
    './wasm.js': { editorCore: async () => {} },
    './window-frames.js': {
      windowSelection(anchor, point, width, height) {
        assert.deepEqual(Array.from(anchor), [0.25, 0.2]);
        assert.deepEqual(Array.from(point), [0.75, 0.8]);
        assert.deepEqual([width, height], [800, 600]);
        return { x: 200, y: 120, width: 400, height: 360, ready: true };
      },
      resetWindowFrames: () => active,
      sampleWindowFrame() {
        const step = nextSample;
        nextSample = {};
        if (step.start !== undefined) active = step.start;
        return step;
      },
      forceWindowFrame() {
        const cancel = active;
        active = ++nextJob;
        return { moved: true, cancel, start: active };
      },
      finishWindowFrame(job) {
        finished.push(job);
        if (job === active) active = undefined;
      },
    },
    './window-translation.js': {
      encodeFrame: async () => new Blob(['capture']),
      windowTranslator() {
        if (settingsError) throw new Error(settingsError);
        return { translationModel: 'local' };
      },
      translateWindowFrame(_image, _settings, signal) {
        const pending = Promise.withResolvers();
        translations.push({ signal, resolve: pending.resolve });
        return pending.promise;
      },
    },
  };
  const { openWindowReader } = runInNewContext(bundle + ';frontend', {
    require: name => deps[name],
    Error, AbortController,
    URL: { createObjectURL: () => 'blob:preview', revokeObjectURL: url => revoked.push(url) },
    performance: { now: () => 500 },
    window: {
      setInterval(fn) { tick = fn; return 1; },
      clearInterval() { tick = undefined; },
      addEventListener: (key, fn) => listeners.set(key, fn),
      removeEventListener: key => listeners.delete(key),
    },
    document: {
      querySelector: () => dialog,
      createElement: tag => tag === 'video' ? video : { getContext: () => context },
    },
    navigator: { mediaDevices: supported ? {
      async getDisplayMedia(options) {
        captureOptions = options;
        return getMedia ? getMedia(stream) : stream;
      },
    } : {} },
  });
  openWindowReader();

  function selectRegion() {
    preview.onpointerdown({ isPrimary: true, button: 0, pointerId: 1, clientX: 60, clientY: 50 });
    preview.onpointerup({ isPrimary: true, clientX: 160, clientY: 140 });
  }
  return {
    ...nodes, dialog, preview, result, video, track, translations, finished, revoked, listeners, selectRegion,
    get stopped() { return stopped; },
    get captureOptions() { return captureOptions; },
    get watching() { return Boolean(tick); },
    sample(step) { nextSample = step; tick(); },
  };
}

// Let the async encode/translate continuations run without advancing time.
const settle = () => new Promise(resolve => setImmediate(resolve));

test('capture requests window video without audio and releases a non-window source', async () => {
  for (const surface of ['browser', 'monitor', null]) {
    const ui = harness({ surface });
    await ui.choose.onclick();
    assert.equal(ui.captureOptions.audio, false);
    assert.equal(ui.captureOptions.video.displaySurface, 'window');
    assert.equal(ui.stopped, 1);
    assert.equal(ui.video.srcObject, null);
    assert.equal(ui.choose.disabled, false);
    assert.equal(ui.once.disabled, true);
    assert.equal(ui.message.textContent, 'window.invalid');
  }
});

test('capture handles unavailable sharing and lets the user retry a denied picker', async () => {
  const unsupported = harness({ supported: false });
  assert.equal(unsupported.choose.disabled, true);
  assert.equal(unsupported.message.textContent, 'window.unsupported');

  let attempts = 0;
  const denied = harness({ getMedia(stream) {
    if (++attempts === 1) throw new Error('denied');
    return stream;
  } });
  await denied.choose.onclick();
  assert.equal(denied.message.textContent, 'window.failed');
  assert.equal(denied.choose.disabled, false);
  await denied.choose.onclick();
  assert.equal(denied.message.textContent, 'window.drag');
});

test('closing while the picker is open stops a capture that resolves late', async () => {
  const picker = Promise.withResolvers();
  let media;
  const ui = harness({ getMedia(stream) { media = stream; return picker.promise; } });
  const picking = ui.choose.onclick();
  ui.close.onclick();
  picker.resolve(media);
  await picking;
  assert.equal(ui.dialog.open, false);
  assert.equal(ui.stopped, 1);
  assert.equal(ui.video.srcObject, null);
  assert.equal(ui.listeners.has('pagehide'), false);
});

test('a selection enables translation, but invalid Studio settings prevent a job', async () => {
  const ui = harness({ settingsError: 'Choose a local model' });
  await ui.choose.onclick();
  assert.equal(ui.once.disabled, true);
  assert.equal(ui.auto.disabled, true);
  ui.selectRegion();
  assert.equal(ui.once.disabled, false);
  assert.equal(ui.auto.disabled, false);

  ui.auto.onclick();
  await settle();
  assert.equal(ui.message.textContent, 'Choose a local model');
  assert.equal(ui.watching, false);
  assert.equal(ui.translations.length, 0);
  assert.deepEqual([ui.preview.width, ui.preview.height], [800, 600]);
});

test('translate this page supersedes auto work, and pause releases the result URL', async () => {
  const ui = harness();
  await ui.choose.onclick();
  ui.selectRegion();
  ui.auto.onclick();
  ui.sample({ start: 40 });
  await settle();

  ui.once.onclick();
  await settle();
  const [old, current] = ui.translations;
  assert.equal(old.signal.aborted, true);
  assert.equal(current.signal.aborted, false);
  assert.equal(ui.watching, true);
  assert.deepEqual([ui.preview.width, ui.preview.height], [400, 360]);

  old.resolve(new Blob(['obsolete']));
  await settle();
  assert.equal(ui.result.hidden, true);
  assert.deepEqual(ui.finished, [40]);

  current.resolve(new Blob(['translation']));
  await settle();
  assert.equal(ui.result.src, 'blob:preview');
  assert.equal(ui.preview.hidden, true);
  assert.equal(ui.message.textContent, 'window.done');

  ui.pause.onclick();
  assert.deepEqual(ui.revoked, ['blob:preview']);
  assert.equal(ui.result.hidden, true);
  assert.equal(ui.preview.hidden, false);
  assert.equal(ui.watching, false);
  assert.equal(ui.stopped, 0);
  assert.equal(ui.once.disabled, false);
  assert.deepEqual([ui.preview.width, ui.preview.height], [800, 600]);
});

test('resizing during auto aborts work and requires a new selection', async () => {
  const ui = harness();
  await ui.choose.onclick();
  ui.selectRegion();
  ui.auto.onclick();
  ui.sample({ start: 40 });
  await settle();

  ui.video.videoWidth = 900;
  ui.sample({});
  assert.equal(ui.translations[0].signal.aborted, true);
  assert.equal(ui.watching, false);
  assert.equal(ui.once.disabled, true);
  assert.equal(ui.auto.disabled, true);
  assert.equal(ui.preview.width, 900);
  assert.equal(ui.message.textContent, 'window.size');

  ui.translations[0].resolve(null);
  await settle();
  assert.deepEqual(ui.finished, [40]);
  assert.equal(ui.message.textContent, 'window.size');
});

test('resizing after translate this page aborts the job and requires a new selection', async () => {
  const ui = harness();
  await ui.choose.onclick();
  ui.selectRegion();
  ui.once.onclick();
  await settle();
  assert.equal(ui.watching, false);

  ui.video.videoWidth = 900;
  ui.video.onresize();
  assert.equal(ui.translations[0].signal.aborted, true);
  assert.equal(ui.once.disabled, true);
  assert.equal(ui.auto.disabled, true);
  assert.equal(ui.pause.disabled, true);
  assert.equal(ui.preview.width, 900);
  assert.equal(ui.message.textContent, 'window.size');

  ui.translations[0].resolve(new Blob(['old size']));
  await settle();
  assert.equal(ui.result.hidden, true);
  assert.equal(ui.message.textContent, 'window.size');
});

test('sharing ending aborts a one-time job and late output cannot restore the preview', async () => {
  const ui = harness();
  await ui.choose.onclick();
  ui.selectRegion();
  ui.once.onclick();
  await settle();
  ui.track.onended();
  assert.equal(ui.stopped, 1);
  assert.equal(ui.translations[0].signal.aborted, true);
  assert.equal(ui.video.srcObject, null);
  assert.equal(ui.choose.hidden, false);
  ui.translations[0].resolve(new Blob(['obsolete']));
  await settle();
  assert.equal(ui.result.hidden, true);
  assert.equal(ui.message.textContent, 'window.ended');
});

test('scrolling drops the translated image and keeps auto watching for the next stable frame', async () => {
  const ui = harness();
  await ui.choose.onclick();
  ui.selectRegion();
  ui.auto.onclick();
  ui.sample({ start: 40 });
  await settle();
  ui.translations[0].resolve(new Blob(['first page']));
  await settle();
  assert.equal(ui.result.hidden, false);

  ui.sample({ moved: true });
  assert.deepEqual(ui.revoked, ['blob:preview']);
  assert.equal(ui.result.hidden, true);
  assert.equal(ui.preview.hidden, false);
  assert.equal(ui.message.textContent, 'window.stable');
  assert.equal(ui.watching, true);
  assert.equal(ui.translations.length, 1);

  ui.sample({ start: 41 });
  await settle();
  ui.translations[1].resolve(null);
  await settle();
  assert.equal(ui.result.hidden, true);
  assert.equal(ui.message.textContent, 'window.empty');
  assert.deepEqual(ui.finished, [40, 41]);
});
