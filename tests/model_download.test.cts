const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const code = bundleFrontend(`
  export * from './local-typeset/model-fetch.js';
  export * from './local-typeset/inference-weights.js';
`) + '\nfrontend';
const settled = () => new Promise(resolve => setImmediate(resolve));

/** A network that sends the pieces it is told to, on a clock the test moves. */
function setup({ saves = true } = {}) {
  let now = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const downloads: { url: string; send(bytes: number): void; end(): void }[] = [];
  const saved = new Map<string, Response>();
  const api = runInNewContext(code, {
    Response, Headers, ReadableStream, AbortController, AbortSignal, DOMException, Uint8Array,
    performance: { now: () => now },
    setTimeout(fn: () => void, ms: number) { const id = timers.size + 1; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout: (id: number) => timers.delete(id),
    caches: saves ? { open: async () => ({
      match: async (url: string) => saved.get(url)?.clone(),
      put: async (url: string, response: Response) => { saved.set(url, response); },
      delete: async (url: string) => saved.delete(url),
    }) } : undefined,
    fetch: async (url: string, { signal }: { signal: AbortSignal }) => {
      let body!: ReadableStreamDefaultController;
      const stream = new ReadableStream({ start(controller) { body = controller; } });
      signal.addEventListener('abort', () => body.error(signal.reason));
      downloads.push({ url, send: bytes => body.enqueue(new Uint8Array(bytes)), end: () => body.close() });
      return new Response(stream, { headers: { 'content-length': '3000000' } });
    },
  });
  const pass = async (seconds: number) => {
    now += seconds * 1000;
    for (const [id, { at, fn }] of timers) if (at <= now) { timers.delete(id); fn(); }
    for (let i = 0; i < 5; i++) await settled();
  };
  return { api, downloads, pass, saved };
}

test('a slow download goes on for as long as data arrives, and says how much there is', async () => {
  const { api, downloads, pass } = setup();
  const said: string[] = [];
  api.reportModelDownloads((message: string) => said.push(message));
  const weights = api.inferenceWeights('https://example.test/model.onnx');
  await pass(0);
  for (let i = 0; i < 3; i++) { await pass(25); downloads[0].send(1_000_000); await pass(0); }
  await pass(20);
  downloads[0].end();
  assert.equal((await weights).byteLength, 3_000_000);
  assert.equal(downloads.length, 1);
  assert.deepEqual(said, [1, 2, 3].map(done => `Đang tải mô hình lần đầu: ${done}/3 MB`).concat('Đang nạp mô hình…'));
});

test('a download that stops is tried again, then fails with the reason', async () => {
  const { api, downloads, pass } = setup();
  const failed = assert.rejects(api.inferenceWeights('https://example.test/model.onnx'), /không nhận được dữ liệu trong 30 giây.*Kiểm tra mạng/);
  for (let i = 0; i < 12; i++) await pass(30);
  await failed;
  assert.equal(downloads.length, 3);
});

test('files that download together are reported as one, and a cancelled one is not counted on', async () => {
  const { api, downloads, pass } = setup();
  const said: string[] = [];
  api.reportModelDownloads((message: string) => said.push(message));
  const [encoder, decoder] = await Promise.all(['encoder', 'decoder'].map(name => api.fetchModel(`https://example.test/${name}`)));
  downloads[0].send(1_000_000);
  const reading = encoder.arrayBuffer();
  await pass(1);
  assert.equal(said.at(-1), 'Đang tải mô hình lần đầu: 1/6 MB');
  await decoder.body.cancel();
  downloads[0].end();
  await reading;
  assert.equal(said.at(-1), 'Đang nạp mô hình…');
  const next = await api.fetchModel('https://example.test/next');
  void next.arrayBuffer();
  downloads[2].send(2_000_000);
  await pass(1);
  assert.equal(said.at(-1), 'Đang tải mô hình lần đầu: 2/3 MB');
});

test('weights are saved once for the workers that need them', async () => {
  const { api, downloads, pass, saved } = setup();
  const url = 'https://example.test/model.onnx';
  const both = Promise.all([api.saveWeights(url), api.saveWeights(url)]);
  await pass(0);
  downloads[0].send(3_000_000);
  downloads[0].end();
  await both;
  assert.ok(saved.has(url));
  await api.saveWeights(url);
  assert.equal(downloads.length, 1);
  const without = setup({ saves: false });
  await without.api.saveWeights(url);
  assert.equal(without.downloads.length, 0, 'nothing is kept, so the worker downloads it itself');
});
