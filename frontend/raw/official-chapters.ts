import { type OfficialReadLink, sanitizeOfficialUrl } from './official-directory.js';
import { matchOfficialFeedHost } from './publisher-feeds.js';

export interface OfficialChapterItem {
  title: string;
  url: string;
  publishedAt: string;
  chapterNumber: string;
}

export interface OfficialChapterFeed {
  publisher: string;
  region: 'jp' | 'global';
  sourceUrl: string;
  feedUrl: string;
  total: number;
  chapters: OfficialChapterItem[];
  unsupported?: boolean;
  error?: string;
  stale?: boolean;
  /** Original publisher fetch time in epoch milliseconds, not the fallback time. */
  fetchedAt?: number;
}

const CACHE_TTL_MS = 15 * 60_000;
const MAX_AGE_MS = 24 * 60 * 60_000;
const MAX_FEEDS = 32;
const READ_CHAPTERS_KEY = 'lilyzono.official.readChapters';
const MAX_READ_CHAPTERS = 500;

interface PendingFeed {
  controller: AbortController;
  promise: Promise<OfficialChapterFeed>;
  users: number;
}

const feedCache = new Map<string, { fetchedAt: number; feed: OfficialChapterFeed }>();
const pending = new Map<string, PendingFeed>();

/** Only approved publishers may supply chapter metadata. */
export function isOfficialFeedUrl(rawUrl: string | null | undefined): boolean {
  const matched = matchOfficialFeedHost(rawUrl);
  if (!matched) return false;
  if (matched.rule.kind !== 'webtoon') return true;
  const titleNo = matched.url.searchParams.get('title_no')?.trim() ?? '';
  return /^\d+$/.test(titleNo) && matched.url.pathname.split('/').filter(Boolean).length >= 3;
}

/** Filters direct publisher links to those capable of listing official chapter feeds (JP first). */
export function pickOfficialFeedLinks(directLinks: ReadonlyArray<OfficialReadLink>): OfficialReadLink[] {
  return directLinks.filter(link => link.kind === 'direct' && isOfficialFeedUrl(link.url));
}

/** Loads locally tracked official chapter URLs previously opened by the user. */
export function loadReadOfficialChapterUrls(): Set<string> {
  try {
    const raw = globalThis.localStorage?.getItem(READ_CHAPTERS_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    const out = new Set<string>();
    for (const item of parsed) {
      const checked = typeof item === 'string' ? sanitizeOfficialUrl(item) : null;
      if (checked) {
        out.add(checked.url);
        if (out.size >= MAX_READ_CHAPTERS) break;
      }
    }
    return out;
  } catch {
    return new Set();
  }
}

/** Records an official chapter URL in localStorage so users can see which official chapters they opened. */
export function markOfficialChapterUrlRead(rawUrl: string): Set<string> {
  const checked = sanitizeOfficialUrl(rawUrl);
  const existing = Array.from(loadReadOfficialChapterUrls());
  if (!checked) return new Set(existing);
  const next = [checked.url, ...existing.filter(u => u !== checked.url)].slice(0, MAX_READ_CHAPTERS);
  try {
    globalThis.localStorage?.setItem(READ_CHAPTERS_KEY, JSON.stringify(next));
  } catch {}
  return new Set(next);
}

/** Formats ISO date strings concisely for the chapter index rows. */
export function formatOfficialChapterDate(iso: string, lang: 'vi' | 'en'): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return lang === 'en' ? `${yyyy}-${mm}-${dd}` : `${dd}/${mm}/${yyyy}`;
}

function staleOrThrow(url: string, error: unknown): OfficialChapterFeed {
  const cached = feedCache.get(url);
  if (!cached || Date.now() - cached.fetchedAt >= MAX_AGE_MS) throw error;
  return { ...cached.feed, stale: true, fetchedAt: cached.fetchedAt };
}

