const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { setImmediate: tick } = require('node:timers/promises');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');
const { pageModule } = require('./helpers/frontend-harness.cts');

const core = bundleFrontend(`
  export { createStudioBatchQueue, groupStudioBatch } from './editor/batch-queue.js';
  export { buildStudioBatchExport } from './editor/batch-export.js';
  export { clearDraft, loadDraft, saveDraftRecord, scheduleDraftSave } from './editor/draft-store.js';
  export { readImageArchive } from './local-typeset/project.js';
  export { setEditorCore } from './local-typeset/wasm.js';
  export { createRawChapterArchive } from './raw/archive.js';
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
    Blob, File, TextEncoder, TextDecoder, URL, AbortController, AbortSignal, setTimeout, clearTimeout,
    fetch: () => assert.fail('Studio batch tests must not fetch'),
    document: { createElement: () => canvas(), addEventListener() {} },
    window: { location: { hostname: 'localhost', href: 'http://localhost/' } },
    createImageBitmap: async () => ({ width: 2, height: 3, close() {} }),
    ...globals,
  });
}
function wasm(app) {
  const module = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/koharu-page.wasm')));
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
    prepare(files, series, stage) {
      plans.push([series, stage]);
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

test('natural order, chapter folders and series inference are independent of the active Studio document', () => {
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
  assert.deepEqual(Array.from(groups, row => [row.label, row.series]), [
    ['Chương 2', 'Bộ Truyện'], ['Chương 10', 'Bộ Truyện'], ['Chapter 99 - Extra', ''],
    ['Stone Chapter 2', 'Stone'], ['Stone Chapter 10', 'Stone'], ['Aftermath', 'Story 86'], ['Prologue', 'Story 86'],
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
  assert.deepEqual(f.plans, [['Stone', 'full'], ['Stone', 'full']]);
  assert.equal(f.sessions, 1);
  assert.equal(f.queue.chapters[0].result.length, 2);
  assert.equal(await f.queue.chapters[0].result[0].output.text(), 'rendered:Stone 2.zip-1.png');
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
  f.queue.skip();
  assert.deepEqual(statuses(f.queue), ['skipped', 'pending']);
  await f.queue.run('full');
  assert.deepEqual(statuses(f.queue), ['skipped', 'completed']);
});

test('page failures are retryable, and changing settings requires an explicit partial restart', async () => {
  let fail = true;
  const f = queueFixture({ async beforePage(file) {
    if (file.name === '2.png' && fail) throw new Error('private provider response');
  } });
  f.queue.add(f.app.groupStudioBatch([image('1.png'), image('2.png')]));
  await f.queue.run('full');
  assert.equal(f.queue.next.issue, 'process');
  assert.equal(f.queue.next.done, 1);
  f.signature = 'different-settings';
  await f.queue.run('full');
  assert.equal(f.queue.next.issue, 'changed');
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

test('reads a real local CBZ and exports processed PNG, CBZ, PDF and PSD outputs', async () => {
  const app = load();
  wasm(app);
  const source = await app.createRawChapterArchive([
    { filename: '10.png', image: image('10.png') }, { filename: '2.png', image: image('2.png') },
  ]);
  const f = queueFixture({ readArchive: app.readImageArchive }, app);
  f.queue.add(app.groupStudioBatch([new File([source], 'Truyện Chương 2.cbz'), new File([source], 'Truyện Chương 10.zip')]));
  await f.queue.run('cleanup');
  assert.deepEqual(f.visited, ['2.png', '10.png', '2.png', '10.png']);
  const progress = [];
  const result = await app.buildStudioBatchExport(f.queue.chapters, 'png', (done, total) => progress.push([done, total]));
  const pngs = await zipMembers(result.blob);
  assert.equal(result.filename, 'lilyzono-batch-png.zip');
  assert.deepEqual([...pngs.keys()], ['001-Truyen-Chuong-2/001.png', '001-Truyen-Chuong-2/002.png', '002-Truyen-Chuong-10/001.png', '002-Truyen-Chuong-10/002.png']);
  assert.equal(pngs.values().next().value.toString(), 'rendered:2.png');
  assert.deepEqual(progress, [[0, 4], [1, 4], [2, 4], [3, 4], [4, 4]]);
  const nop = () => {};
  const cbzs = await zipMembers((await app.buildStudioBatchExport(f.queue.chapters, 'cbz', nop)).blob);
  const chapter1 = [...cbzs.entries()][0];
  assert.equal(chapter1[0], '001-Truyen-Chuong-2.cbz');
  assert.deepEqual([...(await zipMembers(new Blob([chapter1[1]]))).keys()], ['001.png', '002.png']);
  const pdf = await app.buildStudioBatchExport([f.queue.chapters[0]], 'pdf', nop);
  assert.match(pdf.filename, /\.pdf$/);
  assert.match(await pdf.blob.text(), /^%PDF-/);
  const psd = await app.buildStudioBatchExport([f.queue.chapters[0]], 'psd', nop);
  assert.equal((await zipMembers(psd.blob)).get('001.psd').subarray(0, 4).toString(), '8BPS');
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
    export { setupStudioBatch } from './editor/batch.js';
    export { prepareStudioBatch } from './editor/process.js';
    export { editorState } from './editor/state.js';
    export { setUiLanguage } from './i18n.js';
    export { setEditorCore } from './local-typeset/wasm.js';
  `, ['../translation/series-memory.js', '../local-typeset/session.js']);
  const guides = [];
  const sessions = [];
  const downloads = [];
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
    'add-pages', 'raw-download-section', 'chapter-reader-retry', 'submit-btn', 'clean-submit-btn', 'dropzone', 'clear-files',
    'script-local-tab', 'script-file-tab', 'script-free-tab', 'file-input', 'local-target', 'local-guide', 'keep-screentone',
    'sfx-mode', 'source-lang', 'open-project', 'translate-submit-btn', 'export-ocr-project', 'local-download-text',
    'local-typeset-results', 'manual-typeset-results', 'dock-edit-panel',
  ]) add(id);
  add('local-model', 'index-translate-9b');
  add('reading-order', 'rtl');
  get('local-guide').value = 'Prefer concise text.';
  const app = load(bundle, {
    document: { body, createElement: node, getElementById: get, addEventListener() {} },
    require(name) {
      if (name === '../translation/series-memory.js') return {
        seriesGuide(guide, series, target) { guides.push([guide, series, target]); return `${guide} · ${series || 'active series'}`; },
      };
      if (name === '../local-typeset/session.js') return {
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
        download(blob, filename) { downloads.push({ blob, filename }); },
      };
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  return { app, get, add, body, all, guides, sessions, downloads };
}

test('Studio batch mounts once, switches language, and only uses a detached session after opt-in', async () => {
  const { app, get, body, all, guides, sessions, downloads } = batchUiFixture();
  wasm(app);
  const studioFiles = [image('my-existing-project.png')];
  const pausedJob = { provider: 'local' };
  Object.assign(app.editorState, { files: studioFiles, translationMode: 'local', translationJob: pausedJob, resultMode: 'local' });
  app.setupStudioBatch();
  app.setupStudioBatch();
  assert.equal(all(body).filter(el => el.id === 'studio-batch-open').length, 1);
  const tracked = all(body).filter(el => el.tagName === 'BUTTON').map(el => el.dataset.gaButton);
  assert.ok(tracked.length && tracked.every(name => /^[a-z][a-z0-9_]{0,23}$/.test(name)));
  assert.equal(new Set(tracked).size, tracked.length);
  assert.equal(get('studio-batch-open').textContent, 'Theo lô');
  app.setUiLanguage('en');
  get('studio-batch-open').click();
  assert.equal(get('studio-batch-dialog').open, true);
  assert.equal(get('studio-batch-title').textContent, 'Chapter batch');
  const folder = get('studio-batch-folder');
  folder.files = [image('1.png', 'Stone/Chapter 2/1.png'), image('1.png', 'Stone/Chapter 1/1.png')];
  folder.emit('change');
  assert.equal(sessions.length, 2); // Only the existing Studio sessions; picking files does not process them.
  assert.deepEqual(Array.from(get('studio-batch-queue').children, li => li.dataset.batchState), ['pending', 'pending']);
  await get('studio-batch-start').click();
  assert.deepEqual(Array.from(get('studio-batch-queue').children, li => li.dataset.batchState), ['completed', 'completed']);
  assert.equal(sessions.length, 3);
  assert.equal(sessions[2].options, undefined); // No workspace autosave callback.
  assert.equal(sessions[0].calls.length + sessions[1].calls.length, 0);
  assert.deepEqual(guides, [['Prefer concise text.', 'Stone', 'vi'], ['Prefer concise text.', 'Stone', 'vi']]);
  assert.equal(sessions[2].calls[0][1].instructions, 'Prefer concise text. · Stone');
  assert.equal(app.editorState.files, studioFiles);
  assert.equal(app.editorState.translationJob, pausedJob);
  assert.equal(app.editorState.resultMode, 'local');
  assert.equal(app.editorState.processing, false);
  get('studio-batch-target').value = '2';
  await get('studio-batch-export').click();
  assert.equal(downloads[0].filename, '002-Chapter-2.cbz');
  assert.equal((await zipMembers(downloads[0].blob)).get('001.png').toString(), 'rendered:1.png');
});

test('Studio cleanup never reads or forwards JVR settings, even for a non-Japanese page', async () => {
  const { app, add, get, guides } = batchUiFixture();
  app.editorState.translationMode = 'jvr';
  get('source-lang').value = 'ko';
  for (const id of ['jvr-model', 'jvr-guide', 'jvr-target']) {
    add(id);
    Object.defineProperty(get(id), 'value', { get() { throw new Error(`Unexpected access to ${id}`); } });
  }
  const plan = await app.prepareStudioBatch([image('page.png')], 'Stone', 'cleanup');
  const session = {
    completed: 0,
    async appendCleanup(_file, settings) {
      assert.equal(settings.sourceLang, 'ko');
      for (const key of ['translationModel', 'provider', 'apiKeyConfig', 'instructions', 'translationFeature']) {
        assert.equal(key in settings, false, key);
      }
      this.completed++;
    },
  };
  await plan.run(session, () => false, () => {}, () => {});
  assert.equal(session.completed, 1);
  assert.deepEqual(guides, []);
});

test('batch signs the effective series settings without credentials and honors text-only API selection', async () => {
  const { app, add, get, guides } = batchUiFixture();
  wasm(app);
  app.editorState.translationMode = 'api';
  add('api-provider', 'gemini');
  add('api-model', 'gemini-2.5-flash');
  const secret = 'test-key-that-must-not-be-in-the-signature';
  add('api-key', secret);
  add('api-guide', 'Keep character names');
  add('api-target', 'en');
  add('api-send-image');
  get('api-send-image').checked = false;
  get('source-lang').value = 'ko';
  const files = [image('page.png')];
  const plan = await app.prepareStudioBatch(files, 'Stone', 'full');
  assert.equal(plan.signature.includes(secret), false);
  assert.match(plan.signature, /Keep character names · Stone/);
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
  const noSeries = await app.prepareStudioBatch(files, '', 'full');
  assert.doesNotMatch(noSeries.signature, /active series|Stone/);
  assert.deepEqual(guides, [['Keep character names', 'Stone', 'en']]);
});

test('retranslating a restored page loads the core before reading a plain guide', async () => {
  const bundle = bundleFrontend(`
    export { retranslateEntries } from './editor/process.js';
    export { editorState } from './editor/state.js';
    export { loadedEditorCore } from './local-typeset/wasm.js';
  `, ['../local-typeset/session.js', '../analytics.js', './analytics.js']);
  const requests = [];
  const app = runInNewContext(`${bundle}; frontend`, {
    Blob, URL, URLSearchParams, Response, TextEncoder, TextDecoder, AbortController, AbortSignal, setTimeout, clearTimeout,
    WebAssembly: { instantiateStreaming: async () => ({ instance: new WebAssembly.Instance(pageModule, { canvas: { measure: () => 0 } }) }) },
    document: {
      getElementById: id => id === 'free-guide' ? { value: 'Xưng hô: anh - em' } : null,
      addEventListener() {}, querySelector: () => null, querySelectorAll: () => [],
    },
    fetch: async url => {
      if (String(url).includes('koharu-page.wasm')) return new Response();
      requests.push(String(url));
      return Response.json([[['Xin chào', 'こんにちは']]]);
    },
    require: () => ({ trackUsage() {}, trackEvent() {}, createTypesetSession: () => ({}) }),
  });
  app.editorState.translationMode = 'free';
  assert.equal(app.loadedEditorCore(), undefined);
  const translated = await app.retranslateEntries(
    [{ kind: 'dialogue', ja: 'こんにちは', translation: 'cũ', source: {}, room: {} }],
    [{ sourceLang: 'ja' }], () => {}, 'ngắn gọn hơn',
  );
  assert.deepEqual(Array.from(translated), ['Xin chào']);
  assert.equal(requests.length, 1);
});
