import { getUiLanguage, localize, onUiLanguageChange } from '../i18n.js';
import { unreadPagesMessage } from '../project/pdf-import.js';
import { readImageArchive } from '../project/project.js';
import { createTypesetSession } from '../editor/session.js';
import { splitLongStrips } from '../project/strip-split.js';
import { abortBrowserModelDownload } from '../translation/browser-llm.js';
import { maybeById } from '../types/dom.js';
import { openSavedFolder } from '../project/save-folder.js';
import { saveStudioBatch, StudioBatchExportLimit, type BatchFormat } from './batch-export.js';
import { createStudioBatchQueue, groupStudioBatch, type BatchChapter, type BatchIssue, type BatchSource } from './batch-queue.js';
import { onStudioProcessingChange, setProcessing } from '../editor/form.js';
import { prepareStudioBatch } from '../editor/process.js';
import { editorState as state } from '../editor/state.js';

const copy = {
  open: ['Theo lô', 'Batch'],
  title: ['Xử lý nhiều chương', 'Chapter batch'],
  intro: [
    'Mỗi CBZ/ZIP hoặc thư mục chương là một mục trong hàng đợi. Studio xử lý lần lượt, không thay dự án đang mở.',
    'Each CBZ/ZIP or chapter folder is a queue item. Chapters run in order without replacing the open Studio project.',
  ],
  local: [
    'Hàng đợi chỉ giữ trong tab này. Hãy lưu kết quả trước khi đóng hoặc tải lại trang.',
    'This queue stays in this tab. Save your results before closing or reloading it.',
  ],
  archives: ['Thêm CBZ/ZIP', 'Add CBZ/ZIP'],
  folder: ['Thêm thư mục', 'Add folder'],
  close: ['Đóng', 'Close'],
  start: ['Bắt đầu', 'Start'],
  resume: ['Tiếp tục', 'Resume'],
  stop: ['Tạm dừng sau trang này', 'Pause after this page'],
  stopping: ['Đang tạm dừng…', 'Pausing…'],
  retry: ['Thử lại chương', 'Retry chapter'],
  skip: ['Bỏ qua chương', 'Skip chapter'],
  restart: ['Làm lại từ trang 1', 'Restart at page 1'],
  clear: ['Xóa hàng đợi', 'Clear queue'],
  confirmClear: ['Xóa cả hàng đợi và các kết quả chưa lưu?', 'Clear the queue and any results you haven’t saved?'],
  confirmSkip: ['Bỏ qua phần còn lại của chương này? Các trang đã xong vẫn lưu được.', 'Skip the rest of this chapter? Its finished pages can still be saved.'],
  action: ['Thao tác', 'Action'],
  full: ['Dịch và dàn chữ', 'Translate and typeset'],
  cleanup: ['Xóa chữ', 'Clean text'],
  settingsHint: ['Dùng thiết lập hiện tại của Studio.', 'Uses your current Studio settings.'],
  fileHint: ['Để dịch theo lô, hãy đóng bảng và chọn một tab dịch khác thay cho “Chọn Model xử lý ảnh”.', 'To translate a batch, close this panel and switch from “Choose image processing model” to a translation provider.'],
  online: [
    'Bộ dịch trực tuyến nhận văn bản và có thể nhận ảnh nếu được bật. Hãy chọn bộ dịch trên thiết bị để không gửi nội dung ra ngoài.',
    'Online providers receive text and may receive images if enabled. Choose an on-device translator to keep page content local.',
  ],
  empty: ['Chưa có chương trong hàng đợi.', 'No chapters queued yet.'],
  pending: ['Đang chờ', 'Pending'],
  running: ['Đang xử lý', 'Running'],
  paused: ['Tạm dừng', 'Paused'],
  error: ['Lỗi', 'Error'],
  completed: ['Hoàn tất', 'Completed'],
  skipped: ['Bỏ qua', 'Skipped'],
  pages: ['trang', 'pages'],
  page: ['Trang', 'Page'],
  chapter: ['Chương', 'Chapter'],
  save: ['Lưu vào Tải xuống', 'Save to Downloads'],
  saveTo: ['Chọn nơi lưu…', 'Choose where to save…'],
  openFolder: ['Mở thư mục', 'Open folder'],
  cancelSave: ['Hủy lưu', 'Cancel save'],
  cancelled: ['Đã hủy lưu.', 'Save cancelled.'],
  saved: ['Đã lưu vào thư mục', 'Saved to the folder'],
  target: ['Chương xuất', 'Chapters to export'],
  format: ['Định dạng', 'Format'],
  all: ['Tất cả trang đã xong', 'All finished pages'],
  exporting: ['Đang lưu', 'Saving'],
  exportLimit: ['Một chương vượt 512 MiB, quá lớn cho một tệp CBZ. Hãy chọn định dạng khác.', 'A chapter exceeds 512 MiB, too large for one CBZ file. Pick a different format.'],
  unsupported: ['Không tìm thấy ảnh PNG, JPG, WEBP hoặc tệp CBZ/ZIP.', 'No PNG, JPG or WEBP pages, or CBZ/ZIP archives found.'],
  archive: ['Không đọc được tệp CBZ/ZIP. Kiểm tra tệp và giới hạn 120 trang / 384 MiB.', 'Could not read the CBZ/ZIP. Check the file and the 120-page / 384 MiB limits.'],
  pageLimit: ['Mỗi chương cần từ 1 đến 120 trang.', 'Each chapter must have between 1 and 120 pages.'],
  settings: ['Không thể dùng thiết lập hiện tại. Kiểm tra bộ dịch, model hoặc API Key trong Studio.', 'Check the Studio translation provider, model, or API key before retrying.'],
  changed: ['Thiết lập đã đổi. Khôi phục thiết lập cũ để giữ kết quả dở dang, hoặc làm lại chương.', 'Settings changed. Restore them to keep partial results, or restart this chapter.'],
  process: ['Không thể hoàn thành chương. Thử lại để làm tiếp từ trang này, hoặc bỏ qua chương.', 'Could not complete this chapter. Retry to go on from this page, or skip the chapter.'],
} as const;

