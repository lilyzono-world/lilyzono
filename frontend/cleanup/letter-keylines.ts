import { requireOffscreen2d } from '../types/dom.js';
import { type DrawMask, type PixelBox } from '../types/domain.js';
import { wasmU8 } from '../types/wasm.js';
import { probeBox } from './probes.js';
import { requireEditorCore } from '../core/wasm.js';

// Complete isolated light keylines around confirmed lettering. A connected
// patch reaching the probe edge belongs to the surrounding paper/artwork.
export function completeLetterKeylines(
  context: OffscreenCanvasRenderingContext2D,
  source: PixelBox,
  box: PixelBox,
  drawMask: DrawMask,
): { box: PixelBox; drawMask: DrawMask } {
  const expanded = probeBox('keylines_probe', context.canvas, source, box);
  if (!expanded) return { box, drawMask };
  const { left, top, right, bottom } = expanded;
  const w = right - left, h = bottom - top;
  const area = w * h;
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
