const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const code = bundleFrontend(`export * from './translation/pinned-fetch.js';`) + '\nfrontend';
const pinned = 'https://huggingface.co/owner/ocr/resolve/abc123/tokenizer_config.json';

function setup(saved: string[], online = true) {
  const asked: { url: string; init: unknown }[] = [];
  const api = runInNewContext(code, {
    AbortController, setTimeout, clearTimeout,
    caches: { open: async (name: string) => ({
      match: async (url: string) => name === 'models' && saved.includes(url) ? new Response('saved') : undefined,
    }) },
    fetch: async (url: unknown, init: unknown) => {
      asked.push({ url: String(url), init });
      if (!online) throw new TypeError('Failed to fetch');
      return new Response('network');
    },
  });
  return { asked, get: api.pinnedFetch('owner/ocr', 'abc123', 'models') };
}

test('a request for main is answered from the pinned files without a connection', async () => {
  const { asked, get } = setup([pinned], false);
  const response = await get('https://huggingface.co/owner/ocr/resolve/main/tokenizer_config.json');
  assert.equal(await response.text(), 'saved');
  assert.equal(asked.length, 0);
});

test('a request for main downloads the pinned revision when nothing is saved', async () => {
  const { asked, get } = setup([]);
  const init = { headers: { Range: 'bytes=0-0' } };
  await get('https://huggingface.co/owner/ocr/resolve/main/tokenizer_config.json', init);
  assert.deepEqual(asked.map(({ url, init }) => ({ url, headers: (init as RequestInit).headers })), [{ url: pinned, headers: init.headers }]);
});

test('other requests pass through unchanged', async () => {
  const { asked, get } = setup([pinned]);
  const urls = [pinned, 'https://huggingface.co/other/ocr/resolve/main/tokenizer_config.json'];
  for (const url of urls) await get(url);
  assert.deepEqual(asked.map(request => request.url), urls);
});
