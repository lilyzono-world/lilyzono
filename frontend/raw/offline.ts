import { getUiLanguage, onUiLanguageChange } from '../i18n.js';
import {
  chapterId,
  onChapterCacheChange,
  readOfflineChapter,
  removeOfflineChapter,
  saveOfflineChapter,
  type ChapterSourcePage,
  type OfflineChapter,
  type OfflineChapterStatus,
} from './history.js';
import { chapterImageStats, RAW_MAX_PAGES } from './images.js';
import { OFFLINE_MAX_BYTES, OFFLINE_MAX_CHAPTERS } from './offline-limits.js';

const mounted = new WeakSet<HTMLElement>();
const ui = (vi: string, en: string): string => getUiLanguage() === 'en' ? en : vi;
type Copy = readonly [vi: string, en: string];

function size(bytes: number): string {
  const unit = bytes >= 1024 ** 2 ? 'MiB' : bytes >= 1024 ? 'KiB' : 'B';
  const amount = bytes / (unit === 'MiB' ? 1024 ** 2 : unit === 'KiB' ? 1024 : 1);
  return `${new Intl.NumberFormat(getUiLanguage(), { maximumFractionDigits: 1 }).format(amount)} ${unit}`;
}

const saveMessages = {
  saved: ['Đã lưu chương trên thiết bị này.', 'Chapter saved on this device.'],
  incomplete: ['Chưa đủ trang. Hãy mở lại toàn bộ tệp ảnh của chương.', 'Some pages are missing. Reopen the complete chapter from your files.'],
  count: ['Đã đạt giới hạn số chương. Hãy xóa một bản ngoại tuyến rồi thử lại.', 'Chapter limit reached. Remove an offline copy and try again.'],
  size: ['Đã đạt giới hạn dung lượng ngoại tuyến. Hãy xóa một bản đã lưu hoặc mở chương nhỏ hơn.', 'Offline size limit reached. Remove a saved copy or open a smaller chapter.'],
} satisfies Record<string, Copy>;

function storageFailure(error: unknown): Copy {
  if (typeof error === 'object' && error !== null) {
    if ('name' in error && error.name === 'QuotaExceededError') {
      return ['Trình duyệt không đủ chỗ. Hãy giữ thẻ này mở, xóa một bản đã lưu hoặc giải phóng dung lượng rồi thử lại.',
        'Browser storage is full. Keep this tab open, remove a saved copy or free storage, then try again.'];
    }
    if ('message' in error && error.message === 'ReadingDatabaseBlocked') {
      return ['Hãy đóng các thẻ Lilyzono khác rồi thử lại.', 'Close other Lilyzono tabs and try again.'];
    }
  }
  return ['Không truy cập được bộ nhớ trình duyệt. Hãy dùng cửa sổ thông thường rồi thử lại.',
    'Browser storage is unavailable. Try again in a regular browser window.'];
}

