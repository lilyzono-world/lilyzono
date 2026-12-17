// Builds the standalone engine demo (demo/ + frontend/core) into dist/demo/.
// Run `npm run build:editor` first: the demo reuses the Studio's koharu-page.wasm.
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { build } from 'esbuild';

const wasm = 'dist/site/assets/koharu-page.wasm';
if (!existsSync(wasm)) throw new Error(`Missing ${wasm}. Run npm run build:editor first.`);
const out = 'dist/demo';
const assets = `${out}/assets`;
rmSync(out, { recursive: true, force: true });
mkdirSync(assets, { recursive: true });
copyFileSync(wasm, `${assets}/koharu-page.wasm`);
for (const variant of ['', '.asyncify']) {
  for (const extension of ['mjs', 'wasm']) {
    const name = `ort-wasm-simd-threaded${variant}.${extension}`;
    copyFileSync(`node_modules/onnxruntime-web/dist/${name}`, `${assets}/${name}`);
  }
}
const hash = (name: string): string => JSON.stringify(createHash('sha256').update(readFileSync(`${assets}/${name}`)).digest('hex').slice(0, 16));
const define: Record<string, string> = { __HASH_KOHARU_WASM__: hash('koharu-page.wasm') };
async function bundle(input: string, output: string, key?: string): Promise<void> {
  await build({ entryPoints: [`frontend/${input}.ts`], outfile: `${assets}/${output}.js`,
    bundle: true, minify: true, target: 'es2022', platform: 'browser', format: 'esm', define });
  if (key) define[key] = hash(`${output}.js`);
}
await bundle('translation/koharu-layout-worker', 'koharu-layout-worker', '__HASH_KOHARU_LAYOUT_WORKER__');
await bundle('local-typeset/lama-gpu-worker', 'lama-gpu-worker', '__HASH_LAMA_GPU_WORKER__');
await bundle('core/restore-worker', 'restore-worker', '__HASH_RESTORE_WORKER__');
await bundle('core/index', 'lilyzono');
cpSync('demo', out, { recursive: true, filter: source => !source.endsWith('.ts') });
// The page script imports the engine from source for type checking; at runtime it
// uses the bundle built above, as an outside page would.
await build({ entryPoints: ['demo/demo.ts'], outfile: `${out}/demo.js`, bundle: true, target: 'es2022',
  platform: 'browser', format: 'esm', plugins: [{ name: 'engine-bundle', setup(builder) {
    builder.onResolve({ filter: /frontend\/core\/index$/ }, () => ({ path: './assets/lilyzono.js', external: true }));
  } }] });
cpSync('site/licenses', `${out}/licenses`, { recursive: true });
for (const file of ['LICENSE', 'NOTICE.md']) copyFileSync(file, `${out}/${file}`);
console.log(`Built the Lilyzono engine demo in ${out}/`);
