// The side that advances by page number is independent of manga/spread layout.
const NEXT_KEY = 'lilyzono.reader.nextKey';
export type PageSide = 'left' | 'right';

export function nextPageSide(): PageSide {
  try { return globalThis.localStorage?.getItem(NEXT_KEY) === 'left' ? 'left' : 'right'; }
  catch { return 'right'; }
}

export function saveNextPageSide(side: PageSide): void {
  try { globalThis.localStorage?.setItem(NEXT_KEY, side); } catch {}
}

export function pageSide(area: HTMLElement, clientX: number): PageSide | undefined {
  const bounds = area.getBoundingClientRect?.();
  if (!bounds?.width) return;
  const ratio = (clientX - bounds.left) / bounds.width;
  if (ratio < 0 || ratio > 1) return;
  return ratio < 0.3 ? 'left' : ratio > 0.7 ? 'right' : undefined;
}