/** Mount in the existing tools (the same container is the mobile settings sheet). */
export function setupOfflineReader(): void {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return;
  const byId = <T extends HTMLElement = HTMLElement>(id: string): T | null => document.getElementById?.(id) as T | null;
  const reader = byId('chapter-reader');
  const controls = byId('chapter-reader-controls');
  const pages = byId('chapter-reader-pages');
  const series = byId<HTMLSelectElement>('raw-series');
  const chapter = byId<HTMLSelectElement>('raw-chapter');
  if (!reader || !controls?.append || !pages || !series || !chapter || mounted.has(controls)) return;

  const panel = document.createElement('div');
  panel.id = 'chapter-offline-tools';
  panel.className = 'chapter-offline-tools';
  const actions = document.createElement('div');
  actions.className = 'chapter-offline-actions';
  const makeButton = (name: string, trackingId: string): HTMLButtonElement => {
    const button = document.createElement('button');
    button.id = `chapter-offline-${name}`;
    button.type = 'button';
    button.className = 'btn btn-secondary btn-sm';
    button.setAttribute('data-ga-button', trackingId);
    return button;
  };
  const save = makeButton('save', 'reader_offline_save');
  const remove = makeButton('remove', 'reader_offline_remove');
  const status = document.createElement('span');
  status.id = 'chapter-offline-status';
  status.setAttribute('role', 'status');
  const feedback = document.createElement('span');
  feedback.className = 'chapter-offline-feedback';
  feedback.setAttribute('role', 'status');
  const details = document.createElement('details');
  details.className = 'chapter-offline-details';
  const summary = document.createElement('summary');
  const limits = document.createElement('p');
  const select = document.createElement('select');
  const removeOther = makeButton('remove-other', 'reader_offline_other');
  details.append(summary, limits, select, removeOther);
  actions.append(save, remove);
  panel.append(status, actions, feedback, details);
  panel.hidden = true;
  controls.append(panel);
  mounted.add(controls);

  let active: OfflineChapter | undefined;
  let source: { id: string; entries: ReadonlyArray<ChapterSourcePage> } | undefined;
  let snapshot: OfflineChapterStatus | undefined;
  let unavailable: Copy | undefined;
  let feedbackCopy: Copy | undefined;
  let browserFree: number | undefined;
  let working = false, scheduled = false, revision = 0;
  let renderedChoices = '';
  const activeChapter = (): OfflineChapter | undefined => {
    const manga = series.value, number = chapter.value;
    const total = pages.childElementCount ?? pages.children?.length ?? 0;
    if (reader.hidden !== false || !manga || !number || total < 1 || total > RAW_MAX_PAGES) return;
    const title = series.selectedOptions?.[0]?.textContent?.trim() || manga.replace(/^local:/, '');
    return { id: chapterId(manga, number), title, manga, chapter: number, total };
  };

  const render = (): void => {
    panel.hidden = !active;
    if (!active) return;
    const total = active.total;
    const disk = snapshot?.sources;
    const fromMemory = source?.id === active.id ? chapterImageStats(source.entries, total) : undefined;
    const complete = disk?.complete === true;
    const saved = complete && Boolean(snapshot?.pin);
    const count = `${disk?.pages ?? 0}/${total}`;
    const estimatedBytes = snapshot?.pin?.bytes || (complete ? disk?.bytes : fromMemory?.bytes || disk?.bytes);
    const countCopy = ui(`${count} trang gốc`, `${count} original pages`);
    const message = unavailable ? ui(...unavailable)
      : !disk ? ui('Đang kiểm tra bộ nhớ…', 'Checking device storage…')
      : saved ? ui('Đã lưu ngoại tuyến', 'Saved offline')
      : complete ? ui('Đủ trang · Bộ nhớ đệm tạm thời', 'All originals · Temporary cache')
      : snapshot?.pin ? ui('Bản ngoại tuyến thiếu trang', 'Offline copy is incomplete')
      : ui('Chưa lưu đủ trang', 'Not all pages are stored');
    const processed = snapshot?.translatedPages ?? 0;
    status.textContent = [
      message,
      disk ? countCopy : '',
      estimatedBytes ? `~${size(estimatedBytes)}` : '',
      processed ? ui(`Đã lưu ${processed}/${total} trang xử lý`, `${processed}/${total} processed pages cached`) : '',
    ].filter(Boolean).join(' · ');
    panel.setAttribute('data-offline-state', saved ? 'saved' : complete ? 'cached' : unavailable ? 'unavailable' : disk ? 'incomplete' : 'checking');
    save.textContent = snapshot?.pin
      ? ui('Khôi phục bản ngoại tuyến', 'Repair offline copy')
      : ui('Lưu ngoại tuyến', 'Save offline');
    save.hidden = saved;
    save.disabled = working || (!complete && !fromMemory?.complete);
    remove.textContent = ui('Xóa bản ngoại tuyến', 'Remove offline copy');
    remove.hidden = !snapshot?.pin;
    remove.disabled = working;
    feedback.hidden = !feedbackCopy;
    feedback.textContent = feedbackCopy ? ui(...feedbackCopy) : '';

    const pins = snapshot?.pins ?? [];
    const used = size(pins.reduce((sum, pin) => sum + pin.bytes, 0));
    const usage = `${pins.length}/${OFFLINE_MAX_CHAPTERS} · ~${used}/${size(OFFLINE_MAX_BYTES)}`;
    const free = browserFree === undefined ? '' : ui(` Trình duyệt ước tính còn ${size(browserFree)}.`, ` Browser estimates ${size(browserFree)} free.`);
    summary.textContent = ui('Quản lý bản ngoại tuyến', 'Manage offline copies');
    limits.textContent = ui(`Đã lưu: ${usage}. Chỉ lưu trong trình duyệt này.${free}`, `Saved: ${usage}. Stored only in this browser.${free}`);
    const otherPins = pins.filter(pin => pin.id !== active?.id);
    const choiceKey = JSON.stringify([getUiLanguage(), ...otherPins.map(pin => [pin.id, pin.label, size(pin.bytes)])]);
    if (choiceKey !== renderedChoices) {
      renderedChoices = choiceKey;
      const value = select.value;
      const option = (value: string, label: string): HTMLOptionElement => {
        const element = document.createElement('option');
        element.value = value;
        element.textContent = label;
        return element;
      };
      select.replaceChildren(option('', ui('Chọn chương đã lưu', 'Choose a saved chapter')), ...otherPins.map(pin =>
        option(pin.id, `${pin.label} · ~${size(pin.bytes)}`),
      ));
      select.value = otherPins.some(pin => pin.id === value) ? value : '';
    }
    select.hidden = !otherPins.length;
    select.disabled = working;
    select.setAttribute('aria-label', ui('Bản ngoại tuyến khác', 'Other offline copies'));
    removeOther.hidden = select.hidden;
    removeOther.disabled = working || !select.value;
    removeOther.textContent = ui('Xóa bản đã chọn', 'Remove selected copy');
  };

  const refresh = async (): Promise<void> => {
    const next = activeChapter();
    if (active?.id !== next?.id || active?.total !== next?.total) {
      snapshot = undefined;
      unavailable = undefined;
      feedbackCopy = undefined;
    }
    active = next;
    const ticket = ++revision;
    render();
    if (!next) return;
    try {
      const result = await readOfflineChapter(next.id, next.total);
      if (ticket !== revision) return;
      snapshot = result;
      unavailable = undefined;
    } catch (error) {
      if (ticket !== revision) return;
      snapshot = undefined;
      unavailable = storageFailure(error);
    }
    render();
  };
  const refreshSoon = (): void => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      void refresh();
    });
  };

  const mutate = async (operation: () => Promise<Copy>): Promise<void> => {
    if (working || !active) return;
    const id = active.id;
    working = true;
    feedbackCopy = undefined;
    render();
    let copy: Copy;
    try {
      copy = await operation();
    } catch (error) {
      copy = storageFailure(error);
    }
    working = false;
    if (active?.id === id) feedbackCopy = copy;
    await refresh();
  };
  save.addEventListener('click', () => {
    const current = activeChapter();
    if (!current || current.id !== active?.id || current.total !== active.total || save.disabled || save.hidden) return;
    const entries = source?.id === current.id ? source.entries : undefined;
    void mutate(async () => saveMessages[await saveOfflineChapter(current, entries)]);
  });
  const removeCopy = (id: string): void => {
    void mutate(async () => await removeOfflineChapter(id)
      ? ['Đã xóa bản ngoại tuyến; vị trí đọc vẫn được giữ.', 'Offline copy removed; reading position was kept.']
      : ['Không còn bản ngoại tuyến này.', 'This offline copy is no longer stored.']);
  };
  remove.addEventListener('click', () => {
    const current = activeChapter();
    if (current && current.id === active?.id && !remove.disabled && !remove.hidden) removeCopy(current.id);
  });
  removeOther.addEventListener('click', () => {
    if (!removeOther.disabled && !removeOther.hidden && snapshot?.pins.some(pin => pin.id === select.value)) removeCopy(select.value);
  });
  select.addEventListener('change', render);
  details.addEventListener('toggle', () => {
    if (!details.open || typeof navigator === 'undefined') return;
    // The browser's quota is advisory and can differ from the app's own limit.
    void (async () => {
      try {
        const estimate = await navigator.storage?.estimate?.();
        const { usage, quota } = estimate ?? {};
        browserFree = typeof usage === 'number' && typeof quota === 'number' ? Math.max(0, quota - usage) : undefined;
        render();
      } catch { /* Not available on all browsers. */ }
    })();
  });

  onChapterCacheChange(change => {
    if (change.kind === 'source') source = change;
    if (!change.id || change.id === active?.id || change.id === activeChapter()?.id) refreshSoon();
  });
  if (typeof MutationObserver === 'function') {
    const observer = new MutationObserver(refreshSoon);
    observer.observe(reader, { attributes: true, attributeFilter: ['hidden'] });
    observer.observe(pages, { childList: true });
  }
  byId('chapter-reader-mobile-controls')?.addEventListener('click', refreshSoon);
  document.addEventListener?.('visibilitychange', refreshSoon);
  onUiLanguageChange(render);
  void refresh();
}
