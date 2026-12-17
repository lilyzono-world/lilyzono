import { koharuLayout } from './translation/koharu-layout.js';
import { requireOffscreen2d } from './types/dom.js';
import { editorCore, pageJson } from './local-typeset/wasm.js';
import { balanceMangaVi } from './local-typeset/manga-vi.js';
import { PageJsonOp } from './types/wasm.js';
import type { PageJsonContract } from './types/wasm.js';
import type { DetectedLayoutEntry, ProgressCallback } from './types/domain.js';

export type { DetectedLayoutEntry, DialogueEntry, BlockRaster, PixelBox } from './types/domain.js';
export { balanceMangaVi };
export { preferredGpuAdapter, isNvidia } from './translation/gpu-device.js';
export { HIGHRES_SIDE, HIGHRES_THRESHOLDS } from './translation/highres-processing.js';

export interface Options {
  cpuOnly?: boolean;
  rtl?: boolean;
  keepScreentone?: boolean;
  onProgress?: ProgressCallback;
}

/** HighRes returns normalized geometry and PNG alpha masks, not recognized strings. */
export function detect(image: Blob, options: Options = {}): Promise<DetectedLayoutEntry[]> {
  return koharuLayout(image, options.rtl ?? true, options.onProgress ?? (() => {}), options.cpuOnly);
}

/** Combine only the caller-selected blocks at native resolution. */
export async function makeMask(image: Blob, entries: readonly DetectedLayoutEntry[]): Promise<Blob> {
  const bitmap = await createImageBitmap(image);
  const { width, height } = bitmap;
  bitmap.close();
  const canvas = new OffscreenCanvas(width, height);
  try {
    const ctx = requireOffscreen2d(canvas);
    for (const { layoutMask } of entries) {
      if (!layoutMask) continue;
      const { box, blob } = layoutMask;
      const mask = await createImageBitmap(blob);
      try {
        if (box.left < 0 || box.top < 0 || box.right > width || box.bottom > height ||
            box.right - box.left !== mask.width || box.bottom - box.top !== mask.height) {
          throw new RangeError('The mask does not match the input image.');
        }
        ctx.drawImage(mask, box.left, box.top);
      } finally { mask.close(); }
    }
    return await canvas.convertToBlob({ type: 'image/png' });
  } finally { canvas.width = canvas.height = 0; }
}

/** The mask must be page-sized and transparent outside selected ink. */
export function restore(image: Blob, mask: Blob, options: Options = {}): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(`/assets/restore-worker.js?v=${__HASH_RESTORE_WORKER__}`, { type: 'module' });
    const stop = (error: unknown) => { worker.terminate(); reject(error); };
    worker.onerror = event => stop(new Error(event.message || 'Restoration worker failed.'));
    worker.onmessageerror = () => stop(new Error('Invalid restoration response.'));
    worker.onmessage = ({ data }) => {
      if (data.progress !== undefined) {
        try { options.onProgress?.(data.progress); } catch (error) { stop(error); }
        return;
      }
      if (!(data.result instanceof Blob)) return stop(new Error(data.error || 'Missing restored image.'));
      worker.terminate();
      resolve(data.result);
    };
    try {
      worker.postMessage({ image, mask, cpuOnly: options.cpuOnly ?? false, keepScreentone: options.keepScreentone ?? true });
    } catch (error) { stop(error); }
  });
}

/** Standalone lettering interface. The caller supplies translations and font metrics. */
export async function layout(input: PageJsonContract[2]['req'], measure: (line: string, px: number, index: number) => number) {
  const result = pageJson(await editorCore(), PageJsonOp.LAYOUT, input, measure);
  for (const [i, pos] of result.positions.entries()) {
    const entry = input.entries[pos.index];
    if (input.language !== 'vi' || !entry.style?.mangaVi || !pos.rowWidths || pos.align !== 'center' ||
        entry.style.vertical || entry.style.rotate || entry.style.curve) continue;
    pos.lines = balanceMangaVi(entry.translation, pos.lines, line => measure(line, pos.size, pos.index), pos.box.width, pos.rowWidths);
    if (result.layers[i]) result.layers[i].text.text = pos.lines.join('\n');
  }
  return result;
}
