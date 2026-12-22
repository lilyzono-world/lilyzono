import { localize } from './i18n.js';
import { byId, maybeById } from './types/dom.js';

export function setStatus(message: string, isError = false, id = 'status-banner'): void {
  const banner = byId(id);
  banner.hidden = !message;
  banner.textContent = localize(message);
  banner.classList.toggle('error', isError);
  if (id === 'status-banner') {
    const bar = maybeById('status-bar');
    if (bar) {
      bar.hidden = !message;
      bar.classList.toggle('error', isError);
    }
  }
}

export function setStatusProgress(completed?: number, total?: number, indeterminate = false): void {
  const track = maybeById('status-progress');
  const fill = maybeById('status-progress-bar');
  if (!track || !fill) return;
  if (!total || total <= 0) {
    track.hidden = true;
    fill.classList?.toggle?.('indeterminate', false);
    if (fill.style) fill.style.width = '0%';
    return;
  }
  const done = Math.max(0, Math.min(total, completed ?? 0));
  const pct = indeterminate && done === 0 ? 28 : Math.max(4, Math.min(100, Math.round((done / total) * 100)));
  track.hidden = false;
  fill.classList?.toggle?.('indeterminate', indeterminate);
  if (fill.style) fill.style.width = `${pct}%`;
}
