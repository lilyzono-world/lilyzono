import type { ChapterHistoryRecord } from './history.js';
import { readerCacheSignature } from './smart-reader.js';
import type { FollowedMangaEntry } from './official-library.js';
import { READING_STATUSES, type LocalShelfEntry, type ReadingStatus } from './library-shelves.js';

export const LIBRARY_SHELVES = [
  'all', ...READING_STATUSES, 'favorites', 'translated', 'recent',
] as const;
export type LibraryShelf = (typeof LIBRARY_SHELVES)[number];
const RECENT_MS = 30 * 24 * 60 * 60_000;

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
          const variants = new Map<string, Set<string>>();
          const counts = new Map<string, Map<string, number>>();
          const translated = new Map<string, number>();
          for (const key of pages.result ?? []) {
            if (!Array.isArray(key) || typeof key[0] !== 'string' || typeof key[1] !== 'string' ||
                typeof key[2] !== 'number' || !Number.isInteger(key[2]) || key[2] < 0) continue;
            const found = variants.get(key[0]) ?? new Set<string>();
            found.add(key[1]);
            variants.set(key[0], found);
            // IDB keys are unique (chapter, variant, index). A sparse translation
            // counts even if it starts mid-chapter. Skip cleanup-only caches.
            const byModel = counts.get(key[0]) ?? new Map<string, number>();
            const count = byModel.get(key[1]) ?? (isTranslation(key[1]) ? 0 : -1);
            byModel.set(key[1], count < 0 ? -1 : count + 1);
            counts.set(key[0], byModel);
            if (count >= 0 && count + 1 > (translated.get(key[0]) ?? 0)) translated.set(key[0], count + 1);
          }
          resolve({ sources: new Set((sources.result ?? []).filter((key): key is string => typeof key === 'string')), variants, translated });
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

function hasTranslation(record: ChapterHistoryRecord, cache: LibraryCacheIndex | null): boolean {
  const variant = typeof record.variant === 'string' && readerCacheSignature(record.variant);
  return !!variant && !!cache?.variants.get(record.id)?.has(variant) && isTranslation(variant);
}

function isTranslation(variant: string): boolean {
  if (!variant) return false;
  try {
    // Cleanup-only output is not a translation, including the current JSON signature format.
    return JSON.parse(variant)?.[0] !== 'cleanup';
  } catch {
    return variant !== 'cleanup'; // Legacy opaque signatures.
  }
}

/** Group by the reader's exact file series ID; never guess that a follow and a file are the same work. */
export function collectLibrarySeries(
  history: ReadonlyArray<ChapterHistoryRecord>,
  follows: ReadonlyArray<FollowedMangaEntry>,
  preferences: ReadonlyArray<LocalShelfEntry>,
  cache: LibraryCacheIndex | null,
): LibrarySeries[] {
  const local = new Map<string, LocalLibrarySeries>();
  for (const pref of preferences) {
    // An explicit false is stored for merging backups; by itself it doesn't keep an empty series card.
    if (!pref.readingStatus && !pref.favorite) continue;
    local.set(pref.manga, {
      kind: 'local', manga: pref.manga, title: pref.title, chapterCount: 0,
      readingStatus: pref.readingStatus ?? 'reading', favorite: pref.favorite ?? false,
      lastReadAt: 0, updatedAt: pref.updatedAt,
    });
  }
  for (const record of history) {
    if (!record || typeof record !== 'object') continue;
    const { id, manga, title, chapter, time } = record;
    if (typeof id !== 'string' || !id || typeof manga !== 'string' || !manga ||
        typeof title !== 'string' || !title || typeof chapter !== 'string' || !chapter || !Number.isFinite(time)) continue;
    const series = local.get(manga) ?? {
      kind: 'local', manga, title, chapterCount: 0, readingStatus: 'reading', favorite: false,
      lastReadAt: 0, updatedAt: 0,
    };
    series.chapterCount++;
    series.updatedAt = Math.max(series.updatedAt, time);
    if (!series.lastRead || time > series.lastRead.time) {
      series.lastReadAt = time;
      series.lastRead = record;
      series.title = title;
    }
    if (cache?.sources.has(id) && (!series.lastOffline || time > series.lastOffline.time)) {
      series.lastOffline = record;
    }
    if (hasTranslation(record, cache) && (!series.lastTranslated || time > series.lastTranslated.time)) {
      series.lastTranslated = record;
    }
    local.set(manga, series);
  }
  return [
    ...local.values(),
    ...follows.map((entry): OfficialLibrarySeries => ({
      kind: 'official', entry, title: entry.title,
      readingStatus: entry.readingStatus ?? (entry.currentChapter ? 'reading' : 'plan'),
      favorite: entry.favorite === true, lastReadAt: entry.lastReadAt ?? 0, updatedAt: entry.updatedAt,
    })),
  ];
}

export function inLibraryShelf(series: LibrarySeries, shelf: LibraryShelf, now: number): boolean {
  if (shelf === 'all') return true;
  if (shelf === 'favorites') return series.favorite;
  if (shelf === 'translated') return series.kind === 'local' && Boolean(series.lastTranslated);
  if (shelf === 'recent') return series.lastReadAt > 0 && series.lastReadAt <= now && series.lastReadAt >= now - RECENT_MS;
  return series.readingStatus === shelf;
}

function searchKey(text: string): string {
  return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
}

export function matchesLibrarySearch(series: LibrarySeries, query: string): boolean {
  if (!query) return true;
  const fields = series.kind === 'official'
    ? [series.title, series.entry.nativeTitle, series.entry.subtitle, series.entry.note]
    : [series.title, series.lastRead?.chapter, series.lastTranslated?.chapter];
  const search = searchKey(query.trim());
  return fields.some(field => field && searchKey(field).includes(search));
}
