import { pictureBlob } from '../core/picture-blob.js';
import type { DialogueEntry } from '../types/domain.js';
import { wasmU8 } from '../types/wasm.js';
import { editorCore } from '../core/wasm.js';
import { pixelBox } from '../core/geometry.js';

// Both uploads and the operation must be synchronous: the tile is shared.
export async function shiftedFrame(previous: ImageData, current: ImageData): Promise<number | null> {
  const { width, height } = current;
  if (previous.width !== width || previous.height !== height) return null;
  const core = await editorCore();
  wasmU8(core, core.prepare_rgba(width * height), previous.data.length).set(previous.data);
  wasmU8(core, core.prepare_image_mask(width * height), current.data.length).set(current.data);
  const offset = core.live_displacement(width, height);
  return offset === -2147483648 ? null : offset;
}

/** A temporary transparent layer, never written back to a project. */
export async function fastPaper(image: Blob, entries: DialogueEntry[]): Promise<Blob> {
  const bitmap = await createImageBitmap(image);
  try {
    const { width, height } = bitmap;
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0);
    const pixels = ctx.getImageData(0, 0, width, height);
    const boxes = entries.map(entry => pixelBox(entry.source, width, height));
    const core = await editorCore();
    wasmU8(core, core.prepare_rgba(width * height), pixels.data.length).set(pixels.data);
    const mask = core.prepare_image_mask(width * height);
    wasmU8(core, mask, pixels.data.length).fill(0);
    for (const { left, top, right, bottom } of boxes) {
      core.live_paper(width, height, left, top, right, bottom);
    }
    pixels.data.set(wasmU8(core, mask, pixels.data.length));
    ctx.putImageData(pixels, 0, 0);
    return await pictureBlob(canvas);
  } finally { bitmap.close(); }
}
