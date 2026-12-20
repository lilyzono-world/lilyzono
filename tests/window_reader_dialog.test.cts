const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const bundle = bundleFrontend(
  "export { openWindowReader } from './local-typeset/window-reader.js';",
  ['../i18n.js', './window-follow.js', './window-translation.js'],
);
const COMIC = { id: 7, title: 'Comic', app: 'Reader' };
const IDLE = { moved: false, cancel: null, start: null, closed: false };
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };

function harness({ windows = [COMIC], settingsError, picture } = {}) {
  const context = new Proxy({}, { get: () => () => {}, set: () => true });
  const node = () => ({
    hidden: false, disabled: false, textContent: '', children: [],
    append(...items) { this.children.push(...items); },
    replaceChildren() { this.children = []; },
    getContext: () => context,
    classList: { toggle() {} },
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 200, height: 100 }),
    setPointerCapture() {},
  });
  const nodes = Object.fromEntries(['back', 'start', 'stop', 'close', 'list', 'help', 'message'].map(key => [key, node()]));
  const preview = node();
  const stage = node();
  const elements = {
    ...Object.fromEntries(Object.entries(nodes).map(([key, value]) => ['#window-' + key, value])),
    '.window-stage': stage, canvas: preview,
  };
  const dialog = {
    open: false,
    querySelector: key => elements[key],
    showModal() { this.open = true; },
    close() { this.open = false; this.onclose(); },
  };
  const followed = [], stopped = [], finished = [], translations = [], steps = [];
  let session = 0;
  const listeners = new Map();
  const deps = {
    '../i18n.js': { t: key => key },
    './window-follow.js': {
      listWindows: async () => windows,
      windowPicture: picture ?? (async () => ({ width: 800, height: 600 })),
      followWindow: async (...args) => { followed.push(args); return ++session; },
      nextStep: () => { const step = Promise.withResolvers(); steps.push(step); return step.promise; },
      framePicture: async (_session, job) => ({ job }),
      finishFrame: async (of, job, output) => { finished.push([of, job, output]); return Boolean(output); },
      stopFollowing: async of => { stopped.push(of); },
    },
    './window-translation.js': {
      windowTranslator() {
        if (settingsError) throw new Error(settingsError);
        return { translationModel: 'local' };
      },
      translateWindowFrame(frame, _settings, signal) {
        const pending = Promise.withResolvers();
        translations.push({ frame, signal, ...pending });
        return pending.promise;
      },
    },
  };
  const { openWindowReader } = runInNewContext(bundle + ';frontend', {
    require: name => deps[name],
    Error, AbortController,
    window: {
      addEventListener: (key, fn) => listeners.set(key, fn),
      removeEventListener: key => listeners.delete(key),
    },
    document: { querySelector: () => dialog, createElement: node },
  });
  openWindowReader();
  return {
    ...nodes, dialog, preview, stage, followed, stopped, finished, translations, listeners,
    async step(next) { steps.at(-1).resolve({ ...IDLE, ...next }); await settle(); },
    async choose() { await settle(); nodes.list.children[0].onclick(); await settle(); },
    async begin() { await this.choose(); void nodes.start.onclick(); await settle(); },
    drag(from, to) {
      const at = ([x, y]) => ({ isPrimary: true, button: 0, pointerId: 1, clientX: 10 + 200 * x, clientY: 20 + 100 * y });
      preview.onpointerdown(at(from)); preview.onpointermove(at(to)); preview.onpointerup(at(to));
    },
  };
}
const plain = value => JSON.parse(JSON.stringify(value));

test('the open windows are listed, and choosing one follows all of it', async () => {
  const ui = harness();
  await settle();
  assert.equal(ui.list.children.length, 1);
  assert.equal(ui.list.children[0].children[1].textContent, 'Comic');
  assert.equal(ui.start.hidden, true);
  await ui.begin();
  assert.deepEqual(plain(ui.followed), [[7, [0, 0], [1, 1]]]);
  assert.deepEqual([ui.list.hidden, ui.stage.hidden, ui.start.hidden, ui.stop.hidden], [true, false, true, false]);
});

