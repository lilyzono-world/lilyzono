const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { test } = require('node:test');

const tool = resolve(__dirname, '../../tools/changelog.ts');
const heading = '# Release history\n\n';
const previous = '## [v0.9.9](old) — Earlier\n\n- Previous release.\n';
function fixture(t, pending = '') {
  const cwd = mkdtempSync(join(tmpdir(), 'lilyzono-notes-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const write = (name, text) => writeFileSync(join(cwd, name), text);
  const read = name => readFileSync(join(cwd, name), 'utf8');
  const run = (...args) => spawnSync(process.execPath, [tool, ...args], {
    cwd, encoding: 'utf8', env: { ...process.env, GITHUB_REF_NAME: 'v0.10.0' },
  });
  mkdirSync(join(cwd, 'changes'));
  write('changes/README.md', 'Instructions');
  write('package.json', '{"version":"0.10.0"}');
  write('CHANGELOG.md', heading + pending + previous);
  return { run, write, read, files: () => readdirSync(join(cwd, 'changes')).sort() };
}

test('preview is read-only; release carries old notes forward and consumes each fragment once', t => {
  const legacy = '## Unreleased\n\n- Preserve original names.\n\n';
  const { run, write, read, files } = fixture(t, legacy);
  write('changes/stroke.fixed.md', 'Outline text.\r\n');
  write('changes/123.added.md', 'Read tiếng Việt.\n');
  write('changes/box.fixed.md', 'Keep the font.');
  const bullets = '- Preserve original names.\n\n- Read tiếng Việt.\n- Keep the font.\n- Outline text.';
  assert.equal(run().stdout.trim(), bullets);
  assert.equal(run('verify-tag').status, 1);
  assert.equal(read('CHANGELOG.md'), heading + legacy + previous);
  assert.equal(files().length, 4);
  const result = run('release');
  assert.equal(result.status, 0, result.stderr);
  const released = heading + '## [v0.10.0](https://github.com/lilyzono-world/lilyzono/tree/v0.10.0)\n\n' + bullets + '\n\n' + previous;
  assert.equal(read('CHANGELOG.md'), released);
  assert.deepEqual(files(), ['README.md']);
  assert.equal(run('verify-tag').status, 0);
  assert.equal(run('release').status, 1);
  assert.equal(read('CHANGELOG.md'), released);
  write('changes/next.changed.md', 'Later change.');
  assert.equal(run('verify-tag').status, 1);
  assert.equal(run('release').status, 1);
  assert.equal(read('changes/next.changed.md'), 'Later change.');
});

test('works after the transition without an Unreleased section and rejects a mismatched tag', t => {
  const { run, write, read } = fixture(t);
  write('changes/reading.changed.md', 'Read ahead.');
  write('package.json', '{"version":"0.11.0"}');
  assert.equal(run('release').status, 0);
  assert.ok(read('CHANGELOG.md').endsWith('- Read ahead.\n\n' + previous));
  assert.equal(run('verify-tag').status, 1);
});

test('invalid files, empty notes and extra headings fail before any note is consumed', t => {
  for (const [name, text] of [['bad.md', 'Note'], ['bad.unknown.md', 'Note'], ['bad.fixed.md', ' '],
    ['bad.fixed.md', 'First\n## [v1.0.0]'], ['bad.fixed.md', '- A second bullet']]) {
    const { run, write, read } = fixture(t);
    write('changes/a.added.md', 'Valid note.');
    write(`changes/${name}`, text);
    assert.equal(run().status, 1);
    assert.equal(run('release').status, 1);
    assert.equal(read('CHANGELOG.md'), heading + previous);
    assert.equal(read('changes/a.added.md'), 'Valid note.');
    assert.equal(read(`changes/${name}`), text);
  }
});
