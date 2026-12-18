const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { stripTypes } = require('../tools/strip_types.ts');

const source = stripTypes(resolve(__dirname, '../deploy/google-translate/Code.ts'));

function loadScript(translate) {
  const doPost = runInNewContext(`${source}\ndoPost`, {
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => 'secret' }) },
    ContentService: { createTextOutput: contents => ({ setMimeType: () => contents }), MimeType: { JSON: 'json' } },
    LanguageApp: { translate },
  });
  return (data) => {
    const contents = JSON.stringify({ token: 'secret', target: 'en', ...data });
    return JSON.parse(doPost({ postData: { contents, length: Buffer.byteLength(contents) } }));
  };
}

test('Apps Script uses one translation call for the page and restores the original region order', () => {
  let calls = 0;
  const request = loadScript((text, sourceLanguage, target, options) => {
    calls++;
    assert.equal(text, '<p id="lilyzono-0">右 &amp; &lt;左&gt;</p><p id="lilyzono-1">さよなら</p>');
    assert.equal(sourceLanguage, 'ja');
    assert.equal(target, 'en');
    assert.equal(options.contentType, 'html');
    return '<p class="translated" id="lilyzono-1">Goodbye</p><p id="lilyzono-0"><span>Right &amp; &lt;left&gt;</span></p>';
  });
  assert.deepEqual(request({ page: ['右 & <左>', 'さよなら'] }), { translations: ['Right & <left>', 'Goodbye'] });
  assert.equal(calls, 1);
});

test('Apps Script preserves legacy translation and rejects incomplete page translations', () => {
  const calledWith = [];
  const request = loadScript((text, _source, target) => {
    calledWith.push(target);
    return target === 'vi' ? 'Chào' : '<p id="lilyzono-0">Only the first region</p>';
  });
  assert.deepEqual(request({ target: 'vi', segments: ['こんにちは', 'こんにちは'] }), { translations: ['Chào', 'Chào'] });
  assert.deepEqual(request({ page: ['先', '次'] }), { error: 'unavailable' });
  assert.deepEqual(request({ token: 'wrong', page: ['先'] }), { error: 'unauthorized' });
  assert.deepEqual(calledWith, ['vi', 'en']);
});
