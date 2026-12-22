const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const code = `${bundleFrontend('export * from "./editor/voice.js";')}\nfrontend;`;
const RATE = 16_000;

/** Studio with a microphone that is always on, where every wait of the recorder is a quarter second of sound. */
function studio({ heard = () => ({ speech: false, quiet: 0 }), text = 'Quét thoại', microphone = true, open = async () => undefined, recognize = async () => undefined, tick = () => undefined } = {}) {
  const log = [], audio = { stopped: 0, contexts: [], sources: [] };
  let node, seconds = 0;
  const reply = body => ({ ok: true, json: async () => body, arrayBuffer: async () => body.buffer });
  const fetch = async (url, { body }) => {
    const route = url.replace('https://lilyzono-engine.localhost/speech/', '');
    if (route === 'heard') return reply(heard(body.length / RATE));
    log.push(route === 'listen' ? `listen ${body.length / RATE}` : route);
    if (route === 'listen/open') { await open(); return reply({}); }
    if (route === 'listen') await recognize();
    return reply(route === 'listen' ? { text } : new Float32Array(100));
  };
  class AudioContext {
    state = 'running';
    destination = {};
    audioWorklet = { addModule: async () => undefined };
    constructor({ sampleRate }) { this.sampleRate = sampleRate; audio.contexts.push(this); }
    createMediaStreamSource() { return { connect() {} }; }
    createBuffer() { return { copyToChannel() {} }; }
    createBufferSource() {
      const source = { connect() {}, start() { source.started = true; } };
      audio.sources.push(source);
      return source;
    }
    async close() { this.state = 'closed'; }
  }
  const track = { readyState: 'live', stop() { audio.stopped++; } };
  const window = { setTimeout: done => {
    seconds += 0.25;
    node.port.onmessage({ data: new Float32Array(RATE / 4) });
    tick(seconds);
    setImmediate(done);
  } };
  const navigator = { mediaDevices: { getUserMedia: async () => {
    if (!microphone) throw new DOMException('denied', 'NotAllowedError');
    return { getTracks: () => [track] };
  } } };
  const api = runInNewContext(code, { fetch, window, navigator, AudioContext, AbortController, AbortSignal, Error, Float32Array, ArrayBuffer,
    AudioWorkletNode: class { port = {}; constructor() { node = this; } } });
  /** Opens the microphone, listens once and closes it, as the Agent panel does. */
  const listen = async ({ signal = never(), ...options } = {}) => {
    const mic = await api.Microphone.open(signal);
    try { return await api.listen(mic, { signal, ...options }); } finally { mic.close(); }
  };
  const hear = length => node.port.onmessage({ data: new Float32Array(length * RATE) });
  return { api, log, audio, track, listen, hear };
}
const never = () => new AbortController().signal;
const settled = () => new Promise(resolve => { setImmediate(() => setImmediate(resolve)); });

test('answers are read in the language they are written in', () => {
  const { spokenLanguage } = studio().api;
  for (const text of ['Đã xong', 'Quét hội thoại', 'Đã dịch'.normalize('NFD')]) assert.equal(spokenLanguage(text), 'vi');
  for (const text of ['Done. 3 pages.', 'The café page is done.', '']) assert.equal(spokenLanguage(text), 'en');
});

test('a recording ends when the user has been quiet for a while', async () => {
  // Someone speaks from 0.5 to 2 seconds.
  const { listen, log, audio } = studio({ heard: seconds => ({ speech: seconds > 0.5, quiet: Math.max(0, seconds - 2) }) });
  const told = [];
  assert.equal(await listen({ begun: () => told.push('begun'), ended: () => told.push('ended') }), 'Quét thoại');
  assert.deepEqual(log, ['listen/open', 'listen 3.25']);
  assert.deepEqual(told, ['begun', 'ended']);
  assert.deepEqual([audio.stopped, audio.contexts[0].state, audio.contexts[0].sampleRate], [1, 'closed', RATE]);
});

test('a recording ends at the button, at the limit of the model, and when nobody speaks', async () => {
  const enough = new AbortController();
  const pressed = studio({ heard: () => ({ speech: true, quiet: 0 }), tick: seconds => { if (seconds === 1) enough.abort(); } });
  await pressed.listen({ enough: enough.signal });
  assert.equal(pressed.log[1], 'listen 1');
  const long = studio({ heard: () => ({ speech: true, quiet: 0 }) });
  await long.listen();
  assert.equal(long.log[1], 'listen 29');
  let last = 0;
  const silent = studio({ heard: () => ({ speech: false, quiet: 0 }), tick: seconds => { last = seconds; } });
  assert.equal(await silent.listen(), null);
  assert.equal(last, 8);
  assert.deepEqual(silent.log, [], 'the model is not loaded for silence');
});

