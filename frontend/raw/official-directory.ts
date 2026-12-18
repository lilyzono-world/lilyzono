import {
  buildRelaxedSearchTerms,
  normalizeSearchText,
  resolveLocalTitleSuggestions,
  suggestCorrectedQuery,
  type TitleSuggestion,
} from './official-search-intel.js';
import { readerCore } from './reader-wasm.js';

export { comicKind, coverAccentHue, displayGenres, getTitleMonogram, OFFICIAL_GENRES } from './library-presentation.js';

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

export type OfficialSortOption =
  | 'SEARCH_MATCH'
  | 'TRENDING_DESC'
  | 'POPULARITY_DESC'
  | 'SCORE_DESC'
  | 'UPDATED_AT_DESC';

export type OfficialStatusFilter = '' | 'RELEASING' | 'FINISHED' | 'HIATUS' | 'CANCELLED' | 'NOT_YET_RELEASED';

export type ComicCategory = 'Manga' | 'Manhwa' | 'Manhua';
export const COMIC_ORIGINS: Record<ComicCategory, readonly string[]> = {
  Manga: ['JP'], Manhwa: ['KR'], Manhua: ['CN', 'TW', 'HK'],
};

function categoryVariables(category?: ComicCategory, origin?: string): Record<string, unknown> {
  const origins = category && COMIC_ORIGINS[category];
  if (origin && /^[A-Z]{2}$/.test(origin) && (!origins || origins.includes(origin))) return { origin };
  if (!origins) return {};
  return origins.length === 1 ? { origin: origins[0] } : { origins };
}

export interface OfficialSearchOptions {
  query?: string;
  genre?: string;
  countryOfOrigin?: string;
  category?: ComicCategory;
  format?: string;
  year?: number;
  minScore?: number;
  status?: OfficialStatusFilter;
  sort?: OfficialSortOption;
  page?: number;
  skipAutoCorrect?: boolean;
}

export interface OfficialSearchResult {
  items: OfficialMangaItem[];
  page: number;
  hasNextPage: boolean;
  resolvedQuery: string;
  autoCorrectedFrom?: string;
  didYouMean: TitleSuggestion[];
}

interface PublisherRule {
  host: string;
  label: string;
  region: 'jp' | 'global';
}

export const ANILIST_ENDPOINT = 'https://graphql.anilist.co';
const CACHE_TTL_MS = 5 * 60_000;

export const OFFICIAL_PUBLISHER_HOSTS: readonly PublisherRule[] = [
  // Official Japanese publisher platforms
  { host: 'shonenjumpplus.com', label: 'Shonen Jump+', region: 'jp' },
  { host: 'tonarinoyj.jp', label: 'Tonari no Young Jump', region: 'jp' },
  { host: 'sunday-webry.com', label: 'Sunday Webry', region: 'jp' },
  { host: 'comic-days.com', label: 'Comic Days', region: 'jp' },
  { host: 'pocket.shonenmagazine.com', label: 'Magazine Pocket', region: 'jp' },
  { host: 'comic-walker.com', label: 'KadoComi', region: 'jp' },
  { host: 'comic.pixiv.net', label: 'Pixiv Comic', region: 'jp' },
  { host: 'pixiv.net', label: 'Pixiv', region: 'jp' },
  { host: 'yanmaga.jp', label: 'YanMaga', region: 'jp' },
  { host: 'kuragebunch.com', label: 'Kurage Bunch', region: 'jp' },
  { host: 'comic-action.com', label: 'Web Action', region: 'jp' },
  { host: 'comic-gardo.com', label: 'Comic Gardo', region: 'jp' },
  { host: 'comic-zenon.com', label: 'Comic Zenon', region: 'jp' },
  { host: 'comic-fuz.com', label: 'COMIC FUZ', region: 'jp' },
  { host: 'ganganonline.com', label: 'Gangan Online', region: 'jp' },
  { host: 'magazine.jp.square-enix.com', label: 'Manga UP! JP', region: 'jp' },
  { host: 'manga-park.com', label: 'Manga Park', region: 'jp' },
  { host: 'championcross.jp', label: 'Champion Cross', region: 'jp' },
  { host: 'bookwalker.jp', label: 'BookWalker JP', region: 'jp' },
  { host: 'cmoa.jp', label: 'Comic Seymour', region: 'jp' },
  { host: 'ebookjapan.yahoo.co.jp', label: 'ebookjapan', region: 'jp' },
  // Official global / multilingual licensed platforms
  { host: 'mangaplus.shueisha.co.jp', label: 'MANGA Plus', region: 'global' },
  { host: 'viz.com', label: 'VIZ', region: 'global' },
  { host: 'kmanga.kodansha.com', label: 'K MANGA', region: 'global' },
  { host: 'global.manga-up.com', label: 'Manga UP!', region: 'global' },
  { host: 'webtoons.com', label: 'WEBTOON', region: 'global' },
  { host: 'tapas.io', label: 'Tapas', region: 'global' },
  { host: 'azuki.co', label: 'Azuki', region: 'global' },
  { host: 'j-novel.club', label: 'J-Novel Club', region: 'global' },
];

