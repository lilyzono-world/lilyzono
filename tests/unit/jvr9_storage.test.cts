const { test } = require('node:test');
const assert = require('node:assert/strict');
const { bundleFrontend } = require('../helpers/bundle-frontend.cts');
const source = bundleFrontend("export * from './translation/jvr9-storage.ts';");
function setup() {
  let now = 1000;
  const api = Function('navigator', 'Date', `${source}\nreturn frontend;`)({ storage: {} }, { now: () => now });
  const entries = [];
  const cache = {
    async list() { return entries; },
    async getNameFromURL(url) { return url; },
    async write(name, stream, metadata) {
      let size = 0;
      for await (const chunk of stream) size += chunk.length;
      entries.push({ name, size, metadata });
    },
    async delete() {},
  };
  return { ...api, entries, cache, tick() { now += 1000; } };
}

test('JVR 9 resumes missing shards concurrently, skips complete ones, and reports speed and ETA', async () => {
  const { fetchJvr9, jvr9Shards, entries, cache, tick } = setup();
  const add = ({ url, size }) => entries.push({ size, metadata: { originalURL: url, originalSize: size } });
  add(jvr9Shards[0]);
  const called = [], messages = [];
  cache.download = async (url, opts) => {
    called.push(url);
    assert.equal(opts.connections, 2);
    await Promise.resolve();
    assert.equal(called.length, 3);
    tick();
    opts.progressCallback({ loaded: 1e7 });
    add(jvr9Shards.find(p => p.url === url));
  };
  const run = () => fetchJvr9(cache, new AbortController().signal, m => messages.push(m));
  await run();
  await run();
  assert.deepEqual(called, jvr9Shards.slice(1).map(p => p.url));
  assert.ok(messages.some(m => m.includes('MB/s') && m.includes('còn ~')));
  assert.match(messages.at(-1), /100%/);
});

test('JVR 9 stream import verifies hashes before cache completion and rejects a corrupt shard', async () => {
  const { importJvr9, jvr9Shards, cache, entries } = setup();
  const files = jvr9Shards.map((part, i) => {
    const bytes = Buffer.alloc(i + 1, 65);
    part.size = bytes.length;
    part.sha256 = require('node:crypto').createHash('sha256').update(bytes).digest('hex');
    return new File([bytes], `${i}.gguf`);
  });
  const run = files => importJvr9(cache, files, new AbortController().signal, () => {});
  await assert.rejects(run(files.slice(1)), /4 tệp/);
  await assert.rejects(run([...files.slice(0, 3), new File(['xxxx'], 'bad.gguf')]), /SHA-256/);
  assert.equal(entries.length, 3);
  await run(files.reverse());
  assert.equal(entries.length, 4);
});

test('JVR 9 cancels sibling transfers after a shard fails', async () => {
  const { fetchJvr9, cache } = setup();
  let cancelled = 0;
  cache.download = async (url, { signal }) => {
    if (url.includes('00002-of')) throw new Error('network');
    await new Promise(resolve => signal.addEventListener('abort', () => { cancelled++; resolve(); }));
  };
  await assert.rejects(fetchJvr9(cache, new AbortController().signal, () => {}), /network/);
  assert.equal(cancelled, 3);
});
