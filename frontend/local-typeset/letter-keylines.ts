import { requireOffscreen2d } from '../types/dom.js';
import { asPixelBox, type DrawMask, type PixelBox } from '../types/domain.js';
import { wasmU8 } from '../types/wasm.js';
import { requireEditorCore } from './wasm.js';

// Complete isolated light keylines around confirmed lettering. A connected
// patch reaching the probe edge belongs to the surrounding paper/artwork.
export function completeLetterKeylines(
  context: OffscreenCanvasRenderingContext2D,
  source: PixelBox,
  box: PixelBox,
  drawMask: DrawMask,
): { box: PixelBox; drawMask: DrawMask } {
  // Large outlined captions need their white backing removed too. The pixel
  // component checks below still reject paper connected to the probe edge.
  const padding = Math.max(10, Math.min(24,
    Math.round(Math.min(source.right - source.left, source.bottom - source.top) * 0.15)));
  const expanded = asPixelBox({
    left: Math.max(0, box.left - padding),
    top: Math.max(0, box.top - padding),
    right: Math.min(context.canvas.width, box.right + padding),
    bottom: Math.min(context.canvas.height, box.bottom + padding),
  });
  const { left, top, right, bottom } = expanded;
  const w = right - left, h = bottom - top;
  const area = w * h;
  if (area > 500000 || w < 10 || h < 10) return { box, drawMask };
  const target = new OffscreenCanvas(w, h);
  const ctx = requireOffscreen2d(target);
  ctx.translate(-left, -top);
  drawMask(ctx);
  const alpha = ctx.getImageData(0, 0, w, h);
  const pixels = context.getImageData(left, top, w, h).data;
  const core = requireEditorCore();
  wasmU8(core, core.prepare_rgba(area), pixels.length).set(pixels);
  wasmU8(core, core.prepare_image_mask(area), alpha.data.length).set(alpha.data);
  const ptr = core.complete_letter_keylines(
    w,
    h,
    source.left - left,
    source.top - top,
    source.right - left,
    source.bottom - top,
  );
  if (!ptr) return { box, drawMask };
  alpha.data.set(wasmU8(core, ptr, alpha.data.length));
  ctx.putImageData(alpha, 0, 0);
  return { box: expanded, drawMask: out => out.drawImage(target, left, top) };
}
