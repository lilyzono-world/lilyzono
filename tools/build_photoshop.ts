import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const output = new URL('../build/photoshop-runtime/', import.meta.url);
await mkdir(output, { recursive: true });
await build({
  bundle: true,
  target: 'es2020',
  minify: true,
  format: 'esm',
  legalComments: 'eof',
  entryPoints: [fileURLToPath(new URL('../frontend/photoshop-worker.ts', import.meta.url))],
  outfile: fileURLToPath(new URL('photoshop-worker.js', output)),
});
