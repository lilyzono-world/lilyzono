import { getUiLanguage, onUiLanguageChange } from '../i18n.js';
import { maybeById } from '../types/dom.js';
import * as history from './history.js';
import type { ChapterHistoryRecord } from './history.js';
import { readLibraryCache } from './library-collection.js';
import { HISTORY_UPDATED_EVENT, isReadingStatus, READING_STATUSES, type ReadingStatus } from './library-shelves.js';
import {
  chapterNumber, cleanLabel, collectPersonal, LABEL_LENGTH, loadLabels, natural, nextNumber, PERSONAL_KEY,
  searchKey, seriesKey, validId, type PersonalChapter, type PersonalGroup, type PersonalLabel,
} from './personal-collection.js';
import { loadedReaderCore, readerCoreReady } from './reader-wasm.js';

const ui = (en: string, vi: string): string => getUiLanguage() === 'en' ? en : vi;
const statusText = (value: ReadingStatus): string => ({
  plan: ui('Plan to read', 'Định đọc'), reading: ui('Reading', 'Đang đọc'),
  paused: ui('Paused', 'Tạm dừng'), finished: ui('Finished', 'Đã đọc xong'),
})[value];
const seriesText = () => ui('Series', 'Bộ truyện');
const numberText = () => ui('Chapter no.', 'Số chương');
const seriesListId = 'personal-series-list';

let labels = new Map<string, PersonalLabel>();
let labelsLoaded = false;
let records: ChapterHistoryRecord[] = [];
let groups: PersonalGroup[] = [];
let sources: ReadonlySet<string> | undefined;
let translations: ReadonlyMap<string, number> | undefined;
let pendingScan: string | undefined;
let storageError = false;
let review: ReturnType<typeof addReviewFields>;
let view: ReturnType<typeof createLibrary> | undefined;
let installed = false;
const groupById = new Map<string, PersonalGroup>();

function namedGroup(series: string): PersonalGroup | undefined {
  const key = seriesKey(series);
  return groups.find(group => group.series && seriesKey(group.series) === key);
}

function indexChapters(): void {
  groups = collectPersonal(records, labels);
  groupById.clear();
  for (const group of groups) for (const { record } of group.chapters) groupById.set(record.id, group);
  if (pendingScan && groupById.has(pendingScan)) pendingScan = undefined;
}

function renderLibrary(): void {
  const titles = groups.flatMap(group => group.series ? [group.series] : []).sort(natural.compare);
  review?.update(titles);
  view?.update(titles);
}

function rebuild(): void {
  indexChapters();
  renderLibrary();
}

/** Saved labels can only be read once the core is there. */
function readLabels(): boolean {
  if (labelsLoaded || !loadedReaderCore()) return labelsLoaded;
  labels = loadLabels();
  return labelsLoaded = true;
}

function patch(ids: string[], changes: PersonalLabel): void {
  if (!readLabels()) return; // Saving now would replace every stored label.
  for (const id of ids) {
    const next = { ...labels.get(id), ...changes };
    if (Object.values(next).some(value => value !== undefined)) labels.set(id, next);
    else labels.delete(id);
  }
  try {
    globalThis.localStorage.setItem(PERSONAL_KEY, JSON.stringify(Object.fromEntries(labels)));
    storageError = false;
  } catch {
    // Keep personal edits useful for this tab even if storage is full or disabled.
    storageError = true;
  }
  rebuild();
}

export function personalSeries(id: string): string | undefined {
  return groupById.get(id)?.series ?? labels.get(id)?.series;
}

/** Reader order is always natural and independent of search, filters, display sort or last-read time. */
export function personalNeighbor(id: string, delta: number): string | undefined {
  if (delta !== -1 && delta !== 1) return;
  const group = groupById.get(id);
  if (group) {
    const index = group.chapters.findIndex(c => c.record.id === id);
    return group.chapters[index + delta]?.record.id;
  }
  // Reader can ask for navigation before its first progress write has reached history.
  const label = id === pendingScan ? labels.get(id) : undefined;
  if (!label?.series) return;
  const chapters = namedGroup(label.series)?.chapters ?? [];
  const order = Number(label.number ?? Infinity);
  const after = chapters.findIndex(c => (c.order ?? Infinity) > order);
  const insertion = after < 0 ? chapters.length : after;
  return chapters[delta < 0 ? insertion - 1 : insertion]?.record.id;
}

