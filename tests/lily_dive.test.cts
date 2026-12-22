const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const load = (src, globals = {}) => runInNewContext(`${src}\nfrontend;`, { AbortSignal, AbortController, Error, ...globals });
const { runDive, brokenRequest, finishedRequest, spokenCommand, DIVE_STEPS } = load(bundleFrontend('export * from "./editor/lily-dive-run.js";'));
const commands = bundleFrontend('export * from "./editor/agent-commands.js";');
const plain = value => JSON.parse(JSON.stringify(value));

/** Studio with a few buttons, where `answers` are the steps the model names in turn. */
function studio(answers, { rules = {}, allow = () => true, taken = () => false, said = () => undefined, act = () => undefined } = {}) {
  const log = [], asked = [];
  let state = 0;
  const names = ['Quét thoại', 'Xóa trang', 'API key'];
  const host = {
    look() {
      const controls = new Map(names.map((name, i) => [i + 1, { kind: 'button', name, rule: rules[name] ?? 'free', stale: () => false }]));
      return { text: `state ${state}`, controls };
    },
    async ask(screen, steps) {
      asked.push([...steps]);
      const answer = answers[Math.min(asked.length, answers.length) - 1];
      if (answer instanceof Error) throw answer;
      return typeof answer === 'function' ? answer(asked.length) : answer;
    },
    async ready() { return taken(asked.length); },
    said: () => said(asked.length),
    async allow(control, step) { log.push(`ask ${control.name}`); return allow(control, step); },
    async act(control, step) { log.push(`${step.action} ${control.name}`); state++; return act(control, step); },
    async settle() {},
  };
  return { host, log, asked };
}
const click = target => ({ action: 'click', target });
const finish = { action: 'finish', text: 'Xong' };

test('LilyDive tells the model what each step did and stops when it says so', async () => {
  const s = studio([click(1), { action: 'write', target: 2, text: 'một\nhai' }, click(9), finish], { act: (_, step) => step.action === 'write' ? 'this is not a text field' : undefined });
  assert.equal(await runDive(s.host), 'Xong');
  assert.deepEqual(s.log, ['click Quét thoại', 'write Xóa trang']);
  assert.deepEqual(s.asked.at(-1), ['click "Quét thoại": done', 'write "Xóa trang" with "một hai": this is not a text field',
    'click 9: there is no such control on the screen']);
});

test('a control without a rule waits for the user, and a forbidden one is never touched', async () => {
  const rules = { 'Xóa trang': 'confirm', 'API key': 'never' };
  const refused = studio([click(2), click(3), finish], { rules, allow: () => false });
  await runDive(refused.host);
  assert.deepEqual(refused.log, ['ask Xóa trang']);
  assert.match(refused.asked[1][0], /the user refused this$/);
  assert.match(refused.asked[2][1], /no such control/);
  const allowed = studio([click(2), finish], { rules });
  await runDive(allowed.host);
  assert.deepEqual(allowed.log, ['ask Xóa trang', 'click Xóa trang']);
});

test('a step chosen before the user took over is dropped', async () => {
  let once = true;
  const s = studio([click(1), finish], { taken: asked => asked === 1 && once && !(once = false) });
  await runDive(s.host);
  assert.deepEqual(s.log, []);
  assert.deepEqual(s.asked[1], ['The user took over for a while. Look at the screen again.']);
});

test('what the user says reaches the model, and a step chosen before it is dropped', async () => {
  const words = ['Bỏ qua\ntrang 2', 'dài '.repeat(200)];
  const heard = new Set();
  // Spoken before the first look, then while the model is choosing.
  const said = asked => asked < 2 && !heard.has(asked) ? (heard.add(asked), words[asked]) : undefined;
  let taken = 0;
  const s = studio([click(1), finish], { said, taken: asked => asked === 1 && taken++ === 0 });
  assert.equal(await runDive(s.host), 'Xong');
  assert.deepEqual(s.asked[0], ['The user says: Bỏ qua trang 2']);
  assert.deepEqual(s.log, []);
  const long = s.asked[1].slice(1, -1);
  assert.ok(long.length > 1 && long.every(step => step.startsWith('The user says: ') && step.length <= 300), 'the app takes 300 characters');
  assert.equal(long.map(step => step.slice(15)).join(''), words[1].trim());
  assert.match(s.asked[1].at(-1), /^The user took over/);
});

