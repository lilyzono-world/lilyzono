const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('../helpers/bundle-frontend.cts');

const code = `${bundleFrontend('export * from "./lily-dive/voice.js";')}\nfrontend;`;
const RATE = 16_000;

/** Studio with a microphone that is always on, where every wait of the recorder is as much sound. */
function studio({ heard = () => ({ speech: false, quiet: 0 }), text = 'Quét thoại', microphone = true, open = async () => undefined, recognize = async () => undefined, tick = () => undefined } = {}) {
  const log = [], audio = { stopped: 0, contexts: [] };
  let node, seconds = 0;
  const reply = body => ({ ok: true, json: async () => body });
  const fetch = async (url, { body }) => {
    const route = url.replace('https://lilyzono-engine.localhost/speech/', '');
    if (route === 'heard') return reply(heard(body.length / RATE));
    log.push(body.length ? `${route} ${body.length / RATE}` : route);
    if (route.startsWith('open')) await open();
    if (!route.startsWith('listen')) return reply({});
    await recognize();
    return reply({ text });
  };
  class AudioContext {
    state = 'running';
    audioWorklet = { addModule: async () => undefined };
    constructor({ sampleRate }) { this.sampleRate = sampleRate; audio.contexts.push(this); }
    createMediaStreamSource() { return { connect() {} }; }
    async close() { this.state = 'closed'; }
  }
  const track = { readyState: 'live', stop() { audio.stopped++; } };
  const window = { setTimeout: (done, ms) => {
    seconds = Math.round(seconds * 1000 + ms) / 1000;
    node.port.onmessage({ data: new Float32Array(RATE * ms / 1000) });
    tick(seconds);
    setImmediate(done);
  } };
  const navigator = { mediaDevices: { getUserMedia: async () => {
    if (!microphone) throw new DOMException('denied', 'NotAllowedError');
    return { getTracks: () => [track] };
  } } };
  const api = runInNewContext(code, { fetch, window, navigator, AudioContext, AbortController, AbortSignal, Error, Float32Array, ArrayBuffer,
    AudioWorkletNode: class { port = {}; constructor() { node = this; } } });
  /** Opens the microphone, listens once and closes it, as LilyDive does. */
  const listen = async ({ signal = never(), language, ...options } = {}) => {
    const mic = await api.Microphone.open(signal, language);
    try { return await api.listen(mic, { signal, ...options }); } finally { mic.close(); }
  };
  const hear = length => node.port.onmessage({ data: new Float32Array(length * RATE) });
  return { api, log, audio, track, listen, hear, seconds: () => seconds };
}
const never = () => new AbortController().signal;
const settled = () => new Promise(resolve => { setImmediate(() => setImmediate(resolve)); });

test('a recording ends when the user has been quiet for a while', async () => {
  // Someone speaks from 0.5 to 2 seconds.
  const { listen, log, audio } = studio({ heard: seconds => ({ speech: seconds > 0.5, quiet: Math.max(0, seconds - 2) }) });
  const told = [];
  assert.equal(await listen({ begun: () => told.push('begun'), ended: () => told.push('ended') }), 'Quét thoại');
  // Recognized after 0.1 seconds of quiet, and taken after 0.6. The model is freed with the microphone.
  await settled();
  assert.deepEqual(log, ['open', 'listen?language=vi 2.1', 'close']);
  assert.deepEqual(told, ['begun', 'ended']);
  assert.deepEqual([audio.stopped, audio.contexts[0].state, audio.contexts[0].sampleRate], [1, 'closed', RATE]);
});

test('the language the user speaks goes with the models and every recording', async () => {
  const { listen, log } = studio({ heard: seconds => ({ speech: true, quiet: Math.max(0, seconds - 2) }) });
  await listen({ language: 'ja' });
  await settled();
  assert.deepEqual(log, ['open?only=ja', 'listen?language=vi&only=ja 2.1', 'close']);
});

test('someone who only paused is heard to the end', async () => {
  // Speech until 2 seconds, a pause of half a second, then speech until 4 seconds.
  const quiet = seconds => seconds <= 2 ? 0 : seconds < 2.5 ? seconds - 2 : Math.max(0, seconds - 4);
  const heard = seconds => ({ speech: true, quiet: quiet(seconds) });
  const { listen, log } = studio({ heard });
  await listen();
  await settled();
  assert.deepEqual(log, ['open', 'listen?language=vi 2.1', 'listen?language=vi 4.15', 'close']);
});

