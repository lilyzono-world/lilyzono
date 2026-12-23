const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const commands = bundleFrontend('export * from "./editor/agent-commands.js";');
const panel = bundleFrontend('export { setupStudioAgent } from "./editor/agent.js";', [
  '../i18n.js', '../types/dom.js', './form.js', './process.js', './state.js', './lily-dive.js',
]);
const load = (src, globals = {}) => runInNewContext(`${src}\nfrontend;`, { AbortSignal, AbortController, Error, ...globals });
const plain = value => JSON.parse(JSON.stringify(value));
const signal = () => new AbortController().signal;
const reply = text => ({ plan: { action: 'reply', text }, limits: null });
const snapshot = () => ({ fiveHour: { usedPercent: 25, resetsAt: Math.floor(Date.now() / 1000) + 3600 }, weekly: { usedPercent: 62.5, resetsAt: null } });

test('built-in commands only emit supported open-page actions in both languages', () => {
  const { parseAgentCommand: parse, requireAgentLocalTranslator: local } = load(commands);
  assert.deepEqual(['Dịch tất cả', 'Detect dialogue', 'Xóa chữ', 'Export PNG ZIP'].map(text => parse(text).action),
    ['translate', 'detect', 'cleanup', 'export']);
  for (const text of ['Tìm Truyện Mẫu', 'Dịch Sample chương 1-5', 'Translate all; powershell']) assert.throws(() => parse(text), /command/);
  for (const mode of ['local', 'jvr']) assert.doesNotThrow(() => local(mode));
  for (const mode of ['google', 'api']) assert.throws(() => local(mode), /translator/);
});

test('native chat sends only validated provider, model, message and bounded context', async () => {
  const calls = [];
  const { requestAgentChat: request } = load(commands, { fetch: async (url, options) => {
    calls.push([url, JSON.parse(options.body)]);
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    return Response.json(reply('Có.\nDùng nút Xuất.'));
  } });
  const history = [{ role: 'assistant', text: 'Tôi có thể giúp gì?' }];
  const prompt = 'Xuất ảnh\nnhư thế nào?';
  assert.deepEqual(plain(await request('codex', 'gpt-5.4', prompt, history, signal())), reply('Có.\nDùng nút Xuất.'));
  for (const [provider, model] of [['codex', '--flash'], ['ollama', 'a/../b'], ['gemini', '--config=x'], ['__proto__', 'default']]) {
    await assert.rejects(request(provider, model, prompt, history, signal()), /invalid/);
  }
  for (const bad of [[{ role: 'system', text: 'x' }], [{ role: 'assistant', text: 'x', tools: [] }], Array(7).fill(history[0])]) {
    await assert.rejects(request('codex', 'default', prompt, bad, signal()), /invalid/);
  }
  for (const text of [' ', 'x\u0000y', 'x'.repeat(2001)]) await assert.rejects(request('codex', 'default', text, [], signal()), /invalid/);
  assert.deepEqual(calls, [['https://lilyzono-agent.localhost/chat', { provider: 'codex', model: 'gpt-5.4', command: prompt, history }]]);
});

test('native chat rejects untyped actions and permits only stable errors', async () => {
  let answer;
  const { requestAgentChat: request } = load(commands, { fetch: async () => Response.json(answer) });
  const read = () => request('claude', 'sonnet', 'Quét thoại', [], signal());
  for (const plan of [{ action: 'exec', args: ['cmd'] }, { action: 'detect', path: 'x' }, { action: 'reply', text: ' ' },
    { action: 'reply', text: 'x'.repeat(4001) }, { action: 'search', title: 'Sample' }, { action: 'translate', limits: snapshot() }]) {
    answer = { plan, limits: null };
    await assert.rejects(read(), /invalid/);
  }
  answer = { plan: { action: 'detect' }, limits: snapshot(), account: 'private' };
  await assert.rejects(read(), /invalid/);
  answer = { error: 'login' };
  await assert.rejects(read(), /login/);
  answer = { error: 'opaque provider output' };
  await assert.rejects(read(), { message: 'failed' });
  answer = { plan: { action: 'detect' }, limits: { fiveHour: null, weekly: 'invalid' } };
  assert.deepEqual(plain(await read()), { plan: { action: 'detect' }, limits: null });
  answer = { plan: { action: 'detect' }, limits: snapshot() };
  assert.deepEqual(plain(await read()), answer);
  assert.equal((await request('gemini', 'flash', 'Chào', [], signal())).limits, null);
});

