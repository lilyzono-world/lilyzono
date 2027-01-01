const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { setImmediate: tick } = require('node:timers/promises');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('../helpers/bundle-frontend.cts');
const { folderSaver } = require('../helpers/save-folder.cts');
const { partlyReadPdf } = require('../helpers/partly-read-pdf.cts');
const { loadedImage, pageModule } = require('../helpers/frontend-harness.cts');

const core = bundleFrontend(`
  export { createStudioBatchQueue, groupStudioBatch } from './batch/batch-queue.js';
  export { saveStudioBatch } from './batch/batch-export.js';
  export { clearDraft, loadDraft, saveDraftRecord, scheduleDraftSave } from './project/draft-store.js';
  export { readImageArchive } from './project/project.js';
  export { setEditorCore } from './core/wasm.js';
  export { createRawChapterArchive } from './project/archive.js';
`);
function canvas() {
  return {
    getContext() {
      return { fillRect() {}, drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(2 * 3 * 4) }) };
    },
    toBlob(done) { done(new Blob([Uint8Array.of(255, 216, 255, 217)], { type: 'image/jpeg' })); },
  };
}
function load(bundle = core, globals = {}) {
  return runInNewContext(`${bundle}\nfrontend;`, {
    Blob, File, TextEncoder, TextDecoder, URL, URLSearchParams, AbortController, AbortSignal, setTimeout, clearTimeout,
    fetch: () => assert.fail('Studio batch tests must not fetch'),
    document: { createElement: () => canvas(), addEventListener() {} },
    window: { location: { hostname: 'localhost', href: 'http://localhost/' }, confirm: () => true },
    createImageBitmap: async () => ({ width: 2, height: 3, close() {} }),
    Image: loadedImage(2, 3),
    ...globals,
  });
}
/** The files a batch export writes, by path. */
async function exported(app, saver, rows, format, progress = () => {}) {
  await app.saveStudioBatch(rows, format, false, progress, new AbortController().signal);
  return saver.saved.at(-1).files;
}
function wasm(app) {
  const module = new WebAssembly.Module(readFileSync(join(__dirname, '../../dist/site/assets/koharu-page.wasm')));
  app.setEditorCore(new WebAssembly.Instance(module, { canvas: { measure: () => 0 } }).exports);
}
function image(name, path) {
  const file = new File([name], name, { type: 'image/png' });
  if (path) Object.defineProperty(file, 'webkitRelativePath', { value: path });
  return file;
}
const archive = name => new File(['archive'], name);
function page(input) {
  return { image: input, entries: [], clean: null, output: new Blob([`rendered:${input.name}`], { type: 'image/png' }),
    font: 'Arial', language: 'vi', cleanupSkipped: [], keepScreentone: true };
}
function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

function queueFixture(overrides = {}, app = load()) {
  const visited = [];
  const extracted = [];
  const plans = [];
  let signature = 'initial';
  let stops = 0;
  let sessions = 0;
  let queue;
  const services = {
    createSession() {
      sessions++;
      return {
        pages: [],
        get completed() { return this.pages.length; },
        async exportPages() { return this.pages.slice(); },
        reset() { this.pages.length = 0; },
      };
    },
    async readArchive(file) {
      extracted.push(file.name);
      return [image(`${file.name}-1.png`), image(`${file.name}-2.png`)];
    },
    split: async files => files,
    prepare(files, stage) {
      plans.push(stage);
      return {
        signature,
        async run(session, stopping, onPage) {
          for (let index = session.completed; index < files.length && !stopping(); index++) {
            visited.push(files[index].name);
            await overrides.beforePage?.(files[index], queue);
            session.pages.push(page(files[index]));
            onPage(session.completed);
          }
        },
      };
    },
    stopDownload() { stops++; },
    update() {},
    progress() {},
    ...overrides,
  };
  queue = app.createStudioBatchQueue(services);
  return { app, queue, visited, extracted, plans, set signature(value) { signature = value; },
    get stops() { return stops; }, get sessions() { return sessions; } };
}
const statuses = queue => Array.from(queue.chapters, row => row.status);

