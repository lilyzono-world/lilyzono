const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('../helpers/bundle-frontend.cts');
const { folderSaver } = require('../helpers/save-folder.cts');

const bundle = bundleFrontend(`
  export * from './batch/batch-export.js';
  export { setEditorCore } from './core/wasm.js';
  export { createRawChapterArchive } from './project/archive.js';
`);
const wasm = new WebAssembly.Module(readFileSync(join(__dirname, '../../dist/site/assets/koharu-page.wasm')));
const nop = () => {};
function fixture(BlobClass = Blob) {
  const saver = folderSaver();
  const app = runInNewContext(`${bundle}\nfrontend;`, {
    Blob: BlobClass, File, TextEncoder, TextDecoder, URL, URLSearchParams, AbortController, AbortSignal, fetch: saver.fetch,
    window: { location: { hostname: 'localhost', href: 'http://localhost/' } },
    document: {
      addEventListener: nop,
      createElement: () => ({
        getContext: () => ({ fillRect: nop, drawImage: nop, getImageData: () => ({ data: new Uint8ClampedArray(24) }) }),
        toBlob(done) { done(new Blob([Uint8Array.of(255, 216, 255, 217)], { type: 'image/jpeg' })); },
      }),
    },
    createImageBitmap: async () => ({ width: 2, height: 3, close: nop }),
  });
  app.setEditorCore(new WebAssembly.Instance(wasm, { canvas: { measure: () => 0 } }).exports);
  const controller = new AbortController();
  const save = (rows, format, { ask = false, progress = nop } = {}) => app.saveStudioBatch(rows, format, ask, progress, controller.signal);
  return { app, saver, save, controller };
}
function chapter(id, count = 2) {
  const result = Array.from({ length: count }, (_, index) => ({
    image: new File(['source'], index ? '日本語.png' : 'trang tiếng Việt.png'), entries: [], clean: null, font: 'Arial', language: 'vi',
    output: new Blob([`page ${id}-${index}`], { type: 'image/png' }),
  }));
  return { status: 'completed', label: `../Chương ${id}`, id, result };
}
const bytes = async blob => Buffer.from(await blob.arrayBuffer());

test('one chapter is a folder of pages, several are a folder for each, and PDF and CBZ a file for each', async () => {
  const one = [chapter(2)], more = [chapter(2), { status: 'paused' }, chapter(8, 1)];
  const pages = extension => [`001-trang tiếng Việt.${extension}`, `002-日本語.${extension}`];
  for (const [rows, format, name, files] of [
    [one, 'png', '002-Chương 2-png', pages('png')],
    [one, 'psd', '002-Chương 2-psd', pages('psd')],
    [one, 'pdf', undefined, ['002-Chương 2.pdf']],
    [one, 'cbz', undefined, ['002-Chương 2.cbz']],
    [more, 'png', 'lilyzono-batch-png', [...pages('png').map(page => `002-Chương 2/${page}`), '008-Chương 8/001-trang tiếng Việt.png']],
    [more, 'psd', 'lilyzono-batch-psd', [...pages('psd').map(page => `002-Chương 2/${page}`), '008-Chương 8/001-trang tiếng Việt.psd']],
    [more, 'pdf', 'lilyzono-batch-pdf', ['002-Chương 2.pdf', '008-Chương 8.pdf']],
    [more, 'cbz', 'lilyzono-batch-cbz', ['002-Chương 2.cbz', '008-Chương 8.cbz']],
  ]) {
    const { saver, save } = fixture();
    const progress = [];
    const folder = await save(rows, format, { progress: (done, total) => progress.push([done, total]) });
    assert.equal(folder, name ? `D:\\Downloads\\${name}` : 'D:\\Downloads');
    assert.deepEqual(saver.starts, [name ? { name } : {}]);
    assert.deepEqual([...saver.saved[0].files.keys()], files, format);
    const total = rows === one ? 2 : 3;
    assert.deepEqual([progress[0], progress.at(-1)], [[0, total], [total, total]]);
    const first = saver.saved[0].files.get(files[0]);
    if (format === 'png') assert.equal(first.toString(), 'page 2-0');
    else assert.equal(first.subarray(0, 4).toString('latin1'), { psd: '8BPS', pdf: '%PDF', cbz: 'PK\x03\x04' }[format]);
  }
});

test('the place can be chosen, and choosing none reads no page', async () => {
  const { saver, save } = fixture();
  assert.equal(await save([chapter(1)], 'png', { ask: true }), 'D:\\Downloads\\001-Chương 1-png');
  assert.deepEqual(saver.starts[0], { name: '001-Chương 1-png', ask: '1' });
  saver.cancelled = true;
  const row = chapter(1);
  row.result[0].output.slice = () => assert.fail('read after cancellation');
  assert.equal(await save([row], 'png', { ask: true }), undefined);
  assert.equal(saver.saved.length, 1);
});

test('a PSD is rendered only when the one before it is written', async () => {
  let produced = 0;
  class TrackedBlob extends Blob {
    constructor(parts, options) {
      super(parts, options);
      if (this.type === 'image/vnd.adobe.photoshop') assert.equal(++produced, written + 1);
    }
  }
  let written = 0;
  const { saver, save } = fixture(TrackedBlob);
  saver.onWrite = async () => { await Promise.resolve(); written++; };
  await save([chapter(1, 10)], 'psd');
  assert.deepEqual([produced, written], [10, 10]);
});

test('a large file goes over in parts of at most 8 MiB', async () => {
  const { saver, save } = fixture();
  const row = chapter(1, 1);
  const data = Buffer.alloc(8 * 1024 * 1024 + 7, 5);
  row.result[0].output = new Blob([data]);
  row.result[0].output.arrayBuffer = () => assert.fail('whole page read');
  await save([row], 'png');
  assert.deepEqual(saver.calls, ['start', 'write', 'write', 'finish']);
  assert.ok([...saver.saved[0].files.values()][0].equals(data));
});

test('cancelling stops before the next chapter and removes what was written', async () => {
  const { controller, saver, save } = fixture();
  const next = chapter(2);
  next.result[0].output.arrayBuffer = () => assert.fail('next chapter read');
  saver.onWrite = async () => controller.abort();
  await assert.rejects(save([chapter(1), next], 'cbz'), { name: 'AbortError' });
  assert.deepEqual([saver.saved.length, saver.discarded], [0, 1]);
});

test('a refused write tells the reason of Windows, and a missing app says what to use', async () => {
  const { saver, save } = fixture();
  saver.onWrite = async path => path.startsWith('002') && 'There is not enough space on the disk.';
  await assert.rejects(save([chapter(1)], 'png'), /Không lưu được: There is not enough space on the disk\./);
  assert.deepEqual([saver.saved.length, saver.discarded], [0, 1]);
  saver.onWrite = () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(save([chapter(1)], 'png'), /app Lilyzono cho Windows/);
});

test('a chapter too large for a CBZ and an empty page save nothing', async () => {
  for (const [format, output] of [['cbz', { size: 512 * 1024 * 1024 + 1 }], ['png', new Blob()]]) {
    const { app, saver, save } = fixture();
    const row = chapter(1, 1);
    row.result[0].output = output;
    await assert.rejects(save([row], format), format === 'cbz' ? app.StudioBatchExportLimit : /Không lưu được/);
    assert.deepEqual([saver.saved.length, saver.discarded], [0, 1]);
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
