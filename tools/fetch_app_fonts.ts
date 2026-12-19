// Downloads the web fonts Studio uses into dist/app-fonts/, for the copy of Studio
// that the Windows app carries. desktop/offline/files.json pins every file by its
// SHA-256; `xtask studio-pack` checks them again when it packs them.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const { fonts } = JSON.parse(readFileSync(join(root, 'desktop/offline/files.json'), 'utf8')) as { fonts: Record<string, string> };
const hash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

await Promise.all(Object.entries(fonts).map(async ([address, expected]) => {
  const target = join(root, 'dist/app-fonts', address);
  if (existsSync(target) && hash(readFileSync(target)) === expected) return;
  const response = await fetch(`https://${address}`);
  if (!response.ok) throw new Error(`${address}: HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (hash(bytes) !== expected) throw new Error(`${address} does not match its pinned hash`);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, bytes);
}));
console.log(`dist/app-fonts/: ${Object.keys(fonts).length} fonts.`);
