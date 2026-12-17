import { getUiLanguage, onUiLanguageChange, t, tf } from '../i18n.js';
import { maybeById } from '../types/dom.js';
import { fetchHomeCatalog, fetchHomeReleases, getContinueReading, rankHomeRecommendations, type HomeCatalog, type HomeRelease } from './discovery-data.js';
import { formatChapterTitle, readingHistory, type ChapterHistoryRecord } from './history.js';
import { createOfficialCoverElement } from './library-ui.js';
import { loadLocalShelves } from './library-shelves.js';
import { formatOfficialChapterDate, markOfficialChapterUrlRead } from './official-chapters.js';
import { displayGenres, type ComicCategory, type OfficialMangaItem } from './official-directory.js';
import { loadFollowedManga } from './official-library.js';
import { OFFICIAL_FEED_HOSTS } from './publisher-feeds.js';

const PREVIEW_LIMIT = 8;
const CATALOG_TTL = 10 * 60_000;
const FEED_TTL = 15 * 60_000;
const GENRES = ['Fantasy', 'Isekai', 'Romance', 'Action', 'Comedy', 'Drama', 'Slice of Life'];

type ShelfCard = () => HTMLElement;

function makeButton(id: string, className: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.gaButton = id;
  button.className = className;
  return button;
}

function makeShelf(root: HTMLElement, key: string) {
  const section = document.createElement('section');
  section.className = 'home-shelf';
  section.id = `discovery-${key}`;
  const head = document.createElement('header');
  const title = document.createElement('h2');
  title.id = `${section.id}-title`;
  section.setAttribute('aria-labelledby', title.id);
  const actions = document.createElement('div');
  actions.className = 'home-shelf-actions';
  const all = makeButton('home_shelf_all', 'home-shelf-all');
  const previous = makeButton('home_shelf_prev', 'home-shelf-arrow');
  const next = makeButton('home_shelf_next', 'home-shelf-arrow');
  previous.textContent = '‹';
  next.textContent = '›';
  actions.append(all, previous, next);
  head.append(title, actions);
  const note = document.createElement('p');
  note.className = 'home-shelf-note';
  const rail = document.createElement('ul');
  rail.id = `${section.id}-rail`;
  rail.className = 'home-shelf-rail';
  for (const button of [all, previous, next]) button.setAttribute('aria-controls', rail.id);
  section.append(head, note, rail);
  root.append(section);
  let cards: ShelfCard[] = [];
  let expanded = false;

  const syncArrows = () => {
    const overflow = rail.scrollWidth - rail.clientWidth > 2;
    previous.hidden = next.hidden = !cards.length || expanded || !overflow;
    previous.disabled = rail.scrollLeft <= 1;
    next.disabled = rail.scrollLeft + rail.clientWidth >= rail.scrollWidth - 2;
  };
  const render = (keepScroll: boolean) => {
    const scroll = keepScroll ? rail.scrollLeft : 0;
    const focusKey = (document.activeElement as HTMLElement | null)?.dataset.shelfKey;
    rail.replaceChildren(...(expanded ? cards : cards.slice(0, PREVIEW_LIMIT)).map(make => {
      const li = document.createElement('li');
      li.append(make());
      return li;
    }));
    rail.classList.toggle('is-expanded', expanded);
    rail.scrollLeft = scroll;
    rail.hidden = !cards.length;
    all.hidden = !cards.length;
    all.textContent = expanded ? t('discovery.collapse', 'Thu gọn') : t('discovery.all', 'Xem tất cả');
    all.setAttribute('aria-expanded', String(expanded));
    previous.setAttribute('aria-label', t('discovery.prev', 'Cuộn sang trái'));
    next.setAttribute('aria-label', t('discovery.next', 'Cuộn sang phải'));
    if (focusKey) Array.from(rail.querySelectorAll<HTMLElement>('[data-shelf-key]'))
      .find(el => el.dataset.shelfKey === focusKey)?.focus({ preventScroll: true });
    requestAnimationFrame(syncArrows);
  };
  const move = (direction: number) => rail.scrollBy({
    left: direction * Math.max(100, rail.clientWidth * 0.82),
    behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
  });
  previous.onclick = () => move(-1);
  next.onclick = () => move(1);
  rail.addEventListener('scroll', syncArrows, { passive: true });
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(syncArrows).observe(rail);
  all.onclick = () => { expanded = !expanded; render(false); };
  return {
    section, note,
    reset: () => { expanded = false; rail.scrollLeft = 0; },
    set(label: string, caption: string, nextCards: ShelfCard[]) {
      title.textContent = label;
      note.textContent = caption;
      note.hidden = !caption;
      cards = nextCards;
      render(true);
    },
  };
}