const ANILIST_QUERY = `
query ($search: String, $sort: [MediaSort], $page: Int, $perPage: Int, $genre: String, $status: MediaStatus, $origin: CountryCode, $origins: [CountryCode], $formats: [MediaFormat], $year: String, $minScore: Int) {
  Page(page: $page, perPage: $perPage) {
    pageInfo {
      currentPage
      hasNextPage
    }
    media(type: MANGA, search: $search, sort: $sort, genre: $genre, status: $status, countryOfOrigin: $origin, countryOfOrigin_in: $origins, format_in: $formats, startDate_like: $year, averageScore_greater: $minScore, isAdult: false) {
      id isAdult countryOfOrigin format
      title { romaji english native }
      synonyms
      coverImage { large medium }
      status
      chapters
      averageScore
      genres
      description(asHtml: false)
      externalLinks { url site type }
    }
  }
}
`;

export interface AniListMediaRow {
  id?: number;
  type?: string | null;
  isAdult?: boolean | null;
  countryOfOrigin?: string | null;
  format?: string | null;
  title?: { romaji?: string | null; english?: string | null; native?: string | null };
  synonyms?: string[] | null;
  coverImage?: { large?: string | null; medium?: string | null };
  status?: string | null;
  chapters?: number | null;
  averageScore?: number | null;
  genres?: string[] | null;
  description?: string | null;
  externalLinks?: Array<{ url?: string; site?: string; type?: string }> | null;
}

const queryCache = new Map<
  string,
  { expiresAt: number; items: OfficialMangaItem[]; hasNextPage: boolean; page: number }
>();

function matchPublisherHost(hostname: string): PublisherRule | undefined {
  const normalized = hostname.toLowerCase().replace(/^www\./, '');
  return OFFICIAL_PUBLISHER_HOSTS.find(rule => normalized === rule.host);
}

/** Validates an external URL against the strict HTTPS official publisher allowlist. */
export function sanitizeOfficialUrl(rawUrl: string | null | undefined): OfficialReadLink | null {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' || parsed.port || parsed.username || parsed.password) return null;
    const matched = matchPublisherHost(parsed.hostname);
    if (!matched) return null;
    // Direct readers to web pages, not image files, downloads, or machine feeds.
    const path = decodeURIComponent(parsed.pathname);
    if (/\/(?:rss|atom)(?:\/|$)|\.(?:avif|gif|jpe?g|png|webp|svg|pdf|zip|cb[rz]|epub|xml|rss|atom)\/?$/i.test(path)) return null;
    return {
      label: matched.label,
      url: parsed.toString(),
      region: matched.region,
      kind: 'direct',
    };
  } catch {
    return null;
  }
}

function linkSpecificityScore(url: string): number {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.toLowerCase();
    let score = 0;
    if (/\/(?:chapters?|episodes?|viewer|read)\b/.test(path)) score += 10;
    else if (/\/(?:titles?|detail|series|manga|comic|list)\b/.test(path)) score += 30;
    if (parsed.hostname.toLowerCase().endsWith('webtoons.com') && path.startsWith('/en/')) score += 8;
    if (parsed.search) score -= 2;
    return score * 100 - Math.min(80, path.length);
  } catch {
    return 0;
  }
}

