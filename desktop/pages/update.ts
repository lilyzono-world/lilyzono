type UpdateState = 'offer' | 'downloading' | 'installing' | 'ready' | 'failed';

const latest = byId('work').dataset.latest ?? '';

function statusText(state: UpdateState, percent: number): string {
  switch (state) {
    case 'downloading':
      return `${vi ? 'Đang tải' : 'Downloading'} ${latest}… ${percent | 0}%`;
    case 'installing':
      return `${vi ? 'Đang cài' : 'Installing'} ${latest}…`;
    case 'ready':
      return vi
        ? `Đã cài xong ${latest}. Khởi động lại app để dùng bản mới.`
        : `Installed ${latest}. Restart the app to use it.`;
    case 'failed':
      return vi
        ? 'Không cập nhật được. App vẫn dùng bản cũ.'
        : 'The update did not complete. The app keeps the current version.';
    default:
      return '';
  }
}

/** Called by src/main.rs as the update moves on. */
function setState(state: UpdateState, percent: number, error: string | null): void {
  const busy = state === 'downloading' || state === 'installing';
  byId('offer-text').hidden = state !== 'offer';
  byId('work').hidden = state === 'offer';
  byId('offer').hidden = state !== 'offer';
  byId('ready').hidden = state !== 'ready';
  byId('failed').hidden = state !== 'failed';
  byId('close').hidden = busy;
  byId('bar').hidden = !busy;
  byId('fill').style.width = `${state === 'installing' ? 100 : Math.max(0, Math.min(100, percent | 0))}%`;
  byId('error').textContent = state === 'failed' ? String(error || '') : '';
  byId('status').textContent = statusText(state, percent);
  if (state === 'ready') byId('restart').focus();
  if (state === 'failed') byId('retry').focus();
}

byId('get').focus();
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !byId('close').hidden) send('later');
});