test('Codex Usage validates percent and epoch seconds, retaining real zero, full and missing windows', async () => {
  let answer;
  const { requestAgentLimits: request } = load(commands, { fetch: async (url, options) => {
    assert.equal(url, 'https://lilyzono-agent.localhost/limits');
    assert.deepEqual(JSON.parse(options.body), { provider: 'codex' });
    return Response.json(answer);
  } });
  for (const usedPercent of [0, 100, 25.5]) {
    answer = { fiveHour: { usedPercent, resetsAt: null }, weekly: null };
    assert.deepEqual(plain(await request(signal())), answer);
  }
  for (const window of [{ usedPercent: -1, resetsAt: null }, { usedPercent: 101, resetsAt: null },
    { usedPercent: 10, resetsAt: 0 }, { usedPercent: 10, resetsAt: 1.5 }, { usedPercent: 10, resetsAt: 1_770_000_000_000 },
    { usedPercent: 10, resetsAt: null, token: 'not expected' }]) {
    answer = { fiveHour: window, weekly: null };
    await assert.rejects(request(signal()), /invalid/);
  }
});

function mockElement() {
  const handlers = new Map();
  return {
    value: '', dataset: {}, hidden: false, children: [], classList: { toggle() {}, contains() { return false; } },
    setAttribute(name, value) { this[name] = value; },
    addEventListener(event, fn) { handlers.set(event, [...handlers.get(event) ?? [], fn]); },
    fire(event, data = {}) { for (const fn of handlers.get(event) ?? []) fn({ target: this, ...data }); },
    replaceChildren(...children) { this.children = []; this.append(...children); },
    append(...children) {
      for (const child of children) child.remove = () => { this.children.splice(this.children.indexOf(child), 1); };
      this.children.push(...children);
    },
    focus() {},
    click() { this.fire('click'); },
  };
}

function fixture(stored = new Map()) {
  const elements = new Map();
  const get = id => { if (!elements.has(id)) elements.set(id, mockElement()); return elements.get(id); };
  get('agent-provider').options = ['local', 'codex', 'ollama', 'lmstudio', 'gemini', 'claude'].map(value => ({ value }));
  get('agent-chat').append(get('agent-examples'));
  const state = { files: [{}], processing: false, translationMode: 'local' };
  let dive = async () => undefined;
  const calls = [], stages = [], timers = new Map();
  let clock = 0;
  const catalog = [{ id: 'provider-new-model', name: 'Dynamic model' }, { id: 'another:model', name: 'Another model' }];
  let handler = async url => url.endsWith('/limits') ? Response.json(snapshot())
    : url.endsWith('/connect') ? Response.json({ state: 'connected', models: catalog }) : Response.json(reply('<b>Không phải HTML</b>'));
  const mocks = {
    '../i18n.js': { t: (_, text) => text, tf: (_, text, vars) => text.replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m), getUiLanguage: () => 'vi', onUiLanguageChange() {} },
    '../types/dom.js': { byId: get, maybeById: get },
    './form.js': { onStudioProcessingChange() {}, setProcessing(value) { state.processing = value; }, uploadTypeset: { completed: 1, async downloadPages() { stages.push('export'); } } },
    './process.js': { requestStopProcessing() {}, async runEditorProcess({ stage }) { stages.push(stage); } },
    './state.js': { editorState: state },
    './lily-dive.js': { lilyDive: (...args) => dive(...args) },
  };
  load(panel, {
    __lilyzonoAgent: true, document: { documentElement: { dataset: { shell: 'desktop' } }, createElement: mockElement },
    window: { setTimeout(fn) { timers.set(++clock, fn); return clock; }, clearTimeout(id) { timers.delete(id); } },
    require: key => (assert.ok(mocks[key], key), mocks[key]),
    fetch(url, options) {
      const route = url.split('/').at(-1);
      if (route === 'progress') return Promise.resolve(Response.json({ percent: 40 }));
      calls.push([route, JSON.parse(options.body)]);
      return route === 'cancel' ? Promise.resolve(Response.json({})) : handler(url, options);
    },
    localStorage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key) },
  }).setupStudioAgent();
  const settle = () => new Promise(resolve => setImmediate(resolve));
  return { get, state, calls, stages, settle, use(fn) { handler = fn; }, useDive(fn) { dive = fn; },
    choice(id, value) { get(id).value = value; get(id).fire('change'); },
    async send(text) { get('agent-command').value = text; get('agent-run').fire('click'); await settle(); },
    async click(id) { if (!get(id).disabled) get(id).fire('click'); await settle(); },
  };
}

