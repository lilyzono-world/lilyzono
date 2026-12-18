import { renderPage } from '../local-typeset/lettering.js';
import { blobToJpegPage, buildPdfFromJpegs, type PdfJpegPage } from '../local-typeset/pdf-export.js';
import { writePsd } from '../local-typeset/psd.js';
import { editorCore } from '../local-typeset/wasm.js';
import { createRawChapterArchive, streamNestedArchive, streamRawChapterArchive, type ChapterArchiveEntry } from '../raw/archive.js';
import type { PageState, PsdExportLayer } from '../types/domain.js';
import type { BatchChapter } from './batch-queue.js';

export type BatchFormat = 'png' | 'cbz' | 'pdf' | 'psd';

// Keep ZIP exports well below the ZIP32 / browser-memory ceiling. Large batches can be exported by chapter.
const MAX_ZIP_BYTES = 512 * 1024 * 1024;
export class StudioBatchExportLimit extends Error {}

function pack(entries: ChapterArchiveEntry[], signal?: AbortSignal): Promise<Blob> {
  if (entries.reduce((size, entry) => size + entry.image.size, 0) > MAX_ZIP_BYTES) {
    throw new StudioBatchExportLimit();
  }
  return createRawChapterArchive(entries, signal);
}

function safeName(chapter: BatchChapter): string {
  // The existing archive writer does not mark member names as UTF-8. Use portable ASCII names.
  const slug = chapter.label.normalize('NFKD').replace(/\p{M}+/gu, '').replace(/[đĐ]/g, 'd')
    .replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 80);
  return `${String(chapter.id).padStart(3, '0')}-${slug || 'chapter'}`;
}

function releaseLayers(layers: readonly PsdExportLayer[]): void {
  for (const layer of layers) {
    if (layer.canvas) layer.canvas.width = layer.canvas.height = 0;
    if (layer.children) releaseLayers(layer.children);
  }
}

/** Render the same layered data as Studio's PSD export, without mounting interactive editors. */
async function layeredPage(page: PageState): Promise<Blob> {
  const { preview, children = [] } = await renderPage({ ...page, paintLayer: page.paint }, page.font, true);
  try {
    return await writePsd(preview, children);
  } finally {
    preview.width = preview.height = 0;
    releaseLayers(children);
  }
}

type Progress = (done: number, total: number) => void;

function planExport(chapters: readonly BatchChapter[], format: BatchFormat) {
  const completed = chapters.flatMap(row => row.status === 'completed' && row.result?.length ? [
    { name: safeName(row), pages: row.result },
  ] : []);
  if (!completed.length) throw new Error('No completed chapters');
  const pageCount = completed.reduce((sum, chapter) => sum + chapter.pages.length, 0);
  const single = completed.length === 1;
  const name = single ? completed[0].name : 'lilyzono-batch';
  const filename = single && (format === 'pdf' || format === 'cbz') ? `${name}.${format}` : `${name}-${format}.zip`;
  return { completed, format, pageCount, filename, single, nested: !single && format === 'cbz' };
}

/** A single CBZ is already a ZIP of PNG pages; only a multi-chapter CBZ needs inner archives. */
async function* batchEntries(
  { completed, format, pageCount, single, nested }: ReturnType<typeof planExport>, progress: Progress, signal?: AbortSignal,
): AsyncGenerator<ChapterArchiveEntry> {
  let packedBytes = 0;
  let done = 0;
  progress(done, pageCount);
  function entry(filename: string, image: Blob): ChapterArchiveEntry {
    packedBytes += image.size;
    if (packedBytes > MAX_ZIP_BYTES) throw new StudioBatchExportLimit();
    return { filename, image };
  }
  for (const { name, pages } of completed) {
    signal?.throwIfAborted();
    if (format === 'pdf') {
      await editorCore();
      const pdf: PdfJpegPage[] = [];
      for (const page of pages) {
        pdf.push(await blobToJpegPage(page.output!));
        progress(++done, pageCount);
      }
      const image = buildPdfFromJpegs(pdf);
      const filename = `${name}.pdf`;
      yield single ? { filename, image } : entry(filename, image);
    } else if (nested) {
      const cbz = await pack(pages.map((page, index) => ({
        filename: `${String(index + 1).padStart(3, '0')}.png`, image: page.output!,
      })), signal);
      yield entry(`${name}.cbz`, cbz);
      done += pages.length;
      progress(done, pageCount);
    } else {
      const folder = single ? '' : `${name}/`;
      const extension = format === 'psd' ? 'psd' : 'png';
      for (const [index, page] of pages.entries()) {
        signal?.throwIfAborted();
        const filename = `${folder}${String(index + 1).padStart(3, '0')}.${extension}`;
        yield entry(filename, format === 'psd' ? await layeredPage(page) : page.output!);
        progress(++done, pageCount);
      }
    }
  }
}

export async function buildStudioBatchExport(
  chapters: readonly BatchChapter[], format: BatchFormat, progress: Progress,
): Promise<{ blob: Blob; filename: string; pageCount: number }> {
  const plan = planExport(chapters, format);
  const entries: ChapterArchiveEntry[] = [];
  for await (const entry of batchEntries(plan, progress)) entries.push(entry);
  const blob = plan.single && format === 'pdf' ? entries[0].image : await pack(entries);
  return { blob, filename: plan.filename, pageCount: plan.pageCount };
}

type PickerWindow = Window & {
  showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;
};

export function canSaveStudioBatch(format: string): boolean {
  return (format === 'png' || format === 'psd' || format === 'cbz') && typeof window !== 'undefined'
    && window.isSecureContext !== false && typeof (window as PickerWindow).showSaveFilePicker === 'function'
    && typeof AbortController !== 'undefined' && typeof AbortSignal !== 'undefined'
    && typeof AbortSignal.prototype.throwIfAborted === 'function';
}

/** Call from a user gesture. Never open a download as a side effect of a failed or cancelled save. */
export async function saveStudioBatchExport(
  chapters: readonly BatchChapter[], format: BatchFormat, progress: Progress, signal: AbortSignal,
): Promise<number | undefined> {
  if (!canSaveStudioBatch(format)) throw new Error('Direct save unavailable');
  const plan = planExport(chapters, format);
  signal.throwIfAborted();
  let handle: FileSystemFileHandle;
  try {
    handle = await (window as PickerWindow).showSaveFilePicker!({ suggestedName: plan.filename });
  } catch (error) {
    if ((error as { name?: string } | null)?.name === 'AbortError') return;
    throw error;
  }
  signal.throwIfAborted();
  const file = await handle.createWritable();
  try {
    const stream = plan.nested ? streamNestedArchive : streamRawChapterArchive;
    await stream(batchEntries(plan, progress, signal), part => file.write(part), signal);
    signal.throwIfAborted();
    await file.close();
    return plan.pageCount;
  } catch (error) {
    try { await file.abort(); } catch { /* The stream may already be errored. */ }
    throw error;
  }
}
