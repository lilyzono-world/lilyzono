import { pickOfficialFeedLinks, fetchOfficialChapters, type OfficialChapterFeed, type OfficialChapterItem } from './official-chapters.js';
import { COMIC_ORIGINS, mapMediaRow, type AniListMediaRow, type ComicCategory, type OfficialMangaItem, type OfficialReadLink } from './official-directory.js';
import type { ChapterHistoryRecord } from './history.js';
import type { FollowedMangaEntry } from './official-library.js';

export interface HomeTitle extends OfficialMangaItem { homeGenres: string[] }
export interface HomeCatalog {
  trending: HomeTitle[];
  finished: HomeTitle[];
  isekai: HomeTitle[];
}

export interface HomeRelease {
  item: HomeTitle;
  chapter: OfficialChapterItem;
  publisher: string;
  staleSince?: number;
}

const MEDIA_FIELDS = `{
  id type isAdult countryOfOrigin format status chapters averageScore genres synonyms
  title { english romaji native }
  coverImage { large medium }
  description(asHtml: false)
  externalLinks { url site type }
}`;
const SCOPE = 'type: MANGA, countryOfOrigin_in: $origins, format_in: [MANGA, ONE_SHOT], isAdult: false';
const HOME_QUERY = `query LilyzonoHome($origins: [CountryCode]) {
  trending: Page(page: 1, perPage: 36) { media(${SCOPE}, sort: [TRENDING_DESC, POPULARITY_DESC]) ${MEDIA_FIELDS} }
  finished: Page(page: 1, perPage: 18) { media(${SCOPE}, status: FINISHED, sort: [SCORE_DESC, POPULARITY_DESC]) ${MEDIA_FIELDS} }
  isekai: Page(page: 1, perPage: 18) { media(${SCOPE}, tag: "Isekai", sort: [TRENDING_DESC, POPULARITY_DESC]) ${MEDIA_FIELDS} }
}`;

/** A public, category-only request. Reading progress and preferences are never variables. */
export async function fetchHomeCatalog(category: ComicCategory, signal: AbortSignal): Promise<HomeCatalog> {
  const origins = COMIC_ORIGINS[category];
  const response = await fetch('https://graphql.anilist.co', {
    method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', signal,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query: HOME_QUERY, variables: { origins } }),
  });
  if (!response.ok) throw new Error(`AniList HTTP ${response.status}`);
  const data = (await response.json())?.data;
  if (!Array.isArray(data?.trending?.media) || !Array.isArray(data?.finished?.media) || !Array.isArray(data?.isekai?.media)) {
    throw new Error('Unavailable discovery catalog');
  }
  const map = (rows: AniListMediaRow[], limit: number, finished = false): HomeTitle[] => {
    const seen = new Set<number>();
    const result: HomeTitle[] = [];
    for (const row of rows.slice(0, limit)) {
      if (!row || !origins.includes(row.countryOfOrigin ?? '') || (row.format !== 'MANGA' && row.format !== 'ONE_SHOT') ||
          (finished && row.status !== 'FINISHED')) continue;
      const item = mapMediaRow(row);
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      const homeGenres = (Array.isArray(row.genres) ? row.genres : []).filter(g => typeof g === 'string').slice(0, 12);
      result.push({ ...item, homeGenres });
    }
    return result;
  };
  return { trending: map(data.trending.media, 36), finished: map(data.finished.media, 18, true), isekai: map(data.isekai.media, 18) };
}

export function getContinueReading(records: readonly ChapterHistoryRecord[]): ChapterHistoryRecord[] {
  return records.filter(record => !record.total || record.position + 1 < record.total)
    .sort((a, b) => b.time - a.time).slice(0, 30);
}

const titleKey = (title: string): string => title.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]+/gu, '');

/** Match only full names and known aliases, never a substring or an inferred remote filename. */
export function matchingLocalChapters(
  item: Pick<OfficialMangaItem, 'title' | 'nativeTitle' | 'subtitle' | 'synonyms'>,
  records: readonly ChapterHistoryRecord[],
): ChapterHistoryRecord[] {
  const aliases = new Set([item.title, item.nativeTitle, ...item.subtitle.split(' · '), ...item.synonyms].map(titleKey).filter(Boolean));
  return records.filter(record => aliases.has(titleKey(record.title))).sort((a, b) => b.time - a.time).slice(0, 12);
}

