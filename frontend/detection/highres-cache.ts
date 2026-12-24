import type { DetectedLayoutEntry } from '../types/domain.js';

const CACHE = 'lilyzono-highres-masks-v1';
const MEMORY_PAGES = 6;
/** A whole chapter. With fewer, a second pass over a longer one finds each page evicted just before its turn. */
const STORED_PAGES = 120;
const MAX_PAGE_BYTES = 8 * 1024 * 1024;
const memory = new Map<string, DetectedLayoutEntry[]>();
const address = (key: string): string => `${globalThis.location.origin}/__highres_mask_cache__/5/${key}`;
const remember = (key: string, entries: DetectedLayoutEntry[]): void => {
  memory.delete(key); memory.set(key, entries);
  while (memory.size > MEMORY_PAGES) memory.delete(memory.keys().next().value!);
};

/** Cache only model masks/geometry, never translations or user-edited scene patches. */
export async function readHighresCache(key: string): Promise<DetectedLayoutEntry[] | undefined> {
  const saved = memory.get(key);
  if (saved) { remember(key, saved); return structuredClone(saved); }
  try {
    const cache = await globalThis.caches?.open(CACHE);
    const response = await cache?.match(address(key));
    if (!response) return;
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength > MAX_PAGE_BYTES) { await cache?.delete(address(key)); return; }
    const form = await new Response(bytes, { headers: response.headers }).formData();
    const metadata = form.get('entries');
    if (typeof metadata !== 'string') return;
    const entries: DetectedLayoutEntry[] = JSON.parse(metadata);
    if (!Array.isArray(entries) || entries.length > 160) return;
    for (const [i, entry] of entries.entries()) {
      if (entry.layoutModel !== 'koharu-highres') return;
      if (entry.layoutMask) {
        const blob = form.get(`mask-${i}`);
        if (!(blob instanceof Blob) || blob.type !== 'image/png') return;
        entry.layoutMask.blob = blob;
      }
    }
    remember(key, entries);
    // Refresh insertion order for bounded persistent LRU eviction.
    await cache?.delete(address(key));
    await cache?.put(address(key), new Response(bytes, { headers: response.headers }));
    return structuredClone(entries);
  } catch { return; } // Storage denial/corruption must not prevent inference.
}

export async function writeHighresCache(key: string, entries: DetectedLayoutEntry[]): Promise<void> {
  // A page on which nothing was found is looked at again next time, so one bad run does not stay.
  if (!entries.length) return;
  // Reject oversized pages before cloning, encoding multipart data or reading it back into RAM.
  if (entries.length > 160 || entries.reduce((bytes, entry) => bytes + (entry.layoutMask?.blob.size ?? 0), 0) > MAX_PAGE_BYTES) return;
  const copy = structuredClone(entries);
  remember(key, copy);
  try {
    const cache = await globalThis.caches?.open(CACHE);
    if (!cache) return;
    const form = new FormData();
    form.set('entries', JSON.stringify(copy, (name, value) => name === 'blob' ? undefined : value));
    copy.forEach((entry, i) => { if (entry.layoutMask) form.set(`mask-${i}`, entry.layoutMask.blob); });
    const response = new Response(form), headers = response.headers;
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength > MAX_PAGE_BYTES) return;
    await cache.delete(address(key));
    await cache.put(address(key), new Response(bytes, { headers }));
    const keys = await cache.keys();
    for (const old of keys.slice(0, Math.max(0, keys.length - STORED_PAGES))) await cache.delete(old);
  } catch { /* Cache is optional; the model result is still usable. */ }
}
