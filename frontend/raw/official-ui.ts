import { trackFeatureUse, trackUsage } from '../analytics.js';
import { getUiLanguage, onUiLanguageChange, t, tf } from '../i18n.js';
import { maybeById } from '../types/dom.js';
import { createOfficialCoverElement } from './library-ui.js';
import { setupWeeklyShelf } from './weekly-shelf.js';
import { renderSynopsis } from './synopsis.js';
import { renderComicKind } from './comic-kind.js';
import {
  fetchOfficialChapters,
  formatOfficialChapterDate,
  loadReadOfficialChapterUrls,
  markOfficialChapterUrlRead,
  type OfficialChapterFeed,
  pickOfficialFeedLinks,
} from './official-chapters.js';
import {
  displayGenres,
  displayMangaStatus,
  fetchOfficialAutocomplete,
  OFFICIAL_GENRES,
  type ComicCategory,
  type OfficialMangaItem,
  type OfficialSearchOptions,
  type OfficialReadLink,
  type OfficialSortOption,
  type OfficialStatusFilter,
  searchOfficialMangaAdvanced,
  sanitizeCoverUrl,
  sanitizeOfficialUrl,
} from './official-directory.js';
import {
  incrementChapterLabel,
  isMangaFollowed,
  loadFollowedManga,
  toggleFollowManga,
  updateFollowedChapter,
} from './official-library.js';
import { resolveLocalTitleSuggestions, type TitleSuggestion } from './official-search-intel.js';
import { loadedReaderCore, readerCore } from './reader-wasm.js';
import { isPlainSeriesClick, seriesHash, seriesText, setupSeriesPage } from './series-page.js';

export interface OfficialDirectoryUiDeps {
  setHomeTab: (tab: 'official' | 'local' | 'library') => void;
  showToast: (message: string, isError?: boolean) => void;
  announce: (message: string, error?: boolean) => void;
  syncSeriesGlossary: (seriesTitle: string) => void;
  focusGuide: () => void;
  renderFollowedLibrary: () => void;
  onLibraryCountChange?: (count: number) => void;
}

export interface OfficialDirectoryUiHandle {
  isResultsVisible: () => boolean;
  setResultsVisible: (visible: boolean) => void;
  updateFollowButtonsState: () => void;
  openTrending: () => void;
}

const OFFICIAL_RECENT_KEY = 'lilyzono.official.recent';
type SearchFilters = Pick<OfficialSearchOptions, 'countryOfOrigin' | 'genre' | 'status' | 'sort' | 'format' | 'year' | 'minScore'>;

