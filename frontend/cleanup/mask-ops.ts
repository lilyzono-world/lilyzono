import { asPixelBox, type PixelBox } from '../types/domain.js';
import { type EditorCoreExports, wasmF64, wasmU8 } from '../types/wasm.js';
import { requireEditorCore } from '../core/wasm.js';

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

/** The user's selection grown or shrunk by `radius` px, in red; null when nothing is selected. */
export function resizeSelection(
  mask: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
  grow: boolean,
): Uint8ClampedArray<ArrayBuffer> | null {
  const core = requireEditorCore();
  load(core, null, mask);
  const resized = core.mask_resize_selection(width, height, radius, grow);
  return resized ? result(core, resized, mask.length) : null;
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

/** Fills masked pixels from their surroundings; null when they do not say what is under the mask. */
export function teleaInpaintRegion(
  rgba: Uint8ClampedArray,
  mask: Uint8ClampedArray,
  width: number,
  height: number,
  radius = 4,
): Uint8ClampedArray<ArrayBuffer> | null {
  const core = requireEditorCore();
  load(core, rgba, mask);
  const filled = core.telea_fill(width, height, radius);
  return filled ? result(core, filled, rgba.length) : null;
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

/** Grows over the white outline around lettering on a dark picture, up to `reach` px wide. */
export function coverOutline(
  page: Uint8ClampedArray,
  mask: Uint8ClampedArray,
  width: number,
  height: number,
  reach: number,
): Uint8ClampedArray<ArrayBuffer> {
  const core = requireEditorCore();
  load(core, page, mask);
  return result(core, core.mask_cover_outline(width, height, reach), mask.length);
}

/** The mask for LaMa with an explicit margin, or only around a visible white keyline when `radius` is zero. */
export function repairMask(
  page: Uint8ClampedArray,
  mask: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
): Uint8ClampedArray<ArrayBuffer> {
  const core = requireEditorCore();
  load(core, page, mask);
  return result(core, core.mask_for_repair(width, height, radius), mask.length);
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

function maskBoxes(core: EditorCoreExports, count: number): PixelBox[] {
  const values = wasmF64(core, core.mask_boxes_ptr(), count * 4);
  return Array.from({ length: count }, (_, i) =>
    asPixelBox({ left: values[i * 4], top: values[i * 4 + 1], right: values[i * 4 + 2], bottom: values[i * 4 + 3] }));
}

/**
 * Boxes around the masked parts of `mask` (any nonzero alpha), grouping touching
 * `cellSize` px cells and padding each box by 2 px within the page.
 */
export function extractMaskRegions(
  mask: Uint8ClampedArray,
  width: number,
  height: number,
  cellSize = 16,
): PixelBox[] {
  if (mask.length !== width * height * 4) throw new Error('Kích thước ảnh và mask không khớp.');
  const core = requireEditorCore();
  load(core, null, mask);
  return maskBoxes(core, core.mask_regions(width, height, cellSize));
}

/** Splits boxes larger than `maxSpan` px into overlapping tiles that LaMa redraws near full resolution. */
export function splitOversizedMaskBoxes(
  boxes: ReadonlyArray<PixelBox>,
  maxSpan = 420,
  overlap = 48,
): PixelBox[] {
  const core = requireEditorCore();
  const input = wasmF64(core, core.prepare_mask_boxes(boxes.length), boxes.length * 4);
  boxes.forEach((box, i) => input.set([box.left, box.top, box.right, box.bottom], i * 4));
  return maskBoxes(core, core.split_mask_boxes(maxSpan, overlap));
}

/** Softens the mask's edge by averaging alpha over a `radius` px square, so redrawn patches blend into screentone. */
export function featherMaskAlpha(
  mask: Uint8ClampedArray,
  width: number,
  height: number,
  radius = 1,
): Uint8ClampedArray<ArrayBuffer> {
  const core = requireEditorCore();
  load(core, null, mask);
  return result(core, core.mask_feather(width, height, radius), mask.length);
}

/** Page bounds of the pixels with any alpha in `mask`, which sits at `left`, `top`. */
export function maskInkBounds(mask: Uint8ClampedArray, width: number, height: number, left: number, top: number): PixelBox | null {
  const core = requireEditorCore();
  load(core, null, mask);
  return core.mask_ink_bounds(width, height, left, top) ? maskBoxes(core, 1)[0] : null;
}

/** The selection shown to the user: alpha 16 and up becomes opaque red, the rest clear. */
export function selectionMask(mask: Uint8ClampedArray, width: number, height: number): Uint8ClampedArray<ArrayBuffer> {
  const core = requireEditorCore();
  load(core, null, mask);
  return result(core, core.mask_selection(width, height), mask.length);
}

/** 48 px squares inside large LaMa pieces over artwork where local screentone can be restored, with their piece's index. */
export function screentoneProbes(
  mask: Uint8ClampedArray,
  width: number,
  height: number,
  pieces: ReadonlyArray<PixelBox>,
  artwork: ReadonlyArray<PixelBox>,
): Array<{ piece: number; box: PixelBox }> {
  const core = requireEditorCore();
  load(core, null, mask);
  const boxes = [...pieces, ...artwork];
  const input = wasmF64(core, core.prepare_mask_boxes(boxes.length), boxes.length * 4);
  boxes.forEach((box, i) => input.set([box.left, box.top, box.right, box.bottom], i * 4));
  const count = core.mask_tone_probes(width, height, pieces.length);
  const values = wasmF64(core, core.numbers_ptr(), count * 5);
  return Array.from({ length: count }, (_, i) => ({
    piece: values[i * 5],
    box: asPixelBox({ left: values[i * 5 + 1], top: values[i * 5 + 2], right: values[i * 5 + 3], bottom: values[i * 5 + 4] }),
  }));
}

/** A free-text box with what other kept boxes cover above or below it cut off; null when nothing is left. */
export function trimFreeText(
  box: PixelBox,
  others: ReadonlyArray<{ source: PixelBox; rejected: boolean }>,
  index: number,
): PixelBox | null {
  const core = requireEditorCore();
  const values = others.flatMap(({ source, rejected }) => [source.left, source.top, source.right, source.bottom, rejected ? 1 : 0]);
  wasmF64(core, core.prepare_numbers(values.length), values.length).set(values);
  return core.trim_free_text(index, box.left, box.top, box.right, box.bottom) ? maskBoxes(core, 1)[0] : null;
}
