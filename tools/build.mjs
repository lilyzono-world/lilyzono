import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';

const cargo = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
const installed = join(process.env.CARGO_HOME || join(homedir(), '.cargo'), 'bin', cargo);
const target = 'wasm32-unknown-unknown';
const crate = 'crates/wasm-editor';
execFileSync(process.env.CARGO || (existsSync(installed) ? installed : cargo), [
  'build', '--locked', '--release', '--target', target, '--manifest-path', `${crate}/Cargo.toml`,
  '--target-dir', `${crate}/target`,
], { stdio: 'inherit' });
const assets = 'dist/assets';
mkdirSync(assets, { recursive: true });
copyFileSync(`${crate}/target/${target}/release/lilyzono_page.wasm`, `${assets}/koharu-page.wasm`);
for (const variant of ['', '.asyncify']) {
  for (const extension of ['mjs', 'wasm']) {
    const name = `ort-wasm-simd-threaded${variant}.${extension}`;
    copyFileSync(`node_modules/onnxruntime-web/dist/${name}`, `${assets}/${name}`);
  }
}
const hash = name => JSON.stringify(createHash('sha256').update(readFileSync(`${assets}/${name}`)).digest('hex').slice(0, 16));
const define = { __HASH_KOHARU_WASM__: hash('koharu-page.wasm') };
async function bundle(input, output, key) {
  await build({ entryPoints: [`frontend/${input}.ts`], outfile: `${assets}/${output}.js`,
    bundle: true, minify: true, target: 'es2022', platform: 'browser', format: 'esm', define });
  if (key) define[key] = hash(`${output}.js`);
}
await bundle('translation/koharu-layout-worker', 'koharu-layout-worker', '__HASH_KOHARU_LAYOUT_WORKER__');
await bundle('local-typeset/lama-gpu-worker', 'lama-gpu-worker', '__HASH_LAMA_GPU_WORKER__');
await bundle('restore-worker', 'restore-worker', '__HASH_RESTORE_WORKER__');
await bundle('index', 'lilyzono');
cpSync('demo', 'dist', { recursive: true });
cpSync('licenses', 'dist/licenses', { recursive: true });
for (const file of ['LICENSE', 'NOTICE.md']) copyFileSync(file, `dist/${file}`);
console.log('Built Lilyzono Core in dist/');
