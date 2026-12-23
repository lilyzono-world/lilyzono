const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('../helpers/bundle-frontend.cts');

const bundle = bundleFrontend(`
  export { readApiKeyConfigFromDom, setupSharedTranslationSettings } from './editor/shared-settings.js';
`);

function storage() {
  const data = new Map();
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
  };
}

function settings(localStorage = storage(), sessionStorage = storage()) {
  const fields = new Map(), heard = new Map();
  function field(id) {
    if (!fields.has(id)) fields.set(id, {
      value: '',
      addEventListener(type, handler) { this[type] = handler; },
      replaceChildren(...options) { this.options = options; },
    });
    return fields.get(id);
  }
  const app = runInNewContext(`${bundle}\nfrontend;`, {
    URL, TextDecoder, TextEncoder, localStorage, sessionStorage,
    document: { getElementById: field, addEventListener(type, handler) { heard.set(type, handler); }, dispatchEvent: event => heard.get(event.type)?.(event) },
    Option: class { constructor(text, value) { Object.assign(this, { text, value }); } }, Event,
  });
  field('api-provider').value = 'gemini';
  app.setupSharedTranslationSettings();
  const timeout = field('api-timeout');
  return {
    field, timeout, localStorage, tell: type => heard.get(type)(), read: app.readApiKeyConfigFromDom,
    saved: () => JSON.parse(localStorage.getItem('lilyzono.api.config')),
    reload: () => settings(localStorage, sessionStorage),
    input(id, value) { field(id).value = value; field(id).input(); },
    select(provider) { field('api-provider').value = provider; field('api-provider').change(); },
  };
}

test('blank timeouts track the provider and custom endpoint; overrides survive reload and can be cleared', () => {
  const ui = settings();
  assert.equal(ui.timeout.placeholder, '180');
  ui.input('api-key', 'test');
  assert.equal(ui.read().timeoutSeconds, undefined);
  ui.input('api-timeout', '30');
  ui.select('custom');
  assert.equal(ui.timeout.value, '');
  ui.input('api-base-url', 'https://example.org/v1');
  assert.equal(ui.timeout.placeholder, '180');
  ui.input('api-base-url', 'http://localhost:8080/v1');
  assert.equal(ui.timeout.placeholder, '600');
  ui.input('api-timeout', '1800');
  const restored = ui.reload();
  assert.equal(restored.timeout.value, '1800');
  restored.select('gemini');
  assert.equal(restored.read().timeoutSeconds, 30);
  restored.input('api-timeout', '');
  assert.equal(restored.saved().timeoutSeconds, undefined);
  assert.equal(restored.saved().profiles.gemini.timeoutSeconds, undefined);
  assert.equal(restored.reload().timeout.value, '');
});

test('invalid edits are visible and rejected without overwriting the last valid timeout', () => {
  const ui = settings();
  ui.input('api-key', 'test');
  ui.input('api-timeout', '240');
  for (const value of ['29', '1801', '30.5', '']) {
    ui.timeout.validity = { badInput: value === '' };
    ui.input('api-timeout', value);
    assert.equal(ui.timeout.ariaInvalid, 'true');
    assert.equal(ui.field('api-timeout-error').hidden, false);
    assert.throws(ui.read, /30.*1800/);
    assert.equal(ui.saved().timeoutSeconds, 240);
  }
  ui.timeout.validity = { badInput: false };
  ui.select('custom');
  assert.equal(ui.field('api-timeout-error').hidden, true);
  ui.select('gemini');
  assert.equal(ui.read().timeoutSeconds, 240);
});

test('session-only keys stay out of local storage while both provider timeouts persist', () => {
  const local = storage();
  const ui = settings(local);
  ui.field('api-key-session-only').checked = true;
  ui.field('api-key-session-only').change();
  ui.input('api-key', 'fixture-one');
  ui.input('api-timeout', '120');
  ui.select('openai');
  ui.input('api-key', 'fixture-two');
  ui.input('api-timeout', '330');
  assert.doesNotMatch(JSON.stringify(ui.saved()), /apiKey|fixture-/);
  const restored = ui.reload();
  assert.equal(restored.read().timeoutSeconds, 330);
  restored.select('gemini');
  assert.equal(restored.read().timeoutSeconds, 120);
  const newSession = settings(local);
  assert.equal(newSession.field('api-key').value, '');
  assert.equal(newSession.timeout.value, '120');
  newSession.select('openai');
  assert.equal(newSession.field('api-key').value, '');
  assert.equal(newSession.timeout.value, '330');
});

test('retired models in every saved profile are upgraded when settings load', () => {
  const local = storage();
  local.setItem('lilyzono.api.config', JSON.stringify({
    provider: 'claude', apiKey: 'fixture', model: 'claude-sonnet-4-20250514',
    profiles: {
      claude: { apiKey: 'fixture', model: 'claude-sonnet-4-20250514' },
      groq: { apiKey: 'fixture', model: 'llama-3.3-70b-versatile' },
      custom: { model: 'gpt-4o-mini', baseUrl: 'http://localhost:8080/v1' },
    },
  }));
  const ui = settings(local);
  assert.equal(ui.read().model, 'claude-sonnet-5-6');
  assert.equal(ui.saved().model, 'claude-sonnet-5-6');
  assert.equal(ui.saved().profiles.groq.model, 'openai/gpt-oss-120b');
  assert.equal(ui.saved().profiles.custom.model, 'gpt-4o-mini');
});

test('ChatGPT needs a sign-in instead of a key, and offers only the models of the plan', () => {
  const app = settings();
  const hidden = () => ['api-key-steps', 'api-key-field', 'api-key-privacy', 'api-get-key', 'api-chatgpt', 'api-chatgpt-sign-in'].map(id => !!app.field(id).hidden);
  assert.deepEqual(hidden().slice(0, 5), [false, false, false, false, true]);
  app.input('api-key', 'synthetic-gemini');
  app.select('chatgpt');
  assert.deepEqual(hidden(), [true, true, true, true, false, false]);
  assert.deepEqual([app.field('api-model').options.length, app.field('api-key').value, app.timeout.placeholder], [0, '', '180']);
  assert.throws(() => app.read(), /Tiếp tục với ChatGPT/);
  const sign = models => {
    if (models) app.localStorage.setItem('lilyzono.chatgpt.models', JSON.stringify(models));
    else app.localStorage.removeItem('lilyzono.chatgpt.models');
    app.tell('chatgptmodelschange');
  };
  sign([{ id: 'gpt-listed', label: 'Listed' }, { id: 'gpt-small', label: 'Small' }]);
  assert.deepEqual(app.field('api-model').options.map(option => option.value), ['gpt-listed', 'gpt-small'], 'no other model can be typed in');
  assert.equal(hidden().at(-1), true);
  assert.equal(app.read().model, 'gpt-listed');
  app.field('api-model').value = 'gpt-small';
  app.field('api-model').change();
  // The choice is there again after signing out and in, and after opening the app anew.
  sign();
  assert.equal(hidden().at(-1), false);
  sign([{ id: 'gpt-listed', label: 'Listed' }, { id: 'gpt-small', label: 'Small' }]);
  assert.equal(app.reload().read().model, 'gpt-small');
  app.select('gemini');
  assert.deepEqual([app.read().apiKey, app.field('api-key-field').hidden], ['synthetic-gemini', false]);
});