async function loadFeed(link: OfficialReadLink, signal: AbortSignal): Promise<OfficialChapterFeed> {
  const endpoint = `/api/official/chapters?url=${encodeURIComponent(link.url)}`;
  let res: Response;
  try {
    res = await fetch(endpoint, { signal });
  } catch (error) {
    if (signal.aborted || (error as Error)?.name === 'AbortError') throw error;
    return staleOrThrow(link.url, error);
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    signal.throwIfAborted();
    const error = new Error(typeof body?.error === 'string' ? body.error : `HTTP ${res.status}`);
    if ((res.status >= 500 || res.status === 408 || res.status === 429) &&
        res.headers?.get('X-Chapters-Retryable') !== '0') return staleOrThrow(link.url, error);
    throw error;
  }
  const data = (await res.json()) as Partial<OfficialChapterFeed>;
  signal.throwIfAborted();
  const source = new URL(link.url);
  const host = matchOfficialFeedHost(source.href)?.rule.host;
  if (data.sourceUrl && data.sourceUrl !== source.href) throw new Error('Unexpected chapter source.');
  const feedLink = matchOfficialFeedHost(data.feedUrl);
  const chapters: OfficialChapterItem[] = [];
  if (Array.isArray(data.chapters)) {
    for (const row of data.chapters.slice(0, 200)) {
      if (!row || typeof row.title !== 'string' || !row.title.trim()) continue;
      const valid = sanitizeOfficialUrl(row.url);
      if (!valid || !host || matchOfficialFeedHost(valid.url)?.rule.host !== host) continue;
      chapters.push({
        title: row.title.trim().slice(0, 160),
        url: valid.url,
        publishedAt: typeof row.publishedAt === 'string' ? row.publishedAt : '',
        chapterNumber: typeof row.chapterNumber === 'string' ? row.chapterNumber : '',
      });
    }
  }

  const feed: OfficialChapterFeed = {
    publisher: typeof data.publisher === 'string' && data.publisher ? data.publisher : link.label,
    region: data.region === 'global' ? 'global' : link.region,
    sourceUrl: link.url,
    feedUrl: feedLink && feedLink.rule.host === host ? feedLink.url.href : '',
    total: chapters.length,
    chapters,
    unsupported: Boolean(data.unsupported) || chapters.length === 0,
    ...(typeof data.error === 'string' ? { error: data.error } : {}),
  };

  const now = Date.now();
  if (data.stale) {
    const fetchedAt = data.fetchedAt;
    if (typeof fetchedAt !== 'number' || !Number.isSafeInteger(fetchedAt) ||
        fetchedAt > now || now - fetchedAt >= MAX_AGE_MS) throw new Error('Expired chapter feed.');
    return { ...feed, stale: true, fetchedAt };
  }

  // HTTP and edge hits must not restart the 24-hour retention window.
  const fetchedAt = Number(res.headers?.get('X-Chapters-Fetched-At') ?? now);
  if (!feed.unsupported && feed.error === undefined && Number.isSafeInteger(fetchedAt) &&
      fetchedAt <= now && now - fetchedAt < MAX_AGE_MS && JSON.stringify(feed).length <= 256_000) {
    feedCache.delete(link.url);
    if (feedCache.size >= MAX_FEEDS) feedCache.delete(feedCache.keys().next().value!);
    feedCache.set(link.url, { fetchedAt, feed });
  }
  return feed;
}

/** Share one request per source, but cancel the transport only when its last reader leaves. */
export async function fetchOfficialChapters(
  link: OfficialReadLink,
  signal?: AbortSignal,
): Promise<OfficialChapterFeed> {
  signal?.throwIfAborted();
  const url = link.url;
  if (!isOfficialFeedUrl(url) || !sanitizeOfficialUrl(url)) {
    return {
      publisher: link.label, region: link.region, sourceUrl: url, feedUrl: '',
      total: 0, chapters: [], unsupported: true,
    };
  }
  const cached = feedCache.get(url);
  if (cached) {
    const age = Date.now() - cached.fetchedAt;
    if (age < 0 || age >= MAX_AGE_MS) feedCache.delete(url);
    else if (age < CACHE_TTL_MS) return cached.feed;
  }

  let request = pending.get(url);
  if (!request) {
    const controller = new AbortController();
    const promise = loadFeed(link, controller.signal).finally(() => {
      if (pending.get(url)?.controller === controller) pending.delete(url);
    });
    request = { controller, promise, users: 0 };
    if (pending.size < MAX_FEEDS) pending.set(url, request);
  }
  const shared = request;
  shared.users++;
  if (!signal) return shared.promise;
  return new Promise((resolve, reject) => {
    const abort = () => {
      reject(signal.reason);
      if (--shared.users === 0) {
        if (pending.get(url) === shared) pending.delete(url);
        shared.controller.abort();
      }
    };
    signal.addEventListener('abort', abort, { once: true });
    shared.promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