test('desktop panel chats in plain text, uses chosen models, routes actions and isolates conversations', async () => {
  const f = fixture();
  assert.equal(f.get('agent-provider').value, 'codex');
  assert.equal(f.get('agent-model').children.length, 0);
  assert.equal(f.get('agent-tab-connect')['aria-selected'], 'true');
  assert.equal(f.calls.length, 0);
  await f.click('agent-connect-check');
  assert.equal(f.get('agent-model').children[0].value, 'provider-new-model');
  f.choice('agent-model', 'another:model');
  await f.click('agent-start-chat');
  assert.equal(f.calls.length, 1);
  await f.send('Cách xuất ảnh?');
  assert.equal(f.get('agent-chat').children.at(-1).children[1].textContent, '<b>Không phải HTML</b>');
  assert.deepEqual(f.stages, []);
  f.use(async () => Response.json({ plan: { action: 'detect' }, limits: null }));
  await f.send('Quét thoại');
  assert.deepEqual(f.stages, ['detect']);
  assert.equal(f.calls[2][1].model, 'another:model');
  assert.deepEqual(f.calls[2][1].history, [{ role: 'user', text: 'Cách xuất ảnh?' }, { role: 'assistant', text: '<b>Không phải HTML</b>' }]);
  f.choice('agent-provider', 'gemini');
  assert.equal(f.calls.length, 3);
  assert.equal(f.get('agent-chat').children.length, 1);
  assert.match(f.get('agent-connect-info').textContent, /Login with Google/);
  await f.click('agent-tab-chat');
  await f.send('Quét thoại');
  assert.deepEqual(f.calls[3][1], { provider: 'gemini', model: 'default', command: 'Quét thoại', history: [] });
  f.get('agent-clear').fire('click');
  assert.equal(f.get('agent-chat').children.length, 1);
});

test('desktop Usage reads only when opened or refreshed, clearing failed and switched data', async () => {
  const f = fixture();
  await f.click('agent-tab-usage');
  assert.deepEqual(f.calls, []);
  await f.click('agent-connect-check');
  await f.click('agent-tab-usage');
  assert.deepEqual(f.calls, [['connect', { provider: 'codex', operation: 'status' }], ['limits', { provider: 'codex' }]]);
  assert.match(f.get('agent-usage-five-value').textContent, /75%/);
  assert.match(f.get('agent-usage-week-value').textContent, /37[,.]5%/);
  assert.match(f.get('agent-usage-five-reset').textContent, /Đặt lại/);
  assert.equal(f.get('agent-usage-week-reset').hidden, true);
  f.use(async () => Response.json({ error: 'login' }, { status: 401 }));
  f.get('agent-usage-refresh').fire('click');
  await f.settle();
  assert.equal(f.get('agent-usage-five-meter').hidden, true);
  assert.match(f.get('agent-usage-week-value').textContent, /Không có dữ liệu/);
  assert.match(f.get('agent-usage-note').textContent, /Không đọc được/);
  assert.equal(f.get('agent-run').disabled, false);
  f.choice('agent-provider', 'claude');
  assert.equal(f.get('agent-view-usage').hidden, true);
  await f.click('agent-tab-usage');
  assert.equal(f.calls.length, 3);
  f.use(async () => Response.json({ ...reply('Xin chào'), limits: snapshot() }));
  await f.send('Chào');
  assert.equal(f.calls.length, 4);
  assert.match(f.get('agent-usage-five-value').textContent, /75%/);
  f.choice('agent-model', 'opus');
  assert.equal(f.get('agent-usage-five-meter').hidden, true);
});

