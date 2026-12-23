import { type BoxBoundsTuple, type PixelBox } from '../types/domain.js';
import { wasmClampedCopy, wasmU8 } from '../types/wasm.js';
import { requireEditorCore } from '../core/wasm.js';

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
