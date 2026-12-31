import { pageJson, requireEditorCore } from '../core/wasm.js';
import { ProjectJsonOp } from '../types/wasm-project.js';
import { renderPage } from '../lettering/lettering.js';
import { blobToJpegPage, buildPdfFromJpegs, type PdfJpegPage } from '../project/pdf-export.js';
import { writePsd } from '../project/psd.js';
import { createRawChapterArchive, type ChapterArchiveEntry } from '../project/archive.js';
import { pageExportStems, saveFolder } from '../project/save-folder.js';
import type { PageState, PsdExportLayer } from '../types/domain.js';
import type { BatchChapter } from './batch-queue.js';

export type BatchFormat = 'png' | 'cbz' | 'pdf' | 'psd';

// A CBZ is packed in memory and must stay well below the 4 GiB its format allows.
const MAX_CBZ_BYTES = 512 * 1024 * 1024;
export class StudioBatchExportLimit extends Error {}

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

/** One finished chapter with the names of its pages, all usable as file names. */
interface FinishedChapter {
  name: string;
  pages: readonly PageState[];
  pageNames: readonly string[];
}

function finishedChapters(chapters: readonly BatchChapter[], format: BatchFormat): FinishedChapter[] {
  return chapters.flatMap(row => {
    if (!row.result?.length) return [];
    const sources = row.result.map(page => page.image.name);
    const names = pageJson(requireEditorCore(), ProjectJsonOp.BATCH_NAMES, {
      id: row.id, label: row.label, pages: format === 'cbz' ? sources : [],
    });
    const pageNames = format === 'png' || format === 'psd' ? pageExportStems(sources) : names.pages;
    return [{ name: names.chapter, pages: row.result, pageNames }];
  });
}

/** PNG and PSD: a file for each page, in a folder for each chapter when there are several. PDF and CBZ: a file for each chapter. */
async function* batchFiles(
  chapters: readonly FinishedChapter[], format: BatchFormat, progress: Progress, signal: AbortSignal,
): AsyncGenerator<ChapterArchiveEntry> {
  const total = chapters.reduce((sum, chapter) => sum + chapter.pages.length, 0);
  let done = 0;
  progress(done, total);
  for (const { name, pages, pageNames } of chapters) {
    signal.throwIfAborted();
    if (format === 'pdf') {
      const pdf: PdfJpegPage[] = [];
      for (const page of pages) {
        signal.throwIfAborted();
        pdf.push(await blobToJpegPage(page.output!));
        progress(++done, total);
      }
      yield { filename: `${name}.pdf`, image: buildPdfFromJpegs(pdf) };
    } else if (format === 'cbz') {
      const entries = pages.map((page, index) => ({ filename: `${pageNames[index]}.png`, image: page.output! }));
      if (entries.reduce((size, entry) => size + entry.image.size, 0) > MAX_CBZ_BYTES) throw new StudioBatchExportLimit();
      yield { filename: `${name}.cbz`, image: await createRawChapterArchive(entries, signal) };
      progress(done += pages.length, total);
    } else {
      const folder = chapters.length === 1 ? '' : `${name}/`;
      for (const [index, page] of pages.entries()) {
        signal.throwIfAborted();
        yield {
          filename: `${folder}${pageNames[index]}.${format}`,
          image: format === 'psd' ? await layeredPage(page) : page.output!,
        };
        progress(++done, total);
      }
    }
  }
}

/** Saves the finished chapters and returns the folder they are in, or undefined when the user chose no place. */
export async function saveStudioBatch(
  rows: readonly BatchChapter[], format: BatchFormat, ask: boolean, progress: Progress, signal: AbortSignal,
): Promise<string | undefined> {
  const chapters = finishedChapters(rows, format);
  if (!chapters.length) throw new Error('No finished pages');
  const single = chapters.length === 1;
  // One PDF or CBZ needs no folder of its own.
  const name = single && (format === 'pdf' || format === 'cbz') ? undefined
    : `${single ? chapters[0].name : 'lilyzono-batch'}-${format}`;
  return saveFolder(batchFiles(chapters, format, progress, signal), { name, ask, signal });
}
