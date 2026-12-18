const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const bundle = bundleFrontend(`
  export * from './editor/batch-export.js';
  export { setEditorCore } from './local-typeset/wasm.js';
  export { setReaderCore } from './raw/reader-wasm.js';
  export { createRawChapterArchive, readChapterArchive } from './raw/archive.js';
  export { saveOriginalCbz } from './raw/reader-files.js';
  export { downloadReaderPages } from './raw/smart-reader-export.js';
`);
const wasm = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/koharu-page.wasm')));
const readerModule = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/reader-core.wasm')));
const nop = () => {};
function fixture(BlobClass = Blob) {
  const file = {
    parts: [], closes: 0, aborts: 0,
    async write(part) { this.parts.push(part); },
    async close() { this.closes++; },
    async abort() { this.aborts++; },
  };
  const picks = [];
  const window = {
    location: { hostname: 'localhost', href: 'http://localhost/' },
    async showSaveFilePicker({ suggestedName }) {
      picks.push(suggestedName);
      return { createWritable: async () => file };
    },
  };
  const app = runInNewContext(`${bundle}\nfrontend;`, {
    Blob: BlobClass, File, TextEncoder, TextDecoder, URL, AbortController, AbortSignal, window,
    document: {
      addEventListener: nop,
      createElement: () => ({ getContext: () => ({
        fillRect: nop, drawImage: nop, getImageData: () => ({ data: new Uint8ClampedArray(24) }),
      }) }),
    },
    createImageBitmap: async () => ({ width: 2, height: 3, close: nop }),
  });
  app.setEditorCore(new WebAssembly.Instance(wasm, { canvas: { measure: () => 0 } }).exports);
  app.setReaderCore(new WebAssembly.Instance(readerModule, {}).exports);
  const controller = new AbortController();
  const save = (rows, format, progress = nop) => app.saveStudioBatchExport(rows, format, progress, controller.signal);
  return { app, file, picks, save, controller, window };
}
function chapter(id, count = 2) {
  const result = Array.from({ length: count }, (_, index) => ({
    image: new File(['source'], 'page.png'), entries: [], clean: null, font: 'Arial', language: 'vi',
    output: new Blob([`page ${id}-${index}`], { type: 'image/png' }),
  }));
  return { status: 'completed', label: `../Chương ${id}`, id, result };
}
const bytes = async blob => Buffer.from(await blob.arrayBuffer());

test('Reader streams separate original and translated CBZ archives without changing source bytes', async () => {
  const { app, file, picks, window } = fixture();
  const entries = chapter(1).result.map(({ image }, i) => ({ image, filename: `../source-${i}.png` }));
  const reading = app.saveOriginalCbz(async () => ({ entries, title: 'Tập 1' }), 'Tập 1', window.showSaveFilePicker);
  assert.equal(picks.length, 1, 'show picker during the click');
  assert.equal(await reading, true);
  assert.deepEqual([file.closes, file.aborts], [1, 0]);
  const originals = await app.readChapterArchive(new Blob(file.parts));
  assert.deepEqual(Array.from(originals, page => page.filename), ['001.png', '002.png']);
  assert.equal(await originals[0].image.text(), 'source');
  file.parts.length = 0;
  const translated = chapter(1).result;
  const handle = { createWritable: async () => file };
  assert.equal(await app.downloadReaderPages(translated, 'Tập 1', 'cbz', nop, handle), 2);
  assert.deepEqual([file.closes, file.aborts], [2, 0]);
  const rendered = await app.readChapterArchive(new Blob(file.parts));
  assert.equal(await rendered[0].image.text(), 'page 1-0');
  assert.equal(await rendered[1].image.text(), 'page 1-1');
  assert.equal(await entries[0].image.text(), 'source');
  file.write = async () => { throw new Error('disk full'); };
  await assert.rejects(app.downloadReaderPages(translated, 'Tập 1', 'cbz', nop, handle), /disk full/);
  await assert.rejects(app.saveOriginalCbz(async () => ({ entries, title: 'Tập 1' }), 'Tập 1', window.showSaveFilePicker), /disk full/);
  assert.deepEqual([file.closes, file.aborts], [2, 2]);
});

for (const format of ['png', 'psd', 'cbz']) {
  test(`direct ${format} save matches Rust download bytes, including paths and central directory`, async () => {
    for (const rows of [[chapter(2)], [chapter(2), { status: 'paused' }, chapter(8, 1), chapter(9)]]) {
      const { app, file, picks, save } = fixture();
      const normal = await app.buildStudioBatchExport(rows, format, nop);
      const progress = [];
      const saved = save(rows, format, (done, total) => progress.push([done, total]));
      assert.deepEqual(picks, [normal.filename], 'picker invoked synchronously within the gesture');
      assert.equal(await saved, normal.pageCount);
      assert.deepEqual(progress.at(-1), [normal.pageCount, normal.pageCount]);
      assert.deepEqual([file.closes, file.aborts], [1, 0]);
      assert.deepEqual(await bytes(new Blob(file.parts)), await bytes(normal.blob));
    }
  });
}

