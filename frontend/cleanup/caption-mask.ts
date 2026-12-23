import { requireOffscreen2d } from '../types/dom.js';
import { type DrawMask, type PixelBox } from '../types/domain.js';
import { wasmClampedCopy, wasmU8 } from '../types/wasm.js';
import { probeBox } from './probes.js';
import { requireEditorCore } from '../core/wasm.js';

// Intersect independent text masks; never enlarge the region allowed to change.
// Weak glyph support is left to the existing scene mask to avoid dropping text.
export function supportedCaptionAlpha(
  instance: Uint8ClampedArray,
  glyphs: Uint8ClampedArray,
): Uint8ClampedArray<ArrayBuffer> | null {
  const pixels = instance.length / 4;
  if (!pixels || instance.length !== glyphs.length) return null;
  const core = requireEditorCore();
  wasmU8(core, core.prepare_rgba(pixels), instance.length).set(instance);
  wasmU8(core, core.prepare_image_mask(pixels), glyphs.length).set(glyphs);
  const ptr = core.supported_caption_alpha(pixels);
  return ptr ? wasmClampedCopy(core, ptr, instance.length) : null;
}

// Native glyph segmentation can miss an ellipsis. Require three small isolated
// dots in a line; a lone skin mark or a connected contour is never admitted.
export function includeCaptionEllipses(
  selected: Uint8ClampedArray,
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  { left, top, right, bottom }: PixelBox,
): Uint8ClampedArray {
  const area = width * height;
  const core = requireEditorCore();
  wasmU8(core, core.prepare_rgba(area), area * 4).set(pixels);
  wasmU8(core, core.prepare_image_mask(area), area * 4).set(selected);
  const ptr = core.include_caption_ellipses(width, height, left, top, right, bottom);
  if (ptr) selected.set(wasmU8(core, ptr, selected.length));
  return selected;
}

/**
 * Recovers small isolated punctuation, underlines, or light pencil marks (such as `＝`, `！`, `…`, `゛`)
 * inside `source` that lie near an already verified text mask while ignoring artwork or panel borders.
 */
export function includeIsolatedTextMarks(
  context: OffscreenCanvasRenderingContext2D,
  source: PixelBox,
  box: PixelBox,
  drawMask: DrawMask,
  panel?: PixelBox | null,
  lightInk = false,
): { box: PixelBox; drawMask: DrawMask } {
  const probe = probeBox('text_marks_probe', context.canvas, source, box, ...(panel ? [panel] : []));
  if (!probe) return { box, drawMask };
  const w = probe.right - probe.left;
  const h = probe.bottom - probe.top;
  const maskCanvas = new OffscreenCanvas(w, h);
  const maskCtx = requireOffscreen2d(maskCanvas, { willReadFrequently: true });
  maskCtx.translate(-probe.left, -probe.top);
  drawMask(maskCtx);
  const maskImg = maskCtx.getImageData(0, 0, w, h);
  const alpha = maskImg.data;
  const pixels = context.getImageData(probe.left, probe.top, w, h).data;
  const area = w * h;
  const core = requireEditorCore();
  wasmU8(core, core.prepare_rgba(area), pixels.length).set(pixels);
  wasmU8(core, core.prepare_image_mask(area), alpha.length).set(alpha);
  const ptr = core.include_isolated_text_marks(
    w,
    h,
    source.left - probe.left,
    source.top - probe.top,
    source.right - probe.left,
    source.bottom - probe.top,
    lightInk,
  );
  if (!ptr) return { box, drawMask };
  alpha.set(wasmU8(core, ptr, alpha.length));
  maskCtx.putImageData(maskImg, 0, 0);
  return { box: probe, drawMask: target => target.drawImage(maskCanvas, probe.left, probe.top) };
}