test('a drag limits the area, and a click goes back to the whole window', async () => {
  const ui = harness();
  await ui.choose();
  ui.drag([0.75, 1.4], [0.25, 0.5]);
  void ui.start.onclick();
  await settle();
  assert.deepEqual(plain(ui.followed[0]), [7, [0.75, 1], [0.25, 0.5]]);
  ui.drag([0, 0], [0.5, 0.5]); // ignored while following
  ui.stop.onclick();
  ui.drag([0.5, 0.5], [0.505, 0.5]);
  void ui.start.onclick();
  await settle();
  assert.deepEqual(plain(ui.followed[1]), [7, [0, 0], [1, 1]]);
});

test('scrolling aborts the old translation and the next still frame is translated', async () => {
  const ui = harness();
  await ui.begin();
  await ui.step({ moved: true });
  assert.equal(ui.message.textContent, 'window.stable');
  await ui.step({ start: 1 });
  assert.deepEqual(plain(ui.translations[0].frame), { job: 1 });
  await ui.step({ moved: true, cancel: 1 });
  assert.equal(ui.translations[0].signal.aborted, true);
  ui.translations[0].resolve('late');
  await settle();
  assert.deepEqual(ui.finished, [[1, 1, undefined]]);
  assert.equal(ui.message.textContent, 'window.stable');

  await ui.step({ start: 2 });
  ui.translations[1].resolve('picture');
  await settle();
  assert.deepEqual(ui.finished[1], [1, 2, 'picture']);
  assert.equal(ui.message.textContent, 'window.done');
});

test('a page without text or a failed one is reported and following goes on', async () => {
  const ui = harness();
  await ui.begin();
  await ui.step({ start: 1 });
  ui.translations[0].resolve(null);
  await settle();
  assert.equal(ui.message.textContent, 'window.empty');
  await ui.step({ start: 2 });
  ui.translations[1].reject(new Error('model'));
  await settle();
  assert.equal(ui.message.textContent, 'model');
  assert.deepEqual(ui.finished.map(([, job, output]) => [job, output]), [[1, undefined], [2, undefined]]);
  assert.deepEqual(ui.stopped, []);
  await ui.step({ start: 3 });
  assert.equal(ui.translations.length, 3);
});

test('settings without a model on this computer start nothing', async () => {
  const ui = harness({ settingsError: 'Choose a local model' });
  await ui.begin();
  assert.equal(ui.message.textContent, 'Choose a local model');
  assert.deepEqual(ui.followed, []);
});

test('stopping or closing aborts the work and ends the session once', async () => {
  for (const end of [ui => ui.stop.onclick(), ui => ui.close.onclick()]) {
    const ui = harness();
    await ui.begin();
    await ui.step({ start: 1 });
    end(ui);
    assert.equal(ui.translations[0].signal.aborted, true);
    assert.deepEqual(ui.stopped, [1]);
    await ui.step({ closed: true });
    assert.deepEqual(ui.stopped, [1]);
  }
});

test('a closed window or a failed picture leads back to the list', async () => {
  const ui = harness();
  await ui.begin();
  await ui.step({ closed: true });
  assert.equal(ui.message.textContent, 'window.gone');
  assert.deepEqual([ui.list.hidden, ui.stage.hidden, ui.stop.hidden], [false, true, true]);

  const broken = harness({ picture: async () => { throw new Error('gone'); } });
  await broken.choose();
  assert.equal(broken.message.textContent, 'window.gone');
  assert.equal(broken.list.children.length, 1);
  assert.equal(harness({ windows: [] }).stage.hidden, true);
});

test('closing the dialog while the list loads leaves nothing behind', async () => {
  const ui = harness();
  ui.close.onclick();
  await settle();
  assert.equal(ui.list.children.length, 0);
  assert.equal(ui.listeners.has('pagehide'), false);
});