test('unsupported and PDF saves do not prompt; picker cancellation never reads pages or writes', async () => {
  const { app, window, file, save, picks } = fixture();
  const row = chapter(1);
  row.result[0].output.arrayBuffer = () => assert.fail('read after cancellation');
  assert.equal(app.canSaveStudioBatch('pdf'), false);
  await assert.rejects(save([row], 'pdf'));
  assert.deepEqual(picks, []);
  window.showSaveFilePicker = async () => { throw new DOMException('cancelled', 'AbortError'); };
  assert.equal(await save([row], 'png'), undefined);
  assert.deepEqual([file.parts.length, file.closes, file.aborts], [0, 0, 0]);
  delete window.showSaveFilePicker;
  assert.equal(app.canSaveStudioBatch('png'), false);
  await assert.rejects(save([row], 'png'));
});

test('PSD generation waits for each body write; no batch of rendered PSDs accumulates', async () => {
  let produced = 0;
  let written = 0;
  class TrackedBlob extends Blob {
    constructor(parts, options) {
      super(parts, options);
      if (this.type === 'image/vnd.adobe.photoshop') assert.equal(++produced, written + 1);
    }
  }
  const { file, save } = fixture(TrackedBlob);
  file.write = async part => {
    if (part instanceof Blob) {
      await Promise.resolve();
      written++;
    }
  };
  await save([chapter(1, 10)], 'psd');
  assert.deepEqual([produced, written], [10, 10]);
});

test('large PNG input is copied to Rust in bounded chunks and written as its original Blob', async () => {
  const { file, save } = fixture();
  const row = chapter(1, 1);
  const image = new Blob([new Uint8Array(4 * 1024 * 1024 + 7)]);
  row.result[0].output = image;
  const reads = [];
  image.arrayBuffer = () => assert.fail('whole page read');
  image.slice = (...args) => {
    const part = Blob.prototype.slice.call(image, ...args);
    reads.push(part.size);
    return part;
  };
  await save([row], 'png');
  assert.deepEqual(reads, [4 * 1024 * 1024, 7]);
  assert.equal(file.parts[1], image);
});

test('cancelling a nested CBZ aborts before the next chapter is assembled', async () => {
  const { controller, file, save } = fixture();
  const next = chapter(2);
  next.result[0].output.arrayBuffer = () => assert.fail('next chapter read');
  file.write = async part => { if (part instanceof Blob) controller.abort(); };
  await assert.rejects(save([chapter(1), next], 'cbz'), { name: 'AbortError' });
  assert.deepEqual([file.closes, file.aborts], [0, 1]);
});

test('failed writes abort and release the Rust lock to a waiting ordinary export', async () => {
  const { app, file, save } = fixture();
  const entries = [{ filename: '001.png', image: new Blob(['other']) }];
  const expected = await app.createRawChapterArchive(entries);
  let other;
  file.write = async () => {
    other = app.createRawChapterArchive(entries);
    throw new Error('disk full');
  };
  file.abort = async () => { file.aborts++; throw new Error('already errored'); };
  await assert.rejects(save([chapter(1)], 'png'), /disk full/);
  assert.deepEqual([file.closes, file.aborts], [0, 1]);
  assert.deepEqual(await bytes(await other), await bytes(expected));
});

test('close failure is not reported as a successful save', async () => {
  const { file, save } = fixture();
  file.close = async () => { throw new Error('commit failed'); };
  await assert.rejects(save([chapter(1)], 'png'), /commit failed/);
  assert.equal(file.aborts, 1);
});

test('oversized and empty members fail without committing the destination', async () => {
  for (const output of [{ size: 512 * 1024 * 1024 + 1 }, new Blob()]) {
    const { app, file, save } = fixture();
    const row = chapter(1, 1);
    row.result[0].output = output;
    await assert.rejects(save([row], 'png'), output.size ? app.StudioBatchExportLimit : /ZIP/);
    assert.deepEqual([file.parts.length, file.closes, file.aborts], [0, 0, 1]);
  }
});

test('multi-chunk CRC matches the old whole-member ABI with at most 4 MiB per WASM upload', async () => {
  const { app } = fixture();
  const core = new WebAssembly.Instance(wasm, { canvas: { measure: () => 0 } }).exports;
  const uploads = [];
  const data = new Uint8Array(9 * 1024 * 1024 + 1);
  for (let i = 0; i < data.length; i += 103) data[i] = (i * 7) & 255;
  const entries = [
    { filename: '001.png', image: new Blob([data]) },
    { filename: '002.png', image: new Blob(['123456789']) },
  ];
  app.setEditorCore({ ...core, zip_input(n) { uploads.push(n); return core.zip_input(n); } });
  const streamed = await bytes(await app.createRawChapterArchive(entries));
  assert.deepEqual(uploads, [4194304, 4194304, 1048577, 7, 9, 7]);
  assert.equal(streamed.readUInt32LE(14), require('node:zlib').crc32(data));
  assert.equal(streamed.readUInt32LE(data.length + 37 + 14), 0xcbf43926);
  app.setEditorCore({ ...core, zip_chunk: undefined });
  const legacy = await bytes(await app.createRawChapterArchive(entries));
  assert.equal(Buffer.compare(streamed, legacy), 0);
});

test('WASM refuses to finalize an incomplete member and reset discards pending CRC', () => {
  const core = new WebAssembly.Instance(wasm, { canvas: { measure: () => 0 } }).exports;
  core.zip_input(3);
  assert.equal(core.zip_chunk(), 3);
  assert.equal(core.zip_finish(), 0);
  core.zip_reset();
  core.zip_input(4);
  assert.equal(core.zip_append(4), 0);
  assert.equal(core.zip_finish(), 22);
});
