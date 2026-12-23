const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadFrontend } = require('../helpers/frontend-harness.cts');
const { VIETNAMESE, literals, rustErrors, studioStrings } = require('../helpers/ui-strings.cts');

const pages = join(__dirname, '../../frontend/pages');

/** Studio in English, over the given localStorage and system languages. */
function studio({ stored = {}, languages } = {}) {
  const localStorage = { ...stored };
  Object.defineProperties(localStorage, {
    getItem: { value: key => localStorage[key] ?? null },
    setItem: { value: (key, value) => { localStorage[key] = String(value); } },
  });
  const { app, fields } = loadFrontend({ Event, localStorage, navigator: { languages } });
  const root = { documentElement: { dataset: {} }, querySelectorAll: () => [] };
  return { app, fields, localStorage, root };
}

function english() {
  const { app, root } = studio();
  app.setUiLanguage('en', root);
  return app;
}

test('a quote in a comment is not the start of a text', () => {
  const code = `send({ // the core's turns\n  text: 'một', /* it's */ url: "https://x/y" }, /'"/u, a / b);`;
  assert.deepEqual(literals(code).map(({ text }) => text), ['một', 'https://x/y']);
});

// Text that is Vietnamese on purpose, or is never shown.
const NOT_TRANSLATED = [
  { file: 'frontend/messages-en.ts', text: /./u }, // the table itself
  { file: 'frontend/i18n.ts', text: /^Chuyển giao diện sang Tiếng Việt$/u }, // offers Vietnamese to whoever reads it
  { file: 'frontend/editor/dialogue-inspector.ts', text: /^Gái Băng$/u }, // name of a font collection
  { file: 'frontend/lettering/preset-fonts.ts', text: /^(?:ÁáẢảÃãẠạĂăĐđ|Á)$/u }, // letters a font is tested with
  { file: 'frontend/translation/providers.ts', text: /^Google Dịch trả lỗi HTTP $/u }, // compared with an error, not shown
  { file: 'frontend/translation/pronoun-memory.ts', text: /^\S+ – \S+(?: \S+)?$/u }, // pairs of Vietnamese pronouns
  { file: 'frontend/lily-dive/lily-dive-run.ts', text: /^\p{Ll}[\p{Ll} ]*$/u }, // words the user may say to LilyDive
  // Instructions to a translation model.
  { file: 'frontend/editor/dialogue-inspector.ts', text: /^BẮT BUỘC dịch lại/u },
  { file: 'frontend/translation/api-key.ts', text: /\[Correction\]/u },
  { file: 'frontend/translation/index-page.ts', text: /^(?:Lần dịch trước bị sai ngôn ngữ|KHÔNG lặp từ|Không lặp lại câu thoại từ trang trước)/u },
];
// These files keep both languages side by side in their own tables.
const BILINGUAL = /^frontend\/(?:onboarding|batch\/batch|editor\/(?:desk-menus|find-replace|studio-pages|studio-panel)|quality\/quality|translation\/(?:glossary|series-memory))\.ts$/u;
// `t('key', '…')`, `tf('key', '…')` and tables that pair a key with its Vietnamese.
const KEYED = /"((?:[a-z]\w*)(?:\.\w+)+)",\s*(?:(?:viLabel|text):\s*)?$/u;
// app-shell.ts: `offer: ['Offer', '…']` under `key: 'appShell.cuda'`.
const PACK_KEYED = /key: "(appShell\.\w+)"(?:(?!key: ")[^])*\["([A-Z]\w*)",\s*$/u;
// agent.ts: `report('working', '…')`. It and native-agent.ts: a table of errors by code.
const AGENT_REPORT = /\breport\("(\w+)",\s*$/u;
const AGENT_ERROR = /\bconst (?:errors|chatGptProblems) = \{(?:(?!\n\};)[^])*\b(\w+): $/u;

function keyOf(file, before) {
  if (file === 'frontend/agent/agent.ts') {
    const report = AGENT_REPORT.exec(before)?.[1];
    if (report) return `dyn.agent.${report}`;
  }
  if (/\/(?:native-)?agent\.ts$/u.test(file)) {
    const error = AGENT_ERROR.exec(before)?.[1];
    if (error) return `dyn.agent.error.${error}`;
  }
  return KEYED.exec(before)?.[1] ?? PACK_KEYED.exec(before)?.slice(1).join('');
}

test('every Vietnamese text in Studio has an English version', () => {
  const app = english();
  const strings = studioStrings()
    .filter(({ file, text }) => !BILINGUAL.test(file) && !NOT_TRANSLATED.some(entry => entry.file === file && entry.text.test(text)))
    .map(({ text, before, file }) => ({ text, file, key: keyOf(file, before) }));
  const keyed = new Set(strings.filter(({ key }) => key).map(({ text, file }) => `${file} ${text}`));
  assert.ok(keyed.size > 200, `Expected the scan to find the keyed texts, found ${keyed.size}`);
  assert.deepEqual(strings
    .filter(({ text, file, key }) => key
      ? !Object.hasOwn(app.EN_UI_STRINGS, key)
      : !keyed.has(`${file} ${text}`) && VIETNAMESE.test(app.localize(text)))
    .map(({ text, file, key }) => `${file}: ${key ?? ''} ${text}`), []);
});

test('every error from the Rust core has an English version', () => {
  const app = english();
  const errors = rustErrors();
  assert.ok(errors.length > 20, `Expected the scan to find the errors, found ${errors.length}`);
  assert.deepEqual(errors
    .filter(({ text }) => VIETNAMESE.test(app.localize(text)))
    .map(({ text, file }) => `${file}: ${text}`), []);
});

test('the English texts hold no Vietnamese', () => {
  const { EN_UI_STRINGS, EN_MESSAGES } = english();
  const left = Object.entries({ ...EN_UI_STRINGS, ...EN_MESSAGES })
    // Page headings and pronouns a Vietnamese translation file really contains.
    .filter(([, text]) => VIETNAMESE.test(text.replace(/[“"][^”"]*[”"]/gu, '')));
  assert.deepEqual(left, []);
});

test('every Vietnamese text in the markup has an English version', () => {
  const { EN_UI_STRINGS, EN_MESSAGES } = english();
  const missing = [];
  const files = readdirSync(pages, { recursive: true }).filter(name => name.endsWith('.html'));
  for (const file of files) {
    const html = readFileSync(join(pages, file), 'utf8').replace(/<!--[^]*?-->/gu, '');
    for (const [, tag, attributes, text] of html.matchAll(/<(\/?[a-z][a-z0-9]*)\b([^>]*)>([^<]*)/giu)) {
      const check = (vi, attribute) => {
        if (!VIETNAMESE.test(vi)) return;
        const key = new RegExp(`\\s${attribute}(?:="([^"]*)")?(?=[\\s/]|$)`, 'u').exec(attributes);
        const known = key && (key[1] ? Object.hasOwn(EN_UI_STRINGS, key[1]) : Object.hasOwn(EN_MESSAGES, vi));
        if (!known) missing.push(`${file}: <${tag}> ${attribute} ${vi.trim()}`);
      };
      const unescaped = value => value.replaceAll('&amp;', '&').replaceAll('&quot;', '"');
      if (tag !== 'title' && text.trim() !== 'Tiếng Việt') check(unescaped(text), 'data-i18n');
      for (const [name, attribute] of [['title', 'data-i18n-title'], ['aria-label', 'data-i18n-aria'], ['placeholder', 'data-i18n-placeholder']]) {
        check(unescaped(new RegExp(`\\s${name}="([^"]*)"`, 'u').exec(attributes)?.[1] ?? ''), attribute);
      }
    }
  }
  assert.deepEqual(missing, []);
});

test('localize translates finished messages, the parts filled into them, and nothing else', () => {
  const { app, root } = studio();
  assert.equal(app.localize('Trang trước'), 'Trang trước');
  app.setUiLanguage('en', root);
  assert.equal(app.localize('Trang trước'), 'Previous page');
  assert.equal(app.localize('Đang nạp Index-Translate 9B vào bộ nhớ thiết bị…'), 'Loading Index-Translate 9B into memory…');
  // The longer template wins over the one it contains.
  assert.equal(app.localize('Đang nạp JVR 7 Lite trên CPU vào bộ nhớ thiết bị…'), 'Loading JVR 7 Lite into memory for the CPU…');
  assert.equal(app.localize('Vùng 3 · Đã xóa chữ · Đã khóa'), 'Region 3 · Text removed · Locked');
  // A name in the message is left alone, whatever it contains.
  assert.equal(app.localize('Tệp không đầy đủ: $1 (.*) chương.zip'), 'Incomplete file: $1 (.*) chương.zip');
  assert.equal(app.localize('chương 12.zip'), 'chương 12.zip');
});

test('without a saved choice the interface follows the system, except for whoever used Lilyzono before', () => {
  const start = options => {
    const { app, root, localStorage } = studio(options);
    app.setupUiLanguageToggle(root);
    return [app.getUiLanguage(), localStorage['lilyzono.ui.lang']];
  };
  assert.deepEqual(start({ languages: ['en-US', 'en'] }), ['en', 'en']);
  assert.deepEqual(start({ languages: ['vi-VN', 'en'] }), ['vi', 'vi']);
  // Vietnamese as a second language of the system is still someone who reads it.
  assert.deepEqual(start({ languages: ['en-US', 'vi'] }), ['vi', 'vi']);
  assert.deepEqual(start({ languages: ['vi'], stored: { 'lilyzono.ui.lang': 'en' } }), ['en', 'en']);
  assert.deepEqual(start({ languages: ['en-US'], stored: { 'lilyzono.guide.seen': '1' } }), ['vi', 'vi']);
  assert.deepEqual(start({ languages: ['en-US'], stored: { lilyzono_theme: 'light' } }), ['vi', 'vi']);
});

test('a first run in English also translates into English', () => {
  const target = options => {
    const { app, fields, root } = studio(options);
    const select = { value: 'vi', options: [{ value: 'vi' }, { value: 'en' }], addEventListener() {} };
    fields.set('free-target', select);
    app.setupUiLanguageToggle(root);
    app.setupTranslationSettings();
    return select.value;
  };
  assert.equal(target({ languages: ['en-US'] }), 'en');
  assert.equal(target({ languages: ['vi-VN'] }), 'vi');
  // An English interface chosen earlier says nothing about the comics.
  assert.equal(target({ languages: ['en-US'], stored: { 'lilyzono.ui.lang': 'en' } }), 'vi');
});

test('the language to translate into follows the interface until the user picks one', () => {
  const start = options => {
    const { app, fields, root } = studio(options);
    const changed = [];
    const select = { value: 'vi', options: ['vi', 'en', 'fr'].map(value => ({ value })), addEventListener: (_type, fn) => changed.push(fn) };
    fields.set('free-target', select);
    app.setupUiLanguageToggle(root);
    app.setupTranslationSettings();
    return { select, speak: language => { app.setUiLanguage(language, root); return select.value; },
      pick: language => { select.value = language; changed.forEach(fn => fn()); } };
  };
  const first = start({ languages: ['en-US'] });
  assert.equal(first.select.value, 'en');
  assert.equal(first.speak('vi'), 'vi');
  first.select.disabled = true;
  assert.equal(first.speak('en'), 'vi', 'not in the middle of a translation');
  first.select.disabled = false;
  first.pick('fr');
  assert.equal(first.speak('en'), 'fr');
  const before = start({ languages: ['en-US'], stored: { 'lilyzono.ui.lang': 'vi' } });
  assert.equal(before.speak('en'), 'vi', 'whoever used Lilyzono before keeps their setting');
});