test('words heard in a pause are told, and a command among them counts at once', async () => {
  const quiet = seconds => seconds <= 2 ? 0 : seconds < 2.5 ? seconds - 2 : Math.max(0, seconds - 4);
  const heard = seconds => ({ speech: true, quiet: quiet(seconds) });
  const told = [];
  const whole = studio({ heard });
  await whole.listen({ heard: words => told.push(words), enough: () => undefined });
  assert.deepEqual(told, ['Quét thoại', 'Quét thoại']);
  let ended = 0;
  const short = studio({ heard, text: 'Dừng lại' });
  assert.equal(await short.listen({ enough: words => words === 'Dừng lại' ? 0 : undefined, ended: () => { ended = short.seconds(); } }), 'Dừng lại');
  assert.ok(ended < 2.3, `${ended} s`);
  // The name of a button waits a little, in case the sentence goes on.
  const button = studio({ heard });
  await button.listen({ enough: () => 0.4, ended: () => { ended = button.seconds(); } });
  assert.ok(ended >= 2.4 && ended < 2.5, `${ended} s`);
});

test('a recording ends at the limit of the model', async () => {
  const long = studio({ heard: () => ({ speech: true, quiet: 0 }) });
  await long.listen();
  assert.equal(long.log[1], 'listen?language=vi 29');
});

test('the microphone waits for as long as nobody speaks, and keeps little of it', async () => {
  let now = 0, longest = 0;
  const { listen, log } = studio({ tick: seconds => { now = seconds; }, heard: seconds => {
    longest = Math.max(longest, seconds);
    return { speech: now > 60, quiet: Math.max(0, now - 62) };
  } });
  assert.equal(await listen(), 'Quét thoại');
  assert.ok(longest <= 7, `${longest} s sent at once`);
  await settled();
  assert.deepEqual([log.length, log[0], log.at(-1)], [3, 'open', 'close']);
});

test('cancelling turns the microphone off and frees the model once it has loaded', async () => {
  const stop = new AbortController();
  let loaded;
  const { listen, log, audio } = studio({ heard: () => ({ speech: true, quiet: 0 }), open: () => new Promise(resolve => { loaded = resolve; }),
    tick: seconds => { if (seconds === 1) stop.abort(); } });
  await assert.rejects(listen({ signal: stop.signal }), { name: 'AbortError' });
  assert.deepEqual([audio.stopped, audio.contexts[0].state], [1, 'closed']);
  await settled();
  assert.deepEqual(log, ['open']);
  loaded();
  await settled();
  assert.deepEqual(log, ['open', 'close']);
});

test('stopping during recognition turns the microphone off at once', async () => {
  const stop = new AbortController();
  const { listen, audio } = studio({ heard: seconds => ({ speech: true, quiet: seconds }), recognize: () => { stop.abort(); return new Promise(() => undefined); } });
  await assert.rejects(listen({ signal: stop.signal }), { name: 'AbortError' });
  assert.equal(audio.contexts[0].state, 'closed');
});

test('words said while the last ones are being recognized are kept for the next request', async () => {
  let recognized;
  const s = studio({ heard: seconds => ({ speech: true, quiet: seconds }), recognize: () => new Promise(resolve => { recognized = resolve; }) });
  const mic = await s.api.Microphone.open(never());
  await s.api.listen(mic, { signal: never(), ended: () => setImmediate(() => { s.hear(0.5); recognized(); }) });
  assert.equal(mic.samples().length, RATE / 2);
});

test('a refused or unplugged microphone and a model that does not load are told apart', async () => {
  const refused = studio({ microphone: false });
  await assert.rejects(refused.listen(), /^Error: microphone$/);
  assert.deepEqual(refused.log, []);
  const unplugged = studio({ tick: seconds => { if (seconds === 1) unplugged.track.readyState = 'ended'; } });
  await assert.rejects(unplugged.listen(), /^Error: microphone$/);
  const broken = studio({ heard: seconds => ({ speech: true, quiet: seconds }), open: async () => { throw new Error('no memory'); } });
  await assert.rejects(broken.listen(), /no memory/);
  assert.equal(broken.audio.stopped, 1);
});