test('natural order and chapter folders are independent of the active Studio document', () => {
  const app = load();
  const groups = app.groupStudioBatch([
    archive('Stone Chapter 10.cbz'), archive('Stone Chapter 2.zip'), archive('Chapter 99 - Extra.cbz'),
    image('10.jpg', 'Bộ Truyện/Chương 10/10.jpg'),
    image('10.jpg', 'Bộ Truyện/Chương 2/pages/10.jpg'),
    image('2.jpg', 'Bộ Truyện/Chương 2/pages/2.jpg'),
    image('hidden.png', 'Bộ Truyện/__MACOSX/hidden.png'),
    image('1.png', 'Story 86/Aftermath/pages/1.png'),
    image('1.png', 'Story 86/Prologue/pages/1.png'),
    new File(['note'], 'notes.txt'),
  ]);
  assert.deepEqual(Array.from(groups, row => row.label), [
    'Chương 2', 'Chương 10', 'Chapter 99 - Extra', 'Stone Chapter 2', 'Stone Chapter 10', 'Aftermath', 'Prologue',
  ]);
  assert.deepEqual(Array.from(groups[0].input.images, f => f.name), ['2.jpg', '10.jpg']);
  assert.equal(groups[3].input.archive.name, 'Stone Chapter 2.zip');
});

test('the queue extracts archives lazily, runs one chapter at a time, and keeps results detached', async () => {
  const firstPage = deferred();
  const reached = deferred();
  const f = queueFixture({ async beforePage(file) {
    if (file.name === 'Stone 2.zip-1.png') {
      reached.resolve();
      await firstPage.promise;
    }
  } });
  f.queue.add(f.app.groupStudioBatch([archive('Stone 10.cbz'), archive('Stone 2.zip')]));
  assert.deepEqual(statuses(f.queue), ['pending', 'pending']);
  assert.deepEqual(f.extracted, []);
  const running = f.queue.run('full');
  await reached.promise;
  assert.deepEqual(statuses(f.queue), ['running', 'pending']);
  assert.deepEqual(f.extracted, ['Stone 2.zip']);
  await f.queue.run('full'); // No second worker.
  firstPage.resolve();
  await running;
  assert.deepEqual(statuses(f.queue), ['completed', 'completed']);
  assert.deepEqual(f.visited, ['Stone 2.zip-1.png', 'Stone 2.zip-2.png', 'Stone 10.cbz-1.png', 'Stone 10.cbz-2.png']);
  assert.deepEqual(f.plans, ['full', 'full']);
  assert.equal(f.sessions, 1);
  assert.equal(f.queue.chapters[0].result.length, 2);
  assert.equal(await f.queue.chapters[0].result[0].output.text(), 'rendered:Stone 2.zip-1.png');
});

test('a long strip counts as the pages it is split into', async () => {
  const f = queueFixture({ split: async files => files.flatMap(file => [image(`${file.name}-a`), image(`${file.name}-b`)]) });
  f.queue.add([{ label: 'Webtoon', path: 'Webtoon', input: { images: [image('strip.png')] } }]);
  await f.queue.run('full');
  assert.deepEqual(statuses(f.queue), ['completed']);
  assert.deepEqual(f.visited, ['strip.png-a', 'strip.png-b']);
  assert.deepEqual([f.queue.chapters[0].pageCount, f.queue.chapters[0].done], [2, 2]);
});

test('pause waits for the current page; resume does not redo it', async () => {
  const f = queueFixture({ async beforePage(file, queue) {
    if (file.name === '1.png') { queue.stop(); queue.stop(); }
  } });
  f.queue.add(f.app.groupStudioBatch([image('2.png'), image('1.png')]));
  await f.queue.run('cleanup');
  assert.deepEqual(statuses(f.queue), ['paused']);
  assert.equal(f.queue.next.done, 1);
  assert.equal(f.stops, 1);
  await f.queue.run('cleanup');
  assert.deepEqual(f.visited, ['1.png', '2.png']);
  assert.deepEqual(statuses(f.queue), ['completed']);
});

test('archive errors block later items; retry reopens a failed input and skip leaves later chapters pending', async () => {
  const attempts = [];
  const f = queueFixture({ async readArchive(file) {
    attempts.push(file.name);
    if (file.name === '1.cbz') throw new Error('user path not shown');
    return [image('valid.png')];
  } });
  f.queue.add(f.app.groupStudioBatch([archive('2.zip'), archive('1.cbz')]));
  await f.queue.run('full');
  assert.deepEqual(statuses(f.queue), ['error', 'pending']);
  assert.equal(f.queue.next.issue, 'archive');
  await f.queue.run('full');
  assert.deepEqual(attempts, ['1.cbz', '1.cbz']);
  await f.queue.skip();
  assert.deepEqual(statuses(f.queue), ['skipped', 'pending']);
  assert.equal(f.queue.chapters[0].result, undefined);
  await f.queue.run('full');
  assert.deepEqual(statuses(f.queue), ['skipped', 'completed']);
});