/** Wires official manga discovery, the series page, and local library actions. */
export function setupOfficialDirectoryUi(
  deps: OfficialDirectoryUiDeps,
): OfficialDirectoryUiHandle {
  void readerCore().catch(() => {});
  const officialForm = maybeById<HTMLFormElement>('official-search-form');
  const officialAdvanced = maybeById<HTMLDetailsElement>('official-advanced');
  const officialInput = maybeById<HTMLInputElement>('official-search-input');
  const officialSuggestList = maybeById('official-suggest-list');
  const officialRecentBar = maybeById('official-recent-searches');
  const officialSearchBtn = maybeById<HTMLButtonElement>('official-search-btn');
  const officialTrendingBtn = maybeById<HTMLButtonElement>('official-trending-btn');
  const officialCard = maybeById('official-results-card');
  const officialHeading = maybeById('official-results-heading');
  const categoryNav = maybeById('reader-categories');
  const categoryButtons = Array.from(categoryNav?.querySelectorAll?.<HTMLButtonElement>('[data-comic-category]') ?? []);
  const officialOriginField = maybeById('official-origin-field');
  const officialOriginSelect = maybeById<HTMLSelectElement>('official-origin');
  const officialFormatSelect = maybeById<HTMLSelectElement>('official-format');
  const officialYear = maybeById<HTMLInputElement>('official-year');
  const officialMinScore = maybeById<HTMLInputElement>('official-min-score');
  const applyFiltersBtn = maybeById<HTMLButtonElement>('official-apply-filters');
  const officialGenreSelect = maybeById<HTMLSelectElement>('official-genre');
  const officialStatusSelect = maybeById<HTMLSelectElement>('official-status');
  const officialSortSelect = maybeById<HTMLSelectElement>('official-sort');
  const officialDidYouMean = maybeById('official-did-you-mean');
  const officialStatus = maybeById('official-results-status');
  const officialGrid = maybeById('official-manga-grid');
  const officialPagination = maybeById('official-pagination');
  const officialLoadMoreBtn = maybeById<HTMLButtonElement>('official-load-more');
  const officialResultsCountEl = maybeById('official-results-count');
  const officialResetFiltersBtn = maybeById<HTMLButtonElement>('official-reset-filters');
  const officialCloseBtn = maybeById<HTMLButtonElement>('official-results-close');
  const homeLibraryBadge = maybeById('home-library-badge');
  const discoveryBar = maybeById('official-discovery-chips');
  const detailLocalBtn = maybeById<HTMLButtonElement>('series-open-local');
  const detailPublishers = maybeById('series-publishers-section');
  const detailChaptersSection = maybeById('official-detail-chapters-section');
  const detailTitle = maybeById('official-detail-title');
  const detailCover = maybeById('official-detail-cover');
  const detailSubtitle = maybeById('official-detail-subtitle');
  const detailKind = maybeById('official-detail-kind');
  const detailMeta = maybeById('official-detail-meta');
  const detailSynonyms = maybeById('official-detail-synonyms');
  const detailSynopsis = maybeById('official-detail-synopsis');
  const detailLinks = maybeById('official-detail-links');
  const detailFollowBtn = maybeById<HTMLButtonElement>('official-detail-follow');
  const detailGlossaryBtn = maybeById<HTMLButtonElement>('official-detail-glossary');
  const detailChapterWrap = maybeById('official-detail-chapter-wrap');
  const detailChapterInput = maybeById<HTMLInputElement>('official-detail-chapter-input');
  const detailChapterIncBtn = maybeById<HTMLButtonElement>('official-detail-chapter-inc');
  const detailNoteInput = maybeById<HTMLInputElement>('official-detail-note-input');
  const detailChaptersCount = maybeById('official-detail-chapters-count');
  const detailChapterSources = maybeById('official-detail-chapter-sources');
  const detailChapterControls = maybeById('official-detail-chapter-controls');
  const detailChapterSearch = maybeById<HTMLInputElement>('official-detail-chapter-search');
  const detailChapterSortBtn = maybeById<HTMLButtonElement>('official-detail-chapter-sort');
  const detailChaptersStatus = maybeById('official-detail-chapters-status');
  const detailChapterList = maybeById('official-detail-chapter-list');

  let category: ComicCategory | undefined = categoryButtons.length ? 'Manga' : undefined;
  let officialSeq = 0;
  let officialResultsVisible = false;
  let activeDetailItem: OfficialMangaItem | null = null;
  let detailYear: number | null = null;
  let activeOfficialItems: OfficialMangaItem[] = [];
  let officialState: {
    query: string;
    page: number;
    hasNextPage: boolean;
    skipAutoCorrect: boolean;
    filters: SearchFilters;
  } = { query: '', page: 1, hasNextPage: false, skipAutoCorrect: false, filters: {} };
  let suggestItems: TitleSuggestion[] = [];
  let suggestIndex = -1;
  let suggestTimer: ReturnType<typeof setTimeout> | undefined;
  let suggestAbort: AbortController | undefined;
  let chaptersAbort: AbortController | undefined;
  let chaptersRevision = 0;
  let chapterState: 'idle' | 'loading' | 'empty' | 'error' | 'ready' = 'idle';
  let activeChapterFeed: OfficialChapterFeed | null = null;
  let chapterSortAsc = false;
  let chapterSources: OfficialReadLink[] = [];
  let activeSourceIndex = 0;

  function updateGenreOptions(): void {
    if (!officialGenreSelect) return;
    const previous = officialGenreSelect.value;
    const isEn = getUiLanguage() === 'en';
    officialGenreSelect.replaceChildren?.(...OFFICIAL_GENRES.map(({ value, label }) =>
      new Option(value ? (isEn ? value : label) : t('official.genreAll', 'Tất cả thể loại'), value),
    ));
    officialGenreSelect.value = previous || '';
  }
  updateGenreOptions();

  function loadRecentQueries(): string[] {
    try {
      const raw = globalThis.localStorage?.getItem(OFFICIAL_RECENT_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed)
        ? parsed.filter((v): v is string => typeof v === 'string' && Boolean(v.trim())).slice(0, 6)
        : [];
    } catch {
      return [];
    }
  }

  function saveRecentQuery(query: string): void {
    const clean = query.trim().slice(0, 80);
    if (!clean) return;
    const next = [
      clean,
      ...loadRecentQueries().filter(item => item.toLowerCase() !== clean.toLowerCase()),
    ].slice(0, 6);
    try {
      globalThis.localStorage?.setItem(OFFICIAL_RECENT_KEY, JSON.stringify(next));
    } catch {}
    renderRecentQueries();
  }

  function renderRecentQueries(): void {
    if (!officialRecentBar) return;
    const recent = loadRecentQueries();
    if (!recent.length) {
      officialRecentBar.hidden = true;
      officialRecentBar.replaceChildren?.();
      return;
    }
    officialRecentBar.hidden = false;
    const prefix = document.createElement('span');
    prefix.className = 'official-recent-label';
    prefix.textContent = t('dyn.official.recentLabel', 'Gần đây:');
    const chips = recent.map(term => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'official-chip';
      btn.textContent = term;
      if (btn.dataset) btn.dataset.gaButton = 'official_recent_chip';
      btn.addEventListener('click', () => {
        if (officialInput) officialInput.value = term;
        closeAutocomplete();
        void executeOfficialSearch({ query: term, page: 1, skipAutoCorrect: false }, 'official_search');
      });
      return btn;
    });
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'btn btn-ghost btn-sm official-clear-recent';
    clearBtn.textContent = t('dyn.official.clearRecent', 'Xóa');
    if (clearBtn.dataset) clearBtn.dataset.gaButton = 'official_clear_recent';
    clearBtn.addEventListener('click', () => {
      try {
        globalThis.localStorage?.removeItem(OFFICIAL_RECENT_KEY);
      } catch {}
      renderRecentQueries();
      deps.showToast(
        getUiLanguage() === 'en' ? 'Cleared recent search history.' : 'Đã xóa lịch sử tìm gần đây.',
      );
      trackFeatureUse('official_clear_recent');
    });
    officialRecentBar.replaceChildren?.(prefix, ...chips, clearBtn);
  }
  renderRecentQueries();

  function closeAutocomplete(): void {
    clearTimeout(suggestTimer);
    suggestAbort?.abort();
    suggestItems = [];
    suggestIndex = -1;
    if (officialSuggestList) {
      officialSuggestList.hidden = true;
      officialSuggestList.replaceChildren?.();
    }
    officialInput?.setAttribute?.('aria-expanded', 'false');
  }

  function highlightSuggestion(nextIndex: number): void {
    suggestIndex = nextIndex;
    const rows = Array.from(officialSuggestList?.querySelectorAll?.<HTMLElement>('[role="option"]') ?? []);
    rows.forEach((row, idx) => {
      row.setAttribute('aria-selected', String(idx === suggestIndex));
    });
  }

  function reasonBadgeText(reason: TitleSuggestion['reason']): string {
    if (reason === 'alias') return getUiLanguage() === 'en' ? 'Alias' : 'Tên Việt / Viết tắt';
    if (reason === 'typo') return getUiLanguage() === 'en' ? 'Did you mean' : 'Gợi ý sửa lỗi';
    return '';
  }

  function renderAutocomplete(items: TitleSuggestion[]): void {
    if (!officialSuggestList || !officialInput) return;
    suggestItems = items;
    suggestIndex = -1;
    if (!items.length) {
      officialSuggestList.hidden = true;
      officialSuggestList.replaceChildren?.();
      officialInput.setAttribute?.('aria-expanded', 'false');
      return;
    }
    officialSuggestList.replaceChildren?.(
      ...items.map((item, idx) => {
        const li = document.createElement('li');
        li.className = 'official-suggest-item';
        li.setAttribute('role', 'option');
        li.setAttribute('aria-selected', 'false');
        if (li.dataset) li.dataset.gaButton = 'official_suggest_pick';

        if (item.coverUrl) {
          const thumb = document.createElement('img');
          thumb.className = 'official-suggest-thumb';
          thumb.alt = '';
          thumb.loading = 'lazy';
          thumb.referrerPolicy = 'no-referrer';
          thumb.addEventListener('error', () => thumb.remove?.());
          thumb.src = item.coverUrl;
          li.append(thumb);
        }

        const copy = document.createElement('div');
        copy.className = 'official-suggest-copy';
        const titleLine = document.createElement('strong');
        titleLine.textContent = item.label;
        copy.append(titleLine);
        if (item.subtitle) {
          const subLine = document.createElement('small');
          subLine.textContent = item.subtitle;
          copy.append(subLine);
        }
        li.append(copy);

        const badge = reasonBadgeText(item.reason);
        if (badge) {
          const badgeEl = document.createElement('span');
          badgeEl.className = 'official-suggest-badge';
          badgeEl.textContent = badge;
          li.append(badgeEl);
        }

        li.addEventListener('pointerenter', () => highlightSuggestion(idx));
        li.addEventListener('mousedown', event => {
          event.preventDefault();
          pickAutocompleteSuggestion(item);
        });
        return li;
      }),
    );
    officialSuggestList.hidden = false;
    officialInput.setAttribute?.('aria-expanded', 'true');
  }

  function pickAutocompleteSuggestion(item: TitleSuggestion): void {
    if (officialInput) officialInput.value = item.label || item.query;
    closeAutocomplete();
    trackFeatureUse('official_suggest');
    void executeOfficialSearch({ query: item.query, page: 1, skipAutoCorrect: true }, 'official_suggest');
  }

  function createPublisherLinkButton(
    link: OfficialReadLink,
    seriesTitle: string,
    preferSearchPrefix: boolean,
    seriesId?: number,
  ): HTMLAnchorElement {
    const anchor = document.createElement('a');
    anchor.href = link.url;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.className = link.kind === 'search'
      ? 'btn btn-secondary btn-sm official-link-btn is-search'
      : link.region === 'jp'
        ? 'btn btn-primary btn-sm official-link-btn is-jp'
        : 'btn btn-secondary btn-sm official-link-btn is-global';
    anchor.textContent = link.kind === 'search' && preferSearchPrefix
      ? tf('dyn.official.searchPrefix', 'Tìm {label} ↗', { label: link.label })
      : `${link.label} ↗`;
    if (anchor.dataset) anchor.dataset.gaButton = 'official_open_site';
    anchor.addEventListener('click', () => {
      if (seriesId && isMangaFollowed(seriesId)) {
        updateFollowedChapter(seriesId, { preferredUrl: link.url, preferredLabel: link.label });
        deps.renderFollowedLibrary();
      }
      trackFeatureUse('official_open_site');
      trackUsage('search', { surface: 'catalog', format: 'official_link', page_count: 1 });
    });
    return anchor;
  }

  function appendGroupedLinks(
    container: HTMLElement,
    directLinks: ReadonlyArray<OfficialReadLink>,
    searchLinks: ReadonlyArray<OfficialReadLink>,
    seriesTitle: string,
    showGroupLabels = false,
    seriesId?: number,
  ): void {
    const jpLinks = directLinks.filter(l => l.region === 'jp');
    const globalLinks = directLinks.filter(l => l.region === 'global');

    const renderGroup = (label: string, groupLinks: ReadonlyArray<OfficialReadLink>, prefixSearch: boolean): void => {
      if (!groupLinks.length) return;
      const group = document.createElement('div');
      group.className = 'official-links-group';
      if (showGroupLabels) {
        const tag = document.createElement('span');
        tag.className = 'official-links-group-label';
        tag.textContent = label;
        group.append(tag);
      }
      for (const link of groupLinks) {
        group.append(createPublisherLinkButton(link, seriesTitle, prefixSearch, seriesId));
      }
      container.append(group);
    };

    renderGroup(t('dyn.official.groupJp', 'Raw Nhật'), jpLinks, false);
    renderGroup(t('dyn.official.groupGlobal', 'Bản Anh / Quốc tế'), globalLinks, false);
    if (!jpLinks.length) {
      renderGroup(t('dyn.official.groupSearchJp', 'Tìm trên trang Nhật'), searchLinks.slice(0, 3), true);
    }
  }

  function updateFollowButtonsState(): void {
    const library = loadFollowedManga();
    const followedIds = new Set(library.map(entry => entry.id));
    deps.onLibraryCountChange?.(library.length);
    if (homeLibraryBadge) {
      homeLibraryBadge.textContent = String(library.length);
      homeLibraryBadge.hidden = library.length === 0;
    }
    for (const btn of Array.from(officialGrid?.querySelectorAll?.<HTMLButtonElement>('[data-follow-id]') ?? [])) {
      const id = Number(btn.dataset?.followId || 0);
      const isFollowed = followedIds.has(id);
      btn.classList?.toggle?.('is-followed', isFollowed);
      btn.textContent = isFollowed ? t('dyn.follow.active', '✓ Đang theo dõi') : t('dyn.follow.add', '+ Theo dõi');
      btn.setAttribute('aria-pressed', String(isFollowed));
    }
    if (activeDetailItem && detailFollowBtn) {
      const isFollowed = followedIds.has(activeDetailItem.id);
      detailFollowBtn.classList?.toggle?.('is-followed', isFollowed);
      detailFollowBtn.textContent = isFollowed
        ? t('dyn.follow.active', '✓ Đang theo dõi')
        : t('dyn.follow.add', '+ Theo dõi');
      detailFollowBtn.setAttribute('aria-pressed', String(isFollowed));
      if (detailChapterWrap) detailChapterWrap.hidden = !isFollowed;
      if (isFollowed) {
        const saved = library.find(e => e.id === activeDetailItem!.id);
        if (detailChapterInput && document.activeElement !== detailChapterInput) detailChapterInput.value = saved?.currentChapter ?? '';
        if (detailNoteInput && document.activeElement !== detailNoteInput) detailNoteInput.value = saved?.note ?? '';
      }
    }
  }

  function renderOfficialChaptersList(): void {
    if (!detailChapterList || !detailChaptersStatus) return;
    if (!activeChapterFeed || !activeChapterFeed.chapters.length) {
      detailChapterList.replaceChildren?.();
      return;
    }
    const lang = getUiLanguage();
    const filter = detailChapterSearch?.value.trim().toLowerCase() ?? '';
    const ordered = chapterSortAsc
      ? activeChapterFeed.chapters.slice().reverse()
      : activeChapterFeed.chapters;
    const filtered = ordered.filter(
      ch =>
        !filter ||
        ch.title.toLowerCase().includes(filter) ||
        ch.chapterNumber.toLowerCase().includes(filter),
    );
    if (detailChapterSortBtn) {
      detailChapterSortBtn.textContent = chapterSortAsc
        ? t('dialog.sortOldest', 'Cũ nhất ↑')
        : t('dialog.sortNewest', 'Mới nhất ↓');
    }
    if (!filtered.length) {
      detailChaptersStatus.textContent = t(
        'dyn.official.chaptersFilterEmpty',
        'Không có chương nào khớp từ khóa lọc.',
      );
      detailChaptersStatus.hidden = false;
      detailChapterList.replaceChildren?.();
      return;
    }
    if (activeChapterFeed.stale && activeChapterFeed.fetchedAt !== undefined) {
      const timestamp = new Date(activeChapterFeed.fetchedAt).toLocaleString(lang === 'en' ? 'en-US' : 'vi-VN', {
        dateStyle: 'medium', timeStyle: 'short',
      });
      detailChaptersStatus.textContent = seriesText(
        `Could not refresh chapters. Showing the list saved on ${timestamp}.`,
        `Chưa thể cập nhật danh sách chương. Đang hiển thị bản lưu lúc ${timestamp}.`,
      );
      detailChaptersStatus.hidden = false;
    } else {
      detailChaptersStatus.hidden = true;
    }
    const readUrls = loadReadOfficialChapterUrls();
    const itemRef = activeDetailItem;
    const pubLabel = activeChapterFeed.publisher;

    detailChapterList.replaceChildren?.(
      ...filtered.map(ch => {
        const row = document.createElement('a');
        row.href = ch.url;
        row.target = '_blank';
        row.rel = 'noopener noreferrer';
        const isRead = readUrls.has(ch.url);
        row.className = `official-chapter-row${isRead ? ' is-read' : ''}`;
        row.setAttribute('role', 'listitem');
        if (row.dataset) row.dataset.gaButton = 'official_open_chap';

        const main = document.createElement('div');
        main.className = 'official-chapter-main';
        const titleEl = document.createElement('strong');
        titleEl.textContent = ch.title;
        main.append(titleEl);
        const dateLabel = formatOfficialChapterDate(ch.publishedAt, lang);
        if (dateLabel) {
          const metaEl = document.createElement('small');
          metaEl.textContent = dateLabel;
          main.append(metaEl);
        }

        const badge = document.createElement('span');
        badge.className = 'official-chapter-badge';
        badge.textContent = isRead
          ? t('dyn.official.chapRead', '✓ Đã đọc ↗')
          : t('dyn.official.chapOpenOrig', 'Đọc chính hãng ↗');

        row.append(main, badge);
        row.addEventListener('click', () => {
          markOfficialChapterUrlRead(ch.url);
          row.classList.add('is-read');
          badge.textContent = t('dyn.official.chapRead', '✓ Đã đọc ↗');
          if (itemRef && activeDetailItem?.id === itemRef.id && isMangaFollowed(itemRef.id)) {
            const label = ch.chapterNumber ? `Chap ${ch.chapterNumber}` : ch.title.slice(0, 36);
            updateFollowedChapter(itemRef.id, {
              currentChapter: label,
              preferredUrl: ch.url,
              preferredLabel: pubLabel,
            });
            if (detailChapterInput) detailChapterInput.value = label;
            deps.renderFollowedLibrary();
          }
          trackFeatureUse('official_open_chap');
          trackUsage('search', { surface: 'catalog', format: 'official_chapter', page_count: 1 });
        });
        return row;
      }),
    );
  }

  function renderChapterSources(): void {
    if (!detailChapterSources) return;
    detailChapterSources.hidden = chapterSources.length < 2;
    detailChapterSources.replaceChildren?.(...(chapterSources.length < 2 ? [] : chapterSources.map((src, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'official-chip';
      btn.textContent = src.label;
      btn.setAttribute('aria-pressed', String(idx === activeSourceIndex));
      if (btn.dataset) btn.dataset.gaButton = 'official_chap_src';
      btn.addEventListener('click', () => {
        if (activeDetailItem && (idx !== activeSourceIndex || chapterState === 'error')) {
          void loadOfficialChaptersForSource(activeDetailItem, idx);
        }
      });
      return btn;
    })));
  }

  function renderChapterState(): void {
    const count = activeChapterFeed?.chapters.length ?? 0;
    if (detailChaptersSection) detailChaptersSection.hidden = !chapterSources.length;
    if (detailChaptersCount) {
      detailChaptersCount.hidden = !count;
      detailChaptersCount.textContent = count ? tf('dyn.official.chaptersCount', '{count} chương', { count }) : '';
    }
    if (detailChapterControls) detailChapterControls.hidden = !count;
    if (detailChaptersStatus) {
      const status = chapterState === 'loading'
        ? tf('dyn.official.chaptersLoading', 'Đang tải danh sách chương từ {label}…', { label: chapterSources[activeSourceIndex]?.label || '' })
        : chapterState === 'empty'
          ? seriesText('No public chapter feed is available from this source. Use the official reading link.', 'Nguồn này chưa có mục lục chương công khai. Hãy dùng liên kết đọc chính hãng.')
          : chapterState === 'error'
            ? seriesText('Could not load the chapter feed. Use the official reading link.', 'Chưa tải được mục lục chương. Hãy dùng liên kết đọc chính hãng.')
            : '';
      detailChaptersStatus.textContent = status;
      detailChaptersStatus.hidden = !status;
    }
    renderOfficialChaptersList();
  }

  async function loadOfficialChaptersForSource(item: OfficialMangaItem, idx: number): Promise<void> {
    const ticket = ++chaptersRevision;
    chaptersAbort?.abort();
    chaptersAbort = undefined;
    activeChapterFeed = null;
    activeSourceIndex = idx;
    const source = chapterSources[idx];
    chapterState = source ? 'loading' : 'idle';
    renderChapterSources();
    renderChapterState();
    if (!source || !detailChaptersStatus || !detailChapterList) return;

    const controller = typeof AbortController === 'function' ? new AbortController() : undefined;
    chaptersAbort = controller;
    const isCurrent = (): boolean => chaptersRevision === ticket && activeDetailItem?.id === item.id
      && globalThis.window?.location?.hash === seriesHash(item.id);
    try {
      const feed = await fetchOfficialChapters(source, controller?.signal);
      if (!isCurrent()) return;
      chapterState = feed.unsupported || !feed.chapters.length ? 'empty' : 'ready';
      if (chapterState === 'ready') activeChapterFeed = feed;
    } catch {
      if (!isCurrent()) return;
      chapterState = 'error';
    }
    renderChapterState();
  }

  function renderDetailInfo(item: OfficialMangaItem): void {
    const isEn = getUiLanguage() === 'en';
    if (detailMeta) {
      detailMeta.textContent = [
        displayMangaStatus(item.status, isEn),
        detailYear ? String(detailYear) : '',
        item.score ? `${isEn ? 'Score' : 'Điểm'} ${item.score}%` : '',
        item.chapters ? `${item.chapters} ${isEn ? 'ch.' : 'chương'}` : '',
        ...displayGenres(item.genres, isEn),
      ].filter(Boolean).join(' · ');
    }
    if (detailKind) renderComicKind(detailKind, item);
    if (detailSynopsis) renderSynopsis(detailSynopsis, item, true);
  }

  function safeDetailLinks(links: OfficialReadLink[]): OfficialReadLink[] {
    return links.flatMap(link => {
      const valid = sanitizeOfficialUrl(link?.url);
      return valid ? [{ ...valid, kind: link.kind }] : [];
    });
  }

  function renderDetailLinks(item: OfficialMangaItem): void {
    const direct = safeDetailLinks(item.directLinks);
    const search = safeDetailLinks(item.searchLinks);
    if (detailPublishers) detailPublishers.hidden = !direct.length && !search.length;
    detailLinks?.replaceChildren?.();
    if (detailLinks) appendGroupedLinks(detailLinks, direct, search, item.title, true, item.id);
  }

  function renderDetailItem(item: OfficialMangaItem, year: number | null): void {
    const previous = activeDetailItem;
    const newSeries = previous?.id !== item.id;
    if (newSeries && previous) blurDetailInputs();
    activeDetailItem = item;
    detailYear = year;
    renderDetailInfo(item);
    if (detailTitle) detailTitle.textContent = item.title;
    if (detailCover && (newSeries || previous?.coverUrl !== item.coverUrl || previous?.title !== item.title)) {
      detailCover.replaceChildren?.(
        createOfficialCoverElement(item.title, sanitizeCoverUrl(item.coverUrl), item.genres, 'official-cover-wrap is-detail'),
      );
    }
    if (detailSubtitle) {
      detailSubtitle.textContent = item.subtitle;
      detailSubtitle.hidden = !item.subtitle;
    }
    if (detailSynonyms) {
      detailSynonyms.replaceChildren?.(...item.synonyms.map(syn => {
        const chip = document.createElement('span');
        chip.className = 'official-syn-chip';
        chip.textContent = syn;
        return chip;
      }));
      detailSynonyms.hidden = !item.synonyms.length;
    }
    renderDetailLinks(item);
    if (newSeries) {
      chapterSortAsc = false;
      if (detailChapterSearch) detailChapterSearch.value = '';
      if (detailChapterSortBtn) detailChapterSortBtn.textContent = t('dialog.sortNewest', 'Mới nhất ↓');
      if (detailChapterInput) detailChapterInput.value = '';
      if (detailNoteInput) detailNoteInput.value = '';
      updateFollowButtonsState();
    }
    const oldSource = chapterSources[activeSourceIndex]?.url;
    chapterSources = pickOfficialFeedLinks(safeDetailLinks(item.directLinks));
    const idx = chapterSources.findIndex(source => source.url === oldSource);
    if (newSeries || idx === -1) void loadOfficialChaptersForSource(item, 0);
    else {
      activeSourceIndex = idx;
      renderChapterSources();
    }
  }

  function blurDetailInputs(): void {
    for (const input of [detailChapterInput, detailNoteInput]) {
      if (input && document.activeElement === input) input.blur?.();
    }
  }

  function clearDetailItem(): void {
    if (activeDetailItem) blurDetailInputs();
    activeDetailItem = null;
    detailYear = null;
    chaptersRevision++;
    chaptersAbort?.abort();
    chaptersAbort = undefined;
    activeChapterFeed = null;
    chapterSources = [];
    chapterState = 'idle';
    renderChapterState();
  }

  function openOfficialDetail(item: OfficialMangaItem): void {
    closeAutocomplete();
    seriesPage?.open(item);
  }

  function leaveForLocalTab(): void {
    seriesPage?.leave('#local');
    const reader = maybeById('reader-view');
    reader?.classList?.remove?.('is-reading', 'is-immersive');
    const chapter = maybeById('chapter-reader');
    if (chapter) chapter.hidden = true;
    deps.setHomeTab('local');
  }

  detailLocalBtn?.addEventListener('click', () => {
    if (!seriesPage?.isOpen()) return;
    const picker = maybeById<HTMLButtonElement>('reader-open-files');
    if (picker?.disabled) return;
    leaveForLocalTab();
    if (picker) {
      picker.focus?.();
      picker.click?.();
    } else maybeById<HTMLInputElement>('reader-file-input')?.click?.();
  });

  detailChapterSearch?.addEventListener('input', () => renderOfficialChaptersList());
  detailChapterSortBtn?.addEventListener('click', () => {
    chapterSortAsc = !chapterSortAsc;
    renderOfficialChaptersList();
  });
  detailFollowBtn?.addEventListener('click', () => {
    if (!activeDetailItem) return;
    const res = toggleFollowManga(activeDetailItem);
    deps.renderFollowedLibrary();
    updateFollowButtonsState();
    const isEn = getUiLanguage() === 'en';
    deps.showToast(
      res.followed
        ? isEn
          ? `Added "${activeDetailItem.title}" to library.`
          : `Đã thêm "${activeDetailItem.title}" vào tủ truyện.`
        : isEn
          ? `Unfollowed "${activeDetailItem.title}".`
          : `Đã bỏ theo dõi "${activeDetailItem.title}".`,
    );
    trackFeatureUse('official_follow');
  });
  detailChapterInput?.addEventListener('change', () => {
    if (!activeDetailItem || !detailChapterInput) return;
    updateFollowedChapter(activeDetailItem.id, { currentChapter: detailChapterInput.value.trim() });
    deps.renderFollowedLibrary();
    deps.showToast(
      getUiLanguage() === 'en'
        ? `Saved progress for "${activeDetailItem.title}"`
        : `Đã lưu tiến độ "${activeDetailItem.title}"`,
    );
  });
  detailChapterIncBtn?.addEventListener('click', () => {
    if (!activeDetailItem || !detailChapterInput) return;
    const nextChap = incrementChapterLabel(detailChapterInput.value);
    detailChapterInput.value = nextChap;
    updateFollowedChapter(activeDetailItem.id, { currentChapter: nextChap });
    deps.renderFollowedLibrary();
    deps.showToast(`${activeDetailItem.title} · Chap ${nextChap}`);
    trackFeatureUse('library_inc_chap');
  });
  detailNoteInput?.addEventListener('change', () => {
    if (!activeDetailItem || !detailNoteInput) return;
    updateFollowedChapter(activeDetailItem.id, { note: detailNoteInput.value.trim() });
    deps.renderFollowedLibrary();
    deps.showToast(
      getUiLanguage() === 'en'
        ? `Saved note "${activeDetailItem.title}".`
        : `Đã lưu ghi chú "${activeDetailItem.title}".`,
    );
    trackFeatureUse('library_note');
  });
  detailGlossaryBtn?.addEventListener('click', () => {
    if (!activeDetailItem) return;
    const title = activeDetailItem.title;
    leaveForLocalTab();
    deps.syncSeriesGlossary(title);
    const optionsDetails = maybeById<HTMLDetailsElement>('raw-reader-options');
    if (optionsDetails) optionsDetails.open = true;
    deps.focusGuide();
    deps.showToast(getUiLanguage() === 'en' ? `Opened glossary for "${title}".` : `Đã mở sổ tay cho "${title}".`);
    trackFeatureUse('official_glossary_sync');
  });

  function renderOfficialSkeletons(count = 6): void {
    if (!officialGrid) return;
    officialGrid.replaceChildren?.(
      ...Array.from({ length: count }, () => {
        const skel = document.createElement('article');
        skel.className = 'official-skeleton-card';
        skel.setAttribute('aria-hidden', 'true');
        return skel;
      }),
    );
  }

  function renderOfficialItems(items: OfficialMangaItem[], headingLabel: string): void {
    if (!officialCard || !officialGrid) return;
    const isEn = getUiLanguage() === 'en';
    if (officialHeading) officialHeading.textContent = headingLabel;
    if (officialResultsCountEl) {
      officialResultsCountEl.textContent = items.length
        ? tf('dyn.official.countSeries', '{count} bộ', { count: items.length })
        : '';
      officialResultsCountEl.hidden = !items.length;
    }
    if (!items.length) {
      if (officialStatus) {
        officialStatus.hidden = false;
        officialStatus.classList.toggle('error', false);
        officialStatus.textContent = isEn
          ? 'No matching manga found. Try a suggestion above or search by Japanese/English title.'
          : 'Không tìm thấy manga phù hợp. Thử chọn gợi ý bên trên hoặc tìm bằng tên tiếng Nhật/Anh.';
      }
      officialGrid.replaceChildren?.();
      return;
    }
    if (officialStatus) officialStatus.hidden = true;
    const followedIds = new Set(loadFollowedManga().map(e => e.id));
    officialGrid.replaceChildren?.(
      ...items.map(item => {
        const card = document.createElement('article');
        card.className = 'official-manga-card';

        const top = document.createElement('div');
        top.className = 'official-manga-top';
        const coverLink = document.createElement('a');
        coverLink.href = seriesHash(item.id);
        coverLink.className = 'official-series-cover-link';
        coverLink.setAttribute('aria-label', item.title);
        if (coverLink.dataset) coverLink.dataset.gaButton = 'series_result_cover';
        coverLink.append(createOfficialCoverElement(item.title, item.coverUrl, item.genres));
        coverLink.addEventListener('click', event => {
          if (!isPlainSeriesClick(event)) return;
          event.preventDefault?.();
          openOfficialDetail(item);
        });
        top.append(coverLink);

        const meta = document.createElement('div');
        meta.className = 'official-manga-meta';
        const titleEl = document.createElement('h3');
        titleEl.textContent = item.title;
        meta.append(titleEl);
        const kind = document.createElement('div');
        kind.className = 'official-kinds';
        renderComicKind(kind, item);
        meta.append(kind);
        if (item.subtitle) {
          const subEl = document.createElement('p');
          subEl.className = 'official-subtitle';
          subEl.textContent = item.subtitle;
          meta.append(subEl);
        }
        const badgeParts = [
          displayMangaStatus(item.status, isEn),
          item.chapters ? `${item.chapters} ${isEn ? 'ch.' : 'chương'}` : '',
          item.score ? `${item.score}%` : '',
          ...displayGenres(item.genres, isEn),
        ].filter(Boolean);
        if (badgeParts.length) {
          const badgeEl = document.createElement('p');
          badgeEl.className = 'official-badges';
          badgeEl.textContent = badgeParts.join(' · ');
          meta.append(badgeEl);
        }
        if (item.synopsis) {
          const synEl = document.createElement('p');
          synEl.className = 'official-synopsis';
          renderSynopsis(synEl, item);
          meta.append(synEl);
        }
        top.append(meta);
        card.append(top);

        const linksRow = document.createElement('div');
        linksRow.className = 'official-links-row';
        appendGroupedLinks(linksRow, item.directLinks, item.searchLinks, item.title, false, item.id);
        card.append(linksRow);

        const actionsRow = document.createElement('div');
        actionsRow.className = 'official-card-actions';

        const followed = followedIds.has(item.id);
        const followBtn = document.createElement('button');
        followBtn.type = 'button';
        followBtn.className = `btn btn-secondary btn-sm official-follow-btn${followed ? ' is-followed' : ''}`;
        if (followBtn.dataset) {
          followBtn.dataset.followId = String(item.id);
          followBtn.dataset.gaButton = 'official_follow';
        }
        followBtn.setAttribute('aria-pressed', String(followed));
        followBtn.textContent = followed
          ? t('dyn.follow.active', '✓ Đang theo dõi')
          : t('dyn.follow.add', '+ Theo dõi');
        followBtn.addEventListener('click', () => {
          const res = toggleFollowManga(item);
          deps.renderFollowedLibrary();
          updateFollowButtonsState();
          const nowEn = getUiLanguage() === 'en';
          deps.showToast(
            res.followed
              ? nowEn
                ? `Saved "${item.title}" to library.`
                : `Đã lưu "${item.title}" vào tủ truyện.`
              : nowEn
                ? `Unfollowed "${item.title}".`
                : `Đã bỏ theo dõi "${item.title}".`,
          );
          trackFeatureUse('official_follow');
        });

        const hasFeed = pickOfficialFeedLinks(item.directLinks).length > 0;
        const detailBtn = document.createElement('button');
        detailBtn.type = 'button';
        detailBtn.className = `btn btn-ghost btn-sm${hasFeed ? ' is-has-chapters' : ''}`;
        detailBtn.textContent = hasFeed
          ? t('dyn.official.chaptersBtn', 'Chọn chương')
          : t('dyn.official.detailBtn', 'Chi tiết');
        if (detailBtn.dataset) detailBtn.dataset.gaButton = 'official_detail';
        detailBtn.addEventListener('click', () => openOfficialDetail(item));

        const syncBtn = document.createElement('button');
        syncBtn.type = 'button';
        syncBtn.className = 'btn btn-ghost btn-sm';
        syncBtn.textContent = t('dyn.official.syncGlossaryBtn', 'Gắn sổ tay');
        if (syncBtn.dataset) syncBtn.dataset.gaButton = 'official_sync_glossary';
        syncBtn.addEventListener('click', () => {
          deps.syncSeriesGlossary(item.title);
          const optionsDetails = maybeById<HTMLDetailsElement>('raw-reader-options');
          if (optionsDetails) optionsDetails.open = true;
          const syncMsg =
            getUiLanguage() === 'en'
              ? `Attached glossary for "${item.title}".`
              : `Đã gắn sổ tay xưng hô cho "${item.title}".`;
          deps.announce(syncMsg);
          deps.showToast(syncMsg);
          trackFeatureUse('official_glossary_sync');
        });

        actionsRow.append(followBtn, detailBtn, syncBtn);
        card.append(actionsRow);
        return card;
      }),
    );
  }

  function renderDidYouMeanBanner(
    autoCorrectedFrom: string | undefined,
    resolvedQuery: string,
    suggestions: ReadonlyArray<TitleSuggestion>,
  ): void {
    if (!officialDidYouMean) return;
    if (!autoCorrectedFrom && !suggestions.length) {
      officialDidYouMean.hidden = true;
      officialDidYouMean.replaceChildren?.();
      return;
    }

    const isEn = getUiLanguage() === 'en';
    const parts: Node[] = [];
    if (autoCorrectedFrom) {
      const msg = document.createElement('span');
      msg.textContent = isEn
        ? `Showing closest match for "${resolvedQuery}" · `
        : `Đang hiển thị kết quả gần nhất cho “${resolvedQuery}” · `;
      const rawBtn = document.createElement('button');
      rawBtn.type = 'button';
      rawBtn.className = 'text-button';
      rawBtn.textContent = isEn ? `Search exact "${autoCorrectedFrom}"` : `Tìm nguyên văn “${autoCorrectedFrom}”`;
      if (rawBtn.dataset) rawBtn.dataset.gaButton = 'official_did_you_mean';
      rawBtn.addEventListener('click', () => {
        if (officialInput) officialInput.value = autoCorrectedFrom;
        void executeOfficialSearch(
          { query: autoCorrectedFrom, page: 1, skipAutoCorrect: true },
          'official_did_you_mean',
        );
      });
      parts.push(msg, rawBtn);
    }

    if (suggestions.length) {
      const label = document.createElement('span');
      label.textContent = autoCorrectedFrom
        ? isEn ? ' · Other suggestions:' : ' · Gợi ý khác:'
        : isEn ? 'Did you mean:' : 'Có phải ý bạn là:';
      parts.push(label);
      for (const s of suggestions) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'official-chip';
        chip.textContent = s.label === s.query ? s.label : `${s.label} (${s.query})`;
        if (chip.dataset) chip.dataset.gaButton = 'official_did_you_mean';
        chip.addEventListener('click', () => {
          if (officialInput) officialInput.value = s.label;
          void executeOfficialSearch(
            { query: s.query, page: 1, skipAutoCorrect: true },
            'official_did_you_mean',
          );
        });
        parts.push(chip);
      }
    }

    officialDidYouMean.replaceChildren?.(...parts);
    officialDidYouMean.hidden = false;
  }

  function readFilters(): SearchFilters {
    return {
      countryOfOrigin: category === 'Manhua' ? officialOriginSelect?.value : undefined,
      genre: officialGenreSelect?.value,
      status: (officialStatusSelect?.value || '') as OfficialStatusFilter,
      sort: (officialSortSelect?.value || 'SEARCH_MATCH') as OfficialSortOption,
      format: officialFormatSelect?.value,
      year: Number(officialYear?.value) || undefined,
      minScore: Number(officialMinScore?.value) || undefined,
    };
  }

  function clearFilters(): void {
    for (const field of [officialOriginSelect, officialGenreSelect, officialStatusSelect, officialFormatSelect, officialYear, officialMinScore]) {
      if (field) field.value = '';
    }
    if (officialSortSelect) officialSortSelect.value = 'SEARCH_MATCH';
  }

  function currentHeadingLabel(): string {
    const cleanQuery = officialState.query.trim();
    const genre = officialState.filters.genre;
    if (cleanQuery) {
      return tf('dyn.official.resultsFor', 'Kết quả cho "{query}"', { query: cleanQuery });
    }
    if (genre) {
      return tf('dyn.official.genreHeading', 'Truyện {genre} · Link chính chủ', {
        genre: displayGenres([genre], getUiLanguage() === 'en')[0],
      });
    }
    const filters = officialState.filters;
    if (filters.countryOfOrigin || filters.status || filters.format || filters.year || filters.minScore ||
      (filters.sort && !['SEARCH_MATCH', 'TRENDING_DESC'].includes(filters.sort))) {
      return tf('official.filteredHeading', 'Kết quả lọc · {category}', { category: category || 'AniList' });
    }
    return category
      ? tf('official.categoryHeading', '{category} nổi bật · Link chính chủ', { category })
      : t('dyn.official.trendingHeading', 'Truyện nổi bật · Link chính chủ');
  }

  async function executeOfficialSearch(
    opts: { query: string; page: number; skipAutoCorrect: boolean; filters?: SearchFilters },
    feature: string | null,
  ): Promise<void> {
    if (!officialCard || !officialGrid) return;
    const automatic = feature === null;
    const seq = ++officialSeq;
    const isLoadMore = opts.page > 1;
    const cleanQuery = opts.query.trim();
    const filters = opts.filters ?? (isLoadMore ? officialState.filters : readFilters());
    if (!isLoadMore) officialState = { ...opts, filters, hasNextPage: false };
    const headingLabel = currentHeadingLabel();

    officialResultsVisible = true;
    if (!automatic) deps.setHomeTab('official');
    if (!isLoadMore && officialCard.dataset) {
      const plainCategory = feature === 'official_category' && !cleanQuery &&
        !filters.genre && !filters.status && !filters.countryOfOrigin && !filters.format && !filters.year && !filters.minScore &&
        (!filters.sort || filters.sort === 'SEARCH_MATCH' || filters.sort === 'TRENDING_DESC');
      // Default category browsing shows the shelves; explicit results should not be pushed down by them.
      officialCard.dataset.discovery = automatic || plainCategory ? 'home' : 'results';
    }
    officialCard.hidden = false;
    if (!isLoadMore) {
      activeOfficialItems = [];
      renderDidYouMeanBanner(undefined, cleanQuery, []);
      if (officialHeading) officialHeading.textContent = headingLabel;
      if (officialStatus) {
        officialStatus.hidden = true;
        officialStatus.classList.toggle('error', false);
      }
      renderOfficialSkeletons(6);
      if (officialPagination) officialPagination.hidden = true;
    } else if (officialLoadMoreBtn) {
      officialLoadMoreBtn.disabled = true;
    }

    // A reader can submit a search while the home feed is still loading.
    if (officialSearchBtn) officialSearchBtn.disabled = !automatic;
    if (officialTrendingBtn) officialTrendingBtn.disabled = !automatic;

    try {
      const result = await searchOfficialMangaAdvanced({
        ...filters,
        category,
        query: cleanQuery,
        page: opts.page,
        skipAutoCorrect: opts.skipAutoCorrect,
      });
      if (seq !== officialSeq) return;

      if (cleanQuery && !isLoadMore) saveRecentQuery(cleanQuery);

      if (isLoadMore) {
        const seenIds = new Set(activeOfficialItems.map(item => item.id));
        const appended = result.items.filter(item => !seenIds.has(item.id));
        activeOfficialItems = [...activeOfficialItems, ...appended];
      } else {
        activeOfficialItems = result.items;
        renderDidYouMeanBanner(result.autoCorrectedFrom, result.resolvedQuery, result.didYouMean);
      }

      officialState = {
        query: cleanQuery,
        page: result.page,
        hasNextPage: result.hasNextPage,
        skipAutoCorrect: opts.skipAutoCorrect,
        filters,
      };
      renderOfficialItems(activeOfficialItems, currentHeadingLabel());
      if (officialPagination) officialPagination.hidden = !result.hasNextPage;
      if (feature) {
        trackFeatureUse(feature);
        trackUsage('search', { surface: 'catalog', format: feature, page_count: 1 });
      }
    } catch (error) {
      if (seq !== officialSeq) return;
      if (!isLoadMore) officialGrid.replaceChildren();
      if (officialStatus) {
        officialStatus.hidden = false;
        officialStatus.classList.toggle('error', true);
        officialStatus.textContent = error instanceof Error ? error.message : String(error);
      }
    } finally {
      if (seq === officialSeq) {
        if (officialSearchBtn) officialSearchBtn.disabled = false;
        if (officialTrendingBtn) officialTrendingBtn.disabled = false;
        if (officialLoadMoreBtn) officialLoadMoreBtn.disabled = false;
      }
    }
  }

  officialInput?.addEventListener('input', () => {
    const val = officialInput.value.trim();
    clearTimeout(suggestTimer);
    suggestAbort?.abort();
    if (val.length < 2) {
      closeAutocomplete();
      return;
    }
    const scope = category;
    const instant = (!scope || scope === 'Manga') && loadedReaderCore()
      ? resolveLocalTitleSuggestions(val, 4).suggestions
      : [];
    if (instant.length) renderAutocomplete(instant);

    suggestTimer = setTimeout(() => {
      const controller = typeof AbortController === 'function' ? new AbortController() : undefined;
      suggestAbort = controller;
      void fetchOfficialAutocomplete(val, controller?.signal, scope).then(merged => {
        if (controller?.signal.aborted || category !== scope || officialInput.value.trim() !== val) return;
        renderAutocomplete(merged);
      });
    }, 280);
  });

  officialInput?.addEventListener('search', () => {
    if (officialInput.value.trim()) return;
    closeAutocomplete();
    for (const chip of Array.from(discoveryBar?.querySelectorAll?.<HTMLButtonElement>('[data-ga-button="official_discover"]') ?? [])) {
      chip.classList?.toggle?.('is-active', false);
    }
  });

  officialInput?.addEventListener('keydown', event => {
    if (!suggestItems.length || officialSuggestList?.hidden) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      highlightSuggestion((suggestIndex + 1) % suggestItems.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      highlightSuggestion(suggestIndex <= 0 ? suggestItems.length - 1 : suggestIndex - 1);
    } else if (event.key === 'Enter' && suggestIndex >= 0 && suggestItems[suggestIndex]) {
      event.preventDefault();
      pickAutocompleteSuggestion(suggestItems[suggestIndex]);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closeAutocomplete();
    }
  });

  if (typeof document !== 'undefined') {
    document.addEventListener?.('click', event => {
      const targetNode = event.target as Node | null;
      if (officialForm && targetNode && !officialForm.contains?.(targetNode)) {
        closeAutocomplete();
      }
    });
  }

  const discoveryButtons = Array.from(
    discoveryBar?.querySelectorAll?.<HTMLButtonElement>('[data-ga-button="official_discover"]') ?? [],
  );
  for (const chipBtn of discoveryButtons) {
    chipBtn.addEventListener('click', () => {
      closeAutocomplete();
      for (const other of discoveryButtons) {
        other.classList?.toggle?.('is-active', other === chipBtn);
      }
      if (officialInput) officialInput.value = '';
      clearFilters();
      if (officialGenreSelect) officialGenreSelect.value = chipBtn.dataset?.discoverGenre || '';
      if (officialStatusSelect) officialStatusSelect.value = chipBtn.dataset?.discoverStatus || '';
      if (officialSortSelect) officialSortSelect.value = chipBtn.dataset?.discoverSort || 'TRENDING_DESC';
      void executeOfficialSearch({ query: '', page: 1, skipAutoCorrect: false }, 'official_discover');
    });
  }

  officialForm?.addEventListener('invalid', () => {
    if (officialAdvanced) officialAdvanced.open = true;
  }, true);
  officialForm?.addEventListener('submit', event => {
    event.preventDefault();
    closeAutocomplete();
    for (const chip of discoveryButtons) chip.classList?.toggle?.('is-active', false);
    const query = officialInput?.value.trim() ?? '';
    void executeOfficialSearch(
      { query, page: 1, skipAutoCorrect: false },
      event.submitter === applyFiltersBtn ? 'official_filter' : query ? 'official_search' : 'official_trending',
    );
  });
  function openTrending(): void {
    closeAutocomplete();
    for (const chip of discoveryButtons) chip.classList?.toggle?.('is-active', false);
    if (officialInput) officialInput.value = '';
    clearFilters();
    void executeOfficialSearch({ query: '', page: 1, skipAutoCorrect: false }, 'official_trending');
  }
  officialTrendingBtn?.addEventListener('click', openTrending);
  officialResetFiltersBtn?.addEventListener('click', () => {
    clearFilters();
    for (const chip of discoveryButtons) chip.classList?.toggle?.('is-active', false);
    void executeOfficialSearch(
      { query: officialInput?.value.trim() ?? '', page: 1, skipAutoCorrect: false },
      'official_filter',
    );
  });
  officialLoadMoreBtn?.addEventListener('click', () => {
    if (!officialState.hasNextPage) return;
    void executeOfficialSearch(
      {
        query: officialState.query,
        page: officialState.page + 1,
        skipAutoCorrect: officialState.skipAutoCorrect,
      },
      'official_load_more',
    );
  });
  officialCloseBtn?.addEventListener('click', () => {
    officialSeq++;
    officialResultsVisible = false;
    if (officialCard) officialCard.hidden = true;
    if (officialSearchBtn) officialSearchBtn.disabled = false;
    if (officialTrendingBtn) officialTrendingBtn.disabled = false;
    if (officialLoadMoreBtn) officialLoadMoreBtn.disabled = false;
  });

  onUiLanguageChange(() => {
    updateGenreOptions();
    if (officialResultsVisible && officialHeading) officialHeading.textContent = currentHeadingLabel();
    renderRecentQueries();
    if (activeDetailItem) {
      renderDetailInfo(activeDetailItem);
      renderDetailLinks(activeDetailItem);
      renderChapterState();
    }
    if (officialResultsVisible && activeOfficialItems.length) {
      renderOfficialItems(activeOfficialItems, currentHeadingLabel());
    }
    updateFollowButtonsState();
  });

  const seriesPage = setupSeriesPage({
    renderItem: renderDetailItem,
    clearItem: clearDetailItem,
    viewed(item) {
      trackFeatureUse('official_detail');
      if (typeof CustomEvent === 'function') document.dispatchEvent?.(new CustomEvent('lilyzono:series-viewed', { detail: item }));
    },
    setHomeTab: deps.setHomeTab,
    showToast: deps.showToast,
  });
  const selectWeeklyCategory = setupWeeklyShelf(openOfficialDetail);
  document.addEventListener?.('lilyzono:series-open', e => {
    const item = (e as CustomEvent<OfficialMangaItem>).detail;
    if (item?.id) openOfficialDetail(item);
  });
  maybeById('brand-home')?.addEventListener('click', () => {
    if (!seriesPage?.isOpen()) return;
    seriesPage.leave('#discover');
    deps.setHomeTab('official');
    globalThis.window?.scrollTo?.({ top: 0, behavior: 'instant' });
  });
  maybeById('reader-mode-pill')?.addEventListener('click', () => {
    if (seriesPage?.isOpen()) leaveForLocalTab();
  });
  globalThis.window?.addEventListener?.('drop', e => {
    if (seriesPage?.isOpen() && Array.from(e.dataTransfer?.types ?? []).includes('Files')) leaveForLocalTab();
  }, true);
  for (const button of categoryButtons) {
    button.addEventListener('click', () => {
      const next = button.dataset.comicCategory;
      if (next !== 'Manga' && next !== 'Manhwa' && next !== 'Manhua') return;
      if (next === category) {
        deps.setHomeTab('official');
        if (!officialResultsVisible) {
          const { query, skipAutoCorrect, filters } = officialState;
          void executeOfficialSearch({ query, page: 1, skipAutoCorrect, filters }, 'official_category');
        }
        return;
      }
      category = next;
      for (const item of categoryButtons) item.setAttribute('aria-pressed', String(item === button));
      closeAutocomplete();
      if (officialOriginField) officialOriginField.hidden = category !== 'Manhua';
      if (officialOriginSelect) officialOriginSelect.value = '';
      selectWeeklyCategory?.(category);
      const { query, skipAutoCorrect, filters } = officialState;
      void executeOfficialSearch({ query, page: 1, skipAutoCorrect, filters: { ...filters, countryOfOrigin: undefined } }, 'official_category');
    });
  }

  // The blank query defaults to trending; keep relevance sorting for the first typed search.
  const panel = maybeById('home-panel-official');
  if (panel?.isConnected && officialCard && officialGrid && typeof MutationObserver === 'function') {
    const observer = new MutationObserver(showHomeFeed);
    function showHomeFeed(): void {
      if (officialSeq > 0) {
        observer.disconnect();
        return;
      }
      if (document.body.dataset.appMode !== 'read' || panel?.hidden || seriesPage?.isOpen() || panel?.closest('.is-reading')) return;
      observer.disconnect();
      if (!officialInput?.value.trim()) {
        void executeOfficialSearch({ query: '', page: 1, skipAutoCorrect: false }, null);
      }
    }
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-app-mode'] });
    observer.observe(panel, { attributes: true, attributeFilter: ['hidden'] });
    const reader = maybeById('reader-view');
    if (reader) observer.observe(reader, { attributes: true, attributeFilter: ['class'] });
    // Wait for the catalog to apply #local / #library before making any request.
    queueMicrotask(showHomeFeed);
  }

  return {
    isResultsVisible: () => officialResultsVisible,
    setResultsVisible(visible: boolean) {
      officialResultsVisible = visible;
    },
    updateFollowButtonsState,
    openTrending,
  };
}
