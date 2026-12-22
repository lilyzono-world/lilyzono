const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const load = (src, globals = {}) => runInNewContext(`${src}\nfrontend;`, { AbortSignal, AbortController, Error, ...globals });
const { runDive, brokenRequest, finishedRequest, namedControl, spokenCommand, DIVE_STEPS } = load(bundleFrontend('export * from "./editor/lily-dive-run.js";'));
const commands = bundleFrontend('export * from "./editor/agent-commands.js";');
const plain = value => JSON.parse(JSON.stringify(value));

/** Studio with a few buttons, where `answers` are the steps the model names in turn, one or several at a time. */
function studio(answers, { rules = {}, allow = () => true, taken = () => false, said = () => undefined, act = () => undefined, stale = () => false } = {}) {
  const log = [], asked = [], waits = [];
  let state = 0;
  const names = ['Quét thoại', 'Xóa trang', 'API key'];
  const host = {
    look() {
      const controls = new Map(names.map((name, i) => [i + 1, { kind: 'button', name, rule: () => rules[name] ?? 'free', stale: () => stale(name) }]));
      return { text: `state ${state}`, controls };
    },
    async ask(screen, steps) {
      asked.push([...steps]);
      const answer = answers[Math.min(asked.length, answers.length) - 1];
      if (answer instanceof Error) throw answer;
      return [answer].flat();
    },
    async ready() { return taken(asked.length); },
    said: () => said(asked.length),
    async allow(control, step) { log.push(`ask ${control.name}`); return allow(control, step); },
    async act(control, step) { log.push(`${step.action} ${control.name}`); const problem = act(control, step); if (problem !== 'nothing') state++; return problem === 'nothing' ? undefined : problem; },
    async settle(patient) { waits.push(!!patient); },
  };
  return { host, log, asked, waits };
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

test('several steps of one answer are done in order, and the model is asked again after them', async () => {
  const s = studio([[click(1), { action: 'write', target: 2, text: 'một' }, click(1)], [click(2), finish]]);
  assert.equal(await runDive(s.host), 'Xong');
  assert.deepEqual(s.log, ['click Quét thoại', 'write Xóa trang', 'click Quét thoại', 'click Xóa trang']);
  assert.equal(s.asked.length, 2, 'the finish of an answer counts once the steps before it are done');
  assert.deepEqual(s.asked[1], ['click "Quét thoại": done', 'write "Xóa trang" with "một": done', 'click "Quét thoại": done']);
});

test('the rest of an answer is dropped after a step that was not done', async () => {
  const rules = {}, gone = new Set();
  let words;
  const cases = {
    'a problem': [{ act: () => 'this is not a list' }, /: this is not a list$/],
    'nothing changed': [{ act: () => 'nothing' }, /nothing on the screen changed$/],
    refused: [{ rules: { 'Quét thoại': 'confirm' }, allow: () => false }, /the user refused this$/],
    spoke: [{ rules: { 'Quét thoại': 'confirm' }, allow: () => { words = 'Khoan'; return 'spoke'; }, said: () => { const now = words; words = undefined; return now; } }, /spoke instead of answering$/],
    gone: [{ rules: { 'Quét thoại': 'never' } }, /^click 1: there is no such control/],
    stale: [{ stale: name => name === 'Quét thoại' }, /not done, the control has changed$/],
  };
  for (const [name, [options, note]] of Object.entries(cases)) {
    const s = studio([[click(1), click(2), { action: 'finish', text: 'Sớm quá' }], finish], options);
    assert.equal(await runDive(s.host), 'Xong', name);
    assert.ok(!s.log.includes('click Xóa trang'), name);
    assert.match(s.asked[1][0], note, name);
  }
  // Taken over, or spoken to, between two steps.
  let ready = 0;
  const taken = studio([[click(1), click(2), finish], finish], { taken: () => ++ready === 3 });
  await runDive(taken.host);
  assert.deepEqual(taken.log, ['click Quét thoại']);
  assert.match(taken.asked[1][1], /^The user took over/);
  let calls = 0;
  const spoken = studio([[click(1), click(2), finish], finish], { said: () => ++calls === 3 ? 'Thôi trang 2' : undefined });
  await runDive(spoken.host);
  assert.deepEqual(spoken.log, ['click Quét thoại']);
  assert.equal(spoken.asked[1][1], 'The user says: Thôi trang 2');
  // The first step changed what holds for the second one.
  const stricter = rule => studio([[click(1), click(2), finish], finish], { rules, allow: () => false, act: () => { if (rule) rules['Xóa trang'] = rule; else gone.add('Xóa trang'); }, stale: item => gone.has(item) });
  const asks = stricter('confirm');
  await runDive(asks.host);
  assert.deepEqual(asks.log, ['click Quét thoại', 'ask Xóa trang']);
  rules['Xóa trang'] = 'free';
  const never = stricter('never');
  await runDive(never.host);
  assert.deepEqual(never.log, ['click Quét thoại']);
  assert.match(never.asked[1][1], /no such control/);
  rules['Xóa trang'] = 'free';
  const away = stricter();
  await runDive(away.host);
  assert.deepEqual(away.log, ['click Quét thoại']);
  assert.match(away.asked[1][1], /not done, the control has changed$/);
});

test('LilyDive waits longer when a step seems to have done nothing, and when the model waits', async () => {
  const s = studio([click(1), [click(1), { action: 'wait' }], finish], { act: (_, { target }) => s.asked.length === 1 ? 'nothing' : undefined });
  await runDive(s.host);
  assert.deepEqual(s.waits, [false, true, false, true]);
});

test('a request that only names a button needs no model', () => {
  const control = (name, rule = 'free', kind = 'button', on = false) => ({ kind, name, on, rule: () => rule, stale: () => false });
  const screen = [control('Quét thoại'), control('Xóa chữ'), control('+ Thêm ảnh', 'confirm'), control('Cấu hình', 'free', 'tab', true), control('So sánh'), control('So sánh'),
    control('Lớp Mask', 'free', 'button', true), control('Trợ giúp', 'free', 'menu'), control('Mở LZP'), control('LZP'), control('Trang 02'), control('×')];
  const named = (text, onlyThisPage = true) => namedControl(text, screen, onlyThisPage)?.name;
  for (const [text, name] of [['Quét thoại', 'Quét thoại'], ['Hãy quét thoại trang này đi.', 'Quét thoại'], ['xoá chữ nhé', 'Xóa chữ'], ['Mở tab cấu hình', 'Cấu hình'],
    ['Chuyển sang CẤU HÌNH'.normalize('NFD'), 'Cấu hình'], ['Giúp tôi bấm nút xóa chữ', 'Xóa chữ'], ['Please open the cấu hình tab', 'Cấu hình']]) assert.equal(named(text), name, text);
  for (const text of ['Không xóa chữ', 'Đừng quét thoại', 'Xóa chữ trang 2', 'Quét thoại rồi xóa chữ', 'Quét thoại không', 'So sánh', 'Thêm ảnh', 'Lớp Mask', 'Mở trợ giúp', 'Mở LZP',
    'Mở', 'Trang này', 'Đi', '', '×', 'Trang 2', `${'mở '.repeat(100)}cấu hình`]) assert.equal(named(text), undefined, text);
  assert.equal(named('Quét thoại trang này', false), undefined, 'the button works on all pages now');
  assert.equal(named('Quét thoại', false), 'Quét thoại');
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

test('a menu may be opened again for each of its items, but not for the same ones', async () => {
  /** The first button opens a menu, and any other step closes it. */
  const menu = answers => {
    let open = false;
    const s = studio(answers, { act: (_, { target }) => { open = target === 1; } });
    const { look } = s.host;
    s.host.look = () => ({ ...look(), text: open ? 'open' : 'closed' });
    return s;
  };
  const other = { action: 'choose', target: 2, text: 'PDF' };
  assert.equal(await runDive(menu([click(1), click(2), click(1), click(3), click(1), other, finish]).host), 'Xong');
  const round = menu([...Array(DIVE_STEPS)].map((_, i) => click(i % 2 + 1)));
  await assert.rejects(runDive(round.host), /stuck/);
  assert.equal(round.log.length, 5);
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
  const threes = studio([[click(1), click(1), click(2)]]);
  await assert.rejects(runDive(threes.host), /steps/);
  assert.deepEqual([threes.log.length, threes.asked.length], [DIVE_STEPS, Math.ceil(DIVE_STEPS / 3)], 'each step counts');
  await assert.rejects(runDive(studio([[click(1), click(2)]], { act: (_, { target }) => target === 2 ? 'nothing' : undefined }).host), /steps/, 'another screen each time');
  const stuck = studio([[click(1), click(2)]], { act: () => 'nothing' });
  await assert.rejects(runDive(stuck.host), /stuck/);
  assert.equal(stuck.log.length, 2);
  // The app takes at most 40 steps of 300 characters.
  assert.ok(endless.asked.every(steps => steps.length < 40 && steps.every(step => step.length <= 300)));
  await assert.rejects(runDive(studio([new Error('invalid')]).host), /invalid/);
  await assert.rejects(runDive(studio([new Error('login')]).host), /login/);
  assert.equal(await runDive(studio([new Error('invalid'), finish]).host), 'Xong');
});

test('a step is sent and accepted only in its exact form', async () => {
  const calls = [];
  let steps = [click(3)];
  let plan;
  const { requestAgentSteps: request } = load(commands, { fetch: async (url, options) => {
    calls.push([url, JSON.parse(options.body)]);
    return Response.json({ plan: plan ?? { steps }, limits: null });
  } });
  const ask = (model = 'qwen3:8b', before = ['wait']) => request('ollama', model, 'Quét thoại', '1 button "Quét"', before, new AbortController().signal);
  assert.deepEqual(plain(await ask()), [click(3)]);
  assert.deepEqual(calls, [['https://lilyzono-agent.localhost/dive',
    { provider: 'ollama', model: 'qwen3:8b', goal: 'Quét thoại', screen: '1 button "Quét"', steps: ['wait'] }]]);
  await ask(undefined, Array.from({ length: 43 }, (_, i) => `step ${i}`));
  assert.deepEqual([calls[1][1].steps.length, calls[1][1].steps[0], calls[1][1].steps.at(-1)], [40, 'step 3', 'step 42']);
  await ask(undefined, ['The user says: chỉ trang 2', ...Array.from({ length: 42 }, (_, i) => `step ${i}`)]);
  assert.deepEqual([calls[2][1].steps.length, ...calls[2][1].steps.slice(0, 2)], [40, 'The user says: chỉ trang 2', 'step 3']);
  await assert.rejects(ask('a/../b'), /invalid/);
  const write = { action: 'write', target: 1, text: '' }, choose = { action: 'choose', target: 1, text: 'Tiếng Anh' }, wait = { action: 'wait' };
  for (steps of [[wait], [finish], [write], [choose], [click(1), write, finish], [click(1), wait]]) assert.deepEqual(plain(await ask()), steps);
  for (const step of [{ action: 'click' }, { action: 'click', target: 1.5 }, { action: 'click', target: 1, text: 'x' }, { action: 'choose', target: 1, text: '' },
    { action: 'finish', text: ' ' }, { action: 'run', text: 'x' }, { action: 'detect' }, null]) {
    for (steps of [[step], [click(1), step]]) await assert.rejects(ask(), /invalid/);
  }
  for (steps of [[], [click(1), click(2), click(3), click(4)], [wait, click(1)], [finish, click(1)], [finish, finish], click(1), 'x']) await assert.rejects(ask(), /invalid/);
  for (plan of [click(3), { steps: [click(3)], more: 1 }, [click(3)], null].map(value => value ?? 'null')) await assert.rejects(ask(), /invalid/);
});
