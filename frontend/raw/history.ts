import { type SavedPageData } from '../types/domain.js';
import { chapterImageStats } from './images.js';
import { readerCacheSignature } from './smart-reader.js';
import { letteringBytes, offlineLimit, type OfflinePin } from './offline-limits.js';

export interface ChapterHistoryRecord {
  id: string;
  manga: string;
  chapter: string;
  title: string;
  position: number;
  scanned?: boolean;
  total?: number;
  variant?: string;
  time: number;
}

export interface ChapterSourcePage {
  filename: string;
  image: Blob;
}

const DB_NAME = 'lilyzono-reading';
// Pins are small and independent of progress/variant writes. The v2 sources,
// pages and history stores remain in place; no images need to be migrated.
const DB_VERSION = 3;
const MAX_SOURCE_CHAPTERS = 12;
const MAX_CACHED_PAGE_CHAPTERS = 20;

let opened: Promise<IDBDatabase> | undefined;

function database(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB unavailable'));
  }
  opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(new Error('ReadingDatabaseBlocked'));
    };
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('chapters')) {
        db.createObjectStore('chapters', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('pages')) {
        db.createObjectStore('pages');
      }
      if (!db.objectStoreNames.contains('sources')) {
        db.createObjectStore('sources');
      }
      if (!db.objectStoreNames.contains('pins')) {
        db.createObjectStore('pins', { keyPath: 'id' });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) {
        db.close();
        return;
      }
      db.onversionchange = () => {
        db.close();
        opened = undefined;
      };
      db.onclose = () => { opened = undefined; };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch(error => {
    opened = undefined;
    throw error;
  });
  return opened;
}

async function request<T>(
  store: string,
  mode: IDBTransactionMode,
  operation: (objectStore: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, mode);
    const pending = operation(transaction.objectStore(store));
    transaction.oncomplete = () => resolve(pending.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

async function transact<T>(
  stores: string[],
  mode: IDBTransactionMode,
  run: (tx: IDBTransaction, done: (result: T) => void, abort: (error: unknown) => void) => void,
): Promise<T> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let result: T;
    let failure: unknown;
    const abort = (error: unknown): void => {
      failure = error;
      tx.abort();
    };
    tx.oncomplete = () => resolve(result);
    tx.onerror = event => { failure ??= (event.target as IDBRequest | null)?.error; };
    tx.onabort = () => reject(failure ?? tx.error ?? new Error('ReadingTransactionAborted'));
    try {
      run(tx, value => { result = value; }, abort);
    } catch (error) {
      abort(error);
    }
  });
}

// Module-local notifications only: no filenames, blobs, or translation
// settings are posted to DOM events. Hold the current local source in memory
// so a reader can retry even if the automatic cache write failed.
export type ChapterCacheChange =
  | { kind: 'source'; id: string; entries: ReadonlyArray<ChapterSourcePage> }
  | { kind: 'cached'; id?: string }
  | { kind: 'lettering'; id: string };
const cacheListeners = new Set<(change: ChapterCacheChange) => void>();
export function onChapterCacheChange(listener: (change: ChapterCacheChange) => void): () => void {
  cacheListeners.add(listener);
  return () => cacheListeners.delete(listener);
}
function cacheChanged(change: ChapterCacheChange): void {
  for (const listener of cacheListeners) {
    try { listener(change); } catch { /* A UI subscriber must not break storage. */ }
  }
}

export const chapterId = (manga: string, chapter: string | number): string =>
  JSON.stringify([manga, String(chapter)]);

// Scan folder names stay immutable: sources, pins and lettering are all keyed by them.
const scanStamp = /^(?:Bản quét|Scan) \d{4}-\d{2}-\d{2} \d{2}-\d{2}-\d{2}\.\d{3}$/;
export function isScannedChapter(record: ChapterHistoryRecord): boolean {
  return record.scanned ?? (scanStamp.test(record.chapter) || scanStamp.test(record.title));
}

