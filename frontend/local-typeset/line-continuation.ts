import { requireOffscreen2d } from '../types/dom.js';
import { type DrawMask, type PixelBox } from '../types/domain.js';
import { wasmU8 } from '../types/wasm.js';
import { requireEditorCore } from './wasm.js';

const MAX_GAP = 144;

/** Continue speed lines through large glyph masks when visible strokes agree on both sides. */
export function restoreParallelLines(
  source: OffscreenCanvasRenderingContext2D,
  target: OffscreenCanvasRenderingContext2D,
  box: PixelBox,
  drawMask: DrawMask,
): void {
  const { width, height } = source.canvas;
  const left = Math.max(0, box.left - MAX_GAP);
  const top = Math.max(0, box.top - MAX_GAP);
  const w = Math.min(width, box.right + MAX_GAP) - left;
  const h = Math.min(height, box.bottom + MAX_GAP) - top;
  const area = w * h;
  if (w <= 0 || h <= 0) return;

  const original = source.getImageData(left, top, w, h).data;
  const output = target.getImageData(left, top, w, h);
  const alpha = requireOffscreen2d(new OffscreenCanvas(w, h));
  alpha.translate(-left, -top);
  drawMask(alpha);
  const mask = alpha.getImageData(0, 0, w, h).data;

  const core = requireEditorCore();
  wasmU8(core, core.cleanup_prepare_rgba(area), original.length).set(original);
  wasmU8(core, core.cleanup_prepare_alt_rgba(area), output.data.length).set(output.data);
  wasmU8(core, core.cleanup_prepare_mask(area), mask.length).set(mask);
  const ptr = core.cleanup_restore_parallel_lines(
    w,
    h,
    box.left - left,
    box.top - top,
    box.right - left,
    box.bottom - top,
  );
  if (ptr) {
    output.data.set(wasmU8(core, ptr, output.data.length));
    target.putImageData(output, left, top);
  }
  alpha.canvas.width = alpha.canvas.height = 0;
}
