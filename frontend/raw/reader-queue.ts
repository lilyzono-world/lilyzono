import { onUiLanguageChange } from '../i18n.js';
import { formatChapterTitle, readChapterHistory, readingHistory, type ChapterHistoryRecord } from './history.js';
import { HISTORY_UPDATED_EVENT, LIBRARY_CHANGED_EVENT } from './library-shelves.js';
import {
  costText, normalizePricing, PRICE_KEY, priceFields, QUEUE_LIMIT, queueText as text, readPricing,
} from './reader-queue-cost.js';
import { QUEUE_KEY, queueable, ReaderQueue, type QueueJob, type ReaderQueueOptions } from './reader-queue-state.js';
import { loadedReaderCore, readerCoreReady } from './reader-wasm.js';

const coreMissing: [string, string] = [
  'Chưa tải được bộ xử lý của trình đọc. Kiểm tra mạng rồi thử lại.', 'Could not load the reader core. Check your connection and try again.',
];
const mounted = new WeakSet<HTMLElement>();
const byId = (id: string): HTMLElement | null => document.getElementById?.(id);
const titleOf = (row: ChapterHistoryRecord): string => formatChapterTitle(row.title, row.chapter);

function element<K extends keyof HTMLElementTagNameMap>(tag: K, cls = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = cls;
  return node;
}

function button(action: string, click: () => void, kind = 'secondary'): HTMLButtonElement {
  const node = element('button', `btn btn-${kind} btn-sm`);
  node.type = 'button';
  node.setAttribute('data-ga-button', action);
  node.addEventListener('click', click);
  return node;
}

function option(value: string, label: string): HTMLOptionElement {
  const opt = element('option');
  opt.value = value;
  opt.textContent = label;
  return opt;
}

function pricingEditor() {
  const panel = element('details', 'rq-prices');
  const summary = element('summary');
  const help = element('p');
  const grid = element('div', 'rq-fields');
  const mode = element('select');
  const page = option('page', '');
  const tokens = option('tokens', '');
  mode.append(page, tokens);
  grid.append(mode);
  const fields = priceFields.map(key => {
    const group = element('label');
    const label = element('span');
    const input = element('input');
    input.type = 'number';
    input.min = key.endsWith('Tokens') ? '1' : '0';
    input.step = key.endsWith('Tokens') ? '1' : 'any';
    input.max = '1000000000';
    input.addEventListener('input', update);
    group.append(label, input);
    grid.append(group);
    return { key, label, group, input };
  });
  const preview = element('p');
  preview.setAttribute('role', 'status');
  panel.append(summary, help, grid, preview);
  mode.addEventListener('change', update);
  let price: ReturnType<typeof readPricing> = { mode: 'page' }, pages = 0, unsaved = false;

  function reload(): void {
    if (!loadedReaderCore()) return;
    price = readPricing();
    mode.value = price.mode;
    for (const field of fields) field.input.value = String(price[field.key] ?? '');
    unsaved = false;
    showEstimate();
  }
  function showEstimate(): void {
    const invalid = fields.some(({ key, input, group }) => {
      return !group.hidden && (input.validity?.badInput || (input.value !== '' && price[key] === undefined));
    });
    preview.textContent = [
      invalid ? text('Kiểm tra giá và số token.', 'Check rates and token counts.') : '',
      pages && loadedReaderCore() ? costText(pages, price) : '',
      unsaved ? text('Giá chỉ có hiệu lực trong thẻ này.', 'Rates apply only in this tab.') : '',
    ].filter(Boolean).join(' ');
    preview.hidden = !preview.textContent;
  }
  function update(): void {
    const data = { ...price, mode: mode.value };
    for (const { key, input, group } of fields) {
      group.hidden = (key === 'page') !== (mode.value === 'page');
      data[key] = input.value === '' ? undefined : Number(input.value);
    }
    price = normalizePricing(data);
    try { localStorage.setItem(PRICE_KEY, JSON.stringify(price)); unsaved = false; }
    catch { unsaved = true; }
    showEstimate();
  }
  function render(count: number, running: boolean): void {
    pages = count;
    summary.textContent = text('Ước tính phí API · USD', 'Estimate API cost · USD');
    help.textContent = text(
      'Nhập giá của nhà cung cấp. Áp dụng cho mọi API trên thiết bị này, kể cả khi dịch riêng một chương. Tính cả token ảnh trong đầu vào.',
      'Enter your provider’s rates. Applies to all APIs on this device, including single chapters. Include image tokens in the input estimate.',
    );
    mode.setAttribute('aria-label', text('Cách tính phí', 'Pricing method'));
    mode.disabled = running;
    page.textContent = text('Theo trang', 'Per page');
    tokens.textContent = text('Theo token', 'Per token');
    const labels = {
      page: text('USD/trang', 'USD/page'),
      input: text('USD/triệu token vào', 'USD/million input tokens'),
      output: text('USD/triệu token ra', 'USD/million output tokens'),
      inputTokens: text('Token vào/trang', 'Input tokens/page'),
      outputTokens: text('Token ra/trang', 'Output tokens/page'),
    };
    for (const { key, input, group, label } of fields) {
      group.hidden = (key === 'page') !== (price.mode === 'page');
      label.textContent = labels[key];
      input.disabled = running;
    }
    showEstimate();
  }
  if (loadedReaderCore()) reload();
  else void readerCoreReady().then(reload);
  return { panel, render, reload, get: () => price };
}

