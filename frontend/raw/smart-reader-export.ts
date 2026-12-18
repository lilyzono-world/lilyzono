import { trackFeatureUse, trackUsage } from '../analytics.js';
import { addPagePaint } from '../local-typeset/lettering.js';
import { blobToJpegPage, buildPdfFromJpegs } from '../local-typeset/pdf-export.js';
import { download } from '../local-typeset/session.js';
import { editorCore } from '../local-typeset/wasm.js';
import type { PageState, ProgressCallback } from '../types/domain.js';
import { createRawChapterArchive, streamRawChapterArchive } from './archive.js';
import { readerText } from './smart-reader.js';

/** The normal typesetting session appends in processing order, which can differ from reading order. */
export async function downloadReaderPages(
  pages: readonly PageState[], name: string, kind: 'cbz' | 'pdf', progress: ProgressCallback,
  destination?: FileSystemFileHandle,
): Promise<number> {
  const files: { filename: string; image: Blob }[] = [];
  const jpegs: Awaited<ReturnType<typeof blobToJpegPage>>[] = [];
  for (const page of pages) {
    if (!page.output) continue;
    const n = files.length + jpegs.length + 1;
    progress(readerText(`Đang xuất ${n}/${pages.length}…`, `Exporting ${n}/${pages.length}…`));
    let image = page.output;
    if (page.paint) {
      const painted = await addPagePaint(image, page.paint);
      try {
        image = await new Promise<Blob>((resolve, reject) => painted.toBlob(blob => {
          if (blob) resolve(blob);
          else reject(new Error(readerText('Không tạo được ảnh PNG.', 'Could not create the PNG.')));
        }, 'image/png'));
      } finally {
        painted.width = painted.height = 0;
      }
    }
    if (kind === 'pdf') jpegs.push(await blobToJpegPage(image));
    else files.push({ filename: `${String((page.index ?? n - 1) + 1).padStart(3, '0')}.png`, image });
  }
  const count = files.length + jpegs.length;
  if (!count) return 0;
  const label = name.trim().replace(/[\\/:*?"<>|]+/g, '_').replace(/\.(?:cbz|zip|pdf)$/i, '').slice(0, 120) || 'lilyzono-chapter';
  if (destination && kind === 'cbz') {
    const stream = await destination.createWritable();
    try {
      await streamRawChapterArchive(files, part => stream.write(part));
      await stream.close();
    } catch (error) {
      await stream.abort().catch(() => {});
      throw error;
    }
  } else {
    if (kind === 'pdf') await editorCore();
    download(kind === 'pdf' ? buildPdfFromJpegs(jpegs) : await createRawChapterArchive(files), `${label}.${kind}`);
  }
  trackFeatureUse(kind === 'pdf' ? 'export_pdf' : 'reader_export_cbz');
  trackUsage('export', { surface: 'reader', format: kind, page_count: count });
  return count;
}
