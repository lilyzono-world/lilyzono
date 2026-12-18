const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');
const readerModule = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/reader-core.wasm')));

const bundle = bundleFrontend(`
  export { setReaderCore } from './raw/reader-wasm.js';
  export * from './raw/personal-library.js';
  export { collectPersonal, loadLabels, nextNumber, PERSONAL_KEY } from './raw/personal-collection.js';
  export { setUiLanguage } from './i18n.js';
`);
const tick = () => new Promise(resolve => setImmediate(resolve));
const plain = value => JSON.parse(JSON.stringify(value));
const local = (id, chapter, time = 20) => ({
  id, chapter, manga: 'local:Đêm đỏ', title: 'Đêm đỏ', time, position: 1, total: 5, variant: 'private-variant',
});
const scan = (id, n, title = 'Same custom name') => {
  const chapter = `Scan 2026-06-03 11-20-01.00${n}`;
  return { ...local(id, chapter), manga: `local:${chapter}`, title };
};
const rows = [local('ten', 'Chapter 10', 40), local('two', 'Ch. 2'), { ...local('extra', 'Chương 2.5'), position: 4 }];

function fakeDom() {
  function node(tagName = 'div') {
    const handlers = new Map();
    return {
      tagName, children: [], hidden: false, dataset: {}, value: '', textContent: '', attributes: {},
      set innerHTML(value) { assert.fail('Labels must be text only'); },
      setAttribute(key, value) { this.attributes[key] = String(value); },
      getAttribute(key) { return this.attributes[key]; },
      append(...nodes) { for (const n of nodes) { n.parentElement = this; this.children.push(n); } },
      replaceChildren(...nodes) { this.children = []; this.append(...nodes); },
      addEventListener(type, handler) { handlers.set(type, [...(handlers.get(type) || []), handler]); },
      dispatchEvent(event) { for (const fn of handlers.get(event.type) ?? []) fn(event); },
      fire(type, detail) { this.dispatchEvent({ type, detail, target: this }); },
      click() { if (!this.disabled) this.fire('click'); },
      input(value, type = 'input') { this.value = value; this.fire(type); },
      focus() { document.activeElement = this; },
    };
  }
  const document = node('document');
  const all = (root = document) => root.children.flatMap(child => [child, ...all(child)]);
  const byId = id => all().find(node => node.id === id);
  document.createElement = node;
  document.getElementById = byId;
  for (const id of ['home-panel-library', 'scan-name-field', 'scan-name', 'scan-share']) document.append(Object.assign(node(), { id }));
  const actions = (key, root) => all(root).filter(el => el.dataset.gaButton === `personal_${key}`);
  const text = (root = document) => all(root).map(el => el.textContent).join(' ');
  return { document, byId, all, actions, text };
}

function fixture({ history = [], sources = new Map(), pages = [], labels, blocked = false, delayed = false, delayCover = false } = {}) {
  const dom = fakeDom();
  const reads = [], events = [], blobs = [], revoked = [], waiting = [];
  const storage = new Map();
  const indexedDB = { open(name) {
    assert.equal(name, 'lilyzono-reading');
    const req = { result: { close() {}, transaction(store, mode) {
      assert.equal(mode, 'readonly', 'personal labels must never mutate history or cache');
      const tx = { objectStore(name) {
        return {
          getAll: () => ({ result: history }),
          get(id) { reads.push(id); return { result: sources.get(id) }; },
          getAllKeys: () => ({ result: name === 'sources' ? [...sources.keys()] : pages }),
        };
      } };
      const finish = () => tx.oncomplete();
      if ((delayed && store === 'chapters') || (delayCover && store === 'sources')) waiting.push(finish);
      else queueMicrotask(finish);
      return tx;
    } } };
    queueMicrotask(() => req.onsuccess());
    return req;
  } };
  for (const type of ['lilyzono:resume-local', 'lilyzono:enqueue', 'lilyzono:export-original']) {
    dom.document.addEventListener(type, e => events.push([type, plain(e.detail)]));
  }
  const ctx = vm.createContext({
    TextEncoder, TextDecoder,
    window: { location: {} }, document: dom.document, indexedDB, Blob,
    URL: { createObjectURL(blob) { blobs.push(blob); return `blob:test-${blobs.length}`; }, revokeObjectURL(url) { revoked.push(url); } },
    CustomEvent: class { constructor(type, { detail }) { Object.assign(this, { type, detail }); } },
    localStorage: {
      getItem(key) { if (blocked) throw Error('blocked'); return storage.get(key) ?? null; },
      setItem(key, value) { if (blocked) throw Error('blocked'); storage.set(key, value); },
    },
    fetch() { assert.fail('local chapters must not trigger a network request'); },
  });
  vm.runInContext(bundle, ctx);
  const app = ctx.frontend;
  app.setReaderCore(new WebAssembly.Instance(readerModule, {}).exports);
  if (labels) storage.set(app.PERSONAL_KEY, JSON.stringify(labels));
  app.setupPersonalLibrary();
  return { ...dom, app, storage, events, reads, blobs, revoked, waiting };
}

