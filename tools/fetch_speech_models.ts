// Downloads the speech models that ship with the Windows app into
// target/release/speech/, where the app looks for them next to its executable.
// desktop/speech/files.json pins every file by its commit and SHA-256.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fetchPinned } from './fetch_pinned.ts';

const root = resolve(import.meta.dirname, '..');
const files = JSON.parse(readFileSync(join(root, 'desktop/speech/files.json'), 'utf8')) as Record<string, { url: string; sha256: string }>;

await Promise.all(Object.entries(files).map(([name, { url, sha256 }]) => fetchPinned(url, join(root, 'target/release/speech', name), sha256)));
console.log(`target/release/speech/: ${Object.keys(files).length} files.`);
