import { getAppMode, setAppMode } from '../app-mode.js';
import { getUiLanguage, onUiLanguageChange, t } from '../i18n.js';
import { maybeById } from '../types/dom.js';
import { createOfficialCoverElement } from './library-ui.js';
import {
  ANILIST_ENDPOINT,
  type AniListMediaRow,
  cleanFullSynopsis,
  isAniListId,
  mapMediaRow,
  type OfficialMangaItem,
  sanitizeCoverUrl,
} from './official-directory.js';

const seriesCardFields = `
  id type isAdult countryOfOrigin format status chapters averageScore genres
  title { romaji english native }
  coverImage { large medium }
`;
const seriesCoreFields = `
  ${seriesCardFields}
  bannerImage startDate { year }
  synonyms description(asHtml: false) externalLinks { url site type }
`;
const seriesDetailQuery = `query LilyzonoSeriesDetail($id: Int!) {
  Media(id: $id, type: MANGA, isAdult: false) {
    ${seriesCoreFields}
    staff(perPage: 8) { edges { role node { id name { full native } } } }
    recommendations(perPage: 12, sort: [RATING_DESC]) { nodes { mediaRecommendation { ${seriesCardFields} } } }
  }
}`;
const seriesCoreQuery = `query LilyzonoSeriesCore($id: Int!) {
  Media(id: $id, type: MANGA, isAdult: false) { ${seriesCoreFields} }
}`;
const seriesStaffQuery = `query LilyzonoSeriesStaffWorks($ids: [Int]) {
  Page(page: 1, perPage: 3) {
    staff(id_in: $ids) { staffMedia(page: 1, perPage: 8, type: MANGA, sort: [POPULARITY_DESC]) { nodes { ${seriesCardFields} } } }
  }
}`;

type StaffCredit = { id: number; name: string; role: string };
type SeriesRow = AniListMediaRow & {
  bannerImage?: string | null;
  startDate?: { year?: number | null } | null;
  staff?: { edges?: Array<{ role?: string | null; node?: {
    id?: number; name?: { full?: string | null; native?: string | null };
  } | null } | null> | null } | null;
  recommendations?: { nodes?: Array<{ mediaRecommendation?: AniListMediaRow | null } | null> | null } | null;
};

export interface SeriesDetails {
  item: OfficialMangaItem;
  bannerUrl: string;
  year: number | null;
  staff: StaffCredit[];
  recommendations: OfficialMangaItem[];
}

class AniListResponseError extends Error {
  constructor(readonly status: number) {
    super(`AniList HTTP ${status}`);
  }
}