/** Change only the label, preserving the latest progress, cache variant and offline copy. */
export async function renameScan(id: string, name: string): Promise<ChapterHistoryRecord | undefined> {
  const title = name.trim();
  if (!title || title.length > 120) return;
  const updated = await transact<ChapterHistoryRecord | undefined>(['chapters', 'pins'], 'readwrite', (tx, done) => {
    const chapters = tx.objectStore('chapters');
    const pins = tx.objectStore('pins');
    const request = chapters.get(id) as IDBRequest<ChapterHistoryRecord | undefined>;
    request.onsuccess = () => {
      const record = request.result;
      if (!record || !isScannedChapter(record)) return done(undefined);
      const next = { ...record, title, scanned: true };
      chapters.put(next);
      const pin = pins.get(id) as IDBRequest<OfflinePin | undefined>;
      pin.onsuccess = () => {
        if (pin.result) pins.put({ ...pin.result, label: title });
        done(next);
      };
    };
  });
  if (updated) cacheChanged({ kind: 'cached' });
  return updated;
}

/** Formats a display label without repeating identical series/chapter names. */
export function formatChapterTitle(title: string, chapter: string): string {
  const cleanTitle = title.trim();
  const cleanChapter = chapter.trim();
  if (!cleanChapter || scanStamp.test(cleanChapter) || cleanTitle.toLowerCase() === cleanChapter.toLowerCase()) {
    return cleanTitle || cleanChapter;
  }
  const chapterLabel = /^(?:chap(?:ter)?|chương|ch\.|vol(?:ume)?|tập)\b/i.test(cleanChapter)
    ? cleanChapter
    : `Chap ${cleanChapter}`;
  return `${cleanTitle} · ${chapterLabel}`;
}
export const readingHistory = (): Promise<ChapterHistoryRecord[]> =>
  request('chapters', 'readonly', store => store.getAll());
export const readChapterHistory = (id: string): Promise<ChapterHistoryRecord | undefined> =>
  request('chapters', 'readonly', store => store.get(id));
let lastHistoryVariant: { id: string; variant?: string } | undefined;
export async function saveChapterHistory(chapter: ChapterHistoryRecord): Promise<IDBValidKey> {
  const key = await request('chapters', 'readwrite', store => store.put(chapter));
  // Most writes are scroll progress. Do not reread sources on every scroll.
  if (lastHistoryVariant?.id !== chapter.id || lastHistoryVariant.variant !== chapter.variant) {
    lastHistoryVariant = { id: chapter.id, variant: chapter.variant };
    cacheChanged({ kind: 'lettering', id: chapter.id });
  }
  return key;
}
/** Probe just the keys of one saved variant, never deserialize a chapter of masks at once.
 * Undefined means this browser needs the older per-page lookup, not an empty cache. */
export async function savedPageIndices(id: string, variant: string, total: number): Promise<Set<number> | undefined> {
  if (total < 2 || typeof IDBKeyRange === 'undefined') return;
  try {
    const range = IDBKeyRange.bound([id, variant, 0], [id, variant, total - 1]);
    const keys = await request('pages', 'readonly', store => store.getAllKeys(range));
    const indices = new Set<number>();
    for (const key of keys) {
      if (!Array.isArray(key) || key.length !== 3 || key[0] !== id || key[1] !== variant) continue;
      const index = key[2];
      if (typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < total) indices.add(index);
    }
    return indices;
  } catch {
    return undefined;
  }
}

export const readLettering = (
  id: string,
  variant: string,
  index: number,
): Promise<SavedPageData | undefined> =>
  request('pages', 'readonly', store => store.get([id, variant, index]));
export async function saveLettering(
  id: string,
  variant: string,
  index: number,
  page: SavedPageData,
): Promise<IDBValidKey> {
  const key = [id, variant, index];
  await transact<void>(['pages', 'pins'], 'readwrite', (tx, _done, abort) => {
    const pages = tx.objectStore('pages');
    const pins = tx.objectStore('pins');
    const old = pages.get(key);
    const pinRequest = pins.get(id) as IDBRequest<OfflinePin | undefined>;
    // Queue the put in the same transaction: if a protected chapter can't
    // grow, abort rolls back the put and preserves any older page version.
    pages.put(page, key);
    pinRequest.onsuccess = () => {
      const pin = pinRequest.result;
      if (!pin) return;
      const delta = old.result === undefined
        ? letteringBytes(key) + letteringBytes(page)
        : letteringBytes(page) - letteringBytes(old.result);
      if (delta === 0) return;
      const all = pins.getAll() as IDBRequest<OfflinePin[]>;
      all.onsuccess = () => {
        const bytes = Math.max(0, pin.bytes + delta);
        if (delta > 0 && offlineLimit(all.result, id, bytes)) {
          abort(new DOMException('Offline lettering budget reached', 'QuotaExceededError'));
        } else {
          pins.put({ ...pin, bytes });
        }
      };
    };
  });
  cacheChanged({ kind: 'lettering', id });
  return key;
}