/** Prefer a publisher's series page over an individual episode when both are available. */
export function classifyOfficialLinks(
  rawLinks: ReadonlyArray<{ url?: string; site?: string }> | null | undefined,
): OfficialReadLink[] {
  if (!Array.isArray(rawLinks)) return [];
  const byPublisher = new Map<string, OfficialReadLink>();
  for (const link of rawLinks) {
    const valid = sanitizeOfficialUrl(link?.url);
    if (!valid) continue;
    const existing = byPublisher.get(valid.label);
    if (!existing || linkSpecificityScore(valid.url) > linkSpecificityScore(existing.url)) {
      byPublisher.set(valid.label, valid);
    }
  }
  const direct = Array.from(byPublisher.values());
  direct.sort((a, b) => (a.region === b.region ? 0 : a.region === 'jp' ? -1 : 1));
  return direct.slice(0, 6);
}

/** Generates safe HTTPS search links on major Japanese licensed platforms for any title. */
export function buildOfficialSearchLinks(nativeTitle: string, fallbackTitle: string): OfficialReadLink[] {
  const query = (nativeTitle || fallbackTitle).trim().slice(0, 80);
  if (!query) return [];
  const encoded = encodeURIComponent(query);
  return [
    {
      label: 'Shonen Jump+',
      url: `https://shonenjumpplus.com/search?q=${encoded}`,
      region: 'jp',
      kind: 'search',
    },
    {
      label: 'KadoComi',
      url: `https://comic-walker.com/search?keyword=${encoded}`,
      region: 'jp',
      kind: 'search',
    },
    {
      label: 'Pixiv Comic',
      url: `https://comic.pixiv.net/search?q=${encoded}`,
      region: 'jp',
      kind: 'search',
    },
    {
      label: 'BookWalker JP',
      url: `https://bookwalker.jp/search/?word=${encoded}`,
      region: 'jp',
      kind: 'search',
    },
  ];
}

export function cleanFullSynopsis(raw: string | null | undefined, maxLen = 900): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

export function cleanSynopsis(raw: string | null | undefined): string {
  return cleanFullSynopsis(raw, 148);
}

export function formatMangaStatus(status: string | null | undefined): string {
  switch (status) {
    case 'RELEASING':
      return 'Đang ra';
    case 'FINISHED':
      return 'Hoàn thành';
    case 'HIATUS':
      return 'Tạm ngưng';
    case 'NOT_YET_RELEASED':
      return 'Sắp ra';
    case 'CANCELLED':
      return 'Đã hủy';
    default:
      return '';
  }
}

/** The directory and existing local library records store Vietnamese status labels. */
export function displayMangaStatus(status: string, isEn: boolean): string {
  const label = formatMangaStatus(status) || status;
  if (!isEn) return label;
  switch (label) {
    case 'Đang ra': return 'Releasing';
    case 'Hoàn thành': return 'Finished';
    case 'Tạm ngưng': return 'On hiatus';
    case 'Sắp ra': return 'Upcoming';
    case 'Đã hủy': return 'Cancelled';
    default: return label;
  }
}

/** Validates HTTPS cover image URLs. */
export function sanitizeCoverUrl(rawUrl: string | null | undefined): string {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' || parsed.port || parsed.username || parsed.password) return '';
    return /^s\d+\.anilist\.co$/.test(parsed.hostname) ? parsed.toString() : '';
  } catch {
    return '';
  }
}

export function isAniListId(id: unknown): id is number {
  return typeof id === 'number' && Number.isInteger(id) && id > 0 && id <= 2_147_483_647;
}