test('the next request starts with what became of the ones before', async () => {
  const s = studio([click(1), finish]);
  const earlier = [finishedRequest('Quét thoại', 'Đã quét\nxong.')];
  await runDive(s.host, earlier);
  assert.deepEqual(s.asked[0], ['Earlier request, finished: "Quét thoại". You told the user: "Đã quét xong."']);
  assert.equal(s.asked[1].length, 2);
  assert.equal(earlier.length, 1);
  for (const line of [finishedRequest('đ'.repeat(2000), 'đ'.repeat(4000)), brokenRequest('đ'.repeat(2000))]) assert.ok(line.length <= 300, 'the app takes 300 characters');
});

test('a question answered with a new request is not a refusal', async () => {
  let questions = 0, words;
  const s = studio([click(2), click(2), click(2), click(2), finish], { rules: { 'Xóa trang': 'confirm' },
    allow: () => ++questions === 4 || (words = 'Có, làm đi', 'spoke'), said: () => { const now = words; words = undefined; return now; } });
  assert.equal(await runDive(s.host), 'Xong', 'asking again after an answer is not being stuck');
  assert.match(s.asked[1][0], /not done, the user spoke instead of answering$/);
  assert.equal(s.asked[1][1], 'The user says: Có, làm đi');
  assert.equal(s.log.at(-1), 'click Xóa trang');
});

test('only a command said on its own acts at once', () => {
  for (const [text, command] of [['Dừng lại.', 'stop'], ['STOP!', 'stop'], ['Tạm dừng'.normalize('NFD'), 'pause'], ['Làm tiếp đi.', 'resume'],
    ['Không.', 'refuse'], ['Don\'t.', 'refuse'], ['Cho phép.', 'allow'], ['Dừng ở trang 3', undefined], ['Không xóa trang 2', undefined], ['', undefined]]) {
    assert.equal(spokenCommand(text), command, text);
  }
});

test('LilyDive gives up on repeats, on wrong answers and after its last step', async () => {
  await assert.rejects(runDive(studio([{ action: 'wait' }]).host), /stuck/);
  const endless = studio([click(1)]);
  await assert.rejects(runDive(endless.host), /steps/);
  assert.equal(endless.log.length, DIVE_STEPS);
  // The app takes at most 40 steps of 300 characters.
  assert.ok(endless.asked.every(steps => steps.length < 40 && steps.every(step => step.length <= 300)));
  await assert.rejects(runDive(studio([new Error('invalid')]).host), /invalid/);
  await assert.rejects(runDive(studio([new Error('login')]).host), /login/);
  assert.equal(await runDive(studio([new Error('invalid'), finish]).host), 'Xong');
});

test('a step is sent and accepted only in its exact form', async () => {
  const calls = [];
  let plan = click(3);
  const { requestAgentStep: request } = load(commands, { fetch: async (url, options) => {
    calls.push([url, JSON.parse(options.body)]);
    return Response.json({ plan, limits: null });
  } });
  const ask = (model = 'qwen3:8b', steps = ['wait']) => request('ollama', model, 'Quét thoại', '1 button "Quét"', steps, new AbortController().signal);
  assert.deepEqual(plain(await ask()), click(3));
  assert.deepEqual(calls, [['https://lilyzono-agent.localhost/dive',
    { provider: 'ollama', model: 'qwen3:8b', goal: 'Quét thoại', screen: '1 button "Quét"', steps: ['wait'] }]]);
  await ask(undefined, Array.from({ length: 43 }, (_, i) => `step ${i}`));
  assert.deepEqual([calls[1][1].steps.length, calls[1][1].steps[0], calls[1][1].steps.at(-1)], [40, 'step 3', 'step 42']);
  await ask(undefined, ['The user says: chỉ trang 2', ...Array.from({ length: 42 }, (_, i) => `step ${i}`)]);
  assert.deepEqual([calls[2][1].steps.length, ...calls[2][1].steps.slice(0, 2)], [40, 'The user says: chỉ trang 2', 'step 3']);
  await assert.rejects(ask('a/../b'), /invalid/);
  for (plan of [{ action: 'wait' }, finish, { action: 'write', target: 1, text: '' }, { action: 'choose', target: 1, text: 'Tiếng Anh' }]) {
    assert.deepEqual(plain(await ask()), plan);
  }
  for (plan of [{ action: 'click' }, { action: 'click', target: 1.5 }, { action: 'click', target: 1, text: 'x' }, { action: 'choose', target: 1, text: '' },
    { action: 'finish', text: ' ' }, { action: 'run', text: 'x' }, { action: 'detect' }, null]) await assert.rejects(ask(), /invalid/);
});