function fillCard(target: HTMLElement, title: string, cover: string, genres: string[], caption: string): void {
  target.className = 'home-shelf-card';
  const art = createOfficialCoverElement(title, cover, genres);
  const name = document.createElement('strong');
  name.textContent = title;
  name.title = title;
  target.append(art, name);
  if (caption) {
    const small = document.createElement('span');
    small.textContent = caption;
    target.append(small);
  }
}

function seriesCard(item: OfficialMangaItem, caption?: string): HTMLAnchorElement {
  const link = document.createElement('a');
  link.href = `#series/${item.id}`;
  link.dataset.shelfKey = `public:${item.id}`;
  fillCard(link, item.title, item.coverUrl, item.genres,
    caption ?? (displayGenres(item.genres.slice(0, 1), getUiLanguage() === 'en')[0] || ''));
  link.addEventListener('click', event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    document.dispatchEvent(new CustomEvent('lilyzono:series-open', { detail: item }));
    if (window.location.hash !== link.hash) window.location.hash = link.hash;
  });
  return link;
}

function releaseCard({ item, chapter, publisher, staleSince }: HomeRelease): HTMLElement {
  const group = document.createElement('div');
  const prefix = staleSince !== undefined ? `${t('discovery.cached', 'Bản lưu')} · ` : '';
  group.append(seriesCard(item, `${prefix}${publisher} · ${formatOfficialChapterDate(chapter.publishedAt, getUiLanguage())}`));
  const chapterLink = document.createElement('a');
  chapterLink.href = chapter.url;
  chapterLink.target = '_blank';
  chapterLink.rel = 'noopener noreferrer';
  chapterLink.className = 'home-shelf-release';
  chapterLink.textContent = chapter.chapterNumber
    ? tf('discovery.chapter', 'Chương {number} ↗', { number: chapter.chapterNumber })
    : t('discovery.openChapter', 'Mở chương ↗');
  chapterLink.title = chapter.title;
  chapterLink.onclick = () => { markOfficialChapterUrlRead(chapter.url); };
  group.append(chapterLink);
  return group;
}

