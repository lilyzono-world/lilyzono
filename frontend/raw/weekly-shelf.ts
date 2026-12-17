import { getUiLanguage, onUiLanguageChange, t, tf } from '../i18n.js';
import { byId, maybeById } from '../types/dom.js';
import { createOfficialCoverElement } from './library-ui.js';
import { displayGenres, fetchWeeklyShelf, type ComicCategory, type OfficialMangaItem, type WeeklyItem } from './official-directory.js';
import { renderComicKind } from './comic-kind.js';
import { renderSynopsis } from './synopsis.js';

const REFRESH_MS = 5 * 60_000;
const ROTATE_MS = 8_000;

export function setupWeeklyShelf(openDetail: (item: OfficialMangaItem) => void): ((category: ComicCategory) => void) | undefined {
  const shelf = maybeById('weekly-shelf');
  if (!shelf?.isConnected) return;
  const list = byId('weekly-list');
  const heading = byId('weekly-title');
  const status = byId('weekly-status');
  const refresh = byId<HTMLButtonElement>('weekly-refresh');
  const stage = byId('weekly-stage');
  const art = byId('weekly-art');
  const cover = byId('weekly-cover');
  const title = byId('weekly-name');
  const tags = byId('weekly-tags');
  const description = byId('weekly-description');
  const credit = byId('weekly-credit');
  const rank = byId('weekly-rank');
  const previous = byId<HTMLButtonElement>('weekly-prev');
  const next = byId<HTMLButtonElement>('weekly-next');
  const play = byId<HTMLButtonElement>('weekly-play');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let items: WeeklyItem[] = [];
  let index = 0;
  let paused = reduced.matches;
  let hovering = false;
  let inView = true;
  let timer: number | undefined;
  type Snapshot = Awaited<ReturnType<typeof fetchWeeklyShelf>> & { updated: number };
  const snapshots = new Map<ComicCategory, Snapshot>();
  const pending = new Map<ComicCategory, Promise<Snapshot>>();
  const lastAttempt = new Map<ComicCategory, number>();
  let category: ComicCategory = 'Manga';
  let revision = 0;
  let updated = 0;
  let weekly = true;
  let failed = false;

  const onHome = () => !document.hidden && document.body.dataset.appMode === 'read' &&
    !/^#series(?:\/|$)/.test(window.location?.hash ?? '') && !shelf.closest('.is-reading, .is-series');
  const updateStatus = () => {
    heading.textContent = weekly
      ? tf('weekly.categoryTitle', 'Top 10 {category} hot tuần', { category })
      : tf('weekly.categoryNow', '{category} đang thịnh hành', { category });
    heading.title = weekly
      ? t('weekly.about', 'Tổng điểm xu hướng 7 ngày trong tối đa 50 truyện cùng loại đang thịnh hành trên AniList.')
      : t('weekly.current', 'Chưa đủ dữ liệu tuần. Hiển thị xu hướng hiện tại trên AniList.');
    const time = new Date(updated).toLocaleTimeString(getUiLanguage() === 'en' ? 'en-GB' : 'vi-VN', {
      hour: '2-digit', minute: '2-digit', hour12: false,
    });
    status.textContent = refresh.disabled ? t('weekly.loading', 'Đang cập nhật…')
      : !failed ? (updated ? time : '')
      : updated ? `${t('weekly.stale', 'Chưa cập nhật được · Lần cuối')} ${time}`
      : t('weekly.error', 'Chưa tải được bảng xếp hạng. Nhấn cập nhật để thử lại.');
  };

  const schedule = () => {
    window.clearTimeout(timer);
    play.dataset.paused = String(paused);
    play.title = paused ? t('weekly.play', 'Tự động chuyển truyện') : t('weekly.pause', 'Tạm dừng tự chuyển');
    play.setAttribute('aria-label', play.title);
    if (paused || hovering || !inView || !onHome() || items.length < 2 ||
      (shelf.contains(document.activeElement) && document.activeElement !== play && document.activeElement?.matches(':focus-visible'))) return;
    timer = window.setTimeout(() => {
      if (document.querySelector('dialog[open]') || !onHome()) schedule();
      else select(index + 1);
    }, ROTATE_MS);
  };

  const select = (position: number) => {
    if (!items.length) return;
    index = (position + items.length) % items.length;
    const item = items[index];
    const backdrop = item.bannerUrl || item.coverUrl;
    art.replaceChildren();
    if (backdrop) {
      const img = new Image();
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      img.onerror = () => {
        if (item.coverUrl && img.getAttribute('src') !== item.coverUrl) img.src = item.coverUrl;
        else img.remove();
      };
      img.src = backdrop;
      art.append(img);
    }
    cover.replaceChildren(createOfficialCoverElement(item.title, item.coverUrl, item.genres));
    cover.setAttribute('aria-label', tf('weekly.open', 'Xem chi tiết: {title}', { title: item.title }));
    title.textContent = title.title = item.title;
    const isEn = getUiLanguage() === 'en';
    const labels = displayGenres(item.genres, isEn);
    if (item.score) labels.unshift(`★ ${item.score}%`);
    tags.replaceChildren(...labels.map(label => {
      const span = document.createElement('span');
      span.textContent = label;
      return span;
    }));
    const kind = document.createElement('span');
    kind.className = 'official-kinds';
    renderComicKind(kind, item);
    tags.prepend(kind);
    tags.hidden = false;
    renderSynopsis(description, item, true);
    credit.textContent = item.creators.join(', ') || item.subtitle || '';
    credit.title = credit.textContent;
    rank.textContent = tf('weekly.rank', 'Hạng {rank}', { rank: index + 1 });
    list.querySelectorAll('button').forEach((btn, i) => btn.setAttribute('aria-current', String(i === index)));
    stage.hidden = false;
    schedule();
  };

  const show = (result: Snapshot) => {
    const current = items[index]?.id;
    items = result.items;
    weekly = result.weekly;
    updated = result.updated;
    failed = false;
    previous.disabled = next.disabled = play.disabled = items.length < 2;
    const focusIndex = [...list.querySelectorAll('button')].indexOf(document.activeElement as HTMLButtonElement);
    list.replaceChildren(...items.map((item, i) => {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.gaButton = 'weekly_jump';
      btn.title = `${i + 1}. ${item.title}`;
      btn.setAttribute('aria-label', btn.title);
      btn.onclick = () => select(i);
      li.append(btn);
      return li;
    }));
    select(Math.max(0, items.findIndex(item => item.id === current)));
    if (focusIndex >= 0) list.querySelectorAll('button')[focusIndex]?.focus({ preventScroll: true });
  };

  const load = async (force = false) => {
    if (!onHome() || refresh.disabled) return;
    const scope = category;
    let request = pending.get(scope);
    if (!request) {
      if (!force && Date.now() - (lastAttempt.get(scope) ?? 0) < REFRESH_MS) return;
      lastAttempt.set(scope, Date.now());
      request = fetchWeeklyShelf(scope).then(result => {
        const snapshot = { ...result, updated: Date.now() };
        snapshots.set(scope, snapshot);
        return snapshot;
      }).catch(error => {
        // No result to display when returning to a category whose request failed.
        if (!snapshots.has(scope)) lastAttempt.delete(scope);
        throw error;
      }).finally(() => pending.delete(scope));
      pending.set(scope, request);
    }
    const seq = revision;
    refresh.disabled = true;
    stage.setAttribute('aria-busy', 'true');
    updateStatus();
    try {
      const result = await request;
      if (seq === revision) show(result);
    } catch {
      if (seq === revision) failed = true;
    } finally {
      if (seq === revision) {
        refresh.disabled = false;
        stage.setAttribute('aria-busy', 'false');
        updateStatus();
      }
    }
  };

  previous.onclick = () => select(index - 1);
  next.onclick = () => select(index + 1);
  play.onclick = () => { paused = !paused; schedule(); };
  cover.onclick = title.onclick = () => { if (items[index]) openDetail(items[index]); };
  stage.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    select(event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : index + (event.key === 'ArrowLeft' ? -1 : 1));
    if (list.contains(document.activeElement)) list.querySelectorAll('button')[index]?.focus({ preventScroll: true });
  });

  let touch: Touch | undefined;
  stage.addEventListener('touchstart', e => {
    touch = e.touches.length === 1 ? e.touches[0] : undefined;
    window.clearTimeout(timer);
  }, { passive: true });
  stage.addEventListener('touchend', e => {
    const end = e.changedTouches[0];
    if (touch && end && touch.identifier === end.identifier) {
      const dx = end.clientX - touch.clientX;
      if (Math.abs(dx) >= 42 && Math.abs(dx) > 1.4 * Math.abs(end.clientY - touch.clientY)) {
        if (e.cancelable) e.preventDefault();
        select(index + (dx < 0 ? 1 : -1));
      }
    }
    touch = undefined;
    schedule();
  }, { passive: false });
  stage.addEventListener('touchcancel', () => { touch = undefined; schedule(); });
  shelf.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') { hovering = true; schedule(); } });
  shelf.addEventListener('pointerleave', () => { hovering = false; schedule(); });
  shelf.addEventListener('focusin', schedule);
  shelf.addEventListener('focusout', () => queueMicrotask(schedule));
  reduced.addEventListener('change', () => { paused = reduced.matches; schedule(); });
  const check = () => { void load(); schedule(); };
  refresh.addEventListener('click', () => void load(true));
  onUiLanguageChange(() => { updateStatus(); select(index); });
  document.addEventListener('visibilitychange', check);
  window.addEventListener('online', () => void load(failed));
  window.addEventListener('hashchange', check);
  const stateObserver = new MutationObserver(check);
  stateObserver.observe(document.body, { attributes: true, attributeFilter: ['data-app-mode'] });
  const reader = maybeById('reader-view');
  if (reader) stateObserver.observe(reader, { attributes: true, attributeFilter: ['class'] });
  new IntersectionObserver(([entry]) => { inView = entry.isIntersecting; schedule(); }).observe(shelf);
  window.setInterval(() => void load(), REFRESH_MS);
  check();
  return nextCategory => {
    if (category === nextCategory) return;
    category = nextCategory;
    revision++;
    items = [];
    index = 0;
    updated = 0;
    weekly = true;
    failed = false;
    stage.hidden = true;
    refresh.disabled = false;
    stage.setAttribute('aria-busy', 'false');
    art.replaceChildren();
    list.replaceChildren();
    const cached = snapshots.get(category);
    if (cached) show(cached);
    updateStatus();
    check();
  };
}