export async function readChapterSource(id: string): Promise<ChapterSourcePage[] | undefined> {
  if (typeof indexedDB === 'undefined') return undefined;
  const result = await request<unknown>('sources', 'readonly', store => store.get(id)).catch(() => undefined);
  if (!Array.isArray(result) || !result.length) return undefined;
  return result as ChapterSourcePage[];
}

function writeSources(store: IDBObjectStore, id: string, entries: ReadonlyArray<ChapterSourcePage>): void {
  store.put(entries.map(({ filename, image }) => ({ filename, image })), id);
}

export async function saveChapterSource(id: string, entries: ReadonlyArray<ChapterSourcePage>): Promise<void> {
  if (!entries.length) return;
  cacheChanged({ kind: 'source', id, entries });
  try {
    const wrote = await transact<boolean>(['sources', 'pins'], 'readwrite', (tx, done) => {
      const pin = tx.objectStore('pins').get(id);
      pin.onsuccess = () => {
        // An automatic cache write must not replace an explicitly saved copy.
        done(!pin.result);
        if (!pin.result) writeSources(tx.objectStore('sources'), id, entries);
      };
    });
    cacheChanged({ kind: 'cached', id });
    if (!wrote) return;
    await pruneCache('sources', MAX_SOURCE_CHAPTERS, id);
    void pruneOldLetteringPages(id);
  } catch {
    // Automatic caching is best-effort; explicit Save can still try from memory.
    cacheChanged({ kind: 'cached', id });
  }
}

async function pruneCache(storeName: 'sources' | 'pages', limit: number, activeId?: string): Promise<void> {
  // If reading history fails, do not interpret that as an empty history.
  const history = await readingHistory();
  history.sort((a, b) => b.time - a.time);
  const keep = new Set(history.slice(0, limit).map(chapter => chapter.id));
  if (activeId) keep.add(activeId);
  await transact<void>([storeName, 'pins'], 'readwrite', tx => {
    const store = tx.objectStore(storeName);
    const keys = store.getAllKeys();
    const pins = tx.objectStore('pins').getAllKeys();
    let cacheKeys: IDBValidKey[] | undefined, pinKeys: IDBValidKey[] | undefined;
    const prune = (): void => {
      if (!cacheKeys || !pinKeys) return;
      for (const pin of pinKeys) if (typeof pin === 'string') keep.add(pin);
      for (const key of cacheKeys) {
        const id = storeName === 'pages' ? (Array.isArray(key) ? key[0] : undefined) : key;
        if (typeof id === 'string' && !keep.has(id)) store.delete(key);
      }
    };
    keys.onsuccess = () => { cacheKeys = keys.result; prune(); };
    pins.onsuccess = () => { pinKeys = pins.result; prune(); };
  });
}

/** Keep pinned chapters in addition to the existing recent lettering cache. */
export async function pruneOldLetteringPages(keepChapterId?: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  await pruneCache('pages', MAX_CACHED_PAGE_CHAPTERS, keepChapterId).catch(() => {});
}

function chapterPageRange(id: string): IDBKeyRange | undefined {
  // The second component is a variant string, which sorts below an array.
  return typeof IDBKeyRange === 'undefined' ? undefined : IDBKeyRange.bound([id], [id, []]);
}

function deleteChapterCache(tx: IDBTransaction, id: string): void {
  tx.objectStore('pins').delete(id);
  tx.objectStore('sources').delete(id);
  const pages = tx.objectStore('pages');
  const keys = pages.getAllKeys(chapterPageRange(id));
  keys.onsuccess = () => {
    for (const key of keys.result) {
      if (Array.isArray(key) && key[0] === id) pages.delete(key);
    }
  };
}

export async function deleteChapterHistory(id: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  await transact<void>(['chapters', 'sources', 'pages', 'pins'], 'readwrite', tx => {
    tx.objectStore('chapters').delete(id);
    deleteChapterCache(tx, id);
  });
  cacheChanged({ kind: 'cached', id });
}

/** Clear reading history, its temporary caches, and explicitly saved copies. */
export async function clearAllChapterHistory(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const stores = ['chapters', 'sources', 'pages', 'pins'];
  await transact<void>(stores, 'readwrite', tx => {
    for (const name of stores) tx.objectStore(name).clear();
  });
  cacheChanged({ kind: 'cached' });
}

export interface OfflineChapter {
  id: string;
  title: string;
  manga: string;
  chapter: string;
  total: number;
}