export function mapMediaRow(row: AniListMediaRow): OfficialMangaItem | null {
  if (!isAniListId(row?.id) || row.isAdult || (row.type && row.type !== 'MANGA')) return null;
  const nativeTitle = typeof row.title?.native === 'string' ? row.title.native.trim() : '';
  const romaji = typeof row.title?.romaji === 'string' ? row.title.romaji.trim() : '';
  const english = typeof row.title?.english === 'string' ? row.title.english.trim() : '';
  const title = english || romaji || nativeTitle;
  if (!title) return null;
  const subtitleParts = [...new Set([nativeTitle, romaji].filter(value => value && value !== title))];
  const synonyms = Array.isArray(row.synonyms)
    ? row.synonyms.filter((s): s is string => typeof s === 'string' && Boolean(s.trim())).slice(0, 6)
    : [];
  return {
    id: row.id,
    title,
    nativeTitle,
    subtitle: subtitleParts.join(' · '),
    synonyms,
    coverUrl: sanitizeCoverUrl(row.coverImage?.large || row.coverImage?.medium),
    status: formatMangaStatus(row.status),
    chapters: typeof row.chapters === 'number' && row.chapters > 0 ? row.chapters : null,
    score: typeof row.averageScore === 'number' && row.averageScore > 0 ? row.averageScore : null,
    ...(typeof row.countryOfOrigin === 'string' && /^[A-Z]{2}$/.test(row.countryOfOrigin) ? { countryOfOrigin: row.countryOfOrigin } : {}),
    ...(typeof row.format === 'string' && /^(MANGA|ONE_SHOT|NOVEL)$/.test(row.format) ? { format: row.format } : {}),
    genres: Array.isArray(row.genres) ? row.genres.filter(g => typeof g === 'string' && g.trim()).slice(0, 3) : [],
    synopsis: cleanSynopsis(row.description),
    fullSynopsis: cleanFullSynopsis(row.description, 900),
    directLinks: classifyOfficialLinks(row.externalLinks),
    searchLinks: buildOfficialSearchLinks(nativeTitle, romaji || title),
  };
}

function rankOfficialResults(items: OfficialMangaItem[], query: string): OfficialMangaItem[] {
  const normQuery = normalizeSearchText(query);
  if (!normQuery) return items;
  return items
    .map((item, idx) => {
      let boost = 0;
      const titleNorm = normalizeSearchText(item.title);
      const subtitleNorm = normalizeSearchText(item.subtitle);
      if (titleNorm === normQuery || item.synonyms.some(s => normalizeSearchText(s) === normQuery)) {
        boost += 40;
      } else if (titleNorm.startsWith(normQuery) || subtitleNorm.startsWith(normQuery)) {
        boost += 20;
      }
      if (item.directLinks.some(link => link.region === 'jp')) boost += 12;
      else if (item.directLinks.length > 0) boost += 6;
      return { item, idx, boost };
    })
    .sort((a, b) => (b.boost !== a.boost ? b.boost - a.boost : a.idx - b.idx))
    .map(entry => entry.item);
}

async function queryAniList(
  variables: Record<string, unknown>,
  cacheKey: string,
  signal?: AbortSignal,
): Promise<{ items: OfficialMangaItem[]; page: number; hasNextPage: boolean }> {
  const cached = queryCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { items: cached.items, page: cached.page, hasNextPage: cached.hasNextPage };
  }
  const response = await fetch(ANILIST_ENDPOINT, {
    method: 'POST',
    credentials: 'omit',
    signal: signal ?? AbortSignal.timeout(12_000),
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ query: ANILIST_QUERY, variables }),
  });
  if (response.status === 429) {
    throw new Error('AniList đang giới hạn lượt tìm kiếm tạm thời, hãy thử lại sau vài giây.');
  }
  if (!response.ok) {
    throw new Error(`Không tra cứu được danh mục chính chủ (HTTP ${response.status}).`);
  }
  const json = (await response.json()) as {
    data?: { Page?: { pageInfo?: { currentPage?: number; hasNextPage?: boolean }; media?: AniListMediaRow[] } };
  };
  const pageData = json?.data?.Page;
  const rows = pageData?.media;
  if (!Array.isArray(rows)) throw new Error('Không nhận được dữ liệu tìm truyện từ AniList.');
  const items = rows.map(mapMediaRow).filter((item): item is OfficialMangaItem => item !== null);
  const page = typeof pageData?.pageInfo?.currentPage === 'number' ? pageData.pageInfo.currentPage : 1;
  const hasNextPage = Boolean(pageData?.pageInfo?.hasNextPage);
  queryCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, items, page, hasNextPage });
  return { items, page, hasNextPage };
}

function dedupeSuggestions(
  candidates: ReadonlyArray<TitleSuggestion>,
  excludeQuery: string,
): TitleSuggestion[] {
  const excluded = normalizeSearchText(excludeQuery);
  const seen = new Set<string>();
  const out: TitleSuggestion[] = [];
  for (const item of candidates) {
    const queryKey = normalizeSearchText(item.query);
    const labelKey = normalizeSearchText(item.label);
    const primary = queryKey || labelKey;
    if (!primary || queryKey === excluded || labelKey === excluded) continue;
    if ((queryKey && seen.has(queryKey)) || (labelKey && seen.has(labelKey))) continue;
    if (queryKey) seen.add(queryKey);
    if (labelKey) seen.add(labelKey);
    out.push(item);
    if (out.length >= 4) break;
  }
  return out;
}

