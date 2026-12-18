import { type EditorCoreExports, wasmF64, wasmU8 } from '../types/wasm.js';
import { requireEditorCore } from './wasm.js';

// Mask and pixel work for cleanup. The work is done in crates/pipeline
// (cleanup module); these functions move buffers across the WASM boundary.
// All buffers are RGBA, width × height.

function load(core: EditorCoreExports, rgba: ArrayLike<number> | null, mask: ArrayLike<number>): void {
  if (rgba) wasmU8(core, core.prepare_rgba(rgba.length / 4), rgba.length).set(rgba);
  wasmU8(core, core.prepare_image_mask(mask.length / 4), mask.length).set(mask);
}

function result(core: EditorCoreExports, ptr: number, length: number): Uint8ClampedArray<ArrayBuffer> {
  if (!ptr) throw new Error('Kích thước ảnh và mask không khớp.');
  return new Uint8ClampedArray(wasmU8(core, ptr, length));
}

/** Grows the mask's alpha by `radius` px (rounded, at most 12). */
export function dilateAlphaBuffer(
  mask: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
): Uint8ClampedArray<ArrayBuffer> {
  const core = requireEditorCore();
  load(core, null, mask);
  return result(core, core.mask_dilate(width, height, radius), mask.length);
}

/** Shrinks the mask's alpha by `radius` px (rounded, at most 12). */
export function erodeAlphaBuffer(
  mask: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
): Uint8ClampedArray<ArrayBuffer> {
  const core = requireEditorCore();
  load(core, null, mask);
  return result(core, core.mask_erode(width, height, radius), mask.length);
}

/** Whether the ring around the mask is smooth enough for {@link teleaInpaintRegion}. */
export function isSmoothBoundaryForTelea(
  rgba: Uint8ClampedArray,
  mask: Uint8ClampedArray,
  width: number,
  height: number,
  maxGrad = 26,
): boolean {
  if (width <= 0 || height <= 0 || rgba.length !== width * height * 4 || mask.length !== rgba.length) return false;
  const core = requireEditorCore();
  load(core, rgba, mask);
  return Boolean(core.telea_smooth_boundary(width, height, maxGrad));
}

/** Fills masked pixels from their surroundings; unmasked pixels are unchanged. */
export function teleaInpaintRegion(
  rgba: Uint8ClampedArray,
  mask: Uint8ClampedArray,
  width: number,
  height: number,
  radius = 4,
): Uint8ClampedArray<ArrayBuffer> {
  const core = requireEditorCore();
  load(core, rgba, mask);
  return result(core, core.telea_fill(width, height, radius), rgba.length);
}

/** Unmasks dark rim pixels that belong to a balloon outline or panel border. */
export function guardMaskAgainstBorders(
  page: Uint8ClampedArray,
  mask: Uint8ClampedArray,
  width: number,
  height: number,
): Uint8ClampedArray<ArrayBuffer> {
  const core = requireEditorCore();
  load(core, page, mask);
  return result(core, core.mask_guard_borders(width, height), mask.length);
}

/** Dilates by `baseRadius`, then grows over light or dark halos for up to `maxExtra` px. */
export function computeAdaptiveMaskDilation(
  page: Uint8ClampedArray,
  mask: Uint8ClampedArray,
  width: number,
  height: number,
  baseRadius = 3,
  maxExtra = 3,
): Uint8ClampedArray<ArrayBuffer> {
  const core = requireEditorCore();
  load(core, page, mask);
  return result(core, core.mask_halo_dilation(width, height, baseRadius, maxExtra), mask.length);
}

/** Overlapping vertical bands for the glyph model on tall pages; one band otherwise. */
export function planVerticalUnetTiles(
  width: number,
  height: number,
  maxSide = 1024,
): Array<{ top: number; height: number }> {
  if (width <= 0 || height <= 0) return [];
  const core = requireEditorCore();
  const count = core.vertical_bands(width, height, maxSide);
  const values = wasmF64(core, core.vertical_bands_ptr(), count * 2);
  return Array.from({ length: count }, (_, i) => ({ top: values[i * 2], height: values[i * 2 + 1] }));
}
