import { getUsageSummary, trackFeatureUse } from '../analytics.js';
import { getUiLanguage, onUiLanguageChange, t } from '../i18n.js';
import { maybeById } from '../types/dom.js';
import * as history from './history.js';
import { naturalNames } from './local-files.js';
import { renderComicKind } from './comic-kind.js';
import { coverAccentHue, displayGenres, getTitleMonogram } from './library-presentation.js';
import {
  incrementChapterLabel, loadFollowedManga, OFFICIAL_LIBRARY_STORAGE_KEY, removeFollowedManga, updateFollowedChapter,
} from './official-library.js';
import { readReadingStats, READING_STATS_KEY, setupReadingActivity, type ReadingStats } from './library-activity.js';
import {
  collectLibrarySeries, inLibraryShelf, LIBRARY_SHELVES, matchesLibrarySearch, readLibraryCache,
  type LibraryCacheIndex, type LibrarySeries, type LibraryShelf, type LocalLibrarySeries, type OfficialLibrarySeries,
} from './library-collection.js';
import { loadedReaderCore, readerCore } from './reader-wasm.js';
import {
  HISTORY_UPDATED_EVENT, isReadingStatus, LIBRARY_CHANGED_EVENT, loadLocalShelves, LOCAL_SHELVES_KEY,
  notifyLibraryChanged, READING_STATUSES, updateLocalShelf, type LibraryChange, type LocalShelfEntry,
} from './library-shelves.js';

export interface FollowedLibraryUiDeps {
  setHomeTab: (tab: 'local' | 'library') => void;
  showToast: (message: string, isError?: boolean) => void;
  syncSeriesGlossary: (seriesTitle: string) => void;
}

export interface FollowedLibraryUiHandle {
  render: () => void;
  /** Number of legacy saved titles. */
  getCount: () => number;
}

const SHELF_LABELS: Record<LibraryShelf, [en: string, vi: string]> = {
  all: ['All', 'Tất cả'],
  reading: ['Reading', 'Đang đọc'],
  plan: ['Plan to read', 'Định đọc'],
  finished: ['Finished', 'Đã đọc xong'],
  paused: ['Paused', 'Tạm dừng'],
  favorites: ['Favorites', 'Yêu thích'],
  translated: ['Translated', 'Đã dịch'],
  recent: ['Recent', 'Đọc gần đây'],
};

const bi = (en: string, vi: string): string => getUiLanguage() === 'en' ? en : vi;
const shelfName = (shelf: LibraryShelf): string => bi(...SHELF_LABELS[shelf]);
const countText = (n: number): string => n.toLocaleString(getUiLanguage());

function tagAction(el: HTMLElement, action: string): void {
  if (el.dataset) el.dataset.gaButton = action;
  else el.setAttribute('data-ga-button', action);
}

function button(text: string, action: string, className = 'btn btn-secondary btn-sm'): HTMLButtonElement {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = className;
  el.textContent = text;
  tagAction(el, action);
  return el;
}

function option(text: string, value: string): HTMLOptionElement {
  const el = document.createElement('option');
  el.textContent = text;
  el.value = value;
  return el;
}

/** Builds a cover thumbnail with deterministic hue monogram fallback when remote artwork fails. */
export function createOfficialCoverElement(
  title: string,
  coverUrl: string,
  genres: ReadonlyArray<string>,
  wrapClass = 'official-cover-wrap',
): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = wrapClass;
  wrap.style?.setProperty?.('--cover-hue', String(coverAccentHue(title, genres[0])));
  const monogram = document.createElement('span');
  monogram.className = 'official-cover-monogram';
  monogram.setAttribute('aria-hidden', 'true');
  monogram.textContent = getTitleMonogram(title);
  wrap.append(monogram);

  if (coverUrl) {
    const img = document.createElement('img');
    img.className = 'official-cover';
    img.alt = title;
    img.loading = 'lazy';
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('load', () => {
      img.classList?.add?.('is-loaded');
    });
    img.addEventListener('error', () => {
      img.remove?.();
    });
    img.src = coverUrl;
    wrap.append(img);
  }
  return wrap;
}

