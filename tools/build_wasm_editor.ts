import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const executable = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
const installed = join(process.env.CARGO_HOME || join(homedir(), '.cargo'), 'bin', executable);
const target = join(root, 'target', 'browser');
const builds: Record<string, readonly [string, string, string]> = {
  editor: ['crates/wasm-editor', 'lilyzono_page', 'dist/site/assets/koharu-page.wasm'],
};
const selected = builds[process.argv[2] || 'editor'];
if (!selected) throw new Error('Expected editor');
const [crate, binary, destination] = selected;
execFileSync(process.env.CARGO || (existsSync(installed) ? installed : executable), [
  'build',
  '--locked',
  '--profile',
  'wasm',
  '--manifest-path',
  `${crate}/Cargo.toml`,
  '--target',
  'wasm32-unknown-unknown',
  '--target-dir',
  target,
], { cwd: root, stdio: 'inherit' });
mkdirSync(dirname(join(root, destination)), { recursive: true });
copyFileSync(join(target, `wasm32-unknown-unknown/wasm/${binary}.wasm`), join(root, destination));