export function setupReaderQueue(opts: ReaderQueueOptions): void {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return;
  const library = byId('home-panel-library');
  if (!library?.append || mounted.has(library)) return;
  const reader = byId('chapter-reader');
  const controls = byId('chapter-reader-extras') ?? byId('chapter-reader-controls');
  const tab = byId('home-tab-library');
  const back = byId('chapter-reader-back');
  const panel = element('section', 'reader-queue');
  if (!panel.append || !panel.setAttribute || !panel.replaceChildren || !panel.addEventListener) return;
  const queue = new ReaderQueue(opts, render);
  const prices = pricingEditor();
  const history = new Map<string, ChapterHistoryRecord>();
  let revision = 0;
  panel.id = 'reader-queue';
  panel.setAttribute('aria-labelledby', 'reader-queue-heading');
  const header = element('div', 'rq-bar');
  const heading = element('h2');
  heading.id = 'reader-queue-heading';
  heading.tabIndex = -1;
  const tally = element('span', 'rq-count');
  header.append(heading, tally);
  const instructions = element('p');
  const selector = element('div', 'rq-bar');
  const chapters = element('select');
  const add = button('rq_add_history', () => queue.add(history.get(chapters.value)));
  chapters.addEventListener('change', () => { add.disabled = !chapters.value || queue.running; });
  selector.append(chapters, add);
  const list = element('ol');
  const actions = element('div', 'rq-bar');
  const start = button('rq_start', () => { void queue.start(prices.get()); }, 'primary');
  const pause = button('rq_pause', () => queue.pause());
  const clear = button('rq_clear_done', () => queue.remove(job => job.state === 'complete'), 'ghost');
  actions.append(start, pause, clear);
  const feedback = element('p', 'rq-feedback');
  feedback.setAttribute('role', 'status');
  panel.append(header, instructions, selector, list, prices.panel, actions, feedback);
  if (library.prepend) library.prepend(panel);
  else library.append(panel);
  mounted.add(library);

  const tools = element('div', 'rq-tools');
  const addCurrent = button('rq_add_reader', () => { void enqueue(opts.currentId(), true); });
  const open = button('rq_open', () => {
    if (opts.busy() || queue.running) return queue.notice(['Hãy tạm dừng trước khi rời trình đọc.', 'Pause before leaving the reader.']);
    byId('chapter-reader-controls-close')?.click?.();
    back?.click?.();
    tab?.click?.();
    reveal();
  }, 'ghost');
  open.setAttribute('aria-controls', panel.id);
  const stop = button('rq_pause_reader', () => queue.pause());
  const info = element('span');
  info.setAttribute('role', 'status');
  tools.append(addCurrent, open, stop, info);
  controls?.append?.(tools);

  function reveal(): void {
    heading.focus?.({ preventScroll: true });
    panel.scrollIntoView?.({ block: 'nearest' });
  }

  function renderChoices(): void {
    const selected = chapters.value;
    const prompt = text('Chọn chương trong lịch sử', 'Choose a chapter from history');
    chapters.setAttribute('aria-label', prompt);
    const choices = Array.from(history.values()).filter(queueable).sort((a, b) => b.time - a.time);
    chapters.replaceChildren(option('', prompt), ...choices.map(row => option(row.id,
      `${titleOf(row)} · ${row.total} ${text('trang', 'pages')}`)));
    chapters.value = history.has(selected) ? selected : '';
  }

  function renderJob(job: QueueJob, index: number): HTMLElement {
    const item = element('li');
    item.setAttribute('data-state', job.state);
    const row = history.get(job.id);
    const title = row ? titleOf(row) : text('Chương không có trong lịch sử', 'Chapter not in history');
    const copy = element('div', 'rq-job');
    const name = element('strong');
    name.textContent = title;
    const status = element('span');
    const label = {
      waiting: text('Đang chờ', 'Waiting'), running: text('Đang dịch', 'Translating'),
      paused: text('Tạm dừng', 'Paused'), failed: text('Lỗi', 'Failed'), complete: text('Đã xong', 'Complete'),
    }[job.state];
    status.textContent = `${label} · ${job.done}/${job.total} ${text('trang', 'pages')}`;
    const progress = element('progress');
    progress.max = job.total;
    progress.value = job.done;
    progress.setAttribute('aria-label', title);
    copy.append(name, status, progress);
    item.append(copy);
    if (job.state === 'failed' || job.state === 'paused') {
      const retry = button(`rq_retry_${index + 1}`, () => { void queue.start(prices.get(), job); });
      retry.textContent = text('Thử lại', 'Retry');
      retry.setAttribute('aria-label', `${retry.textContent}: ${title}`);
      retry.disabled = queue.running;
      item.append(retry);
    }
    const remove = button(`rq_remove_${index + 1}`, () => {
      queue.remove(entry => entry === job);
      chapters.focus?.();
    }, 'ghost');
    remove.textContent = text('Bỏ', 'Remove');
    remove.setAttribute('aria-label', `${remove.textContent}: ${title}`);
    remove.disabled = queue.running;
    item.append(remove);
    return item;
  }

  function render(): void {
    const { jobs, active, running, stopping } = queue;
    const pending = jobs.filter(job => job.state !== 'complete');
    const pages = pending.reduce((sum, job) => sum + job.total, 0);
    heading.textContent = text('Hàng đợi dịch', 'Translation queue');
    tally.textContent = text(`${pending.length}/${jobs.length} chương còn lại · ${pages} trang`, `${pending.length}/${jobs.length} chapters left · ${pages} pages`);
    instructions.textContent = text(
      `Tối đa ${QUEUE_LIMIT} chương. Dịch lần lượt sau khi xác nhận. Hãy giữ thẻ mở và lưu bản gốc ngoại tuyến; tải lại sẽ tạm dừng.`,
      `Up to ${QUEUE_LIMIT} chapters, one at a time after confirmation. Keep this tab open and save originals offline; reloading pauses the queue.`,
    );
    add.textContent = text('Thêm', 'Add');
    chapters.disabled = running;
    add.disabled = !chapters.value || running;
    list.hidden = !jobs.length;
    list.replaceChildren(...jobs.map(renderJob));
    prices.render(pages, running);
    start.textContent = pending.some(job => job.state !== 'waiting') ? text('Tiếp tục…', 'Resume…') : text('Dịch hàng đợi…', 'Translate queue…');
    start.disabled = !pending.length || running;
    pause.hidden = stop.hidden = !running;
    pause.disabled = stop.disabled = stopping;
    pause.textContent = stop.textContent = stopping ? text('Đang tạm dừng…', 'Pausing…') : text('Tạm dừng hàng đợi', 'Pause queue');
    clear.textContent = text('Bỏ chương đã xong', 'Clear finished');
    clear.hidden = jobs.length === pending.length;
    clear.disabled = running;
    addCurrent.textContent = text('+ Hàng đợi dịch', '+ Add to queue');
    addCurrent.disabled = open.disabled = running;
    open.textContent = text(`Mở hàng đợi (${pending.length})`, `Open queue (${pending.length})`);
    feedback.textContent = info.textContent = [
      queue.temporary ? text('Không lưu được hàng đợi. Chỉ dùng trong thẻ này.', 'Queue not saved. Available only in this tab.') : '',
      queue.message ? text(...queue.message) : '',
      active && jobs.includes(active) ? text(`Chương ${jobs.indexOf(active) + 1}/${jobs.length} · ${active.done}/${active.total} trang`,
        `Chapter ${jobs.indexOf(active) + 1}/${jobs.length} · ${active.done}/${active.total} pages`) : '',
    ].filter(Boolean).join(' ');
    feedback.hidden = info.hidden = !feedback.textContent;
  }

  async function refresh(): Promise<void> {
    const ticket = ++revision;
    const previous = new Set(queue.jobs);
    if (!loadedReaderCore() && !await readerCoreReady()) return queue.notice(coreMissing);
    const rows = await readingHistory().catch(() => undefined);
    if (ticket !== revision) return;
    if (!rows) return queue.notice(['Không đọc được lịch sử trên thiết bị.', 'Cannot read history on this device.']);
    // A slower history snapshot must not delete a newly added chapter.
    const added = queue.jobs.filter(job => !previous.has(job)).map(job => history.get(job.id));
    history.clear();
    for (const row of added) if (row) history.set(row.id, row);
    for (const row of rows) if (queueable(row)) history.set(row.id, row);
    // After history deletion discard references, never originals or lettering.
    queue.remove(job => previous.has(job) && !history.has(job.id));
    renderChoices();
    render();
  }

  async function enqueue(id: unknown, current = false): Promise<void> {
    if (typeof id !== 'string' || !id || id.length > 2048 || queue.running) return;
    const ticket = revision;
    if (!loadedReaderCore() && !await readerCoreReady()) return queue.notice(coreMissing);
    const row = history.get(id) ?? await readChapterHistory(id).catch(() => undefined);
    if (ticket !== revision || (current && id !== opts.currentId())) return;
    if (queueable(row) && row.id === id && !history.has(id)) {
      history.set(id, row);
      renderChoices();
    }
    queue.add(row?.id === id ? row : undefined);
    if (!current && !library?.hidden) reveal();
  }

  document.addEventListener?.('lilyzono:enqueue', event => { void enqueue((event as CustomEvent).detail?.id); });
  document.addEventListener?.(HISTORY_UPDATED_EVENT, () => { void refresh(); });
  document.addEventListener?.(LIBRARY_CHANGED_EVENT, event => { if ((event as CustomEvent).detail === 'history') void refresh(); });
  tab?.addEventListener?.('click', () => { void refresh(); });
  back?.addEventListener?.('click', () => queue.pause(false));
  byId('chapter-reader-pause')?.addEventListener?.('click', () => queue.pause(false));
  if (reader && typeof MutationObserver !== 'undefined') {
    new MutationObserver(() => {
      const count = reader.getAttribute?.('data-translated-count');
      if (count != null && !reader.hidden) queue.progress(Number(count));
    }).observe(reader, { attributes: true, attributeFilter: ['data-translated-count'] });
  }
  globalThis.window?.addEventListener?.('storage', event => {
    if (event.key === QUEUE_KEY || event.key === null) queue.sync();
    if (event.key === PRICE_KEY || event.key === null) { prices.reload(); render(); }
  });
  onUiLanguageChange?.(() => { renderChoices(); render(); });
  renderChoices();
  render();
  void refresh();
}
