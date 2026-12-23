// Downloads the web fonts Studio uses into dist/app-fonts/, for the copy of Studio
// that the Windows app carries. desktop/offline/files.json pins every file by its
// SHA-256; `xtask studio-pack` checks them again when it packs them.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fetchPinned } from './fetch_pinned.ts';

const root = resolve(import.meta.dirname, '..');
const { fonts } = JSON.parse(readFileSync(join(root, 'desktop/offline/files.json'), 'utf8')) as { fonts: Record<string, string> };

await Promise.all(Object.entries(fonts).map(([address, sha256]) => fetchPinned(`https://${address}`, join(root, 'dist/app-fonts', address), sha256)));
console.log(`dist/app-fonts/: ${Object.keys(fonts).length} fonts.`);
