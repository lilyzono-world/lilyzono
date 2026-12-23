import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const hash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** Downloads `url` to `target`, unless the file with this SHA-256 is already there. */
export async function fetchPinned(url: string, target: string, sha256: string): Promise<void> {
  if (existsSync(target) && hash(readFileSync(target)) === sha256) return;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (hash(bytes) !== sha256) throw new Error(`${url} does not match its pinned hash`);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, bytes);
}