export interface OfflineChapterStatus {
  sources: ReturnType<typeof chapterImageStats>;
  /** Contiguous pages for the active variant, as restored by Reader. */
  translatedPages: number;
  pin?: OfflinePin;
  pins: OfflinePin[];
}

export function readOfflineChapter(id: string, total: number): Promise<OfflineChapterStatus> {
  return transact(['chapters', 'sources', 'pages', 'pins'], 'readonly', (tx, done) => {
    const source = tx.objectStore('sources').get(id);
    const pins = tx.objectStore('pins').getAll() as IDBRequest<OfflinePin[]>;
    const history = tx.objectStore('chapters').get(id) as IDBRequest<ChapterHistoryRecord | undefined>;
    const keys = tx.objectStore('pages').getAllKeys(chapterPageRange(id));
    let pending = 4;
    const collect = (): void => {
      if (--pending) return;
      const variant = typeof history.result?.variant === 'string' && readerCacheSignature(history.result.variant);
      const positions = new Set<number>();
      if (variant) {
        for (const key of keys.result) {
          if (Array.isArray(key) && key[0] === id && key[1] === variant && typeof key[2] === 'number') positions.add(key[2]);
        }
      }
      let translatedPages = 0;
      while (translatedPages < total && positions.has(translatedPages)) translatedPages++;
      done({
        sources: chapterImageStats(source.result, total), translatedPages, pins: pins.result,
        pin: pins.result.find(pin => pin.id === id),
      });
    };
    source.onsuccess = pins.onsuccess = history.onsuccess = keys.onsuccess = collect;
  });
}

export type OfflineSaveResult = 'saved' | 'incomplete' | 'count' | 'size';

/** Save or repair one chapter atomically. Never evict another chapter to make it fit. */
export async function saveOfflineChapter(
  chapter: OfflineChapter,
  entries?: ReadonlyArray<ChapterSourcePage>,
): Promise<OfflineSaveResult> {
  const { id, total } = chapter;
  const result = await transact<OfflineSaveResult>(['chapters', 'sources', 'pages', 'pins'], 'readwrite', (tx, done) => {
    const sources = tx.objectStore('sources');
    const pins = tx.objectStore('pins');
    const chapters = tx.objectStore('chapters');
    const sourceRequest = sources.get(id);
    const pinRequest = pins.getAll() as IDBRequest<OfflinePin[]>;
    const historyRequest = chapters.get(id);
    const pageRequest = tx.objectStore('pages').openCursor(chapterPageRange(id));
    let pageBytes = 0, pending = 4;
    const save = (): void => {
      if (--pending) return;
      // Most chapters have already cached their originals. Avoid a second
      // blob write where possible, especially when quota is tight.
      const cached = chapterImageStats(sourceRequest.result, total);
      const current = cached.complete ? cached : chapterImageStats(entries, total);
      if (!current.complete) return done('incomplete');
      const bytes = current.bytes + pageBytes;
      const limit = offlineLimit(pinRequest.result, id, bytes);
      if (limit) return done(limit);
      if (!cached.complete && entries) writeSources(sources, id, entries);
      if (!historyRequest.result) chapters.put({ ...chapter, position: 0, time: Date.now() });
      pins.put({ id, label: formatChapterTitle(chapter.title, chapter.chapter), total, bytes } satisfies OfflinePin);
      done('saved');
    };
    sourceRequest.onsuccess = pinRequest.onsuccess = historyRequest.onsuccess = save;
    pageRequest.onsuccess = () => {
      const cursor = pageRequest.result;
      if (!cursor) return save();
      if (Array.isArray(cursor.key) && cursor.key[0] === id) {
        pageBytes += letteringBytes(cursor.key) + letteringBytes(cursor.value);
      }
      cursor.continue();
    };
  });
  if (result === 'saved') cacheChanged({ kind: 'cached', id });
  return result;
}

/** Remove only the selected pinned chapter's originals/lettering, keeping its progress. */
export async function removeOfflineChapter(id: string): Promise<boolean> {
  const removed = await transact<boolean>(['sources', 'pages', 'pins'], 'readwrite', (tx, done) => {
    const pin = tx.objectStore('pins').get(id);
    pin.onsuccess = () => {
      if (pin.result) deleteChapterCache(tx, id);
      done(Boolean(pin.result));
    };
  });
  if (removed) cacheChanged({ kind: 'cached', id });
  return removed;
}
