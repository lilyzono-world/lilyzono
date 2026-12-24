import { pictureBlob } from '../core/picture-blob.js';
import { tf } from '../i18n.js';
import { requireOffscreen2d } from '../types/dom.js';
import type { EditorCoreExports } from '../types/wasm.js';
import { wasmF64, wasmU8 } from '../types/wasm.js';
import { editorCore } from '../core/wasm.js';

const BAND_ROWS = 512;

export interface SplitStrips {
  files: File[];
  /** Long images that were cut into pages. */
  strips: number;
  /** Cuts that found no gap and cross artwork. */
  rough: number;
}

/** The size from the file's header, without decoding the picture. Studio reports an unreadable one when it opens it. */
async function imageSize(file: File): Promise<{ width: number; height: number } | undefined> {
  const url = URL.createObjectURL(file);
  try {
    return await new Promise(resolve => {
      const image = new Image();
      image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
      image.onerror = () => resolve(undefined);
      image.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

function rows(context: OffscreenCanvasRenderingContext2D, bitmap: ImageBitmap, top: number, height: number): void {
  context.canvas.height = height;
  context.drawImage(bitmap, 0, top, bitmap.width, height, 0, 0, bitmap.width, height);
}

/** Cuts one strip where the core says, copying whole rows: stacked again, the pages are the strip. */
async function splitStrip(core: EditorCoreExports, file: File): Promise<{ pages: File[]; rough: number }> {
  const failed = () => new Error(tf('dyn.strip.failed', 'Không tách được dải ảnh dài {name}. Hãy cắt ảnh thành từng trang rồi thêm lại.', { name: file.name }));
  const bitmap = await createImageBitmap(file).catch(() => { throw failed(); });
  try {
    const { width, height } = bitmap;
    const context = requireOffscreen2d(new OffscreenCanvas(width, 1), { willReadFrequently: true });
    // The core holds one strip and one band at a time, so nothing may wait between here and the cuts.
    if (!core.strip_begin(width, height)) throw failed();
    for (let top = 0; top < height; top += BAND_ROWS) {
      const count = Math.min(BAND_ROWS, height - top);
      rows(context, bitmap, top, count);
      const { data } = context.getImageData(0, 0, width, count);
      wasmU8(core, core.prepare_rgba(width * count), data.length).set(data);
      if (!core.strip_rows()) throw failed();
    }
    const count = core.strip_cuts();
    const cuts = wasmF64(core, core.numbers_ptr(), count * 2).slice();
    const name = file.name.replace(/\.[^.]*$/, '');
    const digits = String(count + 1).length;
    const pages: File[] = [];
    let rough = 0;
    for (let i = 0, top = 0; i <= count; i++) {
      const bottom = i < count ? cuts[i * 2] : height;
      if (i < count && !cuts[i * 2 + 1]) rough++;
      rows(context, bitmap, top, bottom - top);
      const page = await pictureBlob(context.canvas);
      pages.push(new File([page], `${name}-${String(i + 1).padStart(digits, '0')}.png`, { type: 'image/png' }));
      top = bottom;
    }
    return { pages, rough };
  } finally {
    bitmap.close();
  }
}

/** Replaces every long webtoon strip with its pages, in place. Other images stay as they are. */
export async function splitLongStrips(files: readonly File[], progress: (message: string) => void): Promise<SplitStrips> {
  const core = await editorCore();
  const sizes = await Promise.all(files.map(imageSize));
  const result: SplitStrips = { files: [], strips: 0, rough: 0 };
  for (const [index, file] of files.entries()) {
    const size = sizes[index];
    if (!size || !core.strip_begin(size.width, size.height)) {
      result.files.push(file);
      continue;
    }
    progress(tf('dyn.strip.splitting', 'Đang tách dải ảnh dài {name}…', { name: file.name }));
    const { pages, rough } = await splitStrip(core, file);
    result.files.push(...pages);
    result.strips++;
    result.rough += rough;
  }
  return result;
}
