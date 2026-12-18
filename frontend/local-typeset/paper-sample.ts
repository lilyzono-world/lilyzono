import { type BoxBoundsTuple, type PixelBox } from '../types/domain.js';
import { wasmClampedCopy, wasmF64, wasmU8 } from '../types/wasm.js';
import { requireEditorCore } from './wasm.js';

export function sampleAround(
  context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  { left, top, right, bottom }: PixelBox,
  margin = 4,
): { x: number; y: number; pixels: ImageData; bounds: BoxBoundsTuple } {
  const x = Math.max(0, left - margin);
  const y = Math.max(0, top - margin);
  const width = Math.min(context.canvas.width, right + margin) - x;
  const height = Math.min(context.canvas.height, bottom + margin) - y;
  return {
    x,
    y,
    pixels: context.getImageData(x, y, width, height),
    bounds: [left - x, top - y, right - x, bottom - y],
  };
}

/** Sample a two-pixel ring. Any border ink, screentone or artwork falls back to normal cleanup. */
export function flatLiveBalloonColor(
  context: Pick<OffscreenCanvasRenderingContext2D, 'canvas' | 'getImageData'>,
  { left, top, right, bottom }: PixelBox,
): string | null {
  const core = requireEditorCore();
  if (!core.mask_flat_live_balloon_rects(left, top, right, bottom, context.canvas.width, context.canvas.height)) {
    return null;
  }
  const rects = wasmF64(core, core.mask_f64_output(), 16).slice();
  const ring = [
    context.getImageData(rects[0], rects[1], rects[2], rects[3]),
    context.getImageData(rects[4], rects[5], rects[6], rects[7]),
    context.getImageData(rects[8], rects[9], rects[10], rects[11]),
    context.getImageData(rects[12], rects[13], rects[14], rects[15]),
  ];
  let totalBytes = 0;
  for (const { data } of ring) totalBytes += data.length;
  if (!totalBytes || totalBytes % 4 !== 0) return null;
  const pixels = totalBytes / 4;
  const ptr = core.mask_prepare_rgba(pixels);
  if (!ptr) return null;
  const dest = wasmU8(core, ptr, totalBytes);
  let offset = 0;
  for (const { data } of ring) {
    dest.set(data, offset);
    offset += data.length;
  }
  const packed = core.mask_flat_live_balloon_color(pixels);
  if (packed < 0) return null;
  return `rgb(${(packed >> 16) & 255}, ${(packed >> 8) & 255}, ${packed & 255})`;
}

/**
 * A tight detector box can graze an oval rim even though its lettering is on
 * white paper. Find complete ink islands in the larger balloon sample, so
 * a stroke connected to the rim or artwork is never painted as text.
 */
export function whiteDialogueInkMask(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  source: PixelBox,
): Uint8ClampedArray | null {
  const { left, top, right, bottom } = source;
  const core = requireEditorCore();
  if (!core.mask_white_dialogue_bounds_ok(rgba.length, width, height, left, top, right, bottom)) {
    return null;
  }
  const ptr = core.mask_prepare_rgba(rgba.length / 4);
  if (!ptr) return null;
  wasmU8(core, ptr, rgba.length).set(rgba);
  const outPtr = core.mask_white_dialogue_ink_mask(width, height, left, top, right, bottom);
  if (!outPtr) return null;
  return wasmClampedCopy(core, outPtr, rgba.length);
}
