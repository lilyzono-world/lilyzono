export const LIBRARY_CHANGED_EVENT = 'lilyzono:library-changed';
export const HISTORY_UPDATED_EVENT = 'lilyzono:history-updated';
export const LOCAL_SHELVES_KEY = 'lilyzono.library.shelves';
export const MAX_LOCAL_SHELVES = 200;

export const READING_STATUSES = ['reading', 'plan', 'finished', 'paused'] as const;
export type ReadingStatus = (typeof READING_STATUSES)[number];
export type LibraryChange = 'follows' | 'follow-edit' | 'shelves' | 'history';

export interface LocalShelfEntry {
  manga: string;
  title: string;
  readingStatus?: ReadingStatus;
  favorite?: boolean;
  updatedAt: number;
}

export function isReadingStatus(value: unknown): value is ReadingStatus {
  return READING_STATUSES.some(status => status === value);
}

/** Only collection changes are published; no series titles, stats, or settings go on the event. */
export function notifyLibraryChanged(source: LibraryChange): void {
  if (typeof document === 'undefined' || typeof document.dispatchEvent !== 'function') return;
  if (typeof CustomEvent === 'function') {
    document.dispatchEvent(new CustomEvent(LIBRARY_CHANGED_EVENT, { detail: source }));
  } else if (typeof Event === 'function') {
    document.dispatchEvent(new Event(LIBRARY_CHANGED_EVENT));
  }
}

export function sanitizeLocalShelfEntry(raw: unknown): LocalShelfEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const manga = typeof rec.manga === 'string' && rec.manga.length <= 512 ? rec.manga : '';
  const title = typeof rec.title === 'string' ? rec.title.trim().slice(0, 200) : '';
  const readingStatus = isReadingStatus(rec.readingStatus) ? rec.readingStatus : undefined;
  const favorite = typeof rec.favorite === 'boolean' ? rec.favorite : undefined;
  if (!manga.trim() || !title || (readingStatus === undefined && favorite === undefined)) return null;
  return {
    manga,
    title,
    ...(readingStatus !== undefined ? { readingStatus } : {}),
    ...(favorite !== undefined ? { favorite } : {}),
    updatedAt: typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) && rec.updatedAt > 0
      ? rec.updatedAt
      : 0,
  };
}

function sortShelves(entries: Iterable<LocalShelfEntry>): LocalShelfEntry[] {
  return Array.from(entries).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_LOCAL_SHELVES);
}

export function loadLocalShelves(): LocalShelfEntry[] {
  try {
    const parsed: unknown = JSON.parse(globalThis.localStorage?.getItem(LOCAL_SHELVES_KEY) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    const byManga = new Map<string, LocalShelfEntry>();
    for (const raw of parsed) {
      const entry = sanitizeLocalShelfEntry(raw);
      if (entry && entry.updatedAt > (byManga.get(entry.manga)?.updatedAt ?? -1)) {
        byManga.set(entry.manga, entry);
      }
    }
    return sortShelves(byManga.values());
  } catch {
    return [];
  }
}

function writeLocalShelves(entries: Iterable<LocalShelfEntry>): boolean {
  try {
    if (!globalThis.localStorage) return false;
    globalThis.localStorage.setItem(LOCAL_SHELVES_KEY, JSON.stringify(sortShelves(entries)));
  } catch {
    return false;
  }
  notifyLibraryChanged('shelves');
  return true;
}

/** Store only user-selected preferences; opening a file does not create another copy of history. */
export function updateLocalShelf(
  manga: string,
  title: string,
  patch: Pick<LocalShelfEntry, 'readingStatus' | 'favorite'>,
): boolean {
  const byManga = new Map(loadLocalShelves().map(entry => [entry.manga, entry]));
  const current = byManga.get(manga);
  const entry = sanitizeLocalShelfEntry({
    manga,
    title,
    readingStatus: patch.readingStatus ?? current?.readingStatus,
    favorite: patch.favorite ?? current?.favorite,
    updatedAt: Date.now(),
  });
  if (!entry) return false;
  byManga.set(manga, entry);
  return writeLocalShelves(byManga.values());
}

export function mergeLocalShelves(incoming: ReadonlyArray<LocalShelfEntry>): number {
  const byManga = new Map(loadLocalShelves().map(entry => [entry.manga, entry]));
  const changed = new Set<string>();
  for (const raw of incoming) {
    const entry = sanitizeLocalShelfEntry(raw);
    if (!entry) continue;
    const current = byManga.get(entry.manga);
    if (current && entry.updatedAt <= current.updatedAt) continue;
    byManga.set(entry.manga, {
      ...entry,
      readingStatus: entry.readingStatus ?? current?.readingStatus,
      favorite: entry.favorite ?? current?.favorite,
    });
    changed.add(entry.manga);
  }
  if (!changed.size) return 0;
  const kept = sortShelves(byManga.values());
  return writeLocalShelves(kept) ? kept.filter(entry => changed.has(entry.manga)).length : 0;
}