test('page failures are retryable, and changing settings requires an explicit partial restart', async () => {
  let fail = true;
  const f = queueFixture({ async beforePage(file) {
    if (file.name === '2.png' && fail) throw new Error('refused by the provider');
  } });
  f.queue.add(f.app.groupStudioBatch([image('1.png'), image('2.png')]));
  await f.queue.run('full');
  assert.equal(f.queue.next.issue, 'process');
  assert.equal(f.queue.next.done, 1);
  assert.equal(f.queue.next.failure.page, 2);
  assert.match(f.queue.next.failure.message, /refused by the provider/);
  f.signature = 'different-settings';
  await f.queue.run('full');
  assert.equal(f.queue.next.issue, 'changed');
  assert.equal(f.queue.next.failure, undefined);
  assert.equal(f.queue.next.done, 1);
  assert.deepEqual(f.visited, ['1.png', '2.png']);
  f.queue.restart();
  assert.deepEqual(statuses(f.queue), ['pending']);
  assert.equal(f.queue.next.done, 0);
  fail = false;
  await f.queue.run('full');
  assert.deepEqual(statuses(f.queue), ['completed']);
  assert.deepEqual(f.visited, ['1.png', '2.png', '1.png', '2.png']);
});

test('a skipped chapter keeps its finished pages for the export', async () => {
  const saver = folderSaver();
  const app = load(core, { fetch: saver.fetch });
  wasm(app);
  const f = queueFixture({ async beforePage(file) {
    if (file.name === 'a.cbz-2.png') throw new Error('refused');
  } }, app);
  f.queue.add(app.groupStudioBatch([archive('a.cbz'), archive('b.cbz')]));
  await f.queue.run('full');
  assert.deepEqual(statuses(f.queue), ['error', 'pending']);
  await f.queue.skip();
  await f.queue.run('full');
  assert.deepEqual(statuses(f.queue), ['skipped', 'completed']);
  assert.deepEqual([f.queue.chapters[0].done, f.queue.chapters[0].pageCount], [1, 2]);
  assert.equal((await exported(app, saver, f.queue.chapters, 'png')).size, 3);
});

async function zipMembers(blob) {
  const data = Buffer.from(await blob.arrayBuffer());
  const files = new Map();
  let offset = 0;
  while (data.readUInt32LE(offset) === 0x04034b50) {
    const size = data.readUInt32LE(offset + 18);
    const nameLength = data.readUInt16LE(offset + 26);
    const nameStart = offset + 30;
    const start = nameStart + nameLength + data.readUInt16LE(offset + 28);
    files.set(data.toString('utf8', nameStart, nameStart + nameLength), data.subarray(start, start + size));
    offset = start + size;
  }
  return files;
}

test('reads a real local CBZ and saves processed PNG, CBZ, PDF and PSD outputs', async () => {
  const saver = folderSaver();
  const app = load(core, { fetch: saver.fetch });
  wasm(app);
  const source = await app.createRawChapterArchive([
    { filename: '10.png', image: image('10.png') }, { filename: '2.png', image: image('2.png') },
  ]);
  const f = queueFixture({ readArchive: app.readImageArchive }, app);
  f.queue.add(app.groupStudioBatch([new File([source], 'Truyện Chương 2.cbz'), new File([source], 'Truyện Chương 10.zip')]));
  await f.queue.run('cleanup');
  assert.deepEqual(f.visited, ['2.png', '10.png', '2.png', '10.png']);
  const progress = [];
  const pngs = await exported(app, saver, f.queue.chapters, 'png', (done, total) => progress.push([done, total]));
  assert.equal(saver.saved[0].name, 'lilyzono-batch-png');
  assert.deepEqual([...pngs.keys()], ['001-Truyện Chương 2/2.png', '001-Truyện Chương 2/10.png', '002-Truyện Chương 10/2.png', '002-Truyện Chương 10/10.png']);
  assert.equal(pngs.values().next().value.toString(), 'rendered:2.png');
  assert.deepEqual(progress, [[0, 4], [1, 4], [2, 4], [3, 4], [4, 4]]);
  const cbzs = await exported(app, saver, f.queue.chapters, 'cbz');
  const [name, chapter] = [...cbzs][0];
  assert.equal(name, '001-Truyện Chương 2.cbz');
  assert.deepEqual([...(await zipMembers(new Blob([chapter]))).keys()], ['001.png', '002.png']);
  const pdf = await exported(app, saver, [f.queue.chapters[0]], 'pdf');
  assert.match(pdf.get('001-Truyện Chương 2.pdf').toString('latin1'), /^%PDF-/);
  const psd = await exported(app, saver, [f.queue.chapters[0]], 'psd');
  assert.equal(psd.get('2.psd').subarray(0, 4).toString(), '8BPS');
});

