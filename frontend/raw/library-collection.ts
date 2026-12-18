import type { ChapterHistoryRecord } from './history.js';
import type { FollowedMangaEntry } from './official-library.js';
import { READING_STATUSES, type LocalShelfEntry, type ReadingStatus } from './library-shelves.js';
import { ReaderJsonOp } from '../types/wasm-reader.js';
import { readerCoreReady, readerJson, requireReaderCore } from './reader-wasm.js';

export const LIBRARY_SHELVES = [
  'all', ...READING_STATUSES, 'favorites', 'translated', 'recent',
] as const;
export type LibraryShelf = (typeof LIBRARY_SHELVES)[number];

export interface LibraryCacheIndex {
  readonly sources: ReadonlySet<string>;
  /** Cached lettering for each variant, including translations of individual pages. */
  readonly variants: ReadonlyMap<string, ReadonlySet<string>>;
  /** Largest cached translation of each chapter. Never combine different models. */
  readonly translated: ReadonlyMap<string, number>;
}

/** Read only keys from the existing history database; never materialize chapter or page blobs. */
export async function readLibraryCache(): Promise<LibraryCacheIndex | null> {
  if (typeof indexedDB === 'undefined') return null;
  if (!await readerCoreReady()) return null;
  const core = requireReaderCore();
  return new Promise<LibraryCacheIndex | null>(resolve => {
    const open = indexedDB.open('lilyzono-reading');
    let blocked = false;
    // History owns the schema. If it is not available, don't create an empty database here.
    open.onupgradeneeded = () => open.transaction?.abort();
    open.onerror = () => resolve(null);
    open.onblocked = () => { blocked = true; resolve(null); };
    open.onsuccess = () => {
      const db = open.result;
      if (blocked) { db.close?.(); return; }
      try {
        const tx = db.transaction(['sources', 'pages'], 'readonly');
        const sources = tx.objectStore('sources').getAllKeys();
        const pages = tx.objectStore('pages').getAllKeys();
        tx.oncomplete = () => {
          db.close?.();
          const indexed = readerJson(core, ReaderJsonOp.LIBRARY_INDEX_CACHE, {
            sources: sources.result ?? [],
            pageKeys: pages.result ?? [],
          });
          const variants = new Map<string, Set<string>>();
          for (const [id, list] of Object.entries(indexed.variants)) {
            variants.set(id, new Set(list));
          }
          const translated = new Map<string, number>(
            Object.entries(indexed.translated).map(([k, v]) => [k, Number(v)]),
          );
          resolve({ sources: new Set(indexed.sources), variants, translated });
        };
        tx.onabort = () => { db.close?.(); resolve(null); };
      } catch {
        db.close?.();
        resolve(null);
      }
    };
  }).catch(() => null);
}

interface SeriesBase {
  title: string;
  readingStatus: ReadingStatus;
  favorite: boolean;
  lastReadAt: number;
  updatedAt: number;
}

export interface LocalLibrarySeries extends SeriesBase {
  kind: 'local';
  manga: string;
  chapterCount: number;
  lastRead?: ChapterHistoryRecord;
  lastOffline?: ChapterHistoryRecord;
  lastTranslated?: ChapterHistoryRecord;
}

export interface OfficialLibrarySeries extends SeriesBase {
  kind: 'official';
  entry: FollowedMangaEntry;
}

export type LibrarySeries = LocalLibrarySeries | OfficialLibrarySeries;

function serializeCache(cache?: LibraryCacheIndex | null) {
  if (!cache) return undefined;
  return {
    sources: Array.from(cache.sources),
    variants: Object.fromEntries(Array.from(cache.variants.entries()).map(([k, v]) => [k, Array.from(v)])),
    translated: Object.fromEntries(cache.translated.entries()),
  };
}

export function collectLibrarySeries(
  history: readonly ChapterHistoryRecord[],
  follows: readonly FollowedMangaEntry[],
  preferences: readonly LocalShelfEntry[],
  cache?: LibraryCacheIndex | null,
): LibrarySeries[] {
  return readerJson(requireReaderCore(), ReaderJsonOp.LIBRARY_COLLECT, {
    history,
    follows,
    preferences,
    cache: serializeCache(cache),
  }) as LibrarySeries[];
}

export function inLibraryShelf(series: LibrarySeries, shelf: LibraryShelf, now = Date.now()): boolean {
  return readerJson(requireReaderCore(), ReaderJsonOp.LIBRARY_IN_SHELF, {
    series,
    shelf,
    now,
  });
}

export function matchesLibrarySearch(series: LibrarySeries, query: string): boolean {
  if (!query) return true;
  return readerJson(requireReaderCore(), ReaderJsonOp.LIBRARY_MATCHES_SEARCH, {
    series,
    query,
  });
}
