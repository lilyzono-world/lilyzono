const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const bundle = bundleFrontend(
  "export { translateWithGoogle } from './local-typeset/providers.js';",
  ['../i18n.js', '../translation/japanese-page.js', './cleanup-version.js', './wasm.js'],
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
  let broken = true;
  const translate = load(async url => {
    const query = url.searchParams.get('q');
    asked.push(query);
    return query === '三' && broken ? new Response('', { status: 403 }) : reply(query);
  });
  const translations = new Map();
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
