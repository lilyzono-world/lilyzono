import { createRawChapterArchive, streamRawChapterArchive, type ChapterArchiveEntry } from './archive.js';
import { CHAPTER_IMAGE_TYPES, RAW_MAX_PAGES, type RawChapterPageEntry } from './images.js';
import { download } from '../local-typeset/session.js';
import { readerText } from './smart-reader.js';
import { downloadReaderPages } from './smart-reader-export.js';
import { onUiLanguageChange } from '../i18n.js';
import type { PageState } from '../types/domain.js';

// Paths in an imported archive never become paths in an exported CBZ. Keep the
// original blobs (especially lossless scans), in exact reading order.
export function originalFiles(entries: readonly RawChapterPageEntry[]): ChapterArchiveEntry[] {
  if (!entries.length || entries.length > RAW_MAX_PAGES) throw new Error('Missing chapter');
  return entries.map(({ image, filename }, index) => {
    const ext = Object.entries(CHAPTER_IMAGE_TYPES).find(([, type]) => type === image.type)?.[0]
      ?? filename.match(/\.(jpe?g|png|gif|webp|avif)$/i)?.[1].toLowerCase();
    if (!ext || !image.size) throw new Error('Missing page');
    return { filename: `${String(index + 1).padStart(3, '0')}.${ext}`, image };
  });
}

export function cbzName(title: string, version: string): string {
  const base = title.replace(/[\u0000-\u001f\\/:*?"<>|\u202a-\u202e\u2066-\u2069]+/g, '_')
    .trim().replace(/\.(?:cbz|zip|pdf)$/i, '').slice(0, 110).replace(/[. ]+$/, '') || 'Lilyzono';
  return `${base} - ${version}.cbz`;
}

type Picker = (options: { suggestedName: string; id: string }) => Promise<FileSystemFileHandle>;
type Original = { title: string; entries: RawChapterPageEntry[] };

export async function saveOriginalCbz(
  load: () => Promise<Original | undefined>, title: string, picker?: Picker,
): Promise<boolean> {
  const label = readerText('Bản gốc', 'Original');
  // A file picker must open in the click turn. Never fall back to a download
  // after the user cancels or denies permission.
  const handle = picker ? await picker({ suggestedName: cbzName(title, label), id: 'lilyzono-reader' }) : undefined;
  const data = await load();
  if (!data) throw new Error('Missing source');
  const entries = originalFiles(data.entries);
  if (handle) {
    const writable = await handle.createWritable();
    try {
      await streamRawChapterArchive(entries, part => writable.write(part));
      await writable.close();
    } catch (error) {
      await writable.abort().catch(() => {});
      throw error;
    }
  } else {
    download(await createRawChapterArchive(entries), cbzName(data.title, label));
  }
  return Boolean(handle);
}

export function setupReaderFiles(opts: {
  currentId: () => string | undefined;
  label: (id: string) => string;
  original: (id: string) => Promise<Original | undefined>;
  translated: () => Promise<PageState[]>;
  busy: () => boolean;
  toast: (message: string, error?: boolean) => void;
}): void {
  const host = document.getElementById('chapter-reader-extras') ?? document.getElementById('chapter-reader-controls');
  if (!host) return;
  const win = window as Window & { showSaveFilePicker?: Picker };
  const picker = window.isSecureContext !== false ? win.showSaveFilePicker?.bind(window) : undefined;
  function button(id: string) {
    const el = document.createElement('button');
    el.id = id;
    el.dataset.gaButton = id.replace(/-/g, '_');
    el.type = 'button';
    el.className = 'btn btn-ghost btn-sm';
    host!.append(el);
    return el;
  }
  const original = button('reader-save-original');
  const translated = picker ? button('reader-save-translated') : undefined;
  function labels() {
    original.textContent = readerText('CBZ gốc', 'Original CBZ');
    if (translated) translated.textContent = readerText('Lưu CBZ đã dịch…', 'Save translated CBZ…');
  }
  labels();
  onUiLanguageChange(labels);
  let exporting = false;
  async function save(id: string | undefined, processed = false) {
    if (!id || exporting || opts.busy()) {
      opts.toast(readerText('Hãy đợi tác vụ hiện tại hoàn tất.', 'Wait for the current job to finish.'), true);
      return;
    }
    exporting = original.disabled = true;
    if (translated) translated.disabled = true;
    try {
      const title = opts.label(id);
      if (processed && picker) {
        if (document.getElementById('chapter-reader-export-cbz')?.hidden) {
          opts.toast(readerText('Chưa có trang đã dịch.', 'No translated pages yet.'), true);
          return;
        }
        const handle = await picker({ id: 'lilyzono-reader', suggestedName: cbzName(title, readerText('Bản dịch', 'Translated')) });
        if (id !== opts.currentId() || opts.busy()) return;
        const pages = await opts.translated();
        const count = await downloadReaderPages(pages, title, 'cbz', message => opts.toast(message), handle);
        if (!count) throw new Error('No translated pages');
        opts.toast(readerText(`Đã lưu ${count} trang đã xử lý.`, `Saved ${count} processed pages.`));
      } else {
        const direct = await saveOriginalCbz(() => opts.original(id), title, picker);
        opts.toast(direct ? readerText('Đã lưu CBZ gốc.', 'Original CBZ saved.') : readerText('Đã bắt đầu tải CBZ gốc.', 'Original CBZ download started.'));
      }
    } catch (error) {
      if ((error as { name?: string })?.name !== 'AbortError') opts.toast(readerText(
        'Chưa lưu được CBZ. Kiểm tra quyền ghi, dung lượng và ảnh trong bộ nhớ đệm.',
        'Could not save CBZ. Check write permissions, free space and cached originals.',
      ), true);
    } finally {
      exporting = original.disabled = false;
      if (translated) translated.disabled = false;
    }
  }
  original.onclick = () => void save(opts.currentId());
  if (translated) translated.onclick = () => void save(opts.currentId(), true);
  document.addEventListener('lilyzono:export-original', event => {
    const id = (event as CustomEvent).detail?.id;
    if (typeof id === 'string') void save(id);
  });
}
