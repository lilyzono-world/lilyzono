const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');
const { balanceMangaVi } = runInNewContext(bundleFrontend(`export { balanceMangaVi } from './local-typeset/manga-vi.js'`) + ';frontend');
const width = text => Array.from(text).length;

test('Manga Việt keeps phrases together within the fitted row budget', () => {
  const input = ['CÔ ẤY SẴN', 'SÀNG TỪ', 'BỎ TẤT', 'CẢ'];
  const output = balanceMangaVi(input.join(' '), input, width, 10);
  assert.deepEqual([...output], ['CÔ ẤY', 'SẴN SÀNG', 'TỪ BỎ', 'TẤT CẢ']);
  assert.equal(output.join(' '), input.join(' '));
  assert.ok(output.every(line => width(line) <= 10));
});

test('Manga Việt leaves explicit line breaks, hyphenation and unfit input alone', () => {
  const lines = ['TỪ BỎ', 'TẤT CẢ'];
  for (const text of ['TỪ BỎ\nTẤT CẢ', 'TỪ BỎ\r\nTẤT CẢ', 'TỪ BỎ TẤT-CẢ']) {
    assert.equal(balanceMangaVi(text, lines, width, 14), lines);
  }
  assert.equal(balanceMangaVi(lines.join(' '), lines, width, 2), lines);
});


test('Manga Việt keeps a short edge and never expands across a narrow band', () => {
  const input = ['HỰ... SAO', 'NGƯỜI MÌNH', 'LẠI NÓNG', 'BỪNG LÊN', 'THẾ NÀY...'];
  const bands = [9, 13, 14, 12, 10];
  const result = balanceMangaVi(input.join(' '), input, width, 14, bands);
  assert.ok(result.every((line, i) => width(line) <= bands[i]));
  assert.ok(result.some(line => line.includes('NÓNG BỪNG')));
  assert.equal(result.join(' '), input.join(' '));
  assert.equal(balanceMangaVi(input.join(' '), input, width, 14, [9, 12]), input);
});