test('safe without a document; corrupt or foreign label fields never provide series/history data', () => {
  // The existing i18n analytics dependency expects browser globals during module loading.
  const ctx = vm.createContext({ TextEncoder, TextDecoder, window: { location: {} }, document: fakeDom().document });
  vm.runInContext(bundle, ctx);
  ctx.frontend.setReaderCore(new WebAssembly.Instance(readerModule, {}).exports);
  delete ctx.document;
  assert.doesNotThrow(() => ctx.frontend.setupPersonalLibrary());
  assert.doesNotThrow(() => ctx.frontend.onNewScan('no-dom'));
  assert.equal(ctx.frontend.personalNeighbor('unknown', 1), undefined);
  const { app, storage } = fixture({ labels: {
    one: { series: '  Đêm đỏ ', number: '03,5', favorite: 'yes', read: false, status: 'not-real', variant: 'private' },
    two: { name: 'x'.repeat(121), status: 42, series: 'abc\u0000x', number: '-8', read: 'yes' },
    ['__proto__']: { series: 'ignored' }, three: null, four: ['no'],
  } });
  assert.deepEqual(plain([...app.loadLabels()]), [['one', { series: 'Đêm đỏ', number: '03.5', read: false }]]);
  storage.set(app.PERSONAL_KEY, '{broken');
  assert.equal(app.loadLabels().size, 0);
});

test('natural neighbors respect decimal numbering, isolation and unassigned scans regardless of sorting or search', async () => {
  const history = [...rows, scan('s', 1), scan('s2', 2), { ...local('official', 'Nr. 3'), manga: 'publisher:example' }];
  const { app, actions, byId, text } = fixture({ history });
  await tick();
  const groups = app.collectPersonal(history, new Map());
  assert.equal(groups.length, 3);
  assert.equal(groups[0].read, 1);
  assert.equal(app.nextNumber(groups[0]), '11');
  assert.equal(app.personalNeighbor('two', -1), undefined);
  assert.equal(app.personalNeighbor('two', 1), 'extra');
  assert.equal(app.personalNeighbor('extra', 1), 'ten');
  assert.equal(app.personalNeighbor('ten', 1), undefined);
  assert.equal(app.personalNeighbor('s', 1), undefined);
  assert.equal(app.personalNeighbor('s2', -1), undefined);
  assert.equal(app.personalSeries('s'), undefined);
  assert.equal(app.personalSeries('two'), 'Đêm đỏ');
  byId('personal-sort').input('reverse', 'change');
  byId('personal-search').input('dem do');
  assert.equal(actions('open').length, 3);
  assert.match(actions('open')[0].attributes['aria-label'], /Chapter 10/);
  byId('personal-filter').input('read', 'change');
  assert.equal(actions('open').length, 1);
  assert.equal(app.personalNeighbor('extra', -1), 'two');
  assert.match(text(), /Trang 5\/5/);
  app.setUiLanguage('en');
  assert.match(text(), /Page 5\/5/);
  assert.match(text(), /Save offline/);
});

test('personal shelf filters cached translations without exposing guides or mixing models', async () => {
  const pages = [['two', 'private-variant', 1], ['two', 'private-variant', 3], ['two', 'other', 2], ['ten', '["cleanup"]', 0]];
  const { actions, byId, text, app } = fixture({ history: rows, pages });
  await tick();
  byId('personal-filter').input('translated', 'change');
  assert.equal(actions('open').length, 1);
  assert.match(text(), /Đã dịch \(lưu đệm\): 2\/5/);
  assert.doesNotMatch(text(), /private-variant|cleanup/);
  app.setUiLanguage('en');
  assert.match(text(), /Cached translation: 2\/5/);
});

test('scan review suggests the next number, respects a custom title and consumes fields once after dialog reset', async () => {
  const { app, byId, storage, document } = fixture({ history: rows });
  await tick();
  const series = byId('scan-series'), number = byId('scan-chapter-number'), name = byId('scan-name');
  series.input('đêm đỏ');
  assert.equal(number.value, '11');
  assert.match(name.value, /11/);
  name.input('Custom <chapter>');
  number.input('');
  assert.equal(number.value, '', 'clearing a suggestion must allow manual entry');
  number.input('7,5');
  assert.equal(name.value, 'Custom <chapter>');
  byId('scan-name-field').hidden = true;
  name.value = '';
  app.onNewScan('s1');
  assert.equal(series.value, '');
  assert.equal(number.value, '');
  assert.equal(name.value, '');
  assert.deepEqual(JSON.parse(storage.get(app.PERSONAL_KEY)), { s1: { series: 'Đêm đỏ', number: '7.5' } });
  assert.equal(app.personalSeries('s1'), 'Đêm đỏ');
  assert.equal(app.personalNeighbor('s1', -1), 'extra');
  assert.equal(app.personalNeighbor('s1', 1), 'ten');
  document.fire('lilyzono:history-updated', [...rows, scan('s1', 1, 'Custom <chapter>')]);
  assert.equal(app.personalNeighbor('extra', 1), 's1');
  app.onNewScan('s2');
  assert.equal(app.personalSeries('s2'), undefined);
  series.input('Cancelled');
  byId('scan-share').click();
  assert.equal(series.value, '');
});

