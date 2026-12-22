import { normalizeSeriesStyleName } from '../local-typeset/quality-presets.js';
import type { KeptLine } from '../types/wasm-translation.js';

const DB_NAME = 'lilyzono-series-memory';
const STORE = 'series';
const NAMES = 'name';
/** With the 5,000 lines of crates/translation-core/src/series_memory.rs this stays within some tens of megabytes. */
export const SERIES_LIMIT = 50;

export class TooManySeriesError extends Error {}

/** The lines of one series, on this computer only. */
interface SavedSeries {
  name: string;
  lines: KeptLine[];
}

const keyOf = (series: string): string => normalizeSeriesStyleName(series).toLowerCase();

async function transact<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore, done: (value: T) => void) => void): Promise<T | undefined> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE).createIndex(NAMES, NAMES);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      let value: T | undefined;
      const tx = db.transaction(STORE, mode);
      run(tx.objectStore(STORE), result => { value = result; });
      tx.oncomplete = () => resolve(value);
      tx.onabort = () => reject(tx.error);
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/** Names as they were typed, in alphabetical order, without loading the lines. */
export async function savedSeriesNames(): Promise<string[]> {
  const names: string[] = [];
  await transact('readonly', store => {
    const request = store.index(NAMES).openKeyCursor();
    request.onsuccess = () => {
      if (!request.result) return;
      names.push(String(request.result.key));
      request.result.continue();
    };
  });
  return names;
}

export async function loadSeriesLines(series: string): Promise<KeptLine[] | undefined> {
  const key = keyOf(series);
  if (!key) return undefined;
  const saved = await transact<SavedSeries | undefined>('readonly', (store, done) => {
    const request = store.get(key);
    request.onsuccess = () => done(request.result);
  });
  return saved?.lines;
}

export async function saveSeriesLines(series: string, lines: KeptLine[]): Promise<void> {
  const key = keyOf(series);
  let full = false;
  await transact('readwrite', store => {
    const known = store.getAllKeys();
    known.onsuccess = () => {
      full = known.result.length >= SERIES_LIMIT && !known.result.includes(key);
      if (!full) store.put({ name: normalizeSeriesStyleName(series), lines } satisfies SavedSeries, key);
    };
  });
  if (full) throw new TooManySeriesError();
}

export async function deleteSeriesLines(series: string): Promise<void> {
  await transact('readwrite', store => { store.delete(keyOf(series)); });
}
