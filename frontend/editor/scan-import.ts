import { setStudioReading } from '../app-mode.js';
import { t, tf } from '../i18n.js';
import { maybeById, require2d } from '../types/dom.js';
import { appendStudioPages, draftRecoveryReady, manualTypeset, STUDIO_PAGE_LIMIT, uploadTypeset } from './form.js';
import { runEditorProcess } from './process.js';
import { editorState as state } from './state.js';
import { getWorkbenchSelection } from './workbench.js';

interface ScanOptions { reviewFirst: boolean; translate: boolean }
interface ScanPage { file: File; flagged: boolean }
interface ImportChoice { files: File[]; translate: boolean }

export class ScanImportBlocked extends Error {}

function checkWorkspace(): void {
  const displayed = getWorkbenchSelection()?.files;
  if (state.processing || state.translationJob || (displayed?.length && displayed !== state.files) ||
      (!state.files.length && (uploadTypeset.completed || manualTypeset.completed))) {
    throw new ScanImportBlocked(t('scan.busy', 'Hãy hoàn tất công việc đang mở trong Studio rồi nhập lại chương.'));
  }
  if (maybeById('draft-recovery-banner')?.hidden === false) {
    throw new ScanImportBlocked(t('scan.draft', 'Hãy xử lý bản nháp trong Studio trước khi nhập chương.'));
  }
}

let reviewing = false;

/** Scans already arrive in reading order. Never send them through the filename-sorting picker. */
export async function reviewScan(files: File[], review: boolean[], options?: ScanOptions): Promise<void> {
  if (!files.length) return;
  if (reviewing) throw new ScanImportBlocked(t('scan.busy', 'Hãy hoàn tất công việc đang mở trong Studio rồi nhập lại chương.'));
  reviewing = true;
  try {
    const autoOpen = maybeById<HTMLInputElement>('scan-auto-open')?.checked ?? true;
    const next = maybeById<HTMLInputElement>('scan-translate');
    const translate = options?.translate === true || (!options && next?.checked === true);
    if (next) next.checked = false;
    await draftRecoveryReady;
    checkWorkspace();
    const before = state.files.slice();
    const pages = files.map((file, i) => ({ file, flagged: review[i] === true }));
    const needsReview = !autoOpen || options?.reviewFirst || before.length || pages.length > STUDIO_PAGE_LIMIT || pages.some(p => p.flagged);
    const choice = needsReview ? await reviewPages(pages, before.length, translate) : { files, translate };
    if (!choice) return;
    checkWorkspace();
    if (state.files.length + choice.files.length > STUDIO_PAGE_LIMIT) {
      throw new Error(t('dyn.form.max50', 'Bộ ảnh tối đa 50 trang.'));
    }
    if (state.files.length !== before.length || before.some((file, i) => state.files[i] !== file)) {
      throw new ScanImportBlocked(t('scan.changed', 'Các trang trong Studio đã thay đổi. Hãy nhập lại chương.'));
    }
    setStudioReading(false);
    appendStudioPages(choice.files);
    if (choice.translate) {
      // Never use the toolbar's current-page/all-pages scope for a scan.
      await runEditorProcess({ pageIndices: choice.files.map((_, i) => before.length + i) });
    }
  } finally {
    reviewing = false;
  }
}

/** Transfer intact, full-width rows only. No resampling, inference or seam processing. */
async function copyRows(name: string, ...rows: [HTMLImageElement, number, number][]): Promise<File> {
  const canvas = document.createElement('canvas');
  canvas.width = rows[0][0].naturalWidth;
  canvas.height = rows.reduce((sum, [, , height]) => sum + height, 0);
  try {
    const ctx = require2d(canvas);
    let y = 0;
    for (const [image, start, height] of rows) {
      ctx.drawImage(image, 0, start, canvas.width, height, 0, y, canvas.width, height);
      y += height;
    }
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error();
    return new File([blob], name, { type: 'image/png' });
  } finally {
    canvas.width = canvas.height = 0;
  }
}

