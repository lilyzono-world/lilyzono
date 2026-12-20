import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { buildRelease } from './rust_release.ts';

const root = resolve(import.meta.dirname, '..');
const target = join(root, 'target', 'browser');
const destination = join(root, 'dist/site/assets/koharu-page.wasm');
const artifact = join(target, 'wasm32-unknown-unknown/wasm/lilyzono_page.wasm');
buildRelease([
  '--profile', 'wasm', '--manifest-path', 'crates/wasm-editor/Cargo.toml',
  '--target', 'wasm32-unknown-unknown', '--target-dir', target,
], artifact);
mkdirSync(dirname(destination), { recursive: true });
copyFileSync(artifact, destination);