export function onNewScan(id: string): void {
  // The scan dialog has already closed and cleared #scan-name. Its own title goes to history;
  // only consume the independent grouping controls here. Never rewrite the source identity.
  const assignment = review?.take();
  if (!validId(id) || !assignment || (!assignment.series && !assignment.number)) return;
  pendingScan = id;
  patch([id], assignment);
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
}

function button(text: string, action: string, click: () => void, context = ''): HTMLButtonElement {
  const control = element('button', 'btn btn-secondary btn-sm', text);
  control.type = 'button';
  if (control.dataset) control.dataset.gaButton = action;
  else control.setAttribute('data-ga-button', action);
  if (context) control.setAttribute('aria-label', `${text}: ${context}`);
  control.addEventListener('click', click);
  return control;
}

function option(value: string, text = value): HTMLOptionElement {
  const item = element('option', '', text);
  item.value = value;
  return item;
}

function field(id: string, list?: string, decimal = false) {
  const label = element('label', 'personal-field');
  const caption = element('span');
  const input = element('input');
  input.type = 'text';
  input.id = id;
  input.autocomplete = 'off';
  input.maxLength = decimal ? 12 : LABEL_LENGTH;
  if (list) input.setAttribute('list', list);
  if (decimal) {
    input.inputMode = 'decimal';
    input.pattern = '[0-9]{1,8}([.,][0-9]{1,3})?';
  }
  label.append(caption, input);
  return { label, input, caption };
}

function addReviewFields() {
  const anchor = maybeById('scan-name-field');
  if (!anchor || (!anchor.after && !anchor.parentElement?.append)) return;
  const name = maybeById<HTMLInputElement>('scan-name');
  const wrap = element('div', 'personal-scan-fields');
  const series = field('scan-series', 'scan-personal-series');
  const number = field('scan-chapter-number', undefined, true);
  const choices = element('datalist');
  choices.id = 'scan-personal-series';
  const hint = element('small', 'field-note');
  hint.id = 'personal-scan-hint';
  number.input.setAttribute('aria-describedby', hint.id);
  wrap.append(series.label, number.label, choices, hint);
  if (anchor.after) anchor.after(wrap);
  else anchor.parentElement?.append(wrap);

  let manualNumber = false, generated = '';
  function suggest(): void {
    const title = cleanLabel(series.input.value);
    const next = title ? nextNumber(namedGroup(title)) : '';
    if (!manualNumber) number.input.value = next;
    const n = chapterNumber(number.input.value);
    const invalid = Boolean(number.input.value.trim() && !n);
    number.input.setAttribute('aria-invalid', String(invalid));
    hint.textContent = invalid
      ? ui('Invalid number. It will not be saved.', 'Số chương không hợp lệ, sẽ không lưu.')
      : next ? ui(`Suggested next chapter: ${next}`, `Gợi ý chương tiếp theo: ${next}`)
        : ui('Optional · Choose a series or type a new one.', 'Không bắt buộc · Chọn bộ có sẵn hoặc nhập tên mới.');
    if (name && (!name.value || name.value === generated)) {
      const suffix = ` · ${ui('Chapter', 'Chương')} ${n}`;
      generated = title && n ? title.slice(0, LABEL_LENGTH - suffix.length) + suffix : '';
      name.value = generated;
    }
  }
  function clear(): void {
    manualNumber = false;
    series.input.value = number.input.value = '';
    suggest();
  }
  series.input.addEventListener('input', suggest);
  number.input.addEventListener('input', () => { manualNumber = true; suggest(); });
  // A cancelled review must not label the next scan. Do not clear on close: the catalog
  // awaits file unpacking before calling onNewScan. Adding pages uses a separate control.
  maybeById('scan-share')?.addEventListener?.('click', clear);
  maybeById('chapter-scan')?.addEventListener?.('lilyzono:new-screenshots', clear);
  return {
    update(titles: string[]) {
      series.caption.textContent = seriesText();
      number.caption.textContent = numberText();
      series.input.placeholder = ui('Choose or create a series', 'Chọn hoặc tạo bộ truyện');
      choices.replaceChildren(...titles.map(title => option(title)));
      if (!anchor.hidden || !series.input.value) suggest();
    },
    take(): PersonalLabel {
      const title = cleanLabel(series.input.value);
      const seriesName = title && (namedGroup(title)?.series || title);
      const value = { series: seriesName, number: chapterNumber(number.input.value) };
      clear();
      return value;
    },
  };
}