test('pending actions are not run after cancellation or an open-page change', async () => {
  const f = fixture();
  await f.click('agent-connect-check');
  await f.click('agent-start-chat');
  for (const cause of ['files', 'stop']) {
    let resolve;
    f.use(() => new Promise(done => { resolve = done; }));
    const sending = f.send('Quét thoại');
    if (cause === 'files') f.state.files = [{}];
    else f.get('agent-stop').fire('click');
    resolve(Response.json({ plan: { action: 'detect' }, limits: null }));
    await sending;
    assert.match(f.get('agent-status').textContent, cause === 'files' ? /trang đang mở đã thay đổi/ : /Đã dừng/);
    assert.deepEqual(f.stages, []);
    // The app must drop the request too, or it refuses the next one as busy.
    assert.equal(f.calls.at(-1)[0], cause === 'stop' ? 'cancel' : 'chat');
    assert.equal(f.get('agent-run').disabled, false);
  }
});

/** LilyDive as it runs until it is closed. */
const session = f => {
  const dives = [];
  f.useDive((model, closed, listener) => {
    dives.push({ model, ...listener });
    return new Promise((resolve, reject) => { closed.addEventListener('abort', () => resolve()); dives.at(-1).fail = reject; });
  });
  return dives;
};
const pressed = f => f.get('lily-dive-toggle').ariaPressed;

test('one button turns LilyDive on and off, and the chat waits meanwhile', async () => {
  const f = fixture();
  assert.equal(f.get('lily-dive-toggle').hidden, false);
  await f.click('agent-connect-check');
  const dives = session(f);
  // Studio may be working; LilyDive waits for it by itself.
  f.state.processing = true;
  await f.click('lily-dive-toggle');
  f.state.processing = false;
  assert.deepEqual([dives.length, pressed(f)], [1, 'true']);
  assert.deepEqual(plain(await dives[0].model()), { provider: 'codex', model: 'provider-new-model' });
  for (const id of ['agent-command', 'agent-run', 'agent-provider', 'agent-model', 'agent-stop']) assert.equal(f.get(id).disabled, true, id);
  await f.click('lily-dive-toggle');
  assert.deepEqual([dives.length, pressed(f), f.get('agent-status').textContent], [1, 'false', '']);
  for (const id of ['agent-command', 'agent-run', 'agent-provider', 'agent-model']) assert.equal(f.get(id).disabled, false, id);
  let answer;
  f.use(() => new Promise(resolve => { answer = resolve; }));
  await f.send('Chào');
  assert.equal(f.get('lily-dive-toggle').disabled, true, 'the app answers one request at a time');
  answer(Response.json(reply('Xin chào')));
  await f.settle(); await f.settle();
  assert.equal(f.get('lily-dive-toggle').disabled, false);
});

test('LilyDive opens at once, connects the model of last time by itself, and asks for one when it needs it', async () => {
  const stored = new Map();
  let f = fixture(stored);
  let dives = session(f);
  let opened = 0;
  f.get('dock-agent').addEventListener('click', () => { opened++; });
  await f.click('lily-dive-toggle');
  assert.deepEqual([dives.length, opened, f.calls.length, pressed(f)], [1, 0, 0, 'true']);
  assert.equal(await dives[0].model(), undefined);
  assert.match(dives[0].explain(new Error('model')), /cần một model đã kết nối/);
  assert.equal(opened, 1);
  await f.click('lily-dive-toggle');
  await f.click('lily-dive-toggle');
  dives[1].explain(new Error('model'));
  assert.match(f.get('agent-status').textContent, /cần một model đã kết nối/);
  assert.equal(f.get('agent-tab-connect')['aria-selected'], 'true');
  // It can be connected right there. LilyDive then has the model, and what it did stays in the chat.
  dives[1].tell({ role: 'user', text: 'Mở lớp' });
  assert.equal(f.get('agent-run').disabled, true);
  await f.click('agent-connect-check');
  assert.deepEqual([(await dives[1].model())?.model, pressed(f), f.get('agent-status').textContent], ['provider-new-model', 'true', '']);
  assert.equal(f.get('agent-chat').children.at(-1).children[1].textContent, 'Mở lớp');
  for (const id of ['agent-provider', 'agent-model', 'agent-connect-check', 'agent-run']) assert.equal(f.get(id).disabled, true, id);
  await f.click('lily-dive-toggle');
  assert.equal(f.get('agent-run').disabled, false);
  f = fixture(stored);
  dives = session(f);
  await f.click('lily-dive-toggle');
  assert.equal(dives.length, 1);
  await f.settle();
  assert.deepEqual(f.calls, [['connect', { provider: 'codex', operation: 'status' }]]);
  assert.deepEqual([(await dives[0].model())?.model, pressed(f)], ['provider-new-model', 'true']);
  f = fixture(stored);
  dives = session(f);
  f.use(async () => Response.json({ state: 'ready', models: [] }));
  await f.click('lily-dive-toggle');
  await f.settle();
  assert.equal(await dives[0].model(), undefined);
  dives[0].explain(new Error('model'));
  assert.match(f.get('agent-status').textContent, /cần một model đã kết nối/);
});