/** Smart search with Vietnamese/acronym aliases, typo recovery, filters, sorting, and pagination. */
export async function searchOfficialMangaAdvanced(
  options: OfficialSearchOptions = {},
): Promise<OfficialSearchResult> {
  const rawQuery = (options.query || '').trim().slice(0, 100);
  const page = Math.max(1, Math.floor(options.page || 1));
  const genre = (options.genre || '').trim() || undefined;
  const status = options.status || undefined;
  const scope = categoryVariables(options.category, options.countryOfOrigin);
  const formats = options.format === 'MANGA' || options.format === 'ONE_SHOT' ? [options.format]
    : options.category ? ['MANGA', 'ONE_SHOT'] : undefined;
  const year = options.year && Number.isInteger(options.year) && options.year >= 1900 && options.year <= 2099 ? `${options.year}%` : undefined;
  const minScore = options.minScore && Number.isInteger(options.minScore) && options.minScore >= 1 && options.minScore <= 100
    ? options.minScore - 1 : undefined;
  const sortMode = options.sort || 'SEARCH_MATCH';
  const useLocalAliases = !options.category || options.category === 'Manga';

  let resolvedQuery = rawQuery;
  let autoCorrectedFrom: string | undefined;
  if (rawQuery) await readerCore();
  const localInfo = rawQuery && useLocalAliases
    ? resolveLocalTitleSuggestions(rawQuery, 5)
    : { exactAlias: undefined, hasPrefixMatch: false, suggestions: [] as TitleSuggestion[] };

  if (rawQuery && useLocalAliases && !options.skipAutoCorrect) {
    const correction = suggestCorrectedQuery(rawQuery);
    if (correction && normalizeSearchText(correction.query) !== normalizeSearchText(rawQuery)) {
      resolvedQuery = correction.query;
      autoCorrectedFrom = rawQuery;
    }
  }

  const buildVars = (searchTerm: string): { vars: Record<string, unknown>; key: string } => {
    const sortList = searchTerm
      ? sortMode === 'SEARCH_MATCH'
        ? ['SEARCH_MATCH', 'POPULARITY_DESC']
        : [sortMode, 'SEARCH_MATCH']
      : sortMode === 'SEARCH_MATCH'
        ? ['TRENDING_DESC', 'POPULARITY_DESC']
        : [sortMode, 'POPULARITY_DESC'];
    const vars: Record<string, unknown> = {
      ...(searchTerm ? { search: searchTerm } : {}),
      ...(genre ? { genre } : {}),
      ...scope,
      ...(formats ? { formats } : {}),
      ...(year ? { year } : {}),
      ...(minScore !== undefined ? { minScore } : {}),
      ...(status ? { status } : {}),
      sort: sortList,
      page,
      perPage: 12,
    };
    return {
      vars,
      key: JSON.stringify(['search', { ...vars, search: searchTerm.toLowerCase() }]),
    };
  };

  const first = buildVars(resolvedQuery);
  let res = await queryAniList(first.vars, first.key);
  const extraCandidates: TitleSuggestion[] = [...localInfo.suggestions];

  // Recover from typos with local aliases and relaxed AniList queries only.
  if (page === 1 && res.items.length === 0 && rawQuery) {
    if (!localInfo.suggestions.length) {
      for (const relaxed of buildRelaxedSearchTerms(rawQuery)) {
        const relaxedReq = buildVars(relaxed);
        const relaxedRes = await queryAniList(relaxedReq.vars, relaxedReq.key).catch(() => null);
        if (relaxedRes && relaxedRes.items.length > 0) {
          for (const item of relaxedRes.items.slice(0, 4)) {
            extraCandidates.push({
              query: item.title,
              label: item.title,
              subtitle: item.subtitle || undefined,
              coverUrl: item.coverUrl || undefined,
              reason: 'live',
              score: 0.72,
            });
          }
          break;
        }
      }
    }

    const bestRecovery = dedupeSuggestions(extraCandidates, resolvedQuery)[0];
    if (bestRecovery && !options.skipAutoCorrect) {
      const retryReq = buildVars(bestRecovery.query);
      const retryRes = await queryAniList(retryReq.vars, retryReq.key).catch(() => null);
      if (retryRes && retryRes.items.length > 0) {
        res = retryRes;
        autoCorrectedFrom = rawQuery;
        resolvedQuery = bestRecovery.query;
      }
    }
  }

  return {
    items: sortMode === 'SEARCH_MATCH' ? rankOfficialResults(res.items, resolvedQuery) : res.items,
    page: res.page,
    hasNextPage: res.hasNextPage,
    resolvedQuery,
    autoCorrectedFrom,
    didYouMean: dedupeSuggestions(extraCandidates, resolvedQuery),
  };
}

