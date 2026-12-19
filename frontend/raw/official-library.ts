import { isReadingStatus, notifyLibraryChanged, type LibraryChange, type ReadingStatus } from './library-shelves.js';

export type { ReadingStatus } from './library-shelves.js';

export interface OfficialReadLink {
  label: string;
  url: string;
  region: 'jp' | 'global';
  kind: 'direct' | 'search';
}

export interface OfficialMangaItem {
  id: number;
  title: string;
  nativeTitle: string;
  subtitle: string;
  synonyms: string[];
  coverUrl: string;
  status: string;
  chapters: number | null;
  score: number | null;
  genres: string[];
  countryOfOrigin?: string;
  format?: string;
  synopsis: string;
  fullSynopsis: string;
  directLinks: OfficialReadLink[];
  searchLinks: OfficialReadLink[];
}

export interface FollowedMangaEntry {
  id: number;
  title: string;
  nativeTitle: string;
  subtitle: string;
  coverUrl: string;
  status: string;
  genres: string[];
  countryOfOrigin?: string;
  format?: string;
  preferredUrl: string;
  preferredLabel: string;
  links: OfficialReadLink[];
  currentChapter: string;
  /** Personal shelves are independent of the publisher's `status` above. */
  readingStatus?: ReadingStatus;
  favorite?: boolean;
  /** Only set when the reader records progress, not when editing a note or a shelf. */
  lastReadAt?: number;
  note: string;
  addedAt: number;
  updatedAt: number;
}

export const OFFICIAL_LIBRARY_STORAGE_KEY = 'lilyzono.official.library';
const MAX_FOLLOWED_ENTRIES = 120;

/** Validates and normalizes an untrusted followed-manga entry. */
export function sanitizeFollowedEntry(raw: unknown): FollowedMangaEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const id = typeof rec.id === 'number' && Number.isFinite(rec.id) && rec.id > 0
    ? Math.floor(rec.id)
    : 0;
  const title = typeof rec.title === 'string' ? rec.title.trim().slice(0, 160) : '';
  if (!id || !title) return null;

  const genres = Array.isArray(rec.genres)
    ? rec.genres
        .filter((g): g is string => typeof g === 'string' && Boolean(g.trim()))
        .map(g => g.trim().slice(0, 32))
        .slice(0, 4)
    : [];

  const now = Date.now();
  const addedAt =
    typeof rec.addedAt === 'number' && Number.isFinite(rec.addedAt) && rec.addedAt > 0
      ? rec.addedAt
      : now;
  const updatedAt =
    typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) && rec.updatedAt > 0
      ? rec.updatedAt
      : addedAt;

  return {
    id,
    title,
    nativeTitle: typeof rec.nativeTitle === 'string' ? rec.nativeTitle.trim().slice(0, 160) : '',
    subtitle: typeof rec.subtitle === 'string' ? rec.subtitle.trim().slice(0, 200) : '',
    // Keep the v1 backup shape, but never restore external artwork or publisher links.
    coverUrl: '',
    status: typeof rec.status === 'string' ? rec.status.trim().slice(0, 40) : '',
    genres,
    ...(typeof rec.countryOfOrigin === 'string' && /^[A-Z]{2}$/.test(rec.countryOfOrigin) ? { countryOfOrigin: rec.countryOfOrigin } : {}),
    ...(typeof rec.format === 'string' && /^(MANGA|ONE_SHOT|NOVEL)$/.test(rec.format) ? { format: rec.format } : {}),
    preferredUrl: '',
    preferredLabel: '',
    links: [],
    currentChapter:
      typeof rec.currentChapter === 'string' ? rec.currentChapter.trim().slice(0, 40) : '',
    ...(isReadingStatus(rec.readingStatus) ? { readingStatus: rec.readingStatus } : {}),
    ...(typeof rec.favorite === 'boolean' ? { favorite: rec.favorite } : {}),
    ...(typeof rec.lastReadAt === 'number' && Number.isFinite(rec.lastReadAt) && rec.lastReadAt > 0
      ? { lastReadAt: Math.min(rec.lastReadAt, now) }
      : {}),
    note: typeof rec.note === 'string' ? rec.note.trim().slice(0, 240) : '',
    addedAt,
    updatedAt,
  };
}