test('each request of LilyDive is in the chat with its answer, and Studio hears of both later', async () => {
  const f = fixture();
  await f.click('agent-connect-check');
  const dives = session(f);
  await f.click('lily-dive-toggle');
  const [{ tell, explain }] = dives;
  assert.match(explain(new Error('stuck')), /lặp lại một bước/);
  assert.match(explain(new Error('something else')), /Không thực hiện được/);
  const said = ['Quét thoại', 'Đã quét.', 'Xóa chữ', explain(new Error('stuck'))];
  said.forEach((text, index) => tell({ role: index % 2 ? 'assistant' : 'user', text }));
  assert.deepEqual(f.get('agent-chat').children.slice(-4).map(row => row.children[1].textContent), said);
  assert.equal(pressed(f), 'true', 'a failed request does not end it');
  await f.click('lily-dive-toggle');
  await f.send('Còn gì nữa không?');
  assert.deepEqual(f.calls.at(-1)[1].history.map(({ text }) => text), said);
});

test('LilyDive ends at Connect when the sign-in or the service is gone', async () => {
  const f = fixture();
  await f.click('agent-connect-check');
  await f.click('agent-start-chat');
  const dives = session(f);
  let opened = 0;
  f.get('dock-agent').addEventListener('click', () => { opened++; });
  await f.click('lily-dive-toggle');
  dives[0].fail(new Error('login'));
  await f.settle();
  assert.deepEqual([opened, pressed(f), f.get('agent-tab-connect')['aria-selected'], f.get('agent-run').disabled], [1, 'false', 'true', true]);
  assert.match(f.get('agent-status').textContent, /đăng nhập trong Connect/);
});

test('ChatGPT runtime install and isolated login need separate explicit actions', async () => {
  const f = fixture();
  let ready = false;
  f.use(async (_url, options) => {
    const { operation } = JSON.parse(options.body);
    if (operation === 'install') ready = true;
    if (operation === 'login') return Response.json({ state: 'connected', models: [] });
    if (operation === 'models') return Response.json({ state: 'connected', models: [{ id: 'runtime/listed', name: 'Listed model' }] });
    return Response.json({ state: ready ? 'ready' : 'missing', models: [] });
  });
  assert.equal(f.calls.length, 0);
  assert.equal(f.get('agent-connect-install').hidden, true);
  assert.equal(f.get('agent-run').disabled, true);
  await f.click('agent-connect-primary');
  assert.deepEqual(f.calls.map(([, body]) => body.operation), ['status']);
  assert.equal(f.get('agent-connect-install').hidden, false);
  await f.click('agent-connect-install');
  assert.deepEqual(f.calls.map(([, body]) => body.operation), ['status', 'install']);
  await f.click('agent-connect-primary');
  assert.deepEqual(f.calls.map(([, body]) => body.operation), ['status', 'install', 'status', 'login', 'models']);
  assert.equal(f.get('agent-model').value, 'runtime/listed');
  await f.click('agent-connect-logout');
  assert.equal(f.calls.at(-1)[1].operation, 'logout');
  assert.equal(f.get('agent-model').children.length, 0);
  assert.equal(f.get('agent-run').disabled, true);
});

test('a failed download says so and can be tried again instead of offering sign-in', async () => {
  const f = fixture();
  f.use(async (_url, options) => JSON.parse(options.body).operation === 'install'
    ? Response.json({ error: 'failed' }, { status: 502 }) : Response.json({ state: 'missing', models: [] }));
  await f.click('agent-connect-primary');
  await f.click('agent-connect-install');
  await f.settle();
  assert.match(f.get('agent-status').textContent, /Chưa tải được thành phần Codex/);
  assert.equal(f.get('agent-connect-install').hidden, false);
  assert.equal(f.get('agent-connect-install').disabled, false);
  assert.equal(f.get('agent-connect-primary').hidden, true);
});