type Key = keyof typeof copy;
const local = (key: Key) => copy[key][getUiLanguage() === 'en' ? 1 : 0];
const issueKey: Record<BatchIssue, Key> = { archive: 'archive', pages: 'pageLimit', settings: 'settings', changed: 'changed', process: 'process' };

/** Returns what adds chapters to the queue and shows it. */
export function setupStudioBatch(): ((sources: BatchSource[]) => void) | undefined {
  const anchor = maybeById('add-pages');
  if (!anchor || typeof anchor.insertAdjacentElement !== 'function' || maybeById('studio-batch-open')) return;
  const dialog = document.createElement('dialog');
  if (typeof dialog.showModal !== 'function') return;
  dialog.id = 'studio-batch-dialog';
  dialog.setAttribute('aria-labelledby', 'studio-batch-title');
  const translations: Array<[HTMLElement, Key]> = [];
  function label<T extends HTMLElement>(element: T, key: Key): T {
    translations.push([element, key]);
    return element;
  }
  function button(id: string, primary = false): HTMLButtonElement {
    const el = document.createElement('button');
    el.id = `studio-batch-${id}`;
    el.type = 'button';
    el.className = `btn btn-${primary ? 'primary' : 'secondary'}`;
    return el;
  }
  function select(id: string, key: Key): [HTMLLabelElement, HTMLSelectElement] {
    const field = document.createElement('label');
    field.className = 'studio-batch-field';
    const el = document.createElement('select');
    el.id = `studio-batch-${id}`;
    field.append(label(document.createElement('span'), key), el);
    return [field, el];
  }
  function option(value: string, name: string): HTMLOptionElement {
    const el = document.createElement('option');
    el.value = value;
    el.textContent = name;
    return el;
  }
  function actions(...children: HTMLElement[]): HTMLElement {
    const row = document.createElement('div');
    row.className = 'studio-batch-actions';
    row.append(...children);
    return row;
  }

  const launch = label(button('open'), 'open');
  launch.setAttribute('aria-haspopup', 'dialog');
  launch.setAttribute('aria-controls', dialog.id);
  const heading = label(document.createElement('h2'), 'title');
  heading.id = 'studio-batch-title';
  const close = label(button('close'), 'close');
  const header = document.createElement('header');
  header.append(heading, close);
  const intro = label(document.createElement('p'), 'intro');
  const localNote = label(document.createElement('p'), 'local');
  const archiveFiles = document.createElement('input');
  archiveFiles.id = 'studio-batch-archives';
  archiveFiles.type = 'file';
  archiveFiles.multiple = true;
  archiveFiles.accept = '.cbz,.zip,.pdf';
  archiveFiles.hidden = true;
  const folderFiles = document.createElement('input');
  folderFiles.id = 'studio-batch-folder';
  folderFiles.type = 'file';
  folderFiles.multiple = true;
  folderFiles.setAttribute('webkitdirectory', '');
  folderFiles.hidden = true;
  const archives = label(button('add-archives'), 'archives');
  archives.autofocus = true;
  const folder = label(button('add-folder'), 'folder');
  const [actionField, action] = select('action', 'action');
  action.append(label(option('full', ''), 'full'), label(option('cleanup', ''), 'cleanup'));
  action.value = 'full';
  const hint = document.createElement('p');
  hint.id = 'studio-batch-hint';
  action.setAttribute('aria-describedby', hint.id);
  const status = document.createElement('p');
  status.id = 'studio-batch-status';
  status.setAttribute('role', 'status');
  const progressLine = document.createElement('progress');
  progressLine.id = 'studio-batch-progress';
  progressLine.max = 100;
  progressLine.setAttribute('aria-labelledby', status.id);
  const list = document.createElement('ol');
  list.id = 'studio-batch-queue';
  list.setAttribute('aria-labelledby', heading.id);
  const start = button('start', true);
  const stop = button('stop');
  const retry = label(button('retry', true), 'retry');
  const skip = label(button('skip'), 'skip');
  const restart = label(button('restart'), 'restart');
  const clear = label(button('clear'), 'clear');
  const [targetField, target] = select('target', 'target');
  const [formatField, format] = select('format', 'format');
  format.append(option('png', 'PNG'), option('psd', 'PSD'), option('pdf', 'PDF'), option('cbz', 'CBZ'));
  format.value = 'png';
  const saveBtn = label(button('save'), 'save');
  const saveToBtn = button('save-to');
  const openBtn = label(button('open-folder'), 'openFolder');
  const exportActions = actions(targetField, formatField, saveBtn, saveToBtn, openBtn);
  exportActions.classList.add('studio-batch-exports');
  dialog.append(header, intro, localNote, archiveFiles, folderFiles, actions(archives, folder, actionField), hint,
    list, status, progressLine, actions(start, stop, retry, skip, restart, clear), exportActions);

  let task: 'run' | 'export' | undefined;
  let saving: AbortController | undefined;
  let notice: Key | undefined;
  /** What follows the notice: the folder of a finished export, or why it failed. */
  let detail = '';
  let percent = 0;
  let packing = '';
  let lastTargets = '';
  let runningId: number | undefined;
  const queue = createStudioBatchQueue({
    createSession: () => createTypesetSession({ glossary: () => state.glossary }),
    readArchive: readImageArchive,
    split: async files => (await splitLongStrips(files, () => {})).files,
    prepare: prepareStudioBatch,
    stopDownload: abortBrowserModelDownload,
    update: render,
    progress(message) {
      // Show numeric progress only; provider messages can include private request details.
      const match = /^Thinking (\d+)%$/.exec(message);
      if (match) progressLine.value = percent = Number(match[1]);
    },
  });

  function displayName(row: BatchChapter): string {
    return row.label || `${local('chapter')} ${row.id}`;
  }
  function problem(row: BatchChapter): string {
    const text = row.issue ? local(issueKey[row.issue]) : '';
    if (!row.failure) return text;
    return `${local('page')} ${row.failure.page}: ${localize(row.failure.message).replace(/[.\s]*$/, '.')} ${text}`;
  }
  function render(): void {
    for (const [el, key] of translations) el.textContent = local(key);
    launch.disabled = state.processing && !task;
    const rows = queue.chapters;
    const current = queue.next;
    const nextRunning = current?.status === 'running' ? current.id : undefined;
    if (nextRunning !== runningId) {
      runningId = nextRunning;
      if (current?.status === 'running') percent = current.pageCount ? Math.floor(100 * current.done / current.pageCount) : 0;
    }
    const complete = rows.filter(row => row.status === 'completed');
    const exportable = rows.filter(row => row.result);
    const unavailable = action.value === 'full' && state.translationMode === 'file';
    const blocked = state.processing || Boolean(task);
    const failed = current?.status === 'error';
    const paused = current?.status === 'paused';
    archiveFiles.disabled = folderFiles.disabled = archives.disabled = folder.disabled = action.disabled = blocked;
    close.disabled = Boolean(task);
    start.hidden = queue.busy || failed;
    start.disabled = blocked || !current || unavailable;
    start.textContent = local(rows.some(row => row.status !== 'pending') ? 'resume' : 'start');
    retry.hidden = queue.busy || !failed;
    retry.disabled = blocked || unavailable;
    skip.hidden = queue.busy || (!failed && !paused);
    skip.disabled = blocked;
    restart.hidden = queue.busy || current?.issue !== 'changed';
    restart.disabled = blocked;
    stop.hidden = !queue.busy;
    stop.disabled = queue.stopping;
    stop.textContent = local(queue.stopping ? 'stopping' : 'stop');
    clear.disabled = blocked || !rows.length;
    hint.textContent = local(unavailable ? 'fileHint' : 'settingsHint');
    if (action.value === 'full' && (state.translationMode === 'free' || state.translationMode === 'api')) {
      hint.textContent += ' ' + local('online');
    }

    list.replaceChildren(...rows.map(row => {
      const li = document.createElement('li');
      li.dataset.batchId = String(row.id);
      li.dataset.batchState = row.status;
      const name = document.createElement('strong');
      name.textContent = displayName(row);
      name.title = row.path;
      const badge = document.createElement('span');
      badge.className = 'studio-batch-badge';
      badge.textContent = local(row.status) + (row.pageCount ? ` · ${row.done}/${row.pageCount} ${local('pages')}` : '');
      li.append(name, badge);
      if (row.issue) {
        const error = document.createElement('small');
        error.textContent = problem(row);
        li.append(error);
      }
      if (row.unread) {
        const unread = document.createElement('small');
        unread.textContent = unreadPagesMessage(displayName(row), row.unread);
        li.append(unread);
      }
      return li;
    }));
    list.hidden = !rows.length;
    const nextStatus = notice ? `${local(notice)} ${detail}`.trim() : detail ? localize(detail) : task === 'export' ? `${local('exporting')} ${packing}`
      : queue.stopping ? local('stopping') : !rows.length ? local('empty')
      : current?.status === 'running' || current?.status === 'paused'
        ? `${local(current.status)} · ${displayName(current)}`
        : current?.issue ? problem(current) : `${local('completed')}: ${complete.length}/${rows.length}`;
    if (status.textContent !== nextStatus) status.textContent = nextStatus;
    progressLine.hidden = task !== 'export' && (!queue.busy || current?.status !== 'running');
    progressLine.value = percent;

    // Do not replace the user's selected export target when only the running row changes.
    const targetKey = `${getUiLanguage()}:${exportable.map(row => row.id).join(',')}`;
    if (targetKey !== lastTargets) {
      const value = target.value;
      target.replaceChildren(option('all', local('all')), ...exportable.map(row => option(String(row.id), displayName(row))));
      target.value = exportable.some(row => String(row.id) === value) ? value : 'all';
      lastTargets = targetKey;
    }
    exportActions.hidden = !exportable.length;
    target.disabled = format.disabled = saveBtn.disabled = blocked;
    saveToBtn.textContent = local(saving ? 'cancelSave' : 'saveTo');
    saveToBtn.disabled = saving ? saving.signal.aborted || percent === 100 : blocked;
    openBtn.hidden = notice !== 'saved';
  }

  function say(key?: Key, more = ''): void {
    notice = key;
    detail = more;
  }

  function picked(input: HTMLInputElement): void {
    if (state.processing || !input.files?.length) return;
    const sources = groupStudioBatch(Array.from(input.files));
    input.value = '';
    say(sources.length ? undefined : 'unsupported');
    queue.add(sources);
  }
  async function run(): Promise<void> {
    if (state.processing || task || !queue.next || (action.value === 'full' && state.translationMode === 'file')) return;
    say();
    percent = 0;
    task = 'run';
    try {
      setProcessing(true);
      const running = queue.run(action.value === 'cleanup' ? 'cleanup' : 'full');
      if (!stop.hidden) stop.focus();
      await running;
    } finally {
      task = undefined;
      setProcessing(false);
    }
  }
  async function exportResults(ask: boolean): Promise<void> {
    if (state.processing || task) return;
    const selected = queue.chapters.filter(row => row.result && (target.value === 'all' || target.value === String(row.id)));
    if (!selected.length) return;
    const { signal } = saving = new AbortController();
    task = 'export';
    say();
    percent = 0;
    packing = '';
    try {
      setProcessing(true);
      const folder = await saveStudioBatch(selected, format.value as BatchFormat, ask, (done, total) => {
        packing = `${done}/${total}`;
        progressLine.value = percent = Math.floor(done * 100 / total);
        status.textContent = `${local('exporting')} ${packing}`;
        if (done === total) saveToBtn.disabled = true;
      }, signal);
      say(folder === undefined ? 'cancelled' : 'saved', folder);
      if (folder !== undefined) {
        for (const row of selected) if (row.status === 'completed' && row.stage === 'full') row.saved?.();
      }
    } catch (error) {
      if (signal.aborted) say('cancelled');
      else if (error instanceof StudioBatchExportLimit) say('exportLimit');
      else say(undefined, error instanceof Error ? error.message : String(error));
    } finally {
      saving = undefined;
      task = undefined;
      setProcessing(false);
    }
  }

  launch.addEventListener('click', () => {
    if (!launch.disabled && !dialog.open) dialog.showModal();
  });
  close.addEventListener('click', () => { if (!task) dialog.close(); });
  dialog.addEventListener('cancel', event => { if (task) event.preventDefault(); });
  dialog.addEventListener('keydown', event => event.stopPropagation());
  archiveFiles.addEventListener('change', () => picked(archiveFiles));
  folderFiles.addEventListener('change', () => picked(folderFiles));
  archives.addEventListener('click', () => archiveFiles.click());
  folder.addEventListener('click', () => folderFiles.click());
  action.addEventListener('change', () => { say(); render(); });
  start.addEventListener('click', run);
  retry.addEventListener('click', run);
  restart.addEventListener('click', () => { say(); queue.restart(); });
  stop.addEventListener('click', () => queue.stop());
  skip.addEventListener('click', () => {
    if (queue.next?.done && !window.confirm(local('confirmSkip'))) return;
    say();
    void queue.skip();
  });
  clear.addEventListener('click', () => {
    if (task || (queue.chapters.some(row => row.done) && !window.confirm(local('confirmClear')))) return;
    say();
    queue.clear();
  });
  format.addEventListener('change', () => { say(); render(); });
  saveBtn.addEventListener('click', () => exportResults(false));
  saveToBtn.addEventListener('click', () => {
    if (!saving) return exportResults(true);
    saving.abort();
    saveToBtn.disabled = true;
  });
  openBtn.addEventListener('click', async () => {
    try {
      await openSavedFolder();
    } catch (error) {
      say(undefined, (error as Error).message);
      render();
    }
  });
  document.addEventListener('translationmodechange', render);
  onStudioProcessingChange(render);
  onUiLanguageChange(render);
  window.addEventListener?.('beforeunload', event => {
    if (!queue.chapters.some(row => row.done)) return;
    event.preventDefault();
    event.returnValue = '';
  });
  anchor.insertAdjacentElement('afterend', launch);
  document.body.append(dialog);
  render();
  return sources => {
    if (state.processing || task) return;
    say();
    queue.add(sources);
    if (!dialog.open) dialog.showModal();
  };
}