test('batch exports preserve meaningful chapter and page names in every shape', async () => {
  const saver = folderSaver();
  const app = load(core, { fetch: saver.fetch });
  wasm(app);
  const rows = [
    { id: 1, label: '../Chương 01 日本語', status: 'completed', result: [
      page(image('01-trang tiếng Việt.png')), page(image('nested/02-日本語のページ.PNG')),
      page(image('01-trang tiếng Việt.png')), page(image('003.jpg')),
    ] },
    { id: 2, label: '第02話 tiếng Việt', status: 'completed', result: [page(image('絵.png'))] },
  ];
  const cbzStems = ['001-01-trang tiếng Việt', '002-02-日本語のページ', '003-01-trang tiếng Việt', '004'];
  for (const kind of ['png', 'psd', 'cbz']) {
    const chapter = '001-Chương 01 日本語';
    const extension = kind === 'psd' ? 'psd' : 'png';
    const stems = kind === 'cbz' ? cbzStems : ['01-trang tiếng Việt', '02-日本語のページ', '01-trang tiếng Việt (2)', '003'];
    const pages = stems.map(stem => `${stem}.${extension}`);
    const single = await exported(app, saver, rows.slice(0, 1), kind);
    const multiple = await exported(app, saver, rows, kind);
    assert.equal(saver.saved.at(-1).name, `lilyzono-batch-${kind}`);
    if (kind === 'cbz') {
      assert.deepEqual([...single.keys()], [`${chapter}.cbz`]);
      assert.deepEqual([...multiple.keys()], [`${chapter}.cbz`, '002-第02話 tiếng Việt.cbz']);
      assert.deepEqual([...(await zipMembers(new Blob([multiple.get(`${chapter}.cbz`)]))).keys()], pages);
      assert.deepEqual([...(await zipMembers(new Blob([multiple.get('002-第02話 tiếng Việt.cbz')]))).keys()], ['001-絵.png']);
    } else {
      assert.equal(saver.saved.at(-2).name, `${chapter}-${kind}`);
      assert.deepEqual([...single.keys()], pages);
      assert.deepEqual([...multiple.keys()], [...pages.map(name => `${chapter}/${name}`), `002-第02話 tiếng Việt/絵.${extension}`]);
    }
  }
});

function indexedDb(options = {}) {
  const storage = new Map();
  const request = run => {
    const req = {};
    queueMicrotask(async () => { req.result = await run(); req.onsuccess?.(); });
    return req;
  };
  return {
    open() {
      return request(async () => {
        if (options.blockNextOpen) {
          const gate = options.blockNextOpen;
          options.blockNextOpen = null;
          await gate.promise;
        }
        return {
          close() {},
          transaction() {
            const tx = { objectStore: () => ({
              get: key => request(() => storage.get(key)),
              put: (value, key) => storage.set(key, value),
              delete: key => storage.delete(key),
            }) };
            queueMicrotask(() => tx.oncomplete?.());
            return tx;
          },
        };
      });
    },
  };
}
function draft(name) {
  const blob = new Blob([name]);
  return { blob, firstPageName: name, pageCount: 1, size: blob.size, updatedAt: 1 };
}