/** Combines official follows and device-local history without requiring an account. */
export function setupFollowedLibraryUi(deps: FollowedLibraryUiDeps): FollowedLibraryUiHandle {
  const homeLibraryBadge = maybeById('home-library-badge');
  const libraryFilterInput = maybeById<HTMLInputElement>('official-library-filter');
  const librarySortSelect = maybeById<HTMLSelectElement>('official-library-sort');
  const libraryCountEl = maybeById('official-library-count');
  const libraryEmptyEl = maybeById('official-library-empty');
  const libraryGrid = maybeById('official-library-grid');
  const libraryPanel = maybeById('home-panel-library');
  const insightsMetrics = maybeById('reader-insights-metrics');
  const refreshStorageBtn = maybeById<HTMLButtonElement>('reader-storage-refresh');
  const clearCacheBtn = maybeById<HTMLButtonElement>('reader-storage-clear');
  const shelves = new Map<LibraryShelf, { button: HTMLButtonElement; label: HTMLElement; count: HTMLElement }>();
  let shelfGroup: HTMLElement | undefined;
  let emptyHint: HTMLElement | undefined;
  let emptyLocalButton: HTMLButtonElement | undefined;
  let statsNote: HTMLElement | undefined;
  let shelf: LibraryShelf = 'all';
  let latestCount = 0;
  let rows: ReadonlyArray<history.ChapterHistoryRecord> = [];
  let cache: LibraryCacheIndex | null = null;
  let historyRevision = 0;
  let storageText = '—';
  let chapterMetric: HTMLElement | undefined;
  let timeMetric: HTMLElement | undefined;

  function chooseFiles(): void {
    deps.setHomeTab('local');
    maybeById<HTMLInputElement>('reader-file-input')?.click?.();
  }

  const shelfHost = maybeById('official-library-section') ?? libraryGrid?.parentElement;
  if (libraryGrid && shelfHost) {
    shelfGroup = document.createElement('div');
    shelfGroup.id = 'library-shelves';
    shelfGroup.className = 'library-shelves';
    shelfGroup.setAttribute('role', 'group');
    for (const name of LIBRARY_SHELVES) {
      const control = button('', `library_shelf_${name}`, 'btn btn-secondary btn-sm library-shelf');
      control.setAttribute('data-library-shelf', name);
      const label = document.createElement('span');
      const count = document.createElement('span');
      count.className = 'library-shelf-count';
      count.setAttribute('aria-hidden', 'true');
      control.append(label, count);
      control.addEventListener('click', () => {
        shelf = name;
        renderCollection();
      });
      shelfGroup.append(control);
      shelves.set(name, { button: control, label, count });
    }
    const before = libraryEmptyEl ?? libraryGrid;
    if (before.parentElement === shelfHost && shelfHost.insertBefore) shelfHost.insertBefore(shelfGroup, before);
    else shelfHost.append?.(shelfGroup);
  }
  if (libraryEmptyEl) {
    emptyHint = libraryEmptyEl.querySelector?.('p') ?? undefined;
    emptyHint?.removeAttribute?.('data-i18n');
    emptyLocalButton = button('', 'library_empty_local');
    emptyLocalButton.id = 'library-empty-local';
    emptyLocalButton.addEventListener('click', chooseFiles);
    libraryEmptyEl.append?.(emptyLocalButton);
  }
  libraryCountEl?.removeAttribute?.('data-i18n');
  libraryCountEl?.setAttribute?.('aria-live', 'polite');
  if (insightsMetrics?.parentElement?.append) {
    statsNote = document.createElement('p');
    statsNote.id = 'library-reading-stats-note';
    statsNote.className = 'field-note';
    insightsMetrics.parentElement.append(statsNote);
  }

  function updateReadingMetrics(stats = readReadingStats()): void {
    if (chapterMetric) chapterMetric.textContent = countText(stats.chaptersViewed);
    if (timeMetric) {
      const seconds = Math.floor(stats.readingMs / 1000);
      const hours = Math.floor(seconds / 3600);
      const mins = Math.floor(seconds / 60) % 60;
      timeMetric.textContent = hours
        ? bi(`${countText(hours)} h ${mins} min`, `${countText(hours)} giờ ${mins} phút`)
        : bi(`${mins} min ${seconds % 60} s`, `${mins} phút ${seconds % 60} giây`);
    }
  }

  function renderInsights(): void {
    if (!insightsMetrics) return;
    const summary = getUsageSummary();
    const cards: Array<[key: string, label: string, value: string]> = [
      ['chapters-viewed', bi('Chapter reads', 'Lượt đọc chương'), ''],
      ['reading-time', bi('Active reading time', 'Thời gian đọc thực tế'), ''],
      ['uses', bi('Uses', 'Lượt dùng'), countText(summary.totalUses)],
      ['pages', bi('Pages', 'Trang đã xử lý'), countText(summary.pagesProcessed)],
      ['active-days', bi('Active days', 'Ngày hoạt động'), countText(summary.activeDays)],
      ['saved-chapters', bi('Saved chapters', 'Chương đã lưu'), countText(rows.length)],
      ['storage', bi('Browser storage', 'Dung lượng lưu'), storageText],
    ];
    insightsMetrics.replaceChildren?.(...cards.map(([key, label, value]) => {
      const box = document.createElement('div');
      box.className = 'reader-insight-stat';
      box.setAttribute('data-library-stat', key);
      const vEl = document.createElement('strong');
      vEl.textContent = value;
      const lEl = document.createElement('span');
      lEl.textContent = label;
      if (key === 'chapters-viewed') chapterMetric = vEl;
      if (key === 'reading-time') timeMetric = vEl;
      box.append(vEl, lEl);
      return box;
    }));
    if (statsNote) {
      statsNote.textContent = bi(
        'Reading stats stay on this device. A chapter counts after 5 seconds in view. The timer pauses when you switch away or after 90 seconds of inactivity.',
        'Số liệu đọc chỉ lưu trên thiết bị này. Một lượt đọc được tính sau 5 giây xem chương. Bộ đếm dừng khi bạn rời trang đọc hoặc không tương tác trong 90 giây.',
      );
    }
    updateReadingMetrics();
  }

  async function refreshStorage(): Promise<void> {
    if (!insightsMetrics) return;
    try {
      const est = await globalThis.navigator?.storage?.estimate?.();
      if (est && typeof est.usage === 'number') {
        const mb = est.usage / (1024 * 1024);
        storageText = mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
      }
    } catch { /* Storage usage is optional in restricted contexts. */ }
    renderInsights();
  }

  function renderSummary(all: LibrarySeries[], followedCount: number): void {
    if (libraryCountEl) {
      const localCount = all.length - followedCount;
      libraryCountEl.textContent = bi(
        `${countText(all.length)} series · ${countText(followedCount)} followed · ${countText(localCount)} from files`,
        `${countText(all.length)} bộ · ${countText(followedCount)} theo dõi · ${countText(localCount)} từ tệp trên máy`,
      );
    }
    shelfGroup?.setAttribute('aria-label', bi('Library shelves', 'Kệ trong tủ truyện'));
    const now = Date.now();
    for (const [name, control] of shelves) {
      control.label.textContent = shelfName(name);
      const size = countText(all.filter(item => inLibraryShelf(item, name, now)).length);
      control.count.textContent = size;
      control.button.setAttribute('aria-label', `${shelfName(name)} (${size})`);
      control.button.setAttribute('aria-pressed', String(shelf === name));
      if (name === 'recent') control.button.title = bi('Read in the last 30 days', 'Đọc trong 30 ngày qua');
      if (name === 'translated') control.button.title = bi('At least one cached translated page', 'Có ít nhất một trang dịch trong bộ nhớ đệm');
    }
  }

  function renderCollection(summaryOnly = false): void {
    const follows = loadFollowedManga();
    latestCount = follows.length;
    if (homeLibraryBadge) {
      homeLibraryBadge.textContent = String(latestCount);
      homeLibraryBadge.hidden = latestCount === 0;
    }
    if (!libraryGrid || !loadedReaderCore()) return;
    const all = collectLibrarySeries(rows, follows, loadLocalShelves(), cache);
    renderSummary(all, follows.length);
    // The inputs already show their new values. Don't detach them in a `change` handler;
    // the same gesture may be clicking a neighboring control (e.g. +1 or a publisher link).
    if (summaryOnly) return;

    const isEmpty = all.length === 0 && shelf === 'all';
    if (libraryEmptyEl) libraryEmptyEl.hidden = !isEmpty;
    if (emptyHint) emptyHint.textContent = bi(
      'Your library is empty. Open a local file to start reading.',
      'Tủ truyện còn trống. Mở tệp trên máy để bắt đầu đọc.',
    );
    if (emptyLocalButton) emptyLocalButton.textContent = bi('Choose local files', 'Chọn tệp trên máy');
    libraryGrid.hidden = isEmpty && Boolean(libraryEmptyEl);
    const query = libraryFilterInput?.value.trim() ?? '';
    const sortByTitle = librarySortSelect?.value === 'title';
    const now = Date.now();
    const filtered = all.filter(item => inLibraryShelf(item, shelf, now) && matchesLibrarySearch(item, query))
      .sort((a, b) => {
        if (sortByTitle) return naturalNames.compare(a.title, b.title);
        const diff = shelf === 'recent' ? b.lastReadAt - a.lastReadAt : b.updatedAt - a.updatedAt;
        return diff || naturalNames.compare(a.title, b.title);
      });
    if (!filtered.length) {
      if (libraryGrid.hidden) {
        libraryGrid.replaceChildren?.();
      } else {
        const empty = document.createElement('p');
        empty.className = 'field-note library-no-matches';
        empty.textContent = query
          ? bi(`No series in this shelf match “${query}”.`, `Không có bộ truyện nào trên kệ này khớp “${query}”.`)
          : bi('No series on this shelf yet.', 'Kệ này chưa có bộ truyện nào.');
        libraryGrid.replaceChildren?.(empty);
      }
      return;
    }
    libraryGrid.replaceChildren?.(...filtered.map(item => item.kind === 'local' ? renderLocalCard(item) : renderOfficialCard(item)));
  }

  function render(): void {
    renderCollection();
    renderInsights();
  }

  async function refreshHistory(provided?: ReadonlyArray<history.ChapterHistoryRecord>): Promise<void> {
    if (!libraryGrid && !insightsMetrics) return;
    const revision = ++historyRevision;
    await readerCore().catch(() => undefined);
    // Home's event deliberately excludes cache signatures; only IndexedDB can verify the stored variant.
    const nextRows = await history.readingHistory().catch(() => provided ?? []);
    if (revision !== historyRevision) return;
    const nextCache = nextRows.length && libraryGrid ? await readLibraryCache() : null;
    if (revision !== historyRevision) return;
    rows = nextRows;
    cache = nextCache;
    render();
  }

  function cardShell(item: LibrarySeries): HTMLElement {
    const card = document.createElement('article');
    card.className = `official-library-card library-card library-card-${item.kind}`;
    card.setAttribute('data-library-kind', item.kind);
    card.setAttribute('data-library-key', seriesKey(item));
    return card;
  }

  function seriesKey(item: LibrarySeries): string {
    return item.kind === 'local' ? `local:${item.manga}` : `official:${item.entry.id}`;
  }

  function renderPreferences(
    item: LibrarySeries,
    save: (patch: Pick<LocalShelfEntry, 'readingStatus' | 'favorite'>) => boolean,
  ): { controls: HTMLElement; status: HTMLSelectElement } {
    const controls = document.createElement('div');
    controls.className = 'library-card-preferences';
    const label = document.createElement('label');
    label.className = 'library-status-label';
    const text = document.createElement('span');
    text.textContent = bi('Reading status', 'Trạng thái đọc');
    const status = document.createElement('select');
    status.className = 'library-status';
    status.setAttribute('aria-label', `${text.textContent}: ${item.title}`);
    status.setAttribute('data-library-status', '');
    tagAction(status, `library_status_${item.kind}`);
    status.append(...READING_STATUSES.map(value => option(shelfName(value), value)));
    status.value = item.readingStatus;
    const favoriteLabel = bi('Favorite', 'Yêu thích');
    const favorite = button(`${item.favorite ? '★' : '☆'} ${favoriteLabel}`, `library_fav_${item.kind}`, 'btn btn-secondary btn-sm library-favorite');
    favorite.setAttribute('aria-pressed', String(item.favorite));
    favorite.setAttribute('aria-label', `${favoriteLabel}: ${item.title}`);
    favorite.setAttribute('data-library-favorite', '');
    const setPreference = (control: HTMLElement, selector: string, patch: Pick<LocalShelfEntry, 'readingStatus' | 'favorite'>): boolean => {
      const restoreFocus = document.activeElement === control;
      if (!save(patch)) {
        deps.showToast(bi('Could not save to browser storage.', 'Không thể lưu vào bộ nhớ trình duyệt.'), true);
        return false;
      }
      if (typeof CustomEvent !== 'function' || typeof document.dispatchEvent !== 'function') renderCollection();
      // The storage write redraws the shelf; restore focus to the surviving card or its shelf.
      if (restoreFocus) {
        const card = Array.from(libraryGrid?.querySelectorAll?.<HTMLElement>('[data-library-key]') ?? [])
          .find(node => node.getAttribute('data-library-key') === seriesKey(item));
        (card?.querySelector?.<HTMLElement>(selector) ?? shelves.get(shelf)?.button)?.focus?.();
      }
      return true;
    };
    status.addEventListener('change', () => {
      if (!isReadingStatus(status.value) || !setPreference(status, '[data-library-status]', { readingStatus: status.value })) {
        status.value = item.readingStatus;
      }
    });
    favorite.addEventListener('click', () => {
      setPreference(favorite, '[data-library-favorite]', { favorite: !item.favorite });
    });
    label.append(text, status);
    controls.append(label, favorite);
    return { controls, status };
  }

  function renderLocalCard(item: LocalLibrarySeries): HTMLElement {
    const card = cardShell(item);
    const top = document.createElement('div');
    top.className = 'official-manga-top';
    const info = document.createElement('div');
    info.className = 'official-manga-meta';
    const title = document.createElement('h3');
    title.textContent = item.title;
    const kind = document.createElement('p');
    kind.className = 'official-subtitle';
    kind.textContent = bi(
      `Local files · ${countText(item.chapterCount)} saved ${item.chapterCount === 1 ? 'chapter' : 'chapters'}`,
      `Tệp trên máy · ${countText(item.chapterCount)} chương đã lưu`,
    );
    info.append(title, kind);
    top.append(createOfficialCoverElement(item.title, '', [], 'official-cover-wrap is-compact'), info);
    card.append(top, renderPreferences(item, patch => updateLocalShelf(item.manga, item.title, patch)).controls);

    const details = document.createElement('div');
    details.className = 'library-card-progress';
    const line = (marker: string, label: string, value: string): void => {
      const p = document.createElement('p');
      p.setAttribute('data-library-progress', marker);
      const heading = document.createElement('strong');
      heading.textContent = `${label}: `;
      const text = document.createElement('span');
      text.textContent = value;
      p.append(heading, text);
      details.append(p);
    };
    if (item.lastRead) {
      const { chapter, position, total } = item.lastRead;
      const page = Number.isFinite(position) ? Math.max(1, Math.floor(position) + 1) : 1;
      const pageText = total ? `${Math.min(page, total)}/${total}` : String(page);
      line('read', bi('Last read', 'Đọc lần cuối'), `${chapter} · ${bi('page', 'trang')} ${pageText}`);
    } else {
      line('read', bi('Last read', 'Đọc lần cuối'), bi('No saved progress', 'Chưa lưu tiến độ'));
    }
    if (item.lastTranslated) {
      line('translated', bi('Cached translation', 'Bản dịch đã lưu đệm'), item.lastTranslated.chapter);
    }
    const selected = shelf === 'translated' ? item.lastTranslated : item.lastRead;
    const selectedCached = Boolean(selected && cache?.sources.has(selected.id));
    const offline = selectedCached ? selected : item.lastOffline;
    const offlineStatus = selectedCached && selected
      ? bi(`Cached source files · ${selected.chapter}`, `Tệp gốc đã lưu đệm · ${selected.chapter}`)
      : shelf !== 'translated' && offline
        ? bi(`An earlier chapter is cached · ${offline.chapter}`, `Có chương cũ hơn trong bộ nhớ đệm · ${offline.chapter}`)
        : item.lastRead && cache === null
          ? bi('Availability unknown on this device', 'Chưa xác định trên thiết bị này')
          : bi('Choose your source files again', 'Hãy chọn lại tệp gốc');
    line('offline', bi('Offline', 'Ngoại tuyến'), offlineStatus);
    card.append(details);

    const actions = document.createElement('div');
    actions.className = 'official-card-actions';
    const resume = selectedCached ? selected : shelf === 'translated' && selected ? undefined : offline;
    // If storage could not be checked, the reader can still try to use files open in this tab.
    const reopen = resume ?? (cache === null ? item.lastRead : undefined);
    if (reopen) {
      const open = button(reopen === selected && selectedCached
        ? (shelf === 'translated' ? bi('Open cached translation', 'Mở bản dịch đã lưu') : bi('Resume reading', 'Đọc tiếp'))
        : cache === null ? bi('Try to resume', 'Thử đọc tiếp') : bi('Open cached chapter', 'Mở chương đã lưu'),
      'library_resume_local', 'btn btn-primary btn-sm');
      open.addEventListener('click', () => {
        if (typeof CustomEvent === 'function') {
          document.dispatchEvent?.(new CustomEvent('lilyzono:resume-local', { detail: reopen.id }));
        }
      });
      actions.append(open);
    }
    if (!selectedCached) {
      const choose = button(bi('Choose files', 'Chọn tệp'), 'library_pick_local');
      choose.addEventListener('click', chooseFiles);
      actions.append(choose);
    }
    card.append(actions);
    return card;
  }

  function renderOfficialCard(item: OfficialLibrarySeries): HTMLElement {
    const { entry } = item;
    const card = cardShell(item);
    const top = document.createElement('div');
    top.className = 'official-manga-top';
    top.append(createOfficialCoverElement(entry.title, '', entry.genres, 'official-cover-wrap is-compact'));
    const info = document.createElement('div');
    info.className = 'official-manga-meta';
    const title = document.createElement('h3');
    title.textContent = entry.title;
    const kind = document.createElement('div');
    kind.className = 'official-kinds';
    renderComicKind(kind, entry);
    const origin = document.createElement('p');
    origin.className = 'official-subtitle';
    origin.textContent = bi('Saved on this device', 'Đã lưu trên thiết bị này');
    info.append(title, kind, origin);
    if (entry.subtitle) {
      const subEl = document.createElement('p');
      subEl.className = 'official-subtitle';
      subEl.textContent = entry.subtitle;
      info.append(subEl);
    }
    if (entry.status || entry.genres.length) {
      const badgeEl = document.createElement('p');
      badgeEl.className = 'official-badges';
      badgeEl.textContent = [entry.status, ...displayGenres(entry.genres, getUiLanguage() === 'en')].filter(Boolean).join(' · ');
      info.append(badgeEl);
    }
    top.append(info);
    const { controls, status } = renderPreferences(item, patch => Boolean(updateFollowedChapter(entry.id, patch)));
    card.append(top, controls);

    const chapRow = document.createElement('div');
    chapRow.className = 'library-chapter-row';
    const chapInput = document.createElement('input');
    chapInput.type = 'text';
    chapInput.maxLength = 40;
    chapInput.value = entry.currentChapter;
    chapInput.placeholder = bi('Reading chapter… (e.g. 42)', 'Đang đọc chap… (vd: 42)');
    chapInput.setAttribute('aria-label', `${bi('Current chapter for', 'Chương đang đọc của')} ${entry.title}`);
    const saveProgress = (): void => {
      const saved = updateFollowedChapter(entry.id, { currentChapter: chapInput.value.trim() });
      if (saved) status.value = saved.readingStatus ?? (saved.currentChapter ? 'reading' : 'plan');
    };
    chapInput.addEventListener('change', () => {
      saveProgress();
      deps.showToast(bi(`Saved progress for “${entry.title}”.`, `Đã lưu tiến độ “${entry.title}”.`));
    });
    const incBtn = button('+1', 'library_inc_chap');
    incBtn.title = bi('Next chapter (+1)', 'Tăng lên 1 chương');
    incBtn.setAttribute('aria-label', `${incBtn.title} · ${entry.title}`);
    incBtn.addEventListener('click', () => {
      chapInput.value = incrementChapterLabel(chapInput.value);
      saveProgress();
      deps.showToast(`${entry.title} · Chap ${chapInput.value}`);
      trackFeatureUse('library_inc_chap');
    });
    chapRow.append(chapInput, incBtn);
    card.append(chapRow);

    const noteInput = document.createElement('input');
    noteInput.type = 'text';
    noteInput.className = 'library-note-input';
    noteInput.maxLength = 240;
    noteInput.value = entry.note;
    noteInput.placeholder = bi('Personal note (e.g. current arc…)', 'Ghi chú ngắn (vd: mạch truyện hiện tại…)');
    noteInput.setAttribute('aria-label', `${bi('Note for', 'Ghi chú cho')} ${entry.title}`);
    tagAction(noteInput, 'library_note');
    noteInput.addEventListener('change', () => {
      updateFollowedChapter(entry.id, { note: noteInput.value.trim() });
      deps.showToast(bi(`Saved note for “${entry.title}”.`, `Đã lưu ghi chú cho “${entry.title}”.`));
      trackFeatureUse('library_note');
    });
    card.append(noteInput);

    const actions = document.createElement('div');
    actions.className = 'official-card-actions';
    const syncBtn = button(t('dyn.official.syncGlossaryBtn', 'Gắn sổ tay'), 'official_sync_glossary', 'btn btn-ghost btn-sm');
    syncBtn.addEventListener('click', () => {
      deps.syncSeriesGlossary(entry.title);
      deps.setHomeTab('local');
      const optionsDetails = maybeById<HTMLDetailsElement>('raw-reader-options');
      if (optionsDetails) optionsDetails.open = true;
      deps.showToast(bi(`Loaded glossary for “${entry.title}”.`, `Đã nạp sổ tay cho “${entry.title}”.`));
      trackFeatureUse('official_glossary_sync');
    });
    const removeBtn = button(t('dyn.official.unfollowBtn', 'Bỏ theo dõi'), 'library_remove', 'btn btn-ghost btn-sm');
    removeBtn.addEventListener('click', () => {
      if (removeFollowedManga(entry.id).some(saved => saved.id === entry.id)) {
        deps.showToast(bi('Could not save to browser storage.', 'Không thể lưu vào bộ nhớ trình duyệt.'), true);
        return;
      }
      if (typeof CustomEvent !== 'function' || typeof document.dispatchEvent !== 'function') renderCollection();
      deps.showToast(bi(`Removed “${entry.title}” from library.`, `Đã xóa “${entry.title}” khỏi tủ truyện.`));
      trackFeatureUse('library_remove');
    });
    actions.append(syncBtn, removeBtn);
    card.append(actions);
    return card;
  }

  libraryFilterInput?.addEventListener('input', () => renderCollection());
  librarySortSelect?.addEventListener('change', () => renderCollection());
  maybeById('home-tab-library')?.addEventListener('click', () => { void refreshHistory(); });
  refreshStorageBtn?.addEventListener('click', () => {
    void refreshStorage();
    void refreshHistory();
    trackFeatureUse('storage_refresh');
  });
  clearCacheBtn?.addEventListener('click', () => {
    void history.clearAllChapterHistory()
      .then(() => {
        notifyLibraryChanged('history');
        void refreshStorage();
        deps.showToast(bi('Cleared cached translation history.', 'Đã dọn sạch lịch sử & bộ nhớ tạm bản dịch.'));
        trackFeatureUse('storage_clear_cache');
      })
      .catch(() => {});
  });
  document.addEventListener?.(LIBRARY_CHANGED_EVENT, event => {
    const source = (event as CustomEvent<LibraryChange>).detail;
    if (source === 'history') void refreshHistory();
    else renderCollection(source === 'follow-edit');
  });
  document.addEventListener?.(HISTORY_UPDATED_EVENT, event => {
    const data = (event as CustomEvent).detail;
    const supplied = Array.isArray(data) ? data : data?.records;
    void refreshHistory(Array.isArray(supplied) ? supplied : undefined);
  });
  history.onChapterCacheChange?.(change => {
    if ((change.kind === 'cached' || change.kind === 'lettering') && libraryPanel?.hidden !== true) void refreshHistory();
  });
  globalThis.window?.addEventListener?.('storage', event => {
    if (event.key === READING_STATS_KEY || event.key === null) updateReadingMetrics();
    if (event.key === LOCAL_SHELVES_KEY || event.key === OFFICIAL_LIBRARY_STORAGE_KEY || event.key === null) renderCollection();
  });
  setupReadingActivity(updateReadingMetrics);
  onUiLanguageChange(render);
  if (loadedReaderCore()) render();
  else void readerCore().then(() => render()).catch(() => {});
  void refreshHistory();
  void refreshStorage();

  return { render, getCount: () => latestCount };
}