function dispatch(type: string, id: string): void {
  if (typeof CustomEvent === 'function') {
    document.dispatchEvent?.(new CustomEvent(type, { detail: type === 'lilyzono:resume-local' ? id : { id } }));
  }
}

/** A single local first page, never a remote URL or a second persisted copy of the image. */
function createCovers() {
  let revision = 0;
  const urls = new Set<string>();
  const ids = new WeakMap<Element, string>();
  const observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer?.unobserve(entry.target);
      const id = ids.get(entry.target);
      if (id && entry.target.isConnected) void load(entry.target, id);
    }
  }) : undefined;
  function release(url: string): void {
    if (urls.delete(url)) URL.revokeObjectURL(url);
  }
  async function load(host: Element, id: string): Promise<void> {
    const version = revision;
    if (typeof Blob === 'undefined' || !globalThis.URL?.createObjectURL) return;
    try {
      const blob = (await history.readChapterSource(id))?.[0]?.image;
      if (version !== revision || host.isConnected === false || !(blob instanceof Blob) || !blob.size ||
          (blob.type && !/^(?:image\/(?:png|jpe?g|webp|gif|avif)|application\/octet-stream)$/i.test(blob.type))) return;
      const img = element('img');
      img.alt = '';
      img.decoding = 'async';
      const url = URL.createObjectURL(blob);
      urls.add(url);
      img.addEventListener('load', () => release(url));
      img.addEventListener('error', () => { release(url); img.remove?.(); });
      img.src = url;
      host.append(img);
    } catch { /* Keep the monogram when an original is unavailable or undecodable. */ }
  }
  function clear(): void {
    revision++;
    observer?.disconnect();
    urls.forEach(release);
  }
  globalThis.window?.addEventListener?.('pagehide', clear);
  return {
    clear,
    make(group: PersonalGroup) {
      const cover = element('div', 'personal-cover', Array.from(group.title)[0]?.toUpperCase() || '·');
      cover.setAttribute('aria-hidden', 'true');
      const first = group.chapters.find(c => !sources || sources.has(c.record.id));
      if (first) {
        ids.set(cover, first.record.id);
        if (observer) observer.observe(cover);
        else void load(cover, first.record.id);
      }
      return cover;
    },
  };
}

