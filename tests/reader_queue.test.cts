const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');
const readerModule = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/reader-core.wasm')));

const code = bundleFrontend(`
  export { setReaderCore } from './raw/reader-wasm.js';
  export * from './raw/reader-queue.js';
  export * from './raw/reader-queue-state.js';
  export * from './raw/reader-queue-cost.js';
`, ['./history.js', '../i18n.js']);
const chapterId = (manga, chapter) => JSON.stringify([manga, String(chapter)]);
const chapter = (n, total = 4) => ({
  id: chapterId('series', n), manga: 'series', chapter: String(n), title: '<b>Private</b>',
  variant: 'private guide', total, time: n, position: 1,
});
const tick = () => new Promise(resolve => setImmediate(resolve));
function pending() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function fixture() {
  const rows = [chapter(1), chapter(2, 6), chapter(3)];
  const store = new Map(), calls = [], prompts = [];
  const settings = { api: true, sendsImages: true, signature: 'private signature', label: 'Example API' };
  const history = {
    chapterId, formatChapterTitle: (title, ch) => `${title} ${ch}`,
    readingHistory: async () => rows,
    readChapterHistory: async id => rows.find(row => row.id === id),
  };
  let language = 'en', languageChanged;
  const i18n = { getUiLanguage: () => language, onUiLanguageChange: fn => { languageChanged = fn; } };
  const window = { confirm: msg => { prompts.push(msg); return true; } };
  const ctx = {
    TextEncoder, TextDecoder,
    window, navigator: {}, localStorage: { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) },
    require(key) {
      if (key === './history.js') return history;
      if (key === '../i18n.js') return i18n;
      throw Error(`Unexpected dependency ${key}`);
    },
    fetch() { assert.fail('The queue must not use the network'); },
  };
  runInNewContext(code, ctx);
  const lib = ctx.frontend;
  lib.setReaderCore(new WebAssembly.Instance(readerModule, {}).exports);
  const opts = {
    currentId: () => rows[0].id, busy: () => false, settings: () => settings,
    run: async id => { calls.push(id); }, pause() {},
  };
  const create = () => new lib.ReaderQueue(opts, () => {});
  const queue = create();
  return { ctx, window, opts, settings, lib, queue, create, rows, history, store, calls, prompts,
    lang(value) { language = value; languageChanged?.(); } };
}

test('a saved queue survives a reader core that fails to load, and opens once it loads', async () => {
  const { ctx, store, opts, rows } = fixture();
  const saved = JSON.stringify([{ id: rows[1].id, total: 6, done: 2, state: 'paused' }]);
  store.set('lilyzono.reader.queue.v1', saved);
  ctx.fetch = async () => { throw new Error('offline'); };
  runInNewContext(code, ctx);
  const lib = ctx.frontend, queue = new lib.ReaderQueue(opts, () => {});
  await tick();
  queue.add(rows[0]);
  assert.equal(queue.sync(), false);
  assert.equal(store.get('lilyzono.reader.queue.v1'), saved);
  lib.setReaderCore(new WebAssembly.Instance(readerModule, {}).exports);
  queue.add(rows[0]);
  assert.deepEqual(Array.from(queue.jobs, job => [job.id, job.done]), [[rows[1].id, 2], [rows[0].id, 0]]);
  assert.equal(JSON.parse(store.get('lilyzono.reader.queue.v1')).length, 2);
});

const rate = { mode: 'page', page: 0.25 };
const states = queue => Array.from(queue.jobs, job => job.state);

test('queue estimates use only supplied values and batch approval fails closed', () => {
  const { lib, settings, window, store, prompts } = fixture();
  const { estimateCost, approveTranslation, readPricing, PRICE_KEY } = lib;
  assert.equal(estimateCost(12, rate), 3);
  assert.equal(estimateCost(12, { mode: 'page', page: 0 }), 0);
  const tokens = { mode: 'tokens', input: 2, output: 4, inputTokens: 1000, outputTokens: 500 };
  assert.equal(estimateCost(10, tokens), 0.04);
  for (const price of [{}, { page: -1 }, { page: Infinity }, { page: '2' }, { ...tokens, inputTokens: 0 }]) {
    assert.equal(estimateCost(2, price), undefined);
  }
  const approve = pages => approveTranslation(settings, 1, pages, readPricing());
  assert.equal(approve(121), false);
  assert.equal(prompts.length, 0);
  assert.equal(approve(8), true);
  assert.match(prompts[0], /Cost unknown/);
  assert.match(prompts[0], /Page images and recognized text/);
  store.set(PRICE_KEY, JSON.stringify(tokens));
  settings.sendsImages = false;
  assert.ok(approve(10));
  assert.match(prompts[1], /USD 0.04/);
  assert.match(prompts[1], /Page images stay on this device/);
  assert.doesNotMatch(prompts.join(' '), /private signature/);
  delete window.confirm;
  assert.equal(approve(1), false);
});