/** Provides fast hybrid local-alias + live AniList autocomplete suggestions. */
export async function fetchOfficialAutocomplete(
  rawQuery: string,
  signal?: AbortSignal,
  category?: ComicCategory,
): Promise<TitleSuggestion[]> {
  const clean = rawQuery.trim().slice(0, 80);
  if (clean.length < 2) return [];
  await readerCore();
  const { exactAlias, suggestions: localMatches } = !category || category === 'Manga'
    ? resolveLocalTitleSuggestions(clean, 4) : { exactAlias: undefined, suggestions: [] };
  const searchTerm = exactAlias?.query || clean;

  let liveItems: OfficialMangaItem[] = [];
  try {
    const res = await queryAniList(
      { search: searchTerm, sort: ['SEARCH_MATCH', 'POPULARITY_DESC'], page: 1, perPage: 6,
        ...categoryVariables(category), ...(category ? { formats: ['MANGA', 'ONE_SHOT'] } : {}) },
      `ac:${category ?? ''}:${searchTerm.toLowerCase()}`,
      signal,
    );
    liveItems = res.items;
  } catch {
    // Gracefully return instant local suggestions on network/abort errors.
  }

  const merged: TitleSuggestion[] = [...localMatches];
  for (const item of liveItems) {
    merged.push({
      query: item.title,
      label: item.title,
      subtitle: item.subtitle || undefined,
      coverUrl: item.coverUrl || undefined,
      reason: 'live',
      score: 0.8,
    });
  }

  const seen = new Set<string>();
  const unique: TitleSuggestion[] = [];
  for (const cand of merged) {
    const queryKey = normalizeSearchText(cand.query);
    const labelKey = normalizeSearchText(cand.label);
    const primaryKey = labelKey || queryKey;
    if (!primaryKey || (labelKey && seen.has(labelKey)) || (queryKey && seen.has(queryKey))) continue;
    if (labelKey) seen.add(labelKey);
    if (queryKey) seen.add(queryKey);
    const matchingLive = liveItems.find(item => {
      const tNorm = normalizeSearchText(item.title);
      const sNorm = normalizeSearchText(item.subtitle);
      return (
        (labelKey && tNorm === labelKey) ||
        (queryKey && (tNorm === queryKey || sNorm.includes(queryKey)))
      );
    });
    unique.push({
      ...cand,
      coverUrl: cand.coverUrl || matchingLive?.coverUrl || undefined,
    });
    if (unique.length >= 7) break;
  }
  return unique;
}

/** Searches public AniList manga metadata and attaches verified official publisher links. */
export async function searchOfficialManga(query: string): Promise<OfficialMangaItem[]> {
  const clean = query.trim().slice(0, 100);
  if (!clean) throw new Error('Nhập tên manga cần tìm trước.');
  const result = await searchOfficialMangaAdvanced({ query: clean });
  return result.items;
}

/** Fetches popular/trending manga metadata with verified official publisher links. */
export async function fetchTrendingOfficialManga(): Promise<OfficialMangaItem[]> {
  const result = await searchOfficialMangaAdvanced({ sort: 'TRENDING_DESC' });
  return result.items;
}

