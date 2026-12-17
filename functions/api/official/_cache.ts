import { matchOfficialFeedHost, type OfficialChaptersResponse, type OfficialFeedRule } from './_rss.js';

export const FRESH_SECONDS = 1800;
export const RETAIN_SECONDS = 24 * 60 * 60;
export const FETCHED_AT = 'X-Chapters-Fetched-At';
const MAX_CACHE_CHARS = 256_000;

// Never use the incoming request (cookies, unrelated query parameters, etc.) as the cache key.
export function chapterCache(request: Request, sourceUrl: string) {
  try {
    const cache = (globalThis.caches as CacheStorage & { default?: Cache })?.default;
    if (!cache || request.method !== 'GET' || sourceUrl.length > 2048) return;
    const url = new URL('/api/official/chapters/cache-v1', request.url);
    url.searchParams.set('url', sourceUrl);
    return { cache, key: new Request(url.href), sourceUrl };
  } catch {
    return undefined;
  }
}

type ChapterCache = ReturnType<typeof chapterCache>;

export async function readChapters(slot: ChapterCache, rule: OfficialFeedRule) {
  if (!slot) return;
  try {
    const hit = await slot.cache.match(slot.key);
    if (hit?.status !== 200) return;
    const stamp = hit.headers.get(FETCHED_AT);
    if (!stamp) return;
    const fetchedAt = Number(stamp);
    const age = Date.now() - fetchedAt;
    if (!Number.isSafeInteger(fetchedAt) || age < 0 || age >= RETAIN_SECONDS * 1000) return;
    const text = await hit.text();
    if (text.length > MAX_CACHE_CHARS) return;
    const feed: OfficialChaptersResponse & { stale?: boolean } = JSON.parse(text);
    if (feed.sourceUrl !== slot.sourceUrl || feed.stale || feed.error !== undefined || feed.unsupported ||
        matchOfficialFeedHost(feed.feedUrl)?.rule.host !== rule.host ||
        !Array.isArray(feed.chapters) || !feed.chapters.length || feed.chapters.length > 200 ||
        feed.total !== feed.chapters.length) return;

    // Keep the same publisher boundary and metadata-only shape as the RSS parser.
    const chapters = [];
    for (const { title, url, chapterNumber, publishedAt } of feed.chapters) {
      if (typeof title !== 'string' || !title || title.length > 160 ||
          typeof chapterNumber !== 'string' || typeof publishedAt !== 'string' ||
          matchOfficialFeedHost(url)?.rule.host !== rule.host) return;
      chapters.push({ title, url, publishedAt, chapterNumber });
    }
    return {
      fetchedAt,
      feed: {
        publisher: rule.label, region: rule.region, sourceUrl: slot.sourceUrl,
        feedUrl: feed.feedUrl, total: chapters.length, chapters,
      },
    };
  } catch {
    return undefined; // Eviction, corrupt entries and Cache API failures are all misses.
  }
}

export async function storeChapters(
  context: PagesContext & { waitUntil?(work: Promise<void>): void },
  slot: ChapterCache,
  feed: OfficialChaptersResponse,
  fetchedAt: number,
): Promise<void> {
  if (!slot || !feed.chapters.length || feed.unsupported || feed.error) return;
  try {
    const text = JSON.stringify(feed);
    if (text.length > MAX_CACHE_CHARS) return;
    // Only the internal copy lives beyond the public freshness window.
    const response = new Response(text, { headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': `public, max-age=${RETAIN_SECONDS}`,
      [FETCHED_AT]: String(fetchedAt),
    } });
    const write = slot.cache.put(slot.key, response).catch(() => {});
    if (context.waitUntil) context.waitUntil(write);
    else await write;
  } catch {
    // Cache availability must never determine whether a good feed reaches the user.
  }
}
