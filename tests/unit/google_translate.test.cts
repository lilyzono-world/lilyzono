const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('../helpers/bundle-frontend.cts');

const bundle = bundleFrontend(
  "export { translateWithGoogle } from './translation/providers.js';",
  ['../i18n.js', '../page-worker/japanese-page.js', '../cleanup/cleanup-version.js', '../core/wasm.js'],
);

function load(fetch) {
  const { translateWithGoogle } = runInNewContext(bundle + ';frontend', {
    fetch, URL, URLSearchParams, AbortSignal, Error, TypeError,
    setTimeout: go => go(),
    require: name => (name === '../i18n.js' ? { t: key => key } : {}),
  });
  return translateWithGoogle;
}
const regions = words => words.map(ja => ({ ja }));
const reply = query => Response.json([[[`[${query}]`, query]]]);
const progress = () => {};

test('every region is translated in order, and a retry asks only for the rest', async () => {
  const asked = [];
  const translations = new Map();
  let broken = true;
  const translate = load(async url => {
    const query = url.searchParams.get('q');
    asked.push(query);
    if (query !== '三' || !broken) return reply(query);
    // Refused only once the first answer is in, whatever the order of the two requests.
    while (!translations.has(0)) await new Promise(resolve => setImmediate(resolve));
    return new Response('', { status: 403 });
  });
  const options = { target: 'vi', progress, translations };
  await assert.rejects(translate(regions(['一', ' ', '三']), options), /HTTP 403/);
  broken = false;
  const entries = await translate(regions(['一', ' ', '三']), options);
  assert.deepEqual(Array.from(entries, entry => entry.translation), ['[一]', '', '[三]']);
  assert.deepEqual(asked, ['一', '三', '三']);
});

test('no region is asked for after the caller cancels', async () => {
  const controller = new AbortController();
  let sent = 0;
  const translate = load(async url => {
    if (++sent === 4) controller.abort(new Error('scrolled on'));
    return reply(url.searchParams.get('q'));
  });
  await assert.rejects(translate(regions([...'一二三四五六七八']), { target: 'vi', progress, signal: controller.signal }), /scrolled on/);
  assert.equal(sent, 4);
});

test('a connection Google refuses is explained instead of passed on as it is', async () => {
  let sent = 0;
  const translate = load(async () => { sent++; throw new TypeError('Failed to fetch'); });
  await assert.rejects(translate(regions(['一']), { target: 'vi', progress }), /google\.unreachable/);
  assert.equal(sent, 3);
});