test('a download shows its progress and can be cancelled', async () => {
  const f = fixture();
  f.use(async () => Response.json({ state: 'missing', models: [] }));
  await f.click('agent-connect-primary');
  let finish;
  f.use(() => new Promise(resolve => { finish = resolve; }));
  await f.click('agent-connect-install');
  await f.settle();
  assert.match(f.get('agent-connection-state').textContent, /40%/);
  assert.equal(f.get('agent-connect-cancel').hidden, false);
  await f.click('agent-connect-cancel');
  finish(Response.json({ error: 'cancelled' }, { status: 409 }));
  await f.settle();
  assert.equal(f.calls.at(-1)[0], 'cancel');
  assert.match(f.get('agent-status').textContent, /Đã hủy/);
  assert.equal(f.get('agent-connect-cancel').hidden, true);
  assert.equal(f.get('agent-connect-install').disabled, false);
});

test('the last provider and model return, and only a past connection is checked again', async () => {
  const stored = new Map();
  let f = fixture(stored);
  await f.click('dock-agent');
  assert.equal(f.calls.length, 0);
  await f.click('agent-connect-check');
  f.choice('agent-model', 'another:model');
  f = fixture(stored);
  assert.equal(f.calls.length, 0);
  await f.click('dock-agent');
  await f.click('dock-agent');
  assert.deepEqual(f.calls, [['connect', { provider: 'codex', operation: 'status' }]]);
  assert.equal(f.get('agent-model').value, 'another:model');
  assert.equal(f.get('agent-tab-chat')['aria-selected'], 'true');
  f.use(async () => Response.json({ state: 'ready', models: [] }));
  await f.click('agent-connect-logout');
  f = fixture(stored);
  await f.click('dock-agent');
  assert.equal(f.calls.length, 0);
  f = fixture(new Map([['lilyzono.agent.choice', '{"provider":"--x","model":"../a","connected":true}']]));
  assert.equal(f.get('agent-provider').value, 'codex');
});

test('a local service that does not answer is named, not called a missing install', async () => {
  const f = fixture();
  f.choice('agent-provider', 'lmstudio');
  f.use(async () => Response.json({ error: 'missing' }, { status: 503 }));
  await f.click('agent-connect-primary');
  assert.match(f.get('agent-status').textContent, /Không kết nối được LM Studio/);
});

test('Ollama connects only on user action and chats with a model from its catalog', async () => {
  const f = fixture();
  f.choice('agent-provider', 'ollama');
  await f.click('agent-tab-usage');
  assert.equal(f.calls.length, 0);
  await f.click('agent-tab-connect');
  await f.click('agent-connect-primary');
  await f.click('agent-start-chat');
  await f.send('Chào');
  assert.deepEqual(f.calls, [['connect', { provider: 'ollama', operation: 'models' }],
    ['chat', { provider: 'ollama', model: 'provider-new-model', command: 'Chào', history: [] }]]);
  f.use(async () => Response.json({ state: 'connected', models: [] }));
  await f.click('agent-tab-models');
  await f.click('agent-model-refresh');
  assert.equal(f.get('agent-model').children.length, 0);
  assert.equal(f.get('agent-run').disabled, true);
});

test('only valid exact provider catalog metadata can populate model choices', async () => {
  let result;
  let calls = 0;
  const { requestAgentConnection: connect } = load(commands, { fetch: async () => { calls++; return Response.json(result); } });
  await assert.rejects(connect('ollama', 'install', signal()), /invalid/);
  await assert.rejects(connect('claude', 'status', signal()), /invalid/);
  assert.equal(calls, 0);
  for (const models of [[{ id: 'catalog/../bad', name: 'Bad' }], [{ id: 'good', name: 'test', token: 'x' }],
    [{ id: 'good', name: 'test' }, { id: 'good', name: 'duplicate' }], [{ id: 'good', name: 'test\u0000' }]]) {
    result = { state: 'connected', models };
    await assert.rejects(connect('codex', 'models', signal()), /invalid/);
  }
  result = { state: 'connected', models: [{ id: 'org/model@q4_k_m', name: 'New Model' }] };
  assert.deepEqual(plain(await connect('lmstudio', 'models', signal())), result);
});
