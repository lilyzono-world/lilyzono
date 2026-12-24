import { localize, tf } from './i18n.js';
import { byId, maybeById } from './types/dom.js';

let folderTimer: ReturnType<typeof setTimeout> | undefined;

/** Studio shows a message that is no error only next to a button or progress, so this one leaves with its button. */
export function setSavedFolder(folder: string): void {
  setStatus(tf('dyn.form.savedFolder', 'Đã lưu vào thư mục {folder}', { folder }));
  const open = byId('open-saved-folder');
  open.hidden = false;
  folderTimer = setTimeout(() => { open.hidden = true; }, 20_000);
}

export function setStatus(message: string, isError = false, id = 'status-banner'): void {
  const banner = byId(id);
  banner.hidden = !message;
  banner.textContent = localize(message);
  banner.classList.toggle('error', isError);
  if (id === 'status-banner') {
    // Belongs to the message about a saved folder only.
    clearTimeout(folderTimer);
    const open = maybeById('open-saved-folder');
    if (open) open.hidden = true;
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