const DAY = 86400;
const dailyTrends = 'trends(perPage: 7, sort: [DATE_DESC]) { nodes { date trending } }';
const weeklyStaff = 'staff(perPage: 3) { nodes { name { full } } }';
const weeklyQuery = `query LilyzonoWeekly($origin: CountryCode, $origins: [CountryCode]) {
  Page(page: 1, perPage: 50) {
    media(type: MANGA, countryOfOrigin: $origin, countryOfOrigin_in: $origins, format_in: [MANGA, ONE_SHOT], isAdult: false, sort: [TRENDING_DESC, POPULARITY_DESC]) {
      id isAdult countryOfOrigin format title { english romaji native } coverImage { large medium } bannerImage
      ${weeklyStaff}
      genres averageScore status chapters description(asHtml: false) externalLinks { url }
      ${dailyTrends}
    }
  }
}`;

export interface WeeklyItem extends OfficialMangaItem {
  bannerUrl: string;
  creators: string[];
}

type Candidate = AniListMediaRow & {
  bannerImage?: string | null;
  staff?: { nodes?: Array<{ name?: { full?: string | null } } | null> | null } | null;
  trends?: { nodes?: Array<{ date: number; trending: number } | null> | null } | null;
};

// AniList's default TRENDING_DESC is instantaneous. Rank the candidate pool by daily activity instead.
export function rankWeekly(rows: Candidate[], now = Date.now()): { weekly: boolean; items: WeeklyItem[] } {
  const seen = new Set<number>();
  const candidates: Array<{ item: WeeklyItem; score: number }> = [];
  const end = Math.floor(now / 1000);
  const today = Math.floor(end / DAY);
  // Some days AniList has not published today's sample yet. Use seven reported UTC days.
  const through = rows.some(row => row?.trends?.nodes?.some(n => n && n.date <= end && Math.floor(n.date / DAY) === today))
    ? today : today - 1;
  for (const row of rows) {
    if (!row || row.isAdult) continue;
    const item = mapMediaRow(row);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    const days = new Map<number, number>();
    for (const node of row.trends?.nodes ?? []) {
      if (!node || !Number.isFinite(node.date) || node.date > end) continue;
      if (!Number.isFinite(node.trending) || node.trending < 0) continue;
      const day = Math.floor(node.date / DAY);
      if (day > through - 7 && day <= through && !days.has(day)) days.set(day, node.trending);
    }
    const score = [...days.values()].reduce((sum, value) => sum + value, 0);
    const names = row.staff?.nodes?.map(person => person?.name?.full?.trim() ?? '').filter(Boolean) ?? [];
    candidates.push({
      item: { ...item, bannerUrl: sanitizeCoverUrl(row.bannerImage), creators: [...new Set(names)].slice(0, 3) },
      score: days.size === 7 ? score : 0,
    });
  }
  const ranked = candidates.filter(entry => entry.score > 0).sort((a, b) => b.score - a.score);
  const weekly = ranked.length >= 10;
  return { weekly, items: (weekly ? ranked : candidates).slice(0, 10).map(entry => entry.item) };
}

export async function fetchWeeklyShelf(category: ComicCategory, includeHistory = true, includeStaff = true): Promise<ReturnType<typeof rankWeekly>> {
  const withHistory = includeHistory ? weeklyQuery : weeklyQuery.replace(dailyTrends, '');
  const query = includeStaff ? withHistory : withHistory.replace(weeklyStaff, '');
  const response = await fetch(ANILIST_ENDPOINT, {
    method: 'POST', credentials: 'omit', signal: AbortSignal.timeout(10_000),
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, variables: categoryVariables(category) }),
  });
  // The service may restrict nested pagination. Never label a snapshot as a weekly ranking.
  if (includeStaff && response.status === 400) return fetchWeeklyShelf(category, includeHistory, false);
  if (includeHistory && response.status === 400) return fetchWeeklyShelf(category, false, false);
  if (!response.ok) throw new Error(`AniList ${response.status}`);
  const json = await response.json() as { data?: { Page?: { media?: Candidate[] } } };
  const rows = json.data?.Page?.media;
  if (!Array.isArray(rows) && includeStaff) return fetchWeeklyShelf(category, includeHistory, false);
  if (!Array.isArray(rows) && includeHistory) return fetchWeeklyShelf(category, false, false);
  if (!Array.isArray(rows)) throw new Error('No ranking data');
  const result = rankWeekly(rows);
  if (!result.items.length) throw new Error('Empty ranking');
  return result;
}