test('edits, favorites, status and read overrides round-trip by original ID and never modify records', async () => {
  const history = [...rows, scan('s', 1)];
  const original = plain(history);
  const { app, byId, actions, all, storage, text } = fixture({ history });
  await tick();
  actions('edit').at(-1).click();
  byId('personal-edit-series').value = 'Đêm đỏ';
  byId('personal-edit-number').value = '3';
  byId('personal-edit-name').value = 'My <b>chapter</b>';
  actions('save')[0].click();
  assert.equal(app.personalNeighbor('s', -1), 'extra');
  assert.equal(app.personalNeighbor('s', 1), 'ten');
  assert.match(text(), /My <b>chapter<\/b>/);
  actions('favorite')[2].click();
  actions('read')[2].click();
  const status = all().find(n => n.tagName === 'select' && !n.id);
  status.input('paused', 'change');
  actions('series')[0].click();
  byId('personal-edit-series').value = 'New series';
  actions('save')[0].click();
  byId('personal-filter').input('favorite', 'change');
  assert.equal(actions('open').length, 1);
  assert.equal(actions('read')[0].getAttribute('aria-pressed'), 'true');
  const data = JSON.parse(storage.get(app.PERSONAL_KEY));
  assert.equal(Object.keys(data).length, history.length);
  assert.deepEqual(data.s, { name: 'My <b>chapter</b>', number: '3', series: 'New series', favorite: true, status: 'paused', read: true });
  assert.doesNotMatch(JSON.stringify(data), /private-variant|position|filename|Same custom/);
  assert.deepEqual(history, original);
  const reloaded = fixture({ history, labels: data });
  await tick();
  assert.equal(reloaded.app.personalSeries('two'), 'New series');
  assert.equal(reloaded.app.personalNeighbor('extra', 1), 's');
});

test('only explicit clicks open, queue or export. Covers use the first retained blob and release their URL', async () => {
  const first = new Blob(['cover'], { type: 'image/png' });
  const second = new Blob(['other'], { type: 'image/png' });
  const sources = new Map([['extra', [{ image: first }, { image: second }]], ['ten', [{ image: second }]]]);
  const { actions, events, all, byId, blobs, revoked, text, app } = fixture({ history: rows, sources });
  await tick();
  app.setUiLanguage('en');
  await tick();
  assert.deepEqual(events, []);
  assert.match(text(), /Original missing/);
  for (const key of ['open', 'queue', 'export']) {
    assert.equal(actions(key)[0].disabled, true);
    actions(key)[1].click();
  }
  assert.deepEqual(events, [['lilyzono:resume-local', 'extra'], ['lilyzono:enqueue', { id: 'extra' }], ['lilyzono:export-original', { id: 'extra' }]]);
  assert.ok(blobs.length && blobs.every(blob => blob === first));
  const img = all().find(n => n.tagName === 'img');
  assert.match(img.src, /^blob:/);
  img.fire('load');
  for (const el of all().filter(n => n.tagName === 'button')) assert.match(el.dataset.gaButton, /^[a-z][a-z0-9_]{0,23}$/);
  byId('personal-search').input('nothing');
  assert.deepEqual(revoked, blobs.map((_, i) => `blob:test-${i + 1}`));
});

test('a delayed original cannot attach a stale cover after filtering or clearing history', async () => {
  const source = new Blob(['private'], { type: 'image/png' });
  const sources = new Map([['two', [{ image: source }]]]);
  const { waiting, blobs, byId, document, all } = fixture({ history: rows, sources, delayCover: true });
  await tick();
  assert.equal(waiting.length, 1);
  byId('personal-search').input('no match');
  waiting.shift()();
  await tick();
  assert.equal(blobs.length, 0);
  byId('personal-search').input('');
  await tick();
  document.fire('lilyzono:history-updated', []);
  waiting.shift()();
  await tick();
  assert.equal(blobs.length, 0);
  assert.equal(all().some(n => n.tagName === 'img'), false);
});

test('an old history read cannot replace a newer event; unavailable storage does not break the tab', async () => {
  const { app, document, waiting, actions, text } = fixture({ history: rows, delayed: true, blocked: true });
  await tick();
  document.fire('lilyzono:history-updated', { records: [local('new', 'Chapter 11'), local('after', 'Chapter 12')] });
  waiting.shift()();
  await tick();
  assert.equal(app.personalNeighbor('new', 1), 'after');
  assert.equal(app.personalNeighbor('two', 1), undefined);
  actions('favorite')[0].click();
  assert.match(text(), /Không thể lưu/);
  assert.equal(actions('favorite')[0].getAttribute('aria-pressed'), 'true');
  document.fire('lilyzono:history-updated', []);
  assert.equal(actions('open').length, 0);
  assert.equal(app.personalNeighbor('new', 1), undefined);
});
