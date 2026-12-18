import { type PixelBox } from '../types/domain.js';
import { type EditorCoreExports, wasmClampedCopy, wasmF64, wasmU8 } from '../types/wasm.js';
import { requireEditorCore } from '../local-typeset/wasm.js';

// Crops and text for MangaOCR. The work is done in crates/pipeline (ocr
// module); these functions move buffers across the WASM boundary. All
// buffers are RGBA, width × height.

export interface OcrPixels {
  data: Uint8ClampedArray<ArrayBuffer>;
  width: number;
  height: number;
}

export interface OcrCropLayout {
  /** The part of the page drawn into the crop. */
  left: number;
  top: number;
  sourceWidth: number;
  sourceHeight: number;
  /** Its size in the crop, and the white border on each side. */
  width: number;
  height: number;
  padX: number;
  padY: number;
  lightInk: boolean;
}

function crop(core: EditorCoreExports, ptr: number, width: number, height: number): OcrPixels {
  if (!ptr) throw new Error('Kích thước ảnh và mask không khớp.');
  return { data: wasmClampedCopy(core, ptr, width * height * 4), width, height };
}

function load(core: EditorCoreExports, page: Uint8ClampedArray, mask?: Uint8ClampedArray): void {
  wasmU8(core, core.prepare_rgba(page.length / 4), page.length).set(page);
  if (mask) wasmU8(core, core.prepare_image_mask(mask.length / 4), mask.length).set(mask);
}

/** Decoded text without spaces and leading commas. */
export function cleanOcrText(decoded: string): string {
  const core = requireEditorCore();
  const bytes = new TextEncoder().encode(decoded);
  wasmU8(core, core.ocr_text_input(bytes.length), bytes.length).set(bytes);
  const length = core.ocr_clean_text();
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(wasmU8(core, core.ocr_text_output(), length));
}

/** How a cleanup region is cut for one of its views; null when it is too small to read. */
export function ocrCropLayout(box: PixelBox, view: number): OcrCropLayout | null {
  const core = requireEditorCore();
  if (!core.ocr_crop_layout(box.left, box.top, box.right, box.bottom, view)) return null;
  const [left, top, right, bottom, width, height, padX, padY, lightInk] = wasmF64(core, core.ocr_layout(), 9);
  return {
    left, top, sourceWidth: right - left, sourceHeight: bottom - top,
    width, height, padX, padY, lightInk: lightInk !== 0,
  };
}

/** Light lettering turned dark on white, inside the crop's border. */
export function darkenLightInk({ data, width, height }: OcrPixels, padX: number, padY: number): OcrPixels {
  const core = requireEditorCore();
  load(core, data);
  return crop(core, core.ocr_darken_light_ink(width, height, padX, padY), width, height);
}

/** The page's pixels under an outlined effect's mask, on white. */
export function outlinedOcrCrop(page: Uint8ClampedArray, mask: Uint8ClampedArray, width: number, height: number): OcrPixels {
  const core = requireEditorCore();
  load(core, page, mask);
  const margin = 2 * core.ocr_outlined_margin();
  return crop(core, core.ocr_outlined(width, height), width + margin, height + margin);
}

/** White border for {@link inkOnPaper}; 0 when the region is too small or too large to read. */
export const maskedOcrMargin = (width: number, height: number): number =>
  requireEditorCore().ocr_masked_margin(width, height);

/** The pixels under a text detector's mask as dark ink on white paper. */
export function inkOnPaper(
  page: Uint8ClampedArray,
  mask: Uint8ClampedArray,
  width: number,
  height: number,
  margin: number,
  lightInk: boolean,
): OcrPixels {
  const core = requireEditorCore();
  load(core, page, mask);
  return crop(core, core.ocr_ink_on_paper(width, height, margin, lightInk), width + 2 * margin, height + 2 * margin);
}

/** Whether a sound effect is small enough for {@link effectOnSquare}. */
export const effectFitsOcr = (width: number, height: number): boolean =>
  !!requireEditorCore().ocr_effect_fits(width, height);

/** A sound effect's balloon on a white square; null when no balloon encloses `bounds`. */
export function effectOnSquare(
  { data, width, height }: ImageData,
  bounds: readonly [number, number, number, number],
): OcrPixels | null {
  const core = requireEditorCore();
  load(core, data);
  if (!core.balloon_fill(width, height, ...bounds, false)) return null;
  const side = Math.max(width, height);
  return crop(core, core.ocr_masked_square(width, height), side, side);
}

/** White border for a region read as it is on the page; 0 when it is empty. */
export const plainOcrPadding = (width: number, height: number): number =>
  requireEditorCore().ocr_plain_padding(width, height);
