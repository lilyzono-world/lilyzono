import { type BoxBoundsTuple, type PixelBox } from '../types/domain.js';
import { wasmClampedCopy, wasmU8 } from '../types/wasm.js';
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
  const w = right - left, h = bottom - top;
  const margin = 2;
  if (left < margin || top < margin || right + margin > context.canvas.width ||
      bottom + margin > context.canvas.height || w < 6 || h < 6) return null;
  const ring = [
    context.getImageData(left - margin, top - margin, w + 2 * margin, margin).data,
    context.getImageData(left - margin, bottom, w + 2 * margin, margin).data,
    context.getImageData(left - margin, top, margin, h).data,
    context.getImageData(right, top, margin, h).data,
  ];
  const totalBytes = ring.reduce((sum, strip) => sum + strip.length, 0);
  const pixels = totalBytes / 4;
  if (!pixels) return null;
  const core = requireEditorCore();
  const ptr = core.cleanup_prepare_rgba(pixels);
  const buf = wasmU8(core, ptr, totalBytes);
  let offset = 0;
  for (const strip of ring) {
    buf.set(strip, offset);
    offset += strip.length;
  }
  const packed = core.cleanup_flat_live_balloon_color(pixels);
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
  const area = width * height;
  if (area > 160_000 || rgba.length !== area * 4 || width < 4 || height < 4 ||
      left < 2 || top < 2 || right > width - 2 || bottom > height - 2 ||
      right - left < 4 || bottom - top < 4) return null;
  const core = requireEditorCore();
  wasmU8(core, core.cleanup_prepare_rgba(area), rgba.length).set(rgba);
  const ptr = core.cleanup_white_dialogue_ink_mask(width, height, left, top, right, bottom);
  return ptr ? wasmClampedCopy(core, ptr, rgba.length) : null;
}
