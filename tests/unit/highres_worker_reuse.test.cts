const {test}=require('node:test'),assert=require('node:assert/strict'),{runInNewContext}=require('node:vm'),{webcrypto}=require('node:crypto'),{bundleFrontend}=require('../helpers/bundle-frontend.cts');
const code=bundleFrontend(`export {expectLayout,koharuLayout} from './detection/koharu-layout.js';`)+'\nfrontend';
test('HighRes serializes tasks, reuses GPU worker and releases it on idle',async()=>{
 const timers=new Map();let next=0,created=0,ended=0,active=0,maxActive=0;
 const api=runInNewContext(code,{crypto:webcrypto,Blob,structuredClone,location:{origin:'https://test.local',search:''},console:{info(){},warn(){}},navigator:{gpu:{requestAdapter:async()=>({info:{vendor:'nvidia'}})}},
 setTimeout:(fn,ms)=>{const id=++next;timers.set(id,{fn,ms});return id},clearTimeout:id=>timers.delete(id),setInterval:()=>0,clearInterval(){},
 Worker:class{constructor(){created++}terminate(){ended++}postMessage(){active++;maxActive=Math.max(maxActive,active);queueMicrotask(()=>{active--;this.onmessage({data:{result:[],metrics:{blocks:0,inferenceMs:1,totalMs:1}}})});}}
 });
 await Promise.all([api.koharuLayout(new Blob(['one']),true,()=>{}),api.koharuLayout(new Blob(['two']),true,()=>{})]);
 assert.equal(created,1);assert.equal(maxActive,1);assert.equal(ended,0);
 const idle=[...timers.values()].find(t=>t.ms===90000);assert.ok(idle);idle.fn();assert.equal(ended,1);
 await api.koharuLayout(new Blob(['three']),true,()=>{});assert.equal(created,2);
});

test('HighRes Medium bypasses the GPU and reuses a CPU worker until idle', async () => {
  const timers = new Map();
  const backend = [];
  let next = 0, created = 0, ended = 0, adapterRequests = 0;
  const api = runInNewContext(code, {
    crypto: webcrypto, Blob, structuredClone, location: { origin: 'https://test.local', search: '' },
    console: { info() {}, warn() {} },
    navigator: { gpu: { requestAdapter: async () => { adapterRequests++; return { info: { vendor: 'nvidia' } }; } } },
    setTimeout(fn, ms) { const id = ++next; timers.set(id, { fn, ms }); return id; },
    clearTimeout: id => timers.delete(id), setInterval: () => 0, clearInterval() {},
    Worker: class {
      constructor(url) { created++; assert.doesNotMatch(url, /cpu=1/); }
      terminate() { ended++; }
      postMessage({cpu}) {
        backend.push(cpu);
        queueMicrotask(() => this.onmessage({ data: { result: [], metrics: { blocks: 0, inferenceMs: 1, totalMs: 1 } } }));
      }
    },
  });
  for (const name of ['page one', 'page two']) await api.koharuLayout(new Blob([name]), true, () => {}, true);
  assert.deepEqual(backend, [true, true]);
  assert.equal(created, 1);
  assert.equal(adapterRequests, 0);
  assert.equal(ended, 0);
  [...timers.values()].find(timer => timer.ms === 150000).fn();
  assert.equal(ended, 1);
});

test('HighRes says how long the model has run once the graphics card is slow, but not while it loads or on the CPU', async () => {
  for (const cpuOnly of [false, true]) {
    let now = 0, beat, worker;
    const said = [];
    const api = runInNewContext(code, {
      crypto: webcrypto, Blob, structuredClone, location: { origin: 'https://test.local', search: '' },
      console: { info() {}, warn() {} }, performance: { now: () => now },
      navigator: { gpu: { requestAdapter: async () => ({ info: { vendor: 'nvidia' } }) } },
      setTimeout: () => 0, clearTimeout() {}, setInterval(fn) { beat = fn; return 0; }, clearInterval() {},
      Worker: class { constructor() { worker = this; } terminate() {} postMessage() {} },
    });
    const result = api.koharuLayout(new Blob(['page']), true, message => said.push(message), cpuOnly);
    while (!worker) await new Promise(resolve => setImmediate(resolve));
    const at = seconds => { now = seconds * 1000; beat(); return said.at(-1); };
    assert.match(at(60), /đang xử lý/, 'loading');
    worker.onmessage({ data: { progress: 'inference', running: true } });
    assert.match(at(70), /đang xử lý/);
    assert.match(at(80), cpuOnly ? /đang xử lý/ : /^Card đồ họa chạy chậm \(20s\)/);
    worker.onmessage({ data: { result: [], metrics: { blocks: 0, inferenceMs: 1, totalMs: 1 } } });
    await result;
  }
});

