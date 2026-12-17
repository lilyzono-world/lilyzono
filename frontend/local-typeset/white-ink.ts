import { requireOffscreen2d } from '../types/dom.js';
import { type DrawMask, type PixelBox } from '../types/domain.js';
import { wasmU8 } from '../types/wasm.js';
import { loadedEditorCore, requireEditorCore } from './wasm.js';

// Suppress dark screentone dots before looking for light lettering.
// This image is used for recognition only; redraw always uses the original.
export function whiteInkView(image: OffscreenCanvas): OffscreenCanvas {
  const canvas = new OffscreenCanvas(image.width, image.height);
  const context = requireOffscreen2d(canvas, { willReadFrequently: true });
  context.filter = `blur(${Math.max(0.65, Math.max(image.width, image.height) / 1600)}px)`;
  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
  const core = loadedEditorCore();
  const area = canvas.width * canvas.height;
  if (core && area > 0) {
    const ptr = core.prepare_rgba(area);
    if (ptr) {
      wasmU8(core, ptr, pixels.data.length).set(pixels.data);
      const outPtr = core.white_ink_threshold(area);
      if (outPtr) {
        pixels.data.set(wasmU8(core, outPtr, pixels.data.length));
        context.putImageData(pixels, 0, 0);
        return canvas;
      }
    }
  }
  for (let i = 0; i < pixels.data.length; i += 4) {
    const value = pixels.data[i] + pixels.data[i + 1] + pixels.data[i + 2] > 720 ? 0 : 255;
    pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = value;
  }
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
  if (w < 16 || h < 16 || area > 250000) return null;
  const data = requireOffscreen2d(view).getImageData(left, top, w, h).data;
  const core = requireEditorCore();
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
