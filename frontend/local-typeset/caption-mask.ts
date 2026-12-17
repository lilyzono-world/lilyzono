import { requireOffscreen2d } from '../types/dom.js';
import { asPixelBox, type DrawMask, type PixelBox, type RawBox } from '../types/domain.js';
import { wasmClampedCopy, wasmU8 } from '../types/wasm.js';
import { requireEditorCore } from './wasm.js';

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
  bounds: RawBox = { left: 0, top: 0, right: width, bottom: height },
): Uint8ClampedArray {
  if (width < 4 || height < 4) return selected;
  const area = width * height;
  const core = requireEditorCore();
  wasmU8(core, core.prepare_rgba(area), area * 4).set(pixels);
  wasmU8(core, core.prepare_image_mask(area), area * 4).set(selected);
  const ptr = core.include_caption_ellipses(
    width,
    height,
    Math.max(0, Math.ceil(bounds.left)),
    Math.max(0, Math.ceil(bounds.top)),
    Math.max(0, Math.ceil(bounds.right)),
    Math.max(0, Math.ceil(bounds.bottom)),
  );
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
  const maxW = context.canvas.width;
  const maxH = context.canvas.height;
  let left = Math.max(0, Math.min(box.left, source.left - 4));
  let top = Math.max(0, Math.min(box.top, source.top - 4));
  let right = Math.min(maxW, Math.max(box.right, source.right + 4));
  let bottom = Math.min(maxH, Math.max(box.bottom, source.bottom + 4));
  if (panel) {
    left = Math.max(left, panel.left + 1);
    top = Math.max(top, panel.top + 1);
    right = Math.min(right, panel.right - 1);
    bottom = Math.min(bottom, panel.bottom - 1);
  }
  const probe = asPixelBox({ left, top, right, bottom });
  const w = probe.right - probe.left;
  const h = probe.bottom - probe.top;
  if (w < 12 || h < 12 || w * h > 160_000 || Math.max(source.right - source.left, source.bottom - source.top) > 320) {
    return { box, drawMask };
  }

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