function createLibrary(panel: HTMLElement) {
  const root = element('section', 'personal-library');
  root.id = 'personal-library';
  const heading = element('h2');
  heading.id = 'personal-heading';
  root.setAttribute('aria-labelledby', heading.id);
  const note = element('p', 'field-note');
  const warning = element('p', 'field-note');
  warning.setAttribute('role', 'alert');
  const controls = element('div', 'personal-controls');
  const search = element('input');
  search.type = 'search';
  search.autocomplete = 'off';
  search.maxLength = LABEL_LENGTH;
  search.id = 'personal-search';
  const filter = element('select');
  filter.id = 'personal-filter';
  const sort = element('select');
  sort.id = 'personal-sort';
  controls.append(search, filter, sort);
  const summary = element('p', 'field-note');
  summary.setAttribute('role', 'status');
  const list = element('div', 'personal-list');
  const choices = element('datalist');
  choices.id = seriesListId;
  const editor = element('div', 'personal-editor');
  editor.hidden = true;
  editor.setAttribute('role', 'group');
  root.append(heading, note, controls, summary, warning, choices, editor, list);
  // Keep the existing directory, stats and backup controls intact.
  if (panel.prepend) panel.prepend(root);
  else panel.append(root);
  const covers = createCovers();
  const focusTargets = new Map<string, HTMLElement>();
  let editId: string | undefined;
  let focusKey = '';

  function edit(group: PersonalGroup, chapter?: PersonalChapter): void {
    const series = field('personal-edit-series', seriesListId);
    const number = field('personal-edit-number', undefined, true);
    const name = field('personal-edit-name');
    series.caption.textContent = seriesText();
    series.input.value = group.series ?? '';
    series.input.placeholder = ui('Choose or create a series', 'Chọn hoặc tạo bộ truyện');
    number.caption.textContent = numberText();
    number.input.value = chapter?.label.number ?? '';
    name.caption.textContent = ui('Chapter name', 'Tên chương');
    name.input.value = chapter?.name ?? '';
    const ids = chapter ? [chapter.record.id] : group.chapters.map(c => c.record.id);
    editId = ids[0];
    const heading = element('strong', '', chapter ? chapter.name : group.title);
    const hint = element('small', 'field-note', chapter
      ? ui('Clear a field to restore its original label.', 'Xóa nội dung ô để dùng lại nhãn gốc.')
      : ui(`Applies to all ${ids.length} chapters in this group.`, `Áp dụng cho cả ${ids.length} chương trong nhóm.`));
    const invalid = element('p', 'field-note');
    invalid.setAttribute('role', 'alert');
    function close(): void {
      editor.hidden = true;
      editor.replaceChildren();
      editId = undefined;
      (focusTargets.get(ids[0]) ?? search).focus?.();
    }
    function save(): void {
      const title = cleanLabel(series.input.value);
      const display = cleanLabel(name.input.value);
      const value = chapterNumber(number.input.value);
      if ((!title && (series.input.value.trim() || !chapter)) || (!display && name.input.value.trim())) {
        invalid.textContent = ui('Use a valid name, up to 120 characters.', 'Nhập tên hợp lệ, tối đa 120 ký tự.');
        (!title ? series : name).input.focus?.();
        return;
      }
      if (!value && number.input.value.trim()) {
        invalid.textContent = ui('Use a number such as 12 or 12.5.', 'Nhập số như 12 hoặc 12,5.');
        number.input.focus?.();
        return;
      }
      const target = title ? namedGroup(title) : undefined;
      const changed = seriesKey(title ?? '') !== seriesKey(group.series ?? '');
      const updates: PersonalLabel = { series: changed ? target?.series ?? title : title };
      if (changed && (chapter || target)) updates.status = target?.chapters.find(c => c.label.status)?.label.status;
      if (chapter) {
        updates.name = display === (chapter.scanned ? chapter.record.title : chapter.record.chapter) ? undefined : display;
        updates.number = value;
      }
      patch(ids.filter(id => groupById.has(id)), updates);
      close();
    }
    const actions = element('div', 'personal-actions');
    actions.append(button(ui('Save', 'Lưu'), 'personal_save', save), button(ui('Cancel', 'Hủy'), 'personal_cancel', close));
    editor.replaceChildren(heading, series.label, ...(chapter ? [number.label, name.label] : []), hint, invalid, actions);
    editor.setAttribute('aria-label', heading.textContent || seriesText());
    editor.onkeydown = event => {
      if (event.isComposing) return;
      if (event.key === 'Escape') close();
      if (event.key === 'Enter' && event.target !== actions.firstElementChild && event.target !== actions.lastElementChild) {
        event.preventDefault();
        save();
      }
    };
    editor.hidden = false;
    series.input.focus?.();
  }

  function row(chapter: PersonalChapter): HTMLElement {
    const { record, label, name, scanned, page, total, read } = chapter;
    const { id } = record;
    const item = element('li', 'personal-chapter');
    const info = element('div', 'personal-info');
    const numbered = label.number && (name.endsWith(` · Chapter ${label.number}`) || name.endsWith(` · Chương ${label.number}`));
    const title = label.number && !numbered ? `${ui('Ch.', 'Chương')} ${label.number} · ${name}` : name;
    const progress = `${ui('Page', 'Trang')} ${page}${total ? `/${total}` : ''}`;
    const missing = sources && !sources.has(id);
    const availability = missing
      ? ui('Original missing · Reimport or rescan', 'Thiếu bản gốc · Nhập lại hoặc quét lại')
      : sources ? ui('Cached', 'Đã lưu đệm') : ui('Cache unknown', 'Chưa rõ bộ nhớ đệm');
    const kind = scanned ? ui('Scan', 'Bản quét') : ui('File', 'Tệp');
    const saved = translations?.get(id) ?? 0;
    const detail = !translations ? '' : saved
      ? ui(`Cached translation: ${saved}${total ? `/${total}` : ''}`, `Đã dịch (lưu đệm): ${saved}${total ? `/${total}` : ''}`)
      : ui('No cached translation', 'Chưa có bản dịch lưu đệm');
    info.append(element('strong', '', title), element('span', 'field-note', [kind, progress, availability, detail].filter(Boolean).join(' · ')));
    if (total) {
      const meter = element('progress');
      meter.max = total;
      meter.value = page;
      meter.setAttribute('aria-label', `${title}: ${progress}`);
      info.append(meter);
    }
    const actions = element('div', 'personal-actions');
    const open = button(ui('Open', 'Mở'), 'personal_open', () => dispatch('lilyzono:resume-local', id), title);
    open.className = 'btn btn-primary btn-sm';
    const enqueue = button(ui('Queue', 'Xếp hàng'), 'personal_queue', () => dispatch('lilyzono:enqueue', id), title);
    const original = button(ui('Export original', 'Xuất bản gốc'), 'personal_export', () => dispatch('lilyzono:export-original', id), title);
    open.disabled = enqueue.disabled = original.disabled = Boolean(missing);
    const change = button(ui('Edit', 'Chỉnh sửa'), 'personal_edit', () => {
      const current = groupById.get(id);
      if (current) edit(current, chapter);
    }, title);
    focusTargets.set(id, change);
    const readButton = button(read ? ui('Read', 'Đã đọc') : ui('Unread', 'Chưa đọc'), 'personal_read', () => {
      focusKey = `read:${id}`;
      patch([id], { read: !read });
    }, title);
    readButton.setAttribute('aria-pressed', String(read));
    readButton.title = read ? ui('Mark unread', 'Đánh dấu chưa đọc') : ui('Mark read', 'Đánh dấu đã đọc');
    focusTargets.set(`read:${id}`, readButton);
    const favorite = button(label.favorite ? '★' : '☆', 'personal_favorite', () => {
      focusKey = `star:${id}`;
      patch([id], { favorite: label.favorite ? undefined : true });
    });
    favorite.setAttribute('aria-label', `${ui('Favorite', 'Yêu thích')}: ${title}`);
    favorite.setAttribute('aria-pressed', String(Boolean(label.favorite)));
    focusTargets.set(`star:${id}`, favorite);
    actions.append(open, enqueue, original, change, readButton, favorite);
    item.append(info, actions);
    return item;
  }

  function card(group: PersonalGroup, chapters: PersonalChapter[]): HTMLElement {
    const article = element('article', 'personal-group');
    const header = element('div', 'personal-head');
    const meta = element('div', 'personal-info');
    const count = `${group.read}/${group.chapters.length}`;
    meta.append(element('h3', '', group.title), element('span', 'field-note', ui(`${count} chapters read`, `Đã đọc ${count} chương`)));
    const controls = element('div', 'personal-actions');
    const status = element('select');
    status.setAttribute('aria-label', `${ui('Reading status', 'Trạng thái đọc')}: ${group.title}`);
    status.append(...READING_STATUSES.map(value => option(value, statusText(value))));
    status.value = group.status;
    const ids = group.chapters.map(c => c.record.id);
    focusTargets.set(`status:${ids[0]}`, status);
    status.addEventListener('change', () => {
      if (!isReadingStatus(status.value)) return;
      focusKey = `status:${ids[0]}`;
      patch(ids, { status: status.value });
    });
    controls.append(status, button(group.series ? ui('Rename series', 'Đổi tên bộ') : ui('Set series', 'Gán bộ truyện'),
      'personal_series', () => edit(group), group.title));
    header.append(covers.make(group), meta, controls);
    const rows = element('ul', 'personal-chapters');
    rows.append(...chapters.map(row));
    article.append(header, rows);
    return article;
  }

  function render(): void {
    const query = searchKey(search.value || '');
    const mode = filter.value;
    const sorted = [...groups].sort((a, b) => (sort.value === 'title' ? 0 : b.latest - a.latest) || natural.compare(a.title, b.title));
    covers.clear();
    focusTargets.clear();
    const cards: HTMLElement[] = [];
    let count = 0;
    for (const group of sorted) {
      if (isReadingStatus(mode) && group.status !== mode) continue;
      const chapters = group.chapters.filter(c => {
        if (mode === 'favorite' && !c.label.favorite || mode === 'read' && !c.read || mode === 'unread' && c.read ||
            mode === 'scan' && !c.scanned || mode === 'cached' && !sources?.has(c.record.id) ||
            mode === 'translated' && !translations?.has(c.record.id)) return false;
        return !query || searchKey([group.title, c.name, c.label.number, c.record.title, c.record.chapter].join(' ')).includes(query);
      });
      if (!chapters.length) continue;
      if (sort.value === 'reverse') chapters.reverse();
      if (sort.value === 'last') chapters.sort((a, b) => b.record.time - a.record.time);
      cards.push(card(group, chapters));
      count += chapters.length;
    }
    list.replaceChildren(...cards);
    summary.textContent = count ? ui(`${cards.length} groups · ${count} chapters`, `${cards.length} nhóm · ${count} chương`)
      : groups.length ? ui('No matching chapters.', 'Không có chương phù hợp.')
        : ui('No scans or local chapters in reading history yet.', 'Chưa có bản quét hoặc chương cục bộ trong lịch sử đọc.');
    if (focusKey) {
      (focusTargets.get(focusKey) ?? filter).focus?.();
      focusKey = '';
    }
  }
  search.addEventListener('input', render);
  filter.addEventListener('change', render);
  sort.addEventListener('change', render);

  return {
    update(titles: string[]) {
      heading.textContent = ui('My scans & local chapters', 'Bản quét và chương trên máy');
      note.textContent = ui(
        'Labels stay in this browser. History does not keep every original. Pin chapters with “Save offline” in Reader before the cache is cleared, and keep your files.',
        'Nhãn chỉ lưu trong trình duyệt này. Lịch sử không giữ mọi bản gốc. Hãy ghim bằng “Lưu ngoại tuyến” trong trình đọc trước khi mất bộ nhớ đệm và giữ lại tệp gốc.',
      );
      warning.hidden = !storageError;
      warning.textContent = storageError ? ui('Storage unavailable. Changes only last in this tab.', 'Không thể lưu. Thay đổi chỉ có hiệu lực trong thẻ này.') : '';
      choices.replaceChildren(...titles.map(title => option(title)));
      search.placeholder = ui('Search series, chapters or numbers', 'Tìm bộ, chương hoặc số chương');
      search.setAttribute('aria-label', search.placeholder);
      const mode = filter.value, order = sort.value;
      filter.setAttribute('aria-label', ui('Filter chapters', 'Lọc chương'));
      filter.replaceChildren(option('all', ui('All chapters', 'Tất cả chương')), option('favorite', ui('Favorites', 'Yêu thích')),
        option('scan', ui('Scans', 'Bản quét')), option('cached', ui('Cached originals', 'Có bản gốc')),
        option('translated', ui('Cached translations', 'Có bản dịch')),
        option('read', ui('Read', 'Đã đọc')), option('unread', ui('Unread', 'Chưa đọc')),
        ...READING_STATUSES.map(value => option(value, statusText(value))));
      filter.value = mode || 'all';
      sort.setAttribute('aria-label', ui('Sort library', 'Sắp xếp tủ truyện'));
      sort.replaceChildren(option('natural', ui('Chapters ↑', 'Chương ↑')), option('reverse', ui('Chapters ↓', 'Chương ↓')),
        option('last', ui('Recently read', 'Đọc gần đây')), option('title', ui('Series A–Z', 'Tên bộ A–Z')));
      sort.value = order || 'natural';
      if (editId && !groupById.has(editId)) { editor.hidden = true; editor.replaceChildren(); editId = undefined; }
      render();
    },
  };
}