export function setupDiscoveryShelves(removeSavedChapter: (id: string) => Promise<void>): void {
  const root = maybeById('discovery-shelves');
  if (!root?.isConnected) return;
  const panel = maybeById('home-panel-official');
  const results = maybeById('official-results-card');
  const categories = maybeById('reader-categories');
  const readerView = maybeById('reader-view');
  const resume = makeShelf(root, 'resume');
  const updated = makeShelf(root, 'updated');
  const recommended = makeShelf(root, 'recommended');
  const finished = makeShelf(root, 'finished');
  const trending = makeShelf(root, 'trending');
  const genreRow = document.createElement('div');
  genreRow.className = 'home-shelf-genres';
  genreRow.setAttribute('role', 'group');
  trending.note.after(genreRow);
  const retry = makeButton('home_shelf_retry', 'btn btn-ghost btn-sm home-shelf-retry');
  recommended.note.after(retry);
  let genre = GENRES[0];
  const genreButtons = GENRES.map(value => {
    const button = makeButton('home_shelf_genre', 'home-shelf-genre');
    button.dataset.genre = value;
    button.onclick = () => { genre = value; trending.reset(); renderGenre(); };
    genreRow.append(button);
    return button;
  });
  const catalogCache = new Map<ComicCategory, { data: HomeCatalog; time: number }>();
  const releasesCache = new Map<ComicCategory, { data: Awaited<ReturnType<typeof fetchHomeReleases>>; time: number }>();
  const failedCatalogs = new Set<ComicCategory>();
  let category: ComicCategory = 'Manga';
  let catalogPending: AbortController | undefined;
  let releasesPending: AbortController | undefined;
  let history: ChapterHistoryRecord[] = [];
  let historyDirty = true;
  let historyRevision = 0;
  let nearReleases = typeof IntersectionObserver === 'undefined';

  function renderResume(): void {
    const items = getContinueReading(history);
    resume.section.hidden = !items.length;
    resume.set(t('discovery.resume', 'Đọc tiếp'), t('discovery.onDevice', 'Chương đang đọc trên thiết bị này'), items.map(record => () => {
      const card = makeButton('home_resume_read', 'home-shelf-card');
      card.dataset.shelfKey = `local:${record.id}`;
      const name = formatChapterTitle(record.title, record.chapter);
      const position = record.position + 1;
      fillCard(card, name, '', [], record.total
        ? tf('dyn.catalog.historyPageTotal', 'Trang {pos}/{total}', { pos: position, total: record.total })
        : tf('dyn.catalog.historyPage', 'Trang {pos}', { pos: position }));
      card.onclick = () => document.dispatchEvent(new CustomEvent('lilyzono:resume-local', { detail: record.id }));
      const item = document.createElement('div');
      item.className = 'home-resume-item';
      const remove = makeButton('home_resume_remove', 'home-resume-remove');
      remove.textContent = '×';
      remove.title = tf('discovery.removeChapter', 'Gỡ {name} khỏi thiết bị', { name });
      remove.setAttribute('aria-label', remove.title);
      remove.onclick = async () => {
        if (!window.confirm(tf('discovery.confirmRemove', 'Gỡ “{name}” khỏi thiết bị? Lịch sử đọc, bản ngoại tuyến và bản dịch đã lưu của chương này sẽ bị xóa.', { name }))) return;
        remove.disabled = card.disabled = true;
        try { await removeSavedChapter(record.id); }
        finally { remove.disabled = card.disabled = false; }
      };
      item.append(card, remove);
      return item;
    }));
  }

  function renderGenre(): void {
    const catalog = catalogCache.get(category)?.data;
    const en = getUiLanguage() === 'en';
    for (const button of genreButtons) {
      const value = button.dataset.genre!;
      button.textContent = displayGenres([value], en)[0];
      button.setAttribute('aria-pressed', String(value === genre));
    }
    genreRow.setAttribute('aria-label', t('discovery.genre', 'Chọn thể loại hoặc chủ đề'));
    const items = genre === 'Isekai' ? catalog?.isekai : catalog?.trending.filter(item => item.homeGenres.includes(genre));
    trending.set(t('discovery.genres', 'Xu hướng theo thể loại'), !catalog ? '' : items?.length
      ? t('discovery.anilistTrend', 'Đang thịnh hành trên AniList')
      : t('discovery.emptyGenre', 'Chưa có truyện phù hợp trong danh sách thịnh hành.'),
    (items ?? []).map(item => () => seriesCard(item)));
  }

  function renderCatalog(): void {
    const catalog = catalogCache.get(category)?.data;
    const failed = failedCatalogs.has(category);
    const suggestion = catalog && rankHomeRecommendations(catalog.trending, loadFollowedManga(), history,
      [...catalog.trending, ...catalog.finished, ...catalog.isekai],
      loadLocalShelves().filter(entry => entry.favorite).map(entry => entry.title));
    recommended.set(t('discovery.recommended', 'Đề xuất cho bạn'), suggestion
      ? !suggestion.items.length ? t('discovery.empty', 'Chưa có truyện để hiển thị.')
        : suggestion.personalized ? t('discovery.personalized', 'Dựa trên lịch sử đọc và thể loại bạn lưu · tính trên thiết bị')
          : t('discovery.nonPersonal', 'Truyện nổi bật · Chưa đủ dữ liệu để cá nhân hóa')
      : navigator.onLine === false ? t('discovery.offline', 'Ngoại tuyến · Tủ truyện và các chương lưu trên máy vẫn dùng được.')
        : failed ? t('discovery.error', 'Chưa tải được các kệ từ AniList.') : t('discovery.loading', 'Đang tải danh mục AniList…'),
    (suggestion?.items ?? []).map(item => () => seriesCard(item)));
    retry.hidden = !failed;
    retry.textContent = t('discovery.retry', 'Thử tải lại');
    finished.section.hidden = !catalog;
    finished.set(t('discovery.finished', 'Truyện hoàn thành'), catalog?.finished.length
      ? t('discovery.anilistScore', 'Điểm cao trên AniList') : t('discovery.empty', 'Chưa có truyện để hiển thị.'),
    (catalog?.finished ?? []).map(item => () => seriesCard(item, item.score ? `★ ${item.score}/100` : undefined)));
    trending.section.hidden = !catalog;
    renderGenre();
  }

  function renderReleases(): void {
    if (!OFFICIAL_FEED_HOSTS.length) {
      updated.section.hidden = true;
      return;
    }
    const snapshot = releasesCache.get(category)?.data;
    const now = Date.now();
    const items = (snapshot?.releases ?? []).filter(row => row.staleSince === undefined || now - row.staleSince < 24 * 60 * 60_000);
    updated.section.hidden = !catalogCache.has(category);
    const note = items.length ? t('discovery.verifiedDates', 'Ngày phát hành từ nguồn chính chủ · 30 ngày qua')
      : navigator.onLine === false ? t('discovery.feedsOffline', 'Cần kết nối mạng để cập nhật chương mới.')
        : snapshot ? (snapshot.failed ? t('discovery.feedError', 'Chưa kiểm tra được một số nguồn chính chủ.')
          : t('discovery.noReleases', 'Chưa thấy chương mới trong 30 ngày qua từ các nguồn được hỗ trợ.'))
          : nearReleases ? t('discovery.checking', 'Đang kiểm tra nguồn chính chủ…')
            : t('discovery.feedsOnly', 'Chỉ hiển thị chương có ngày phát hành từ nguồn chính chủ được hỗ trợ.');
    updated.set(t('discovery.updated', 'Mới cập nhật'), note, items.map(item => () => releaseCard(item)));
  }

  async function refreshHistory(): Promise<void> {
    if (root!.hidden || !historyDirty) return;
    historyDirty = false;
    const revision = ++historyRevision;
    const records = await readingHistory().catch(() => [] as ChapterHistoryRecord[]);
    if (revision !== historyRevision) return;
    history = records;
    renderResume();
    if (!root!.hidden) renderCatalog();
  }

  async function loadCatalog(force = false): Promise<void> {
    if (root!.hidden || document.hidden || catalogPending || navigator.onLine === false ||
      (!force && (failedCatalogs.has(category) || Date.now() - (catalogCache.get(category)?.time ?? 0) < CATALOG_TTL))) return;
    const scope = category;
    const controller = catalogPending = new AbortController();
    const timer = setTimeout(() => controller.abort('timeout'), 12_000);
    failedCatalogs.delete(scope);
    try {
      const data = await fetchHomeCatalog(scope, controller.signal);
      if (!controller.signal.aborted) catalogCache.set(scope, { time: Date.now(), data });
    } catch {
      if (!controller.signal.aborted || controller.signal.reason === 'timeout') failedCatalogs.add(scope);
    } finally {
      clearTimeout(timer);
      if (catalogPending === controller) {
        catalogPending = undefined;
        renderCatalog();
        renderReleases();
        void loadReleases();
      }
    }
  }

  async function loadReleases(): Promise<void> {
    if (!OFFICIAL_FEED_HOSTS.length) return;
    const data = catalogCache.get(category)?.data;
    if (!data || root!.hidden || document.hidden || !nearReleases || releasesPending || navigator.onLine === false ||
      Date.now() - (releasesCache.get(category)?.time ?? 0) < FEED_TTL) return;
    const scope = category;
    const controller = releasesPending = new AbortController();
    const timer = setTimeout(() => controller.abort('timeout'), 16_000);
    try {
      const result = await fetchHomeReleases(data.trending, controller.signal);
      if (!controller.signal.aborted || controller.signal.reason === 'timeout') {
        releasesCache.set(scope, { time: Date.now(), data: result });
      }
    } finally {
      clearTimeout(timer);
      if (releasesPending === controller) {
        releasesPending = undefined;
        renderReleases();
      }
    }
  }

  function cancelRequests(): void {
    catalogPending?.abort();
    releasesPending?.abort();
    catalogPending = releasesPending = undefined;
  }

  function sync(): void {
    const next = categories?.querySelector<HTMLButtonElement>('[data-comic-category][aria-pressed="true"]')?.dataset.comicCategory;
    const changed = (next === 'Manga' || next === 'Manhwa' || next === 'Manhua') && next !== category;
    if (changed) {
      cancelRequests();
      category = next;
      for (const shelf of [updated, recommended, finished, trending]) shelf.reset();
    }
    const wasHidden = root!.hidden;
    root!.hidden = document.body.dataset.appMode !== 'read' || Boolean(panel?.hidden) ||
      Boolean(readerView?.classList.contains('is-reading') || readerView?.classList.contains('is-series')) ||
      /^#series(?:\/|$)/.test(window.location.hash) ||
      (results?.hidden === false && results.dataset.discovery === 'results');
    if (root!.hidden) {
      cancelRequests();
      return;
    }
    if (changed || wasHidden) {
      renderCatalog();
      renderReleases();
    }
    void refreshHistory();
    void loadCatalog();
    void loadReleases();
  }

  retry.onclick = () => { void loadCatalog(true); renderCatalog(); };
  const stateObserver = new MutationObserver(sync);
  stateObserver.observe(document.body, { attributes: true, attributeFilter: ['data-app-mode'] });
  if (panel) stateObserver.observe(panel, { attributes: true, attributeFilter: ['hidden'] });
  if (readerView) stateObserver.observe(readerView, { attributes: true, attributeFilter: ['class', 'hidden'] });
  if (results) stateObserver.observe(results, { attributes: true, attributeFilter: ['hidden', 'data-discovery'] });
  if (categories) stateObserver.observe(categories, { subtree: true, attributes: true, attributeFilter: ['aria-pressed'] });
  if (OFFICIAL_FEED_HOSTS.length && typeof IntersectionObserver !== 'undefined') {
    new IntersectionObserver(([entry]) => {
      nearReleases = entry.isIntersecting;
      if (nearReleases) { renderReleases(); void loadReleases(); }
    }, { rootMargin: '180px 0px' }).observe(updated.section);
  }
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('hashchange', sync);
  window.addEventListener('online', () => { failedCatalogs.clear(); sync(); renderReleases(); });
  window.addEventListener('offline', () => { cancelRequests(); renderCatalog(); renderReleases(); });
  document.addEventListener('lilyzono:history-updated', () => { historyDirty = true; void refreshHistory(); });
  document.addEventListener('lilyzono:library-changed', () => { if (!root.hidden) renderCatalog(); });
  onUiLanguageChange(() => { renderResume(); renderCatalog(); renderReleases(); });
  renderResume();
  sync();
}