test('while LilyDive works the microphone waits for as long as nobody speaks, and keeps little of it', async () => {
  let now = 0, longest = 0;
  const { listen, log } = studio({ tick: seconds => { now = seconds; }, heard: seconds => {
    longest = Math.max(longest, seconds);
    return { speech: now > 60, quiet: Math.max(0, now - 62) };
  } });
  assert.equal(await listen({ patient: true }), 'Quét thoại');
  assert.ok(longest <= 7, `${longest} s sent at once`);
  assert.equal(log.length, 2);
});

test('what LilyDive reads aloud is not taken for the user', async () => {
  let reading;
  const { api, listen, log } = studio({ heard: seconds => ({ speech: true, quiet: seconds }), tick: seconds => {
    if (seconds === 0.25) reading = api.readAloud('Cho phép việc này?');
    if (seconds === 5) api.stopReading();
  } });
  await listen();
  await reading;
  assert.deepEqual(log, ['say?lang=vi', 'listen/open', 'listen 1.25']);
});

test('cancelling turns the microphone off and frees the model once it has loaded', async () => {
  const stop = new AbortController();
  let loaded;
  const { listen, log, audio } = studio({ heard: () => ({ speech: true, quiet: 0 }), open: () => new Promise(resolve => { loaded = resolve; }),
    tick: seconds => { if (seconds === 1) stop.abort(); } });
  await assert.rejects(listen({ signal: stop.signal }), { name: 'AbortError' });
  assert.deepEqual([audio.stopped, audio.contexts[0].state], [1, 'closed']);
  await settled();
  assert.deepEqual(log, ['listen/open']);
  loaded();
  await settled();
  assert.deepEqual(log, ['listen/open', 'listen 0']);
});

test('stopping during recognition turns the microphone off at once', async () => {
  const stop = new AbortController();
  const { listen, audio } = studio({ heard: seconds => ({ speech: true, quiet: seconds }), recognize: () => { stop.abort(); return new Promise(() => undefined); } });
  await assert.rejects(listen({ signal: stop.signal }), { name: 'AbortError' });
  assert.equal(audio.contexts[0].state, 'closed');
});

test('words said while the last ones are being recognized are kept for the next request', async () => {
  const s = studio({ heard: seconds => ({ speech: true, quiet: seconds }), recognize: async () => { s.hear(0.5); } });
  const mic = await s.api.Microphone.open(never());
  await s.api.listen(mic, { signal: never() });
  assert.equal(mic.samples().length, RATE / 2);
});

test('a refused or unplugged microphone and a model that does not load are told apart', async () => {
  const refused = studio({ microphone: false });
  await assert.rejects(refused.listen(), /^Error: microphone$/);
  assert.deepEqual(refused.log, []);
  const unplugged = studio({ tick: seconds => { if (seconds === 1) unplugged.track.readyState = 'ended'; } });
  await assert.rejects(unplugged.listen({ patient: true }), /^Error: microphone$/);
  const broken = studio({ heard: seconds => ({ speech: true, quiet: seconds }), open: async () => { throw new Error('no memory'); } });
  await assert.rejects(broken.listen(), /no memory/);
  assert.equal(broken.audio.stopped, 1);
});

test('reading stops when asked, and for the next answer', async () => {
  const { api, log, audio } = studio();
  const first = api.readAloud('Đã xong');
  await settled();
  assert.deepEqual([log[0], audio.sources[0].started, audio.contexts[0].sampleRate], ['say?lang=vi', true, 46_305]);
  const second = api.readAloud('Done');
  await first;
  assert.equal(audio.contexts[0].state, 'closed');
  await settled();
  assert.deepEqual([log[1], audio.contexts[1].state], ['say?lang=en', 'running']);
  api.stopReading();
  await second;
  assert.equal(audio.contexts[1].state, 'closed');
  // Stopped before the sound is there, it is never played, and nobody waits for it.
  const third = api.readAloud('Done');
  api.stopReading();
  await third;
  assert.equal(audio.sources.length, 2);
  assert.deepEqual(log.slice(2), ['say?lang=en', 'say?lang=en'], 'the engine is told to stop as well');
});
