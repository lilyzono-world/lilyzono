// Builds one standalone TypeScript script that no bundler handles: the Apps Script
// backend, or a page script of the Windows app (desktop/build.rs calls this).
// Needs Node.js only, not `npm ci`.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { stripTypes } from './strip_types.ts';

const [input, output, ...extraArgs] = process.argv.slice(2);
if (!input || !output || extraArgs.length) {
  console.error('Usage: node tools/build_script.ts <input.ts> <output>');
  process.exit(1);
}
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, stripTypes(input));
