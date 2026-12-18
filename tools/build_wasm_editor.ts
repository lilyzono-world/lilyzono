import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { buildRelease } from './rust_release.ts';

const root = resolve(import.meta.dirname, '..');
const target = join(root, 'target', 'browser');
const builds: Record<string, readonly [string, string, string]> = {
  editor: ['crates/wasm-editor', 'lilyzono_page', 'dist/site/assets/koharu-page.wasm'],
  reader: ['crates/wasm-reader', 'lilyzono_reader_wasm', 'dist/site/assets/reader-core.wasm'],
};
const selected = builds[process.argv[2] || 'editor'];
if (!selected) throw new Error('Expected editor or reader');
const [crate, binary, destination] = selected;
const artifact = join(target, `wasm32-unknown-unknown/wasm/${binary}.wasm`);
buildRelease([
  '--profile', 'wasm', '--manifest-path', `${crate}/Cargo.toml`,
  '--target', 'wasm32-unknown-unknown', '--target-dir', target,
], artifact);
mkdirSync(dirname(join(root, destination)), { recursive: true });
copyFileSync(artifact, join(root, destination));
