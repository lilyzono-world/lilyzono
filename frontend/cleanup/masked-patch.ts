import { requireOffscreen2d } from '../types/dom.js';
import { type DrawMask, type PixelBox } from '../types/domain.js';
import { wasmU8 } from '../types/wasm.js';
import { requireEditorCore } from '../core/wasm.js';

// The inference window provides context only. Only the authorized lettering
// alpha is composited back, including holes between separate strokes.
export function maskedPatch(box: PixelBox, drawMask: DrawMask, paint: DrawMask): DrawMask {
  const { left, top, right, bottom } = box;
  const width = right - left, height = bottom - top;
  const patch = new OffscreenCanvas(width, height);
  const context = requireOffscreen2d(patch);
  context.translate(-left, -top);
  paint(context);
  // A mask may draw multiple glyphs/crops. Build their union before applying
  // destination-in once; applying it per draw would intersect the glyphs.
  const mask = new OffscreenCanvas(width, height);
  const alpha = requireOffscreen2d(mask, { willReadFrequently: true });
  alpha.translate(-left, -top);
  drawMask(alpha);
  // Enforce strict binary alpha so upscaled/antialiased masks never bleed outside.
  const maskData = alpha.getImageData(0, 0, width, height);
  const core = requireEditorCore();
  wasmU8(core, core.prepare_rgba(width * height), maskData.data.length).set(maskData.data);
  maskData.data.set(wasmU8(core, core.binary_alpha(), maskData.data.length));
  alpha.putImageData(maskData, 0, 0);
  context.globalCompositeOperation = 'destination-in';
  context.drawImage(mask, left, top);
  return target => target.drawImage(patch, left, top);
}
