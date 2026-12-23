const test = require('node:test');
const assert = require('node:assert/strict');

const root = 'C:\\Users\\Build Account';
const paths = [[root, '/home/build'], [`${root}\\.cargo`, '/cargo']];

test('release remapping preserves Cargo flag boundaries and precedence', async () => {
  const { releaseFlags } = await import('../../tools/rust_release.ts');
  const existing = '-C\x1flink-arg=has spaces';
  const flags = releaseFlags({ CARGO_ENCODED_RUSTFLAGS: existing, RUSTFLAGS: 'ignored' }, paths);
  assert.deepEqual(flags.split('\x1f'), [
    '-C', 'link-arg=has spaces', `--remap-path-prefix=${root}=/home/build`,
    `--remap-path-prefix=${root}\\.cargo=/cargo`,
  ]);
  assert.equal(releaseFlags({ RUSTFLAGS: '-C  opt-level=2' }, []), '-C\x1fopt-level=2');
});

test('release checks reject embedded local paths without echoing them', async () => {
  const { checkPaths } = await import('../../tools/rust_release.ts');
  for (const encoding of ['utf8', 'utf16le']) {
    for (const prefix of [root, root.replaceAll('\\', '/')]) {
      const bytes = Buffer.from(`\0${prefix}/.cargo/registry/src/lib.rs\0`, encoding);
      assert.throws(() => checkPaths(bytes, paths), error =>
        /local build path/.test(error.message) && !error.message.includes('Build Account'));
    }
  }
  checkPaths(Buffer.from('/cargo/registry/src/lib.rs\0/lilyzono/desktop/src/main.rs'), paths);
});
