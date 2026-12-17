import { chapterId } from './history.js';
import { maybeById } from '../types/dom.js';

export const READING_STATS_KEY = 'lilyzono.library.reading-stats';
const TICK_MS = 4000;
const MAX_READING_MS = 10 * 365 * 24 * 60 * 60_000;
const MAX_CHAPTER_VIEWS = 1_000_000;

export interface ReadingStats {
  readingMs: number;
  chaptersViewed: number;
}

function boundedNumber(raw: unknown, max: number): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? Math.min(max, Math.max(0, Math.floor(raw))) : 0;
}

export function readReadingStats(): ReadingStats {
  try {
    const parsed = JSON.parse(globalThis.localStorage?.getItem(READING_STATS_KEY) ?? '{}');
    return {
      readingMs: boundedNumber(parsed?.readingMs, MAX_READING_MS),
      chaptersViewed: boundedNumber(parsed?.chaptersViewed, MAX_CHAPTER_VIEWS),
    };
  } catch {
    return { readingMs: 0, chaptersViewed: 0 };
  }
}

function saveReadingStats(delta: ReadingStats): ReadingStats | null {
  const stored = readReadingStats();
  const next = {
    readingMs: boundedNumber(stored.readingMs + delta.readingMs, MAX_READING_MS),
    chaptersViewed: boundedNumber(stored.chaptersViewed + delta.chaptersViewed, MAX_CHAPTER_VIEWS),
  };
  try {
    if (!globalThis.localStorage) return null;
    globalThis.localStorage.setItem(READING_STATS_KEY, JSON.stringify(next));
    return next;
  } catch {
    return null;
  }
}

/** Count a chapter view once per open chapter, not once per focus event or page turn. */
export function createReadingClock({ idleMs = 90_000, minChapterMs = 5000, maxGapMs = 2 * TICK_MS } = {}) {
  let lastAt = -1;
  let chapter: string | null = null;
  let visible = false;
  let activeUntil = -1;
  let chapterMs = 0;
  let counted = false;

  return (next: string | null, inView: boolean, now: number, interaction = false): ReadingStats => {
    inView = Boolean(next) && inView;
    const sameChapter = next === chapter;
    if (!sameChapter) {
      chapterMs = 0;
      counted = false;
    }
    // A slow timer, suspended browser or hidden/tab-blur transition may span inactive time.
    // Under-count those gaps instead of assigning them to a chapter.
    const elapsed = now - lastAt;
    const readingMs = sameChapter && visible && inView && elapsed > 0 && elapsed <= maxGapMs
      ? Math.max(0, Math.min(now, activeUntil) - lastAt)
      : 0;
    chapterMs += readingMs;
    const chaptersViewed = !counted && chapterMs >= minChapterMs ? 1 : 0;
    counted ||= chaptersViewed === 1;
    if (inView && (!visible || !sameChapter || interaction)) activeUntil = now + idleMs;
    if (!inView) activeUntil = -1;
    lastAt = now;
    chapter = next;
    visible = inView;
    return { readingMs, chaptersViewed };
  };
}

/** Observe the built-in local reader without reading page contents or instrumenting publisher sites. */
export function setupReadingActivity(onChange: (stats: ReadingStats) => void): void {
  if (typeof MutationObserver !== 'function' || typeof window === 'undefined' || !document.visibilityState) return;
  const reader = maybeById('chapter-reader');
  const view = maybeById('reader-view');
  const pages = maybeById('chapter-reader-pages');
  const series = maybeById<HTMLSelectElement>('raw-series');
  const chapter = maybeById<HTMLSelectElement>('raw-chapter');
  if (!reader || !view || !pages || !series || !chapter) return;

  const clock = createReadingClock();
  let intersecting = typeof IntersectionObserver !== 'function';
  let inPage = true;
  let timer: ReturnType<typeof setInterval> | undefined;
  let pending: ReadingStats = { readingMs: 0, chaptersViewed: 0 };

  function sample(interaction = false): void {
    const open = !reader!.hidden && Boolean(pages!.firstElementChild && series!.value && chapter!.value);
    const id = open ? chapterId(series!.value, chapter!.value) : null;
    const visible = open && !view!.hidden && !view!.classList?.contains?.('is-series') && intersecting && inPage &&
      !document.hidden && document.visibilityState === 'visible' && document.hasFocus?.() !== false;
    const delta = clock(id, visible, performance.now(), interaction);
    pending.readingMs += delta.readingMs;
    pending.chaptersViewed += delta.chaptersViewed;
    if ((!visible || !interaction || pending.chaptersViewed) && (pending.readingMs >= 1 || pending.chaptersViewed)) {
      const stats = saveReadingStats(pending);
      pending = { readingMs: pending.readingMs % 1, chaptersViewed: 0 };
      if (stats) onChange(stats);
    }
    if (visible && timer === undefined) timer = setInterval(() => sample(), TICK_MS);
    if (!visible && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  }

  const observer = new MutationObserver(() => sample());
  observer.observe(reader, { attributes: true, attributeFilter: ['hidden'] });
  observer.observe(view, { attributes: true, attributeFilter: ['hidden', 'class'] });
  observer.observe(pages, { childList: true });
  if (typeof IntersectionObserver === 'function') {
    const intersection = new IntersectionObserver(entries => {
      intersecting = entries.some(entry => entry.isIntersecting && entry.intersectionRect.height > 0);
      sample();
    });
    intersection.observe(pages);
  }
  document.addEventListener('visibilitychange', () => sample());
  // Focus and page lifecycle events immediately stop the interval instead of waiting for a tick.
  let focused = document.hasFocus?.() !== false;
  window.addEventListener('focus', () => { focused = true; updateFocus(); });
  window.addEventListener('blur', () => { focused = false; updateFocus(); });
  let inLifecycle = true;
  window.addEventListener('pagehide', () => { inLifecycle = false; updateFocus(); });
  window.addEventListener('pageshow', () => { inLifecycle = true; focused = document.hasFocus?.() !== false; updateFocus(); });
  function updateFocus(): void {
    inPage = focused && inLifecycle;
    sample();
  }
  for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
    reader.addEventListener(type, () => sample(true), { passive: true });
  }
  window.addEventListener('scroll', () => { if (timer !== undefined) sample(true); }, { passive: true, capture: true });
  sample();
}
