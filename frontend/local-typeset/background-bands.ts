import { requireOffscreen2d } from '../types/dom.js';
import { type DrawMask, type PixelBox } from '../types/domain.js';
import { wasmClampedCopy, wasmU8 } from '../types/wasm.js';
import { requireEditorCore } from './wasm.js';

// Restore straight background bands (horizontal or vertical speedlines) only when
// both visible sides agree. Everything else stays with LaMa.
export function continueBackgroundBands(
  original: Uint8ClampedArray,
  painted: Uint8ClampedArray,
  mask: Uint8ClampedArray,
  width: number,
  height: number,
): Uint8ClampedArray {
  const area = width * height;
  const len = area * 4;
  if (!area || original.length !== len || painted.length !== len || mask.length !== len) {
    return painted.slice();
  }
  const core = requireEditorCore();
  const rgbaPtr = core.prepare_rgba(area * 2);
  wasmU8(core, rgbaPtr, len).set(original);
  wasmU8(core, rgbaPtr + len, len).set(painted);
  wasmU8(core, core.prepare_image_mask(area), len).set(mask);
  const ptr = core.continue_background_bands(width, height);
  return ptr ? wasmClampedCopy(core, ptr, len) : painted.slice();
}

export function restoreBackgroundBands(
  original: OffscreenCanvasRenderingContext2D,
  target: OffscreenCanvasRenderingContext2D,
  region: { source?: PixelBox; box: PixelBox; drawMask: DrawMask },
): void {
  const { source, box, drawMask } = region;
  if (
    !source ||
    Math.max(source.right - source.left, source.bottom - source.top) > 420 ||
    Math.min(source.right - source.left, source.bottom - source.top) > 120
  ) {
    return;
  }
  const left = Math.max(0, box.left - 8);
  const top = Math.max(0, box.top - 8);
  const right = Math.min(original.canvas.width, box.right + 8);
  const bottom = Math.min(original.canvas.height, box.bottom + 8);
  const w = right - left, h = bottom - top;
  const alpha = requireOffscreen2d(new OffscreenCanvas(w, h));
  alpha.translate(-left, -top);
  drawMask(alpha);
  const mask = alpha.getImageData(0, 0, w, h).data;
  const before = original.getImageData(left, top, w, h).data;
  const after = target.getImageData(left, top, w, h);
  after.data.set(continueBackgroundBands(before, after.data, mask, w, h));
  target.putImageData(after, left, top);
}
