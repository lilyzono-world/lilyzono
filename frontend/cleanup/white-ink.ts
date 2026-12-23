import { requireOffscreen2d } from '../types/dom.js';
import { type DrawMask, type PixelBox } from '../types/domain.js';
import { wasmU8 } from '../types/wasm.js';
import { requireEditorCore } from '../core/wasm.js';

// Suppress dark screentone dots before looking for light lettering.
// This image is used for recognition only; redraw always uses the original.
export function whiteInkView(image: OffscreenCanvas): OffscreenCanvas {
  const canvas = new OffscreenCanvas(image.width, image.height);
  const context = requireOffscreen2d(canvas, { willReadFrequently: true });
  context.filter = `blur(${Math.max(0.65, Math.max(image.width, image.height) / 1600)}px)`;
  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
  const core = requireEditorCore();
  const area = canvas.width * canvas.height;
  wasmU8(core, core.prepare_rgba(area), pixels.data.length).set(pixels.data);
  pixels.data.set(wasmU8(core, core.white_ink_threshold(area), pixels.data.length));
  context.putImageData(pixels, 0, 0);
  return canvas;
}

export function whiteLetterMask(
  view: OffscreenCanvas,
  box: PixelBox,
  anchor?: DrawMask | null,
): DrawMask | null {
  const { left, top, right, bottom } = box;
  const w = right - left, h = bottom - top;
  const area = w * h;
  const core = requireEditorCore();
  if (!core.white_letters_fit(w, h)) return null;
  const data = requireOffscreen2d(view).getImageData(left, top, w, h).data;
  wasmU8(core, core.prepare_rgba(area), data.length).set(data);
  if (anchor) {
    const probe = new OffscreenCanvas(w, h);
    const ctx = requireOffscreen2d(probe);
    ctx.translate(-left, -top);
    anchor(ctx);
    const alpha = ctx.getImageData(0, 0, w, h).data;
    wasmU8(core, core.prepare_image_mask(area), alpha.length).set(alpha);
  }
  const ptr = core.white_letter_mask(w, h, Boolean(anchor));
  if (!ptr) return null;
  const canvas = new OffscreenCanvas(w, h);
  const ctx = requireOffscreen2d(canvas);
  const mask = ctx.createImageData(w, h);
  mask.data.set(wasmU8(core, ptr, area * 4));
  ctx.putImageData(mask, 0, 0);
  return target => target.drawImage(canvas, left, top);
}