test('add and restore are inert, bounded, deduplicated and keep no settings, names or variants', async () => {
  const { queue, create, rows, calls, prompts, lib, store, window } = fixture();
  queue.add(chapter(50, 121));
  queue.add({ ...chapter(42), id: 'other' });
  queue.add(rows[0]);
  queue.add(rows[0]);
  assert.equal(queue.jobs.length, 1);
  for (let i = 2; i <= 30; i++) queue.add(chapter(i));
  assert.equal(queue.jobs.length, lib.QUEUE_LIMIT);
  assert.doesNotMatch(store.get(lib.QUEUE_KEY), /private|variant|title|signature/i);
  assert.equal(create().jobs.length, lib.QUEUE_LIMIT);
  assert.equal(calls.length + prompts.length, 0);
  window.confirm = () => false;
  await queue.start(rate);
  assert.equal(calls.length, 0);
  queue.remove(() => true);
  assert.equal(create().jobs.length, 0);
  assert.equal(lib.restoreQueue('{').length, 0);
  assert.equal(lib.restoreQueue('[null,{},42]').length, 0);
});

test('confirmation covers the batch, jobs are serial and changing settings blocks the next chapter', async () => {
  const { queue, create, rows, opts, calls, prompts, settings } = fixture();
  queue.add(rows[0]); queue.add(rows[1]);
  const first = pending();
  opts.run = id => { calls.push(id); return first.promise; };
  const task = queue.start(rate);
  await tick();
  assert.match(prompts[0], /2 chapter\(s\) · 10 pages/);
  assert.match(prompts[0], /Example API/);
  assert.match(prompts[0], /USD 2.5/);
  await queue.start(rate);
  assert.equal(prompts.length, 1);
  assert.deepEqual(calls, [rows[0].id]);
  queue.progress(3);
  assert.deepEqual(states(create()), ['paused', 'waiting']);
  assert.equal(create().jobs[0].done, 3);
  settings.signature = 'different';
  first.resolve();
  await task;
  assert.deepEqual(calls, [rows[0].id]);
  assert.deepEqual(states(queue), ['complete', 'waiting']);
  await queue.start(rate);
  assert.deepEqual(calls, [rows[0].id, rows[1].id]);
  assert.match(prompts[1], /6 pages/);
  assert.deepEqual(states(create()), ['complete', 'complete']);
});

test('pause waits for the active job; partial failure stops the batch; retry and resume each require new consent', async () => {
  const { queue, rows, opts, calls, prompts, store, lib } = fixture();
  rows.forEach(row => queue.add(row));
  const first = pending();
  let pauses = 0;
  opts.run = id => { calls.push(id); return first.promise; };
  opts.pause = () => { pauses++; };
  const task = queue.start(rate);
  await tick();
  queue.pause(); queue.pause();
  await queue.start(rate);
  assert.equal(pauses, 1);
  assert.equal(queue.running, true);
  first.reject(Error('paused'));
  await task;
  assert.deepEqual(states(queue), ['paused', 'waiting', 'waiting']);
  opts.run = async id => { calls.push(id); if (id === rows[1].id) throw Error('secret provider failure'); };
  await queue.start(rate);
  assert.deepEqual(states(queue), ['complete', 'failed', 'waiting']);
  assert.doesNotMatch(store.get(lib.QUEUE_KEY), /secret/);
  opts.run = async id => { calls.push(id); };
  await queue.start(rate, queue.jobs[1]);
  assert.deepEqual(states(queue), ['complete', 'complete', 'waiting']);
  await queue.start(rate);
  assert.deepEqual(states(queue), ['complete', 'complete', 'complete']);
  assert.deepEqual(calls, [1, 1, 2, 2, 3].map(n => chapter(n).id));
  assert.equal(prompts.length, 4);
});

test('busy reader, changed totals, delayed validation, unavailable lock and stale storage cannot start work', async () => {
  const { queue, ctx, opts, history, rows, calls, prompts, store, lib } = fixture();
  queue.add(rows[0]);
  opts.busy = () => true;
  await queue.start(rate);
  assert.equal(prompts.length, 0);
  opts.busy = () => false;
  ctx.navigator.locks = { request: async (_, options, fn) => options.ifAvailable && fn(null) };
  await queue.start(rate);
  assert.match(queue.message[1], /another tab/);
  delete ctx.navigator.locks;
  rows[0].total++;
  await queue.start(rate);
  assert.deepEqual(states(queue), ['failed']);
  const delayed = pending();
  history.readChapterHistory = () => delayed.promise;
  const task = queue.start(rate);
  queue.pause();
  delayed.resolve(chapter(1));
  await task;
  store.set(lib.QUEUE_KEY, '[]');
  await queue.start(rate);
  assert.deepEqual(states(queue), []);
  assert.equal(calls.length, 0);
});

