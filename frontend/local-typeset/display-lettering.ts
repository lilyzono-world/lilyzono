import type { DialogueEntry } from '../types/domain.js';

export const DISPLAY_FONT = '000 ObelixPro TB';
export const DISPLAY_POSTSCRIPT = '000ObelixProTB';

export function isDisplayLettering(entry: DialogueEntry, width: number, height: number): boolean {
  if (entry.balloon || entry.manual || entry.roomEdited || entry.shape ||
      (entry.style && Object.keys(entry.style).length) ||
      (entry.fontRole != null && entry.fontRole !== 'normal' && entry.fontRole !== 'sfx')) return false;

  const box = entry.layoutSource ?? entry.source;
  if (!box || ![width, height, box.left, box.top, box.right, box.bottom].every(Number.isFinite) ||
      width <= 0 || height <= 0 || box.left < 0 || box.top < 0 || box.right > 1 || box.bottom > 1 ||
      box.right <= box.left || box.bottom <= box.top) return false;

  const w = (box.right - box.left) * width;
  const h = (box.bottom - box.top) * height;
  const unit = Math.min(width, height);
  const short = Math.min(w, h);
  const long = Math.max(w, h);
  if (short < 0.042 * unit || long < 0.12 * unit) return false;
  const count = entry.ja?.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
  if (count && Math.sqrt(w * h / count) < 0.042 * unit) return false;

  return long / short >= 1.65 || entry.kind === 'free_text' || entry.label === 1 ||
    entry.outlinedEffect === true || entry.fontRole === 'sfx';
}