function reviewPages(pages: ScanPage[], existing: number, translate: boolean): Promise<ImportChoice | undefined> {
  const dialog = document.createElement('dialog');
  dialog.id = 'scan-review';
  dialog.setAttribute('aria-labelledby', 'scan-heading');
  // Do not let Studio shortcuts (including Ctrl+Enter) or paste reach the underlying project.
  dialog.onkeydown = event => event.stopPropagation();
  dialog.onpaste = event => event.stopPropagation();
  const heading = document.createElement('h2');
  heading.id = 'scan-heading';
  const thumbs = document.createElement('div');
  thumbs.className = 'scan-thumbs';
  const viewport = document.createElement('div');
  viewport.className = 'scan-viewport';
  const preview = document.createElement('div');
  const image = document.createElement('img');
  const line = document.createElement('span');
  preview.append(image, line);
  viewport.append(preview);
  const hint = document.createElement('p');
  hint.textContent = t('scan.hint', 'Bấm vào ảnh để đặt đường cắt, sau đó chọn Tách trang.');
  const cut = document.createElement('input');
  cut.type = 'range';
  cut.min = '1';
  cut.setAttribute('aria-label', t('scan.cut', 'Vị trí cắt'));
  const actions = document.createElement('div');
  actions.className = 'scan-actions';
  function button(label: string): HTMLButtonElement {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'btn btn-secondary';
    el.textContent = label;
    return el;
  }
  const split = button(t('scan.split', 'Tách trang'));
  const join = button(t('scan.join', 'Ghép với trang sau'));
  const remove = button(t('scan.remove', 'Bỏ trang'));
  const reset = button(t('scan.reset', 'Khôi phục bản quét'));
  actions.append(cut, split, join, remove, reset);
  const notice = document.createElement('p');
  notice.setAttribute('role', 'status');
  const footer = document.createElement('footer');
  const label = document.createElement('label');
  const optIn = document.createElement('input');
  optIn.type = 'checkbox';
  optIn.checked = translate;
  label.append(optIn, t('scan.translate', 'Dịch các trang mới bằng mô hình đã chọn'));
  const cancel = button(t('scan.cancel', 'Hủy'));
  const accept = button(existing ? t('scan.append', 'Thêm vào cuối') : t('scan.open', 'Mở trong Studio'));
  accept.className = 'btn btn-primary';
  footer.append(label, cancel, accept);
  dialog.append(heading, thumbs, viewport, hint, actions, notice, footer);

  const original = pages.slice();
  const urls = new Map<File, string>();
  function url(file: File): string {
    if (!urls.has(file)) urls.set(file, URL.createObjectURL(file));
    return urls.get(file)!;
  }
  let selected = Math.max(0, pages.findIndex(page => page.flagged));
  let busy = false;
  function controls(): void {
    thumbs.inert = actions.inert = viewport.inert = busy;
    const over = pages.length + existing > STUDIO_PAGE_LIMIT;
    accept.disabled = busy || over;
    split.disabled = cut.disabled = busy || image.naturalHeight < 2;
    join.disabled = busy || selected === pages.length - 1;
    remove.disabled = busy || pages.length === 1;
    reset.disabled = busy || (pages.length === original.length && pages.every((p, i) => p === original[i]));
    notice.textContent = over ? t('dyn.form.max50', 'Bộ ảnh tối đa 50 trang.') : existing
      ? tf('scan.existing', 'Giữ nguyên {count} trang đang mở và thêm trang mới vào cuối.', { count: existing }) : '';
  }
  function markCut(): void {
    line.style.top = `${Number(cut.value) / image.naturalHeight * 100}%`;
  }
  image.onload = () => {
    cut.max = String(image.naturalHeight - 1);
    cut.value = String(Math.floor(image.naturalHeight / 2));
    line.hidden = image.naturalHeight < 2;
    markCut();
    controls();
  };
  image.onclick = event => {
    if (cut.disabled) return;
    const rect = image.getBoundingClientRect();
    cut.value = String(Math.round((event.clientY - rect.top) / rect.height * image.naturalHeight));
    markCut();
  };
  cut.oninput = markCut;
  function select(index: number): void {
    selected = index;
    Array.from(thumbs.children).forEach((el, i) => el.setAttribute('aria-pressed', String(i === index)));
    thumbs.children[index].scrollIntoView({ block: 'nearest', inline: 'nearest' });
    image.alt = pages[index].file.name;
    image.src = url(pages[index].file);
    viewport.scrollTop = 0;
    controls();
  }
  function render(): void {
    heading.textContent = tf('scan.title', 'Xem lại chương · {count} trang', { count: pages.length });
    for (const [file, src] of urls) {
      if (!pages.some(page => page.file === file)) {
        URL.revokeObjectURL(src);
        urls.delete(file);
      }
    }
    thumbs.replaceChildren(...pages.map(({ file, flagged }, i) => {
      const thumb = button(String(i + 1));
      const picture = document.createElement('img');
      picture.alt = '';
      picture.loading = 'lazy';
      picture.src = url(file);
      thumb.prepend(picture);
      if (flagged) {
        const flag = document.createElement('small');
        flag.textContent = t('scan.flag', 'Kiểm tra');
        thumb.append(flag);
      }
      thumb.onclick = () => select(i);
      return thumb;
    }));
    select(Math.min(selected, pages.length - 1));
  }

  async function edit(operation: 'split' | 'join'): Promise<void> {
    if (busy) return;
    const { file } = pages[selected];
    const base = file.name.replace(/\.png$/i, '');
    const y = Number(cut.value);
    busy = true;
    controls();
    try {
      await image.decode();
      if (!dialog.open) return;
      if (operation === 'split') {
        if (y < 1 || y >= image.naturalHeight) throw new Error();
        const top = await copyRows(`${base}-a.png`, [image, 0, y]);
        if (!dialog.open) return;
        const bottom = await copyRows(`${base}-b.png`, [image, y, image.naturalHeight - y]);
        pages.splice(selected, 1, { file: top, flagged: false }, { file: bottom, flagged: false });
      } else {
        const next = document.createElement('img');
        next.src = url(pages[selected + 1].file);
        await next.decode();
        if (!dialog.open) return;
        if (image.naturalWidth !== next.naturalWidth) throw new Error();
        const joined = await copyRows(`${base}-joined.png`, [image, 0, image.naturalHeight], [next, 0, next.naturalHeight]);
        pages.splice(selected, 2, { file: joined, flagged: false });
      }
      busy = false;
      if (dialog.open) render();
    } catch {
      busy = false;
      controls();
      notice.textContent = t('scan.editFailed', 'Không thể sửa trang. Kiểm tra kích thước ảnh. Chỉ ghép được các trang cùng chiều rộng.');
    }
  }
  split.onclick = () => edit('split');
  join.onclick = () => edit('join');
  remove.onclick = () => { pages.splice(selected, 1); render(); };
  reset.onclick = () => { pages = original.slice(); render(); };
  return new Promise<ImportChoice | undefined>(resolve => {
    cancel.onclick = () => dialog.close();
    accept.onclick = () => dialog.close('import');
    dialog.onclose = () => resolve(dialog.returnValue === 'import'
      ? { files: pages.map(page => page.file), translate: optIn.checked } : undefined);
    document.body.append(dialog);
    dialog.showModal();
    render();
  }).finally(() => {
    dialog.remove();
    for (const src of urls.values()) URL.revokeObjectURL(src);
  });
}
