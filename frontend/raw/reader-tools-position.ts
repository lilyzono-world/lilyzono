import type { ChapterHistoryRecord } from './history.js';

// Store small, numeric-only view data with the normal chapter history. Deleting
// that record also forgets its zoom and pan, without a second storage namespace.
interface PageZoom { index: number; width: number; left: number; top: number }
export interface ReaderViewport {
  index: number;
  anchor?: number;
  zoom: PageZoom[];
}
export type ReaderHistory = ChapterHistoryRecord & { readerViewport?: ReaderViewport };

interface PageView { index: number; view: HTMLElement }
const finite = (value: number, limit: number): boolean => Number.isFinite(value) && Math.abs(value) <= limit;

export function savedViewport(saved: ReaderHistory | undefined, total: number): ReaderViewport | undefined {
  const state = saved?.readerViewport;
  if (!state || saved?.total !== total || state.index !== saved.position || !Number.isInteger(state.index) ||
      state.index < 0 || state.index >= total || !Array.isArray(state.zoom) || state.zoom.length > total) return;
  const zoom = state.zoom.filter(item => item && Number.isInteger(item.index) && item.index >= 0 && item.index < total &&
    finite(item.width, 131072) && item.width >= 30 && finite(item.left, 131072) && finite(item.top, 1000000));
  return { index: state.index, anchor: state.anchor !== undefined && finite(state.anchor, 10) ? state.anchor : undefined, zoom };
}

// Anchor against the page itself, not document scrollY: an earlier strip might
// still be parked, or the reader may be reopened with a different viewport.
export function captureViewport(pages: readonly PageView[], index: number, line: number): ReaderViewport {
  const rect = pages[index]?.view.getBoundingClientRect?.();
  const anchor = rect?.height ? (line - rect.top) / rect.height : undefined;
  const zoom: PageZoom[] = [];
  for (const { view, index } of pages) {
    if (view.dataset?.zoomed !== 'true') continue;
    const width = parseFloat(view.style?.getPropertyValue?.('--reader-zoom'));
    if (width > 0) zoom.push({ index, width, left: view.scrollLeft || 0, top: view.scrollTop || 0 });
  }
  return { index, anchor, zoom };
}

export function restoreZoom(pages: readonly PageView[], viewport: ReaderViewport): void {
  for (const { index, width } of viewport.zoom) {
    const view = pages[index]?.view;
    if (!view?.dataset) continue;
    view.style?.setProperty?.('--reader-zoom', `${width}px`);
    view.dataset.zoomed = 'true';
  }
}

export function restorePan(view: HTMLElement, viewport: ReaderViewport, index: number): void {
  const zoom = viewport.zoom.find(item => item.index === index);
  if (!zoom || view.dataset?.zoomed !== 'true') return;
  view.scrollLeft = zoom.left;
  view.scrollTop = zoom.top;
}

export function anchorDelta(view: HTMLElement, anchor: number, line: number): number {
  const rect = view.getBoundingClientRect?.();
  return rect?.height ? rect.top + rect.height * anchor - line : 0;
}
