const DB_NAME = 'lilyzono-drafts';
const STORE = 'drafts';
const DRAFT_KEY = 'latest';
/** The largest project Lilyzono opens, MAX_PROJECT_BYTES in crates/pipeline/src/project.rs. */
const MAX_DRAFT_BYTES = 384 * 1024 * 1024;
/** Changes that keep coming are saved at least this often. */
const MAX_WAIT_MS = 60_000;
/** Packing the pages may take at most a tenth of the time. */
const REST = 9;

interface DraftSummary {
  pageCount: number;
  firstPageName: string;
  updatedAt: number;
  size: number;
}

interface SavedDraftRecord extends DraftSummary {
  blob: Blob;
}

let pendingTimer: ReturnType<typeof setTimeout> | undefined;
/** When the oldest change not yet saved was made, and until when the last save has the next one wait. */
let waitingSince: number | undefined;
let restUntil = 0;
let packing = false;
/** Schedules the save of what changed while the pages are packed. */
let afterPacking: (() => void) | undefined;
let writing: Promise<unknown> = Promise.resolve();
let saveGeneration = 0;

function enqueueWrite<T>(operation: () => Promise<T>): Promise<T> {
  const next = writing.then(operation);
  writing = next.catch(() => {});
  return next;
}

function openDraftDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames?.contains?.(STORE)) {
        request.result.createObjectStore(STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function readRecord(): Promise<SavedDraftRecord | null> {
  if (typeof indexedDB === 'undefined') return null;
  let db: IDBDatabase | undefined;
  try {
    await writing;
    db = await openDraftDb();
    const record = await new Promise<unknown>((resolve, reject) => {
      const request = db!.transaction(STORE).objectStore(STORE).get(DRAFT_KEY);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (!record || typeof record !== 'object') return null;
    const candidate = record as Partial<SavedDraftRecord>;
    if (!candidate.blob || typeof candidate.pageCount !== 'number' || candidate.pageCount < 1) {
      return null;
    }
    return {
      blob: candidate.blob,
      pageCount: candidate.pageCount,
      firstPageName: typeof candidate.firstPageName === 'string' ? candidate.firstPageName : 'trang.png',
      updatedAt: typeof candidate.updatedAt === 'number' ? candidate.updatedAt : Date.now(),
      size: typeof candidate.size === 'number' ? candidate.size : candidate.blob.size,
    };
  } catch {
    return null;
  } finally {
    db?.close?.();
  }
}

export async function peekDraft(): Promise<DraftSummary | null> {
  const record = await readRecord();
  if (!record) return null;
  const { pageCount, firstPageName, updatedAt, size } = record;
  return { pageCount, firstPageName, updatedAt, size };
}

export function loadDraft(): Promise<SavedDraftRecord | null> {
  return readRecord();
}

export function saveDraftRecord(record: SavedDraftRecord): Promise<boolean> {
  return enqueueWrite(() => writeDraftRecord(record));
}

async function writeDraftRecord(record: SavedDraftRecord, current = () => true): Promise<boolean> {
  if (
    typeof indexedDB === 'undefined' ||
    !record.blob ||
    record.pageCount < 1 ||
    record.blob.size > MAX_DRAFT_BYTES
  ) {
    return false;
  }
  let db: IDBDatabase | undefined;
  try {
    db = await openDraftDb();
    if (!current()) return false;
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(
        {
          blob: record.blob,
          pageCount: record.pageCount,
          firstPageName: record.firstPageName,
          updatedAt: record.updatedAt || Date.now(),
          size: record.size || record.blob.size,
        } satisfies SavedDraftRecord,
        DRAFT_KEY,
      );
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch {
    return false;
  } finally {
    db?.close?.();
  }
}

export function clearDraft(): Promise<void> {
  // Invalidate snapshots already being assembled and delete behind any transaction already started.
  cancelScheduledDraftSave();
  return enqueueWrite(deleteDraft);
}

async function deleteDraft(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  let db: IDBDatabase | undefined;
  try {
    db = await openDraftDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(DRAFT_KEY);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Clearing draft storage is best-effort.
  } finally {
    db?.close?.();
  }
}

export function cancelScheduledDraftSave(): void {
  saveGeneration++;
  clearTimeout(pendingTimer);
  waitingSince = undefined;
  restUntil = 0;
  afterPacking = undefined;
}

/**
 * Saves once `delayMs` have passed without another change. A save that has begun is finished even when
 * pages keep changing: a run over a whole chapter would otherwise start one for every page and drop most.
 * `onSettled` is told whether the draft was saved.
 */
export function scheduleDraftSave(
  provider: () => Promise<SavedDraftRecord | null>,
  delayMs = 2000,
  onSettled?: (saved: boolean) => void,
): void {
  if (typeof indexedDB === 'undefined') return;
  clearTimeout(pendingTimer);
  const gen = saveGeneration;
  const current = () => gen === saveGeneration;
  const now = Date.now();
  waitingSince ??= now;
  if (packing) {
    afterPacking = () => scheduleDraftSave(provider, delayMs, onSettled);
    return;
  }
  const due = Math.max(restUntil, Math.min(now + delayMs, waitingSince + MAX_WAIT_MS));
  pendingTimer = setTimeout(async () => {
    waitingSince = undefined;
    packing = true;
    const started = Date.now();
    let saved: boolean | undefined;
    try {
      const record = await provider();
      if (record && current()) saved = await enqueueWrite(async () => current() && await writeDraftRecord(record, current));
    } catch {
      saved = false;
    }
    packing = false;
    if (current()) {
      const ended = Date.now();
      restUntil = ended + Math.min(MAX_WAIT_MS, REST * (ended - started));
      if (saved !== undefined) onSettled?.(saved);
    }
    const next = afterPacking;
    afterPacking = undefined;
    next?.();
  }, due - now);
}