test('storage conflict during active work cannot be overwritten by stale progress or late completion', async () => {
  const { queue, rows, opts, store, lib } = fixture();
  queue.add(rows[0]);
  const first = pending();
  opts.run = () => first.promise;
  const task = queue.start(rate);
  await tick();
  const remote = JSON.stringify([{ id: rows[1].id, state: 'running', done: 1, total: 6 }]);
  store.set(lib.QUEUE_KEY, remote);
  queue.sync();
  queue.progress(3);
  first.resolve();
  await task;
  assert.equal(store.get(lib.QUEUE_KEY), remote);
  assert.deepEqual(states(queue), ['paused']);
});

test('non-API batch still requests consent, pauses after last page, and works with storage disabled', async () => {
  const { ctx, create, settings, opts, rows, prompts } = fixture();
  delete ctx.localStorage;
  const queue = create();
  assert.equal(queue.temporary, true);
  settings.api = settings.sendsImages = false;
  queue.add(rows[0]); queue.add(rows[1]);
  opts.run = async () => { queue.pause(); };
  await queue.start(rate);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /No paid API selected/);
  assert.deepEqual(states(queue), ['complete', 'waiting']);
});

function node(tag) {
  const events = {}, attrs = new Map();
  return {
    tag, children: [], value: '', textContent: '',
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    addEventListener(name, fn) { (events[name] ??= []).push(fn); },
    emit(name, detail) { for (const fn of events[name] ?? []) fn({ detail }); },
    click() { if (!this.disabled) this.emit('click'); },
    getAttribute: name => attrs.get(name), setAttribute: (name, value) => attrs.set(name, value),
    set innerHTML(_) { assert.fail('unsafe content'); },
  };
}
const tree = root => [root, ...root.children.flatMap(tree)];

test('runtime UI uses history and reader events, updates translated count only for the active ID and remembers rates', async () => {
  const { ctx, lib, rows, opts, calls, prompts, store, lang } = fixture();
  const ids = new Map(['home-panel-library', 'chapter-reader', 'chapter-reader-extras', 'chapter-reader-controls', 'home-tab-library', 'chapter-reader-back'].map(id => [id, node(id)]));
  const doc = ctx.document = { ...node('document'), getElementById: id => ids.get(id), createElement: node };
  let observe;
  ctx.MutationObserver = class { constructor(cb) { observe = cb; } observe() {} };
  const first = pending();
  opts.run = id => { calls.push(id); return first.promise; };
  lib.setupReaderQueue(opts);
  const mountedCount = ids.get('home-panel-library').children.length;
  lib.setupReaderQueue(opts);
  assert.equal(ids.get('home-panel-library').children.length, mountedCount);
  await tick();
  const library = ids.get('home-panel-library');
  const tools = ids.get('chapter-reader-extras');
  const all = () => [...tree(library), ...tree(tools)];
  const action = key => all().find(el => el.getAttribute('data-ga-button') === `rq_${key}`);
  const saved = () => JSON.parse(store.get(lib.QUEUE_KEY));
  assert.equal(library.children[0].id, 'reader-queue');
  assert.equal(ids.get('chapter-reader-controls').children.length, 0);
  const choose = tree(library).find(el => el.tag === 'select');
  choose.value = rows[0].id;
  choose.emit('change');
  assert.equal(store.size, 0);
  action('add_reader').click();
  doc.emit('lilyzono:enqueue', { id: rows[1].id });
  doc.emit('lilyzono:enqueue', { id: rows[1].id });
  assert.equal(saved().length, 2);
  assert.equal(prompts.length + calls.length, 0);
  assert.ok(all().some(el => el.textContent === '<b>Private</b> 1'));
  const tracking = all().filter(el => el.tag === 'button').map(button => button.getAttribute('data-ga-button'));
  for (const id of tracking) assert.match(id, /^[a-z][a-z0-9_]{0,23}$/);
  assert.equal(new Set(tracking).size, tracking.length);
  const price = all().find(el => el.tag === 'input');
  price.value = '0.5';
  price.emit('input');
  assert.equal(JSON.parse(store.get(lib.PRICE_KEY)).page, 0.5);
  action('start').click();
  await tick();
  assert.match(prompts[0], /USD 5/);
  const reader = ids.get('chapter-reader');
  reader.setAttribute('data-translated-count', '2');
  observe();
  opts.currentId = () => rows[1].id;
  reader.setAttribute('data-translated-count', '3');
  observe();
  assert.equal(saved()[0].done, 2);
  action('pause_reader').click();
  first.reject(Error('interrupted'));
  await tick();
  assert.equal(saved()[0].state, 'paused');
  lang('vi');
  assert.equal(action('start').textContent, 'Tiếp tục…');
  action('remove_1').click();
  assert.equal(saved().length, 1);
  rows.splice(1, 1);
  doc.emit('lilyzono:history-updated');
  await tick();
  assert.equal(saved().length, 0);
});