async function requestSeries<T>(query: string, variables: object, signal?: AbortSignal): Promise<T | null> {
  const abort = typeof AbortController === 'function' ? new AbortController() : undefined;
  const timeout = abort ? setTimeout(() => abort.abort(), 10_000) : undefined;
  const cancel = (): void => abort?.abort();
  if (signal?.aborted) cancel();
  else signal?.addEventListener('abort', cancel, { once: true });
  try {
    const res = await fetch(ANILIST_ENDPOINT, {
      method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', signal: abort?.signal ?? signal,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new AniListResponseError(res.status);
    return await res.json() as T;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', cancel);
  }
}

const text = (value: unknown): string => typeof value === 'string' ? value.trim() : '';

function relatedManga(rows: Array<AniListMediaRow | null | undefined>, seriesId: number): OfficialMangaItem[] {
  const seen = new Set([seriesId]);
  const items: OfficialMangaItem[] = [];
  for (const row of rows) {
    // The related connections do not provide an isAdult filter. Only show explicitly safe manga.
    if (row?.type !== 'MANGA' || row.isAdult !== false) continue;
    const item = mapMediaRow(row);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    items.push(item);
    if (items.length >= 8) break;
  }
  return items;
}

export async function fetchSeriesDetails(id: number, signal?: AbortSignal): Promise<SeriesDetails | null> {
  if (!isAniListId(id)) return null;
  type Payload = { data?: { Media?: SeriesRow | null }; errors?: unknown[] };
  let result: Payload | null;
  let useCore = false;
  try {
    result = await requestSeries<Payload>(seriesDetailQuery, { id }, signal);
  } catch (error) {
    // Keep the core metadata available if AniList rejects a nested connection.
    if (!(error instanceof AniListResponseError) || error.status !== 400 || signal?.aborted) throw error;
    useCore = true;
    result = null;
  }
  if ((useCore || (result && !result.data && result.errors?.length)) && !signal?.aborted) {
    result = await requestSeries<Payload>(seriesCoreQuery, { id }, signal);
  }
  if (result === null || result.data?.Media === null) return null;
  const row = result.data?.Media;
  if (!row || row.id !== id) throw new Error('Unexpected series response');
  const item = mapMediaRow(row);
  if (!item) return null;
  item.genres = Array.isArray(row.genres) ? [...new Set(row.genres.map(text).filter(Boolean))] : [];
  // AniList may return line breaks as markup even for description(asHtml: false).
  item.fullSynopsis = text(row.description).slice(0, 16_000)
    .split(/(?:<br\s*\/?\s*>|<\/p>|\r?\n\s*\r?\n)/i)
    .map(part => cleanFullSynopsis(part.replace(/<[^>]+>/g, ''), 16_000)).filter(Boolean).join('\n\n');
  const year = row.startDate?.year;
  const staff: StaffCredit[] = [];
  const seen = new Set<string>();
  const edges = row.staff?.edges;
  if (Array.isArray(edges)) for (const edge of edges) {
    const id = edge?.node?.id;
    const name = text(edge?.node?.name?.full) || text(edge?.node?.name?.native);
    const role = text(edge?.role);
    const key = `${id}:${role}`;
    if (!isAniListId(id) || !name || seen.has(key)) continue;
    seen.add(key);
    staff.push({ id, name, role });
  }
  const recommendations = row.recommendations?.nodes;
  return {
    item,
    year: typeof year === 'number' && Number.isInteger(year) && year > 0 ? year : null,
    bannerUrl: sanitizeCoverUrl(row.bannerImage),
    staff,
    recommendations: Array.isArray(recommendations)
      ? relatedManga(recommendations.map(node => node?.mediaRecommendation), id) : [],
  };
}

async function fetchStaffWorks(details: SeriesDetails, signal?: AbortSignal): Promise<OfficialMangaItem[]> {
  // Favor writers and artists over other credits when selecting the staff connections to query.
  const authors = details.staff.filter(credit => /story|art|writ|illustrat|author/i.test(credit.role));
  const ids = [...new Set([...authors, ...details.staff].map(credit => credit.id))].slice(0, 3);
  if (!ids.length || signal?.aborted) return [];
  const result = await requestSeries<{ data?: { Page?: { staff?: Array<{
    staffMedia?: { nodes?: AniListMediaRow[] | null } | null;
  } | null> | null } } }>(seriesStaffQuery, { ids }, signal);
  const staff = result?.data?.Page?.staff;
  return Array.isArray(staff) ? relatedManga(staff.flatMap(person => {
    const works = person?.staffMedia?.nodes;
    return Array.isArray(works) ? works : [];
  }), details.item.id) : [];
}

/** AniList IDs fit the positive range of GraphQL Int. Ignore other app routes. */
export function parseSeriesHash(hash: string): number | null {
  const match = /^#series\/([1-9][0-9]{0,9})$/.exec(hash);
  const id = match ? Number(match[1]) : 0;
  return isAniListId(id) ? id : null;
}

export const seriesHash = (id: number): string => `#series/${id}`;

export function isPlainSeriesClick(event: MouseEvent): boolean {
  return !event.defaultPrevented && (event.button === undefined || event.button === 0)
    && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
}

export function seriesText(en: string, vi: string): string {
  return getUiLanguage() === 'en' ? en : vi;
}

const LABELS = {
  back: ['← Back to browsing', '← Quay lại khám phá'],
  copy: ['Copy link', 'Sao chép liên kết'],
  manualCopy: ['Copy this series link', 'Sao chép liên kết truyện này'],
  local: ['Open a local chapter', 'Mở chương từ máy'],
  localNote: ['CBZ, ZIP, or images from your device', 'Tệp CBZ, ZIP hoặc ảnh trên thiết bị'],
  synopsis: ['Original synopsis', 'Giới thiệu gốc'],
  credits: ['Authors & artists', 'Tác giả và họa sĩ'],
  publishers: ['Official reading sources', 'Nguồn đọc chính hãng'],
  staff: ['More works from the same staff', 'Tác phẩm khác của cùng ê-kíp'],
  recommendations: ['AniList recommendations', 'Gợi ý từ AniList'],
  retry: ['Retry', 'Thử lại'],
} as const;

const ROLE_VI = new Map([
  ['story', 'Kịch bản'], ['art', 'Minh họa'], ['story & art', 'Kịch bản và minh họa'],
  ['story and art', 'Kịch bản và minh họa'], ['original story', 'Nguyên tác'],
  ['writer', 'Tác giả'], ['writing', 'Kịch bản'], ['author', 'Tác giả'], ['artist', 'Họa sĩ'],
  ['illustration', 'Minh họa'], ['illustrator', 'Họa sĩ minh họa'], ['character design', 'Thiết kế nhân vật'],
]);

type HomeTab = 'official' | 'local' | 'library';
type ExitRoute = '#discover' | '#local' | '#studio';
type Message = 'loading' | 'unavailable' | 'error' | '';
type Snapshot = { item: OfficialMangaItem; details?: SeriesDetails; staffWorks?: OfficialMangaItem[]; loadedAt?: number };
type BrowsePoint = { x: number; y: number; focus: HTMLElement | null; tab?: HomeTab };
type TrailEntry = { trail: string; point: number; depth: number };

interface SeriesPageDeps {
  renderItem: (item: OfficialMangaItem, year: number | null) => void;
  clearItem: () => void;
  viewed: (item: OfficialMangaItem) => void;
  setHomeTab: (tab: HomeTab) => void;
  showToast: (message: string) => void;
}

export interface SeriesPageHandle {
  open: (item: OfficialMangaItem) => void;
  isOpen: () => boolean;
  leave: (hash: ExitRoute) => void;
}

/** Keep result DOM mounted, with each series addressable as its own history entry. */
export function setupSeriesPage(deps: SeriesPageDeps): SeriesPageHandle | undefined {
  const root = maybeById('official-detail-dialog');
  const win = globalThis.window;
  if (!root || root.isConnected === false || !win?.location) return;
  const page = root;
  const reader = maybeById('reader-view');
  const heading = maybeById('official-detail-title');
  const art = maybeById('series-banner');
  const content = maybeById('series-content');
  const status = maybeById('series-page-status');
  const back = maybeById<HTMLButtonElement>('close-official-detail');
  const copy = maybeById<HTMLButtonElement>('series-copy-link');
  const retry = maybeById<HTMLButtonElement>('series-retry');
  const source = maybeById<HTMLAnchorElement>('series-source');
  const manualCopy = maybeById('series-share-manual');
  const shareInput = maybeById<HTMLInputElement>('series-share-url');
  const itemControls = ['official-detail-cover', 'official-detail-kind', 'official-detail-meta',
    'official-detail-follow', 'official-detail-glossary'].map(id => maybeById(id));
  const credits = maybeById('series-credits');
  const creditsSection = maybeById('series-credits-section');
  const recs = maybeById('series-recommendations');
  const recSection = maybeById('series-recommendations-section');
  const works = maybeById('series-staff-works');
  const workSection = maybeById('series-staff-works-section');
  const snapshots = new Map<number, Snapshot>();
  const historyKey = 'lilyzonoSeriesTrail';
  const trail = `${Date.now()}:${Math.random()}`; // Only navigate back through entries created by this document.
  let activeHash: string | null = null;
  let snapshot: Snapshot | undefined;
  let message: Message = '';
  let revision = 0;
  let request: AbortController | undefined;
  let viewed = false;
  let goingBack = false;
  const browsePoints = new Map<number, BrowsePoint>();
  let nextPoint = 0;

  function setHistory(hash: string | undefined, mode: 'pushState' | 'replaceState', entry?: TrailEntry): void {
    try {
      const state = { ...win.history.state };
      if (entry) state[historyKey] = entry;
      else delete state[historyKey];
      win.history[mode](state, '', hash);
    } catch {
      if (hash !== undefined) win.location.hash = hash;
    }
  }

  function currentTrail(): TrailEntry | undefined {
    const state = win.history?.state?.[historyKey];
    return state?.trail === trail ? state : undefined;
  }

  function captureBrowse(): TrailEntry {
    const tab = (['official', 'local', 'library'] as const).find(tab =>
      maybeById(`home-tab-${tab}`)?.getAttribute?.('aria-selected') === 'true');
    const entry = { trail, point: ++nextPoint, depth: 0 };
    browsePoints.set(entry.point, { x: win.scrollX || 0, y: win.scrollY || 0,
      focus: document.activeElement as HTMLElement | null, tab });
    if (browsePoints.size > 32) {
      const oldest = browsePoints.keys().next().value;
      if (oldest !== undefined) browsePoints.delete(oldest);
    }
    setHistory(undefined, 'replaceState', entry);
    return entry;
  }

  function restoreBrowse(hash: string): void {
    const entry = currentTrail();
    const point = entry?.depth === 0 ? browsePoints.get(entry.point) : undefined;
    if (!point) return;
    const ticket = revision;
    const restore = (): void => {
      if (activeHash !== null || revision !== ticket || (win.location.hash || '') !== hash) return;
      if (getAppMode() !== 'read') setAppMode('read');
      if (point.tab && maybeById(`home-tab-${point.tab}`)?.getAttribute?.('aria-selected') !== 'true') {
        deps.setHomeTab(point.tab);
      }
      if (point.focus && point.focus.isConnected !== false) point.focus.focus?.({ preventScroll: true });
      else if (point.tab) maybeById(`home-tab-${point.tab}`)?.focus?.({ preventScroll: true });
      win.scrollTo?.({ left: point.x, top: point.y, behavior: 'instant' });
    };
    restore();
    // Restore after the catalog's #local/#library handlers and browser scroll restoration.
    win.requestAnimationFrame?.(restore);
  }

  function remember(next: Snapshot): void {
    snapshots.delete(next.item.id);
    snapshots.set(next.item.id, next);
    if (snapshots.size > 32) {
      const oldest = snapshots.keys().next().value;
      if (oldest !== undefined) snapshots.delete(oldest);
    }
  }

  function setMessage(next: Message): void {
    message = next;
    if (status) {
      status.hidden = !next;
      status.textContent = next === 'loading' ? seriesText('Loading series details from AniList…', 'Đang tải chi tiết truyện từ AniList…')
        : next === 'unavailable' ? seriesText('This series is not available on Lilyzono.', 'Không tìm thấy truyện phù hợp trên Lilyzono.')
        : next === 'error' ? seriesText('Could not load details from AniList. Try again or open a chapter from your device.',
          'Chưa tải được chi tiết từ AniList. Hãy thử lại hoặc mở chương từ máy.') : '';
    }
    if (retry) retry.hidden = next !== 'error';
  }

  function renderCredits(): void {
    const staff = snapshot?.details?.staff ?? [];
    if (creditsSection) creditsSection.hidden = !staff.length;
    credits?.replaceChildren?.(...staff.map(credit => {
      const row = document.createElement('li');
      const name = document.createElement('strong');
      name.textContent = credit.name;
      row.append(name);
      if (credit.role) {
        const role = document.createElement('small');
        role.textContent = seriesText(credit.role, ROLE_VI.get(credit.role.toLowerCase()) || credit.role);
        row.append(role);
      }
      return row;
    }));
  }

  function renderRelated(target: HTMLElement | null, section: HTMLElement | null, items: OfficialMangaItem[], tracking: string): void {
    if (section) section.hidden = !items.length;
    target?.replaceChildren?.(...items.map(item => {
      const li = document.createElement('li');
      const link = document.createElement('a');
      link.href = seriesHash(item.id);
      link.className = 'series-related-link';
      if (link.dataset) link.dataset.gaButton = tracking;
      const cover = createOfficialCoverElement(item.title, item.coverUrl, item.genres);
      cover.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.textContent = item.title;
      link.append(cover, label);
      link.addEventListener('click', event => {
        if (!isPlainSeriesClick(event)) return;
        event.preventDefault();
        open(item);
      });
      li.append(link);
      return li;
    }));
  }

  function renderArt(url: string): void {
    if (!art) return;
    if (!url) {
      art.replaceChildren?.();
      return;
    }
    const image = document.createElement('img');
    image.alt = '';
    image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';
    image.addEventListener('error', () => image.remove?.());
    image.src = url;
    art.replaceChildren?.(image);
  }

  function render(next?: Snapshot): void {
    snapshot = next;
    if (content) content.hidden = !next;
    for (const control of itemControls) if (control) control.hidden = !next;
    if (source) {
      source.hidden = !next;
      if (next) source.href = `https://anilist.co/manga/${next.item.id}`;
      else source.removeAttribute?.('href');
    }
    const quickBanner = (next?.item as (OfficialMangaItem & { bannerUrl?: string }) | undefined)?.bannerUrl;
    renderArt(next?.details?.bannerUrl || sanitizeCoverUrl(quickBanner));
    renderCredits();
    renderRelated(recs, recSection, next?.details?.recommendations ?? [], 'series_recommendation');
    renderRelated(works, workSection, next?.staffWorks ?? [], 'series_staff_work');
    if (!next) {
      deps.clearItem();
      if (heading) heading.textContent = t('dialog.detailTitle', 'Chi tiết truyện');
      const subtitle = maybeById('official-detail-subtitle');
      if (subtitle) subtitle.hidden = true;
      return;
    }
    deps.renderItem(next.item, next.details?.year ?? null);
    if (!viewed) {
      viewed = true;
      deps.viewed(next.item);
    }
  }

  async function load(id: number): Promise<void> {
    const ticket = ++revision;
    request?.abort();
    const controller = typeof AbortController === 'function' ? new AbortController() : undefined;
    request = controller;
    // Invalidate even if the implementation of fetch ignores the abort signal.
    const isCurrent = (): boolean => revision === ticket && activeHash === win.location.hash && !controller?.signal.aborted;
    const cached = snapshots.get(id);
    let ready = cached;
    if (!cached?.details || !cached.loadedAt || Date.now() - cached.loadedAt >= 5 * 60_000) {
      setMessage('loading');
      try {
        const details = await fetchSeriesDetails(id, controller?.signal);
        if (!isCurrent()) return;
        if (!details) {
          snapshots.delete(id);
          render();
          setMessage('unavailable');
          return;
        }
        ready = { item: details.item, details, loadedAt: Date.now() };
        remember(ready);
        setMessage('');
        render(ready);
      } catch {
        if (isCurrent()) setMessage('error');
        return;
      }
    }
    if (!isCurrent() || !ready?.details || ready.staffWorks || !ready.details.staff.length) return;
    const staffWorks = await fetchStaffWorks(ready.details, controller?.signal).catch(() => null);
    if (!isCurrent() || !staffWorks) return;
    ready.staffWorks = staffWorks;
    renderRelated(works, workSection, staffWorks, 'series_staff_work');
  }

  function syncRoute(): void {
    const hash = win.location.hash || '';
    if (hash === activeHash || (activeHash === null && !/^#series(?:\/|$)/.test(hash))) return;
    goingBack = false;
    const ticket = ++revision;
    request?.abort();
    if (!/^#series(?:\/|$)/.test(hash)) {
      activeHash = null;
      page.hidden = true;
      reader?.classList?.remove?.('is-series');
      deps.clearItem();
      snapshot = undefined;
      restoreBrowse(hash);
      return;
    }
    activeHash = hash;
    if (getAppMode() !== 'read') setAppMode('read');
    reader?.classList?.add?.('is-series');
    page.hidden = false;
    if (manualCopy) manualCopy.hidden = true;
    if (shareInput) shareInput.value = '';
    const id = parseSeriesHash(hash);
    if (copy) copy.hidden = !id;
    viewed = false;
    setMessage(id ? '' : 'unavailable');
    render(id ? snapshots.get(id) : undefined);
    if (revision !== ticket) return; // A viewed listener can navigate again synchronously.
    heading?.focus?.({ preventScroll: true });
    win.scrollTo?.({ left: 0, top: 0, behavior: 'instant' });
    if (id) void load(id);
  }

  function open(item: OfficialMangaItem): void {
    if (!isAniListId(item.id) || ('isAdult' in item && item.isAdult)) return;
    if (!snapshots.get(item.id)?.details) remember({ item });
    const hash = seriesHash(item.id);
    if (hash !== win.location.hash) {
      const entry = activeHash === null ? captureBrowse() : currentTrail();
      setHistory(hash, 'pushState', entry && { ...entry, depth: entry.depth + 1 });
    }
    if (activeHash === hash && !snapshot) render(snapshots.get(item.id));
    else syncRoute();
  }

  function leave(hash: ExitRoute): void {
    if (activeHash === null) return;
    setHistory(hash, 'pushState');
    syncRoute();
  }

  back?.addEventListener('click', () => {
    if (activeHash === null || goingBack) return;
    const entry = currentTrail();
    if (entry?.depth && typeof win.history?.go === 'function') {
      goingBack = true;
      win.history.go(-entry.depth);
      return;
    }
    setHistory('#discover', 'replaceState');
    syncRoute();
    deps.setHomeTab('official');
    maybeById('home-tab-official')?.focus?.({ preventScroll: true });
    win.scrollTo?.({ left: 0, top: 0, behavior: 'instant' });
  });

  copy?.addEventListener('click', async () => {
    const id = parseSeriesHash(activeHash ?? '');
    if (!id) return;
    const url = new URL(win.location.href);
    url.search = url.username = url.password = '';
    url.hash = seriesHash(id);
    const current = activeHash;
    try {
      if (!win.navigator?.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await win.navigator.clipboard.writeText(url.href);
      if (activeHash !== current || win.location.hash !== current) return;
      if (manualCopy) manualCopy.hidden = true;
      deps.showToast(seriesText('Series link copied.', 'Đã sao chép liên kết truyện.'));
    } catch {
      if (activeHash !== current || win.location.hash !== current || !manualCopy || !shareInput) return;
      shareInput.value = url.href;
      manualCopy.hidden = false;
      shareInput.focus?.();
      shareInput.select?.();
    }
  });
  retry?.addEventListener('click', () => {
    const id = parseSeriesHash(activeHash ?? '');
    if (id) void load(id);
  });
  win.addEventListener?.('popstate', syncRoute);
  win.addEventListener?.('hashchange', syncRoute);
  if (typeof MutationObserver === 'function' && document.body) {
    new MutationObserver(() => {
      if (getAppMode() === 'edit' && win.location.hash === activeHash) leave('#studio');
    }).observe(document.body, { attributes: true, attributeFilter: ['data-app-mode'] });
  }
  const syncLanguage = (): void => {
    for (const el of Array.from(page.querySelectorAll?.<HTMLElement>('[data-series-label]') ?? [])) {
      const label = LABELS[el.dataset.seriesLabel as keyof typeof LABELS];
      if (label) el.textContent = seriesText(label[0], label[1]);
    }
    setMessage(message);
    renderCredits();
    if (!snapshot && heading) heading.textContent = t('dialog.detailTitle', 'Chi tiết truyện');
  };
  onUiLanguageChange(syncLanguage);
  syncLanguage();
  syncRoute();
  return { open, leave, isOpen: () => activeHash !== null };
}