function concurrentLayout(failFirst = false) {
  const requests = [];
  const api = runInNewContext(code, {
    // Deterministic scheduling: equal image bytes produce equal keys before the first worker response.
    crypto: { subtle: { digest: async (_, bytes) => bytes } }, Blob, structuredClone,
    location: { origin: 'https://test.local', search: '' }, console: { info() {}, warn() {} },
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    Worker: class {
      terminate() {}
      postMessage({ cpu, rtl }) {
        requests.push([cpu, rtl]);
        queueMicrotask(() => {
          this.onmessage({ data: { progress: 'inference' } });
          if (failFirst && requests.length === 1) return this.onmessage({ data: { error: 'unavailable' } });
          const result = [{ source: { left: 0, top: 0, right: 1, bottom: 1 }, layoutModel: 'koharu-highres' }];
          this.onmessage({ data: { result, metrics: { blocks: 1, inferenceMs: 1, totalMs: 2 } } });
        });
      }
    },
  });
  return { requests, layout: (notify = () => {}, rtl = true, cpuOnly = false) => api.koharuLayout(new Blob(['page']), rtl, notify, cpuOnly) };
}

test('HighRes shares one inference, forwards progress and isolates mutable results by caller', async () => {
  const { requests, layout } = concurrentLayout();
  const messages = [[], []];
  const [a, b] = await Promise.all(messages.map(log => layout(message => log.push(message))));
  assert.equal(requests.length, 1);
  assert.ok(messages.every(log => log.includes('inference')));
  a[0].source.left = 0.25;
  assert.equal(b[0].source.left, 0);
  b[0].source.left = 0.5;
  assert.equal((await layout())[0].source.left, 0);
  assert.equal(requests.length, 1);
  await Promise.all([layout(undefined, false), layout(undefined, true, true)]);
  assert.equal(requests.length, 3, 'direction and explicit CPU mode have separate keys');
});

test('HighRes clears shared failures for retry, even if a progress observer throws', async () => {
  const { requests, layout } = concurrentLayout(true);
  const failed = await Promise.allSettled([layout(() => { throw Error('view gone'); }), layout()]);
  assert.ok(failed.every(r => r.status === 'rejected' && r.reason.message === 'unavailable'));
  assert.equal(requests.length, 1);
  assert.equal((await layout()).length, 1);
  assert.equal(requests.length, 2);
});

test('the next page is laid out ahead only on a graphics card that keeps up, and a failure there waits for its turn', async () => {
  for (const [backend, inferenceMs, ahead] of [['engine-directml', 4000, true], ['engine-cuda', 2400, true], ['engine-directml', 16_000, false], ['engine-cpu', 9000, false], ['webgpu', 4000, false]]) {
    const seen = [];
    let fail = false;
    const api = runInNewContext(code, {
      crypto: { subtle: { digest: async (_, bytes) => bytes } }, Blob, structuredClone,
      location: { origin: 'https://test.local', search: '' }, console: { info() {}, warn() {} },
      setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
      Worker: class {
        terminate() {}
        async postMessage({ image }) {
          seen.push(await image.text());
          const data = fail ? { error: 'card removed' } : { result: [], metrics: { blocks: 0, inferenceMs, totalMs: inferenceMs, backend } };
          queueMicrotask(() => this.onmessage({ data }));
        }
      },
    });
    const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };
    const [one, two, three] = ['one', 'two', 'three'].map(name => new Blob([name]));
    api.expectLayout(two);
    await api.koharuLayout(one, true, () => {});
    await settle();
    assert.deepEqual(seen, ahead ? ['one', 'two'] : ['one'], `${backend} ${inferenceMs}`);
    // Without another page named, nothing more is started.
    await api.koharuLayout(two, true, () => {});
    await settle();
    assert.equal(seen.at(-1), 'two');
    if (!ahead) continue;
    api.expectLayout(three);
    fail = false;
    const layout = api.koharuLayout(two, true, () => {});
    await layout;
    fail = true;
    await settle();
    await assert.rejects(api.koharuLayout(three, true, () => {}), /card removed/);
  }
});