export function setupPersonalLibrary(): void {
  if (installed || typeof document === 'undefined' || !document.getElementById || !document.createElement) return;
  installed = true;
  readLabels();
  const panel = maybeById('home-panel-library');
  if (panel?.append) view = createLibrary(panel);
  review = addReviewFields();
  let revision = 0;
  async function refresh(supplied?: ChapterHistoryRecord[]): Promise<void> {
    const current = ++revision;
    if (!loadedReaderCore()) await readerCoreReady();
    const first = !labelsLoaded;
    if (current !== revision || !readLabels()) return;
    if (first) rebuild();
    const next = supplied ?? await history.readingHistory().catch(() => undefined);
    if (current !== revision || !next) return;
    // Navigation should not wait for image storage or publication of any artwork.
    records = next;
    indexChapters();
    const index = view && groups.length ? await readLibraryCache() : null;
    if (current !== revision) return;
    sources = index?.sources;
    translations = index?.translated;
    renderLibrary();
  }
  document.addEventListener?.(HISTORY_UPDATED_EVENT, event => {
    const data = (event as CustomEvent).detail;
    const supplied = Array.isArray(data) ? data : data?.records;
    void refresh(Array.isArray(supplied) ? supplied : undefined);
  });
  history.onChapterCacheChange?.(change => { if (change.kind === 'cached') void refresh(); });
  globalThis.window?.addEventListener?.('storage', event => {
    if (event.key !== PERSONAL_KEY && event.key !== null) return;
    labelsLoaded = false;
    if (!readLabels()) return;
    storageError = false;
    rebuild();
  });
  globalThis.window?.addEventListener?.('pageshow', event => { if (event.persisted) void refresh(); });
  onUiLanguageChange(renderLibrary);
  if (labelsLoaded) rebuild();
  void refresh();
}