function readLibraryStorage(): FollowedMangaEntry[] {
  try {
    const raw = globalThis.localStorage?.getItem(OFFICIAL_LIBRARY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const entries: FollowedMangaEntry[] = [];
    const seen = new Set<number>();
    for (const item of parsed) {
      const valid = sanitizeFollowedEntry(item);
      if (!valid || seen.has(valid.id)) continue;
      seen.add(valid.id);
      entries.push(valid);
      if (entries.length >= MAX_FOLLOWED_ENTRIES) break;
    }
    return entries.sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

function writeLibraryStorage(
  entries: ReadonlyArray<FollowedMangaEntry>,
  source: LibraryChange = 'follows',
): FollowedMangaEntry[] | null {
  const sorted = entries
    .slice()
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_FOLLOWED_ENTRIES);
  try {
    if (!globalThis.localStorage) return null;
    globalThis.localStorage.setItem(OFFICIAL_LIBRARY_STORAGE_KEY, JSON.stringify(sorted));
  } catch {
    return null; // Storage quota or a restricted browsing context.
  }
  notifyLibraryChanged(source);
  return sorted;
}

/** Loads all followed manga entries sorted by most recently updated. */
export function loadFollowedManga(): FollowedMangaEntry[] {
  return readLibraryStorage();
}

/** Checks whether a series ID is currently saved in the personal library. */
export function isMangaFollowed(id: number): boolean {
  return readLibraryStorage().some(entry => entry.id === id);
}

/** Toggles a search result item in the personal library without any network calls. */
export function toggleFollowManga(item: OfficialMangaItem): {
  followed: boolean;
  entry?: FollowedMangaEntry;
  list: FollowedMangaEntry[];
} {
  const current = readLibraryStorage();
  const existingIdx = current.findIndex(entry => entry.id === item.id);
  if (existingIdx >= 0) {
    const next = current.filter(entry => entry.id !== item.id);
    const removed = writeLibraryStorage(next);
    return removed ? { followed: false, list: removed } : { followed: true, entry: current[existingIdx], list: current };
  }

  const now = Date.now();
  const created = sanitizeFollowedEntry({
    id: item.id,
    title: item.title,
    nativeTitle: item.nativeTitle,
    subtitle: item.subtitle,
    status: item.status,
    genres: item.genres,
    countryOfOrigin: item.countryOfOrigin,
    format: item.format,
    currentChapter: '',
    note: '',
    addedAt: now,
    updatedAt: now,
  });

  if (!created) {
    return { followed: false, list: current };
  }
  const saved = writeLibraryStorage([created, ...current]);
  return saved ? { followed: true, entry: created, list: saved } : { followed: false, list: current };
}

/** Updates a follow's personal shelves, progress, or note. */
export function updateFollowedChapter(
  id: number,
  patch: {
    currentChapter?: string;
    readingStatus?: ReadingStatus;
    favorite?: boolean;
    preferredUrl?: string;
    preferredLabel?: string;
    note?: string;
  },
): FollowedMangaEntry | null {
  const current = readLibraryStorage();
  const idx = current.findIndex(entry => entry.id === id);
  if (idx < 0) return null;

  const target = current[idx];
  const now = Date.now();
  const currentChapter = patch.currentChapter?.trim().slice(0, 40) ?? target.currentChapter;
  const candidate = sanitizeFollowedEntry({
    ...target,
    currentChapter,
    lastReadAt: currentChapter === target.currentChapter ? target.lastReadAt : currentChapter ? now : undefined,
    readingStatus: isReadingStatus(patch.readingStatus) ? patch.readingStatus : target.readingStatus,
    favorite: typeof patch.favorite === 'boolean' ? patch.favorite : target.favorite,
    note: patch.note !== undefined ? patch.note : target.note,
    updatedAt: now,
  });
  if (!candidate) return null;

  const next = current.slice();
  next[idx] = candidate;
  const written = writeLibraryStorage(next, patch.readingStatus !== undefined || patch.favorite !== undefined ? 'follows' : 'follow-edit');
  return written ? candidate : null;
}

/** Increments common chapter strings cleanly ("" -> "1", "42" -> "43", "Chap 12" -> "Chap 13", "Ch. 9.5" -> "Ch. 10"). */
export function incrementChapterLabel(current: string): string {
  const clean = current.trim();
  if (!clean) return '1';
  const match = /^(.*?)(\d+(?:\.\d+)?)\s*$/.exec(clean);
  if (!match) return `${clean} 2`;
  const prefix = match[1];
  const numeric = Number(match[2]);
  if (!Number.isFinite(numeric)) return '1';
  const nextNum = Math.floor(numeric) + 1;
  return `${prefix}${nextNum}`;
}

/** Removes a series from the personal followed library. */
export function removeFollowedManga(id: number): FollowedMangaEntry[] {
  const current = readLibraryStorage();
  const next = current.filter(entry => entry.id !== id);
  return writeLibraryStorage(next) ?? current;
}

/** Merges imported library entries using last-write-wins semantics (capped at 120 entries). */
export function mergeFollowedManga(incoming: ReadonlyArray<FollowedMangaEntry>): number {
  if (!Array.isArray(incoming) || !incoming.length) return 0;
  const existing = readLibraryStorage();
  const byId = new Map<number, FollowedMangaEntry>(existing.map(entry => [entry.id, entry]));
  let merged = 0;

  for (const raw of incoming) {
    const valid = sanitizeFollowedEntry(raw);
    if (!valid) continue;
    const current = byId.get(valid.id);
    if (!current || valid.updatedAt > current.updatedAt) {
      // v1 backups created before shelves didn't include these optional preferences.
      byId.set(valid.id, current ? {
        ...valid,
        readingStatus: valid.readingStatus ?? current.readingStatus,
        favorite: valid.favorite ?? current.favorite,
        lastReadAt: valid.lastReadAt ?? (current.currentChapter === valid.currentChapter ? current.lastReadAt : undefined),
      } : valid);
      merged++;
    }
  }

  return merged > 0 && writeLibraryStorage(Array.from(byId.values())) ? merged : 0;
}
