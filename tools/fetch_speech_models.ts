// Downloads the speech models that ship with the Windows app into
// target/release/speech/, where the app looks for them next to its executable.
// desktop/speech/files.json pins every file by its commit and SHA-256.
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fetchPinned } from './fetch_pinned.ts';

const root = resolve(import.meta.dirname, '..');
const files = JSON.parse(readFileSync(join(root, 'desktop/speech/files.json'), 'utf8')) as Record<string, { url: string; sha256: string }>;

const folder = join(root, 'target/release/speech');
// The whole folder goes into the ZIP, so models of an earlier build must not stay.
if (existsSync(folder)) for (const name of readdirSync(folder)) if (!(name in files)) rmSync(join(folder, name));
await Promise.all(Object.entries(files).map(([name, { url, sha256 }]) => fetchPinned(url, join(folder, name), sha256)));
console.log(`target/release/speech/: ${Object.keys(files).length} files.`);