/** Score affinities once per known series, not once per chapter read. */
export function rankHomeRecommendations(
  pool: readonly HomeTitle[],
  follows: readonly FollowedMangaEntry[],
  history: readonly ChapterHistoryRecord[],
  known: readonly HomeTitle[] = pool,
  localFavorites: readonly string[] = [],
): { items: HomeTitle[]; personalized: boolean } {
  const weights = new Map<string, number>();
  const exclude = new Set(follows.map(item => item.id));
  const add = (genres: string[], weight: number) => {
    for (const genre of new Set(genres)) weights.set(genre, (weights.get(genre) ?? 0) + weight);
  };
  for (const item of follows) add(item.genres, item.favorite ? 4 : item.lastReadAt ? 3 : 1);
  const read = new Set(history.map(record => titleKey(record.title)).filter(Boolean));
  const favorite = new Set(localFavorites.map(titleKey).filter(Boolean));
  for (const item of known) {
    if (exclude.has(item.id)) continue;
    const keys = [item.title, item.nativeTitle, ...item.synonyms, ...item.subtitle.split(' · ')].map(titleKey).filter(Boolean);
    const savedFavorite = keys.some(key => favorite.has(key));
    if (savedFavorite || keys.some(key => read.has(key))) {
      exclude.add(item.id);
      add(item.homeGenres, savedFavorite ? 4 : 2);
    }
  }
  const candidates = pool.filter(item => !exclude.has(item.id));
  const scored = candidates.map(item => ({
    item, score: [...new Set(item.homeGenres)].reduce((sum, genre) => sum + (weights.get(genre) ?? 0), 0),
  })).sort((a, b) => b.score - a.score);
  const matches = scored.filter(entry => entry.score > 0);
  return matches.length
    ? { items: matches.map(entry => entry.item), personalized: true }
    : { items: candidates, personalized: false };
}

const RELEASE_WINDOW = 30 * 24 * 60 * 60_000;

export function newestHomeChapter(feed: OfficialChapterFeed, now = Date.now()): OfficialChapterItem | undefined {
  if (feed.unsupported) return undefined;
  let newest: OfficialChapterItem | undefined;
  let latest = now - RELEASE_WINDOW;
  for (const chapter of feed.chapters) {
    const time = Date.parse(chapter.publishedAt);
    if (time > latest && time <= now) {
      latest = time;
      newest = chapter;
    }
  }
  return newest;
}

/** Scan a bounded set from the public trending pool; don't send the private library to the feed proxy. */
export async function fetchHomeReleases(
  pool: readonly HomeTitle[], signal: AbortSignal,
  fetchFeed: typeof fetchOfficialChapters = fetchOfficialChapters,
): Promise<{ releases: HomeRelease[]; failed: boolean }> {
  const selected: Array<{ item: HomeTitle; link: OfficialReadLink }> = [];
  const visited = new Set<string>();
  for (const item of pool) {
    const link = pickOfficialFeedLinks(item.directLinks).find(candidate => !visited.has(candidate.url));
    if (!link) continue;
    visited.add(link.url);
    selected.push({ item, link });
    if (selected.length >= 6) break;
  }
  const now = Date.now();
  const results: HomeRelease[] = [];
  let failed = false;
  let next = 0;
  const worker = async () => {
    while (!signal.aborted && next < selected.length) {
      const { item, link } = selected[next++];
      try {
        const feed = await fetchFeed(link, signal);
        const chapter = newestHomeChapter(feed, now);
        if (chapter) results.push({ item, chapter, publisher: feed.publisher, staleSince: feed.stale ? feed.fetchedAt : undefined });
      } catch {
        failed = true;
      }
    }
  };
  await Promise.all([worker(), worker()]);
  const seen = new Set<string>();
  const releases = results.sort((a, b) => Date.parse(b.chapter.publishedAt) - Date.parse(a.chapter.publishedAt))
    .filter(({ chapter }) => {
      if (seen.has(chapter.url)) return false;
      seen.add(chapter.url);
      return true;
    });
  return { releases, failed };
}