test('discard invalidates an in-flight snapshot and is ordered after an outstanding draft write', async () => {
  const options = {};
  const app = load(core, { indexedDB: indexedDb(options) });
  const snapshot = deferred();
  const started = deferred();
  app.scheduleDraftSave(async () => {
    started.resolve();
    await snapshot.promise;
    return draft('stale.png');
  }, 0);
  await started.promise;
  await app.clearDraft();
  snapshot.resolve();
  await tick();
  assert.equal(await app.loadDraft(), null);

  const opening = deferred();
  options.blockNextOpen = opening;
  const saving = app.saveDraftRecord(draft('stale-write.png'));
  await tick();
  const clearing = app.clearDraft();
  await tick();
  opening.resolve();
  await Promise.all([saving, clearing]);
  assert.equal(await app.loadDraft(), null);
});

function batchUiFixture() {
  const bundle = bundleFrontend(`
    export { setupStudioBatch } from './batch/batch.js';
    export { prepareStudioBatch } from './editor/process.js';
    export { editorState } from './editor/state.js';
    export { setUiLanguage } from './i18n.js';
    export { setEditorCore } from './core/wasm.js';
  `, ['../editor/session.js', './session.js']);
  const sessions = [];
  function node(tag) {
    const events = new Map();
    return {
      tagName: tag.toUpperCase(), children: [], value: '', dataset: {}, attributes: {},
      classList: { add() {}, toggle() {} },
      append(...children) { for (const child of children) child.parent = this; this.children.push(...children); },
      replaceChildren(...children) { this.children = []; this.append(...children); },
      insertAdjacentElement(where, child) {
        assert.equal(where, 'afterend');
        this.parent.children.splice(this.parent.children.indexOf(this) + 1, 0, child);
        child.parent = this.parent;
      },
      setAttribute(key, value) { this.attributes[key] = value; },
      addEventListener(name, callback) { events.set(name, callback); },
      emit(name) { return events.get(name)?.({ target: this }); },
      click() { if (!this.disabled) return this.emit('click'); },
      focus() {},
      showModal() { this.open = true; },
      close() { this.open = false; },
    };
  }
  const body = node('body');
  const all = root => [root, ...root.children.flatMap(all)];
  const get = id => all(body).find(element => element.id === id) ?? null;
  const add = (id, value = '') => { const element = node('input'); Object.assign(element, { id, value }); body.append(element); };
  for (const id of [
    'add-pages', 'submit-btn', 'clean-submit-btn', 'dropzone', 'clear-files',
    'file-input', 'local-target', 'keep-screentone',
    'sfx-mode', 'source-lang', 'open-project', 'translate-submit-btn', 'export-ocr-project', 'local-download-text',
    'local-typeset-results', 'local-typeset-exports', 'dock-edit-panel',
  ]) add(id);
  add('local-model', 'index-translate-9b');
  add('reading-order', 'rtl');
  const saver = folderSaver();
  const app = load(bundle, {
    fetch: saver.fetch,
    document: { body, createElement: node, getElementById: get, addEventListener() {} },
    require(name) {
      if (name.endsWith('/session.js')) return {
        createTypesetSession(options) {
          const pages = [];
          const calls = [];
          const session = {
            options, calls,
            get completed() { return pages.length; },
            async append(input, settings, results, progress) {
              assert.equal(results, null);
              calls.push([input.name, settings]);
              progress('OCR');
              pages.push(page(input));
            },
            async exportPages() { return pages.slice(); },
            reset() { pages.length = 0; },
          };
          sessions.push(session);
          return session;
        },
      };
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  return { app, get, add, body, all, sessions, saver };
}

test('Studio batch mounts once, switches language, and only uses a detached session after opt-in', async () => {
  const { app, get, body, all, sessions, saver } = batchUiFixture();
  wasm(app);
  const studioFiles = [image('my-existing-project.png')];
  const pausedJob = { provider: 'local' };
  Object.assign(app.editorState, { files: studioFiles, translationMode: 'local', translationJob: pausedJob });
  app.setupStudioBatch();
  app.setupStudioBatch();
  assert.equal(all(body).filter(el => el.id === 'studio-batch-open').length, 1);
  assert.equal(get('studio-batch-open').textContent, 'Theo lô');
  app.setUiLanguage('en');
  get('studio-batch-open').click();
  assert.equal(get('studio-batch-dialog').open, true);
  assert.equal(get('studio-batch-title').textContent, 'Chapter batch');
  const folder = get('studio-batch-folder');
  folder.files = [image('1.png', 'Stone/Chapter 2/1.png'), image('1.png', 'Stone/Chapter 1/1.png')];
  folder.emit('change');
  assert.equal(sessions.length, 1); // Picking files does not start a detached session.
  assert.deepEqual(Array.from(get('studio-batch-queue').children, li => li.dataset.batchState), ['pending', 'pending']);
  await get('studio-batch-start').click();
  assert.deepEqual(Array.from(get('studio-batch-queue').children, li => li.dataset.batchState), ['completed', 'completed']);
  assert.equal(sessions.length, 2);
  assert.equal(sessions[1].options.onMutate, undefined); // No workspace autosave callback.
  assert.ok(sessions[1].calls.length > 0);
  assert.equal(sessions[0].calls.length, 0);
  assert.equal(app.editorState.files, studioFiles);
  assert.equal(app.editorState.translationJob, pausedJob);
  assert.equal(app.editorState.processing, false);
  get('studio-batch-target').value = '2';
  assert.equal(get('studio-batch-format').value, 'png');
  assert.equal(get('studio-batch-open-folder').hidden, true);
  await get('studio-batch-save').click();
  assert.equal(saver.saved[0].name, '002-Chapter 2-png');
  assert.equal(saver.saved[0].files.get('1.png').toString(), 'rendered:1.png');
  assert.equal(get('studio-batch-status').textContent, 'Saved to the folder D:\\Downloads\\002-Chapter 2-png');
  assert.equal(get('studio-batch-open-folder').hidden, false);
  await get('studio-batch-open-folder').click();
  assert.equal(saver.opened, 1);

  saver.cancelled = true;
  await get('studio-batch-save-to').click();
  assert.equal(get('studio-batch-status').textContent, 'Save cancelled.');
  assert.equal(get('studio-batch-open-folder').hidden, true);
  saver.onWrite = () => 'The disk is full.';
  await get('studio-batch-save').click();
  assert.equal(get('studio-batch-status').textContent, 'Could not save: The disk is full.');
  assert.equal(app.editorState.processing, false);
});

test('chapters of the bookshelf are read in their turn, and told when their translation is saved', async () => {
  const { app, get, saver } = batchUiFixture();
  wasm(app);
  app.editorState.translationMode = 'local';
  const addToBatch = app.setupStudioBatch();
  const read = [], done = [];
  const chapter = name => ({ label: name, path: name, pageCount: 1, saved: () => done.push(name),
    input: { load: async () => { read.push(name); return { images: [image(`${name}.png`)] }; } } });
  addToBatch([chapter('A 2'), chapter('A 1')]);
  assert.equal(get('studio-batch-dialog').open, true);
  assert.deepEqual(read, []);
  await get('studio-batch-start').click();
  assert.deepEqual(read, ['A 2', 'A 1'], 'in the order given');
  assert.deepEqual(done, []);
  saver.cancelled = true;
  await get('studio-batch-save-to').click();
  assert.deepEqual(done, [], 'nothing was saved');
  await get('studio-batch-save').click();
  assert.deepEqual(done, ['A 2', 'A 1']);

  get('studio-batch-clear').click();
  get('studio-batch-action').value = 'cleanup';
  addToBatch([chapter('A 3')]);
  await get('studio-batch-start').click();
  await get('studio-batch-save').click();
  assert.deepEqual(done, ['A 2', 'A 1'], 'erasing the text is not a translation');
});

test('Studio cleanup never reads or forwards JVR settings, even for a non-Japanese page', async () => {
  const { app, add, get } = batchUiFixture();
  app.editorState.translationMode = 'jvr';
  get('source-lang').value = 'ko';
  for (const id of ['jvr-model', 'jvr-target']) {
    add(id);
    Object.defineProperty(get(id), 'value', { get() { throw new Error(`Unexpected access to ${id}`); } });
  }
  const plan = await app.prepareStudioBatch([image('page.png')], 'cleanup');
  const session = {
    completed: 0,
    async appendCleanup(_file, settings) {
      assert.equal(settings.sourceLang, 'ko');
      for (const key of ['translationModel', 'provider', 'apiKeyConfig', 'instructions', 'scanFirst']) {
        assert.equal(key in settings, false, key);
      }
      this.completed++;
    },
  };
  await plan.run(session, () => false, () => {}, () => {});
  assert.equal(session.completed, 1);
});

test('scanning and cleaning keep the language chosen for the translator on screen', async () => {
  const { app, add } = batchUiFixture();
  for (const [id, language] of [['free-target', 'es'], ['api-target', 'fr'], ['file-target', 'en']]) add(id, language);
  for (const [mode, expected] of [['free', 'es'], ['api', 'fr'], ['file', 'en'], ['jvr', 'vi']]) {
    app.editorState.translationMode = mode;
    const plan = await app.prepareStudioBatch([image('page.png')], 'cleanup');
    const session = {
      completed: 0,
      async appendCleanup(_file, settings) { assert.equal(settings.language, expected, mode); this.completed++; },
    };
    await plan.run(session, () => false, () => {}, () => {});
    assert.equal(session.completed, 1);
  }
});

test('batch signs its settings without credentials', async () => {
  const { app, add, get } = batchUiFixture();
  wasm(app);
  app.editorState.translationMode = 'api';
  add('api-provider', 'gemini');
  add('api-model', 'gemini-2.5-flash');
  const secret = 'test-key-that-must-not-be-in-the-signature';
  add('api-key', secret);
  add('api-target', 'en');
  get('source-lang').value = 'ko';
  const files = [image('page.png')];
  const plan = await app.prepareStudioBatch(files, 'full');
  assert.equal(plan.signature.includes(secret), false);
  assert.match(plan.signature, /\["gemini","gemini-2.5-flash",null\]/);
  const session = {
    completed: 0,
    async append(_file, settings, results) {
      assert.equal(results, null);
      assert.equal(typeof settings.provider, 'function');
      assert.equal(settings.apiKeyConfig, undefined);
      assert.equal(settings.language, 'en');
      this.completed++;
    },
  };
  await plan.run(session, () => false, () => {}, () => {});
});

test('retranslating a restored page loads the core first', async () => {
  const bundle = bundleFrontend(`
    export { retranslateEntries } from './editor/process.js';
    export { editorState } from './editor/state.js';
    export { loadedEditorCore } from './core/wasm.js';
  `, ['../editor/session.js', './session.js']);
  const requests = [];
  const app = runInNewContext(`${bundle}; frontend`, {
    Blob, URL, URLSearchParams, Response, TextEncoder, TextDecoder, AbortController, AbortSignal, setTimeout, clearTimeout,
    WebAssembly: { instantiateStreaming: async () => ({ instance: new WebAssembly.Instance(pageModule, { canvas: { measure: () => 0 } }) }) },
    document: {
      getElementById: () => null,
      addEventListener() {}, querySelector: () => null, querySelectorAll: () => [],
    },
    fetch: async url => {
      if (String(url).includes('koharu-page.wasm')) return new Response();
      requests.push(String(url));
      return Response.json([[['Xin chào LZTERM0QZ', '']]]);
    },
    require: () => ({ trackUsage() {}, trackEvent() {}, createTypesetSession: () => ({}) }),
  });
  app.editorState.translationMode = 'free';
  app.editorState.glossary = '先輩 = Senpai';
  assert.equal(app.loadedEditorCore(), undefined);
  const translated = await app.retranslateEntries(
    [{ kind: 'dialogue', ja: 'こんにちは先輩', translation: 'cũ', source: {}, room: {} }],
    [{ sourceLang: 'ja' }], () => {}, 'ngắn gọn hơn',
  );
  assert.deepEqual(Array.from(translated), ['Xin chào Senpai']);
  assert.equal(requests.length, 1);
  assert.equal(new URL(requests[0]).searchParams.get('q'), 'こんにちはLZTERM0QZ');
});

test('a chapter whose PDF has pages that cannot be read says which, also when it is done', async () => {
  const { app, get } = batchUiFixture();
  wasm(app);
  app.editorState.translationMode = 'local';
  const addToBatch = app.setupStudioBatch();
  addToBatch([
    { label: 'Chapter 1', path: 'Chapter 1.pdf', input: { archive: partlyReadPdf('Chapter 1.pdf') } },
    { label: 'Chapter 2', path: 'Chapter 2', input: { images: [image('1.png')] } },
  ]);
  await get('studio-batch-start').click();
  const [first, second] = Array.from(get('studio-batch-queue').children);
  assert.equal(first.dataset.batchState, 'completed');
  assert.equal(first.children.at(-1).textContent, 'Một số trang của Chapter 1 bị bỏ qua hoặc thiếu ảnh vì Studio không đọc được: 2.');
  assert.equal(second.children.length, 2, 'only its name and status');
});
