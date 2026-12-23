import { type EditorCoreExports, wasmF32, wasmU8 } from '../types/wasm.js';

/** The model's input side, and the side of each query's mask logits. */
export const HIGHRES_SIDE = 1920;
export const HIGHRES_MASK_SIDE = 480;

/** Copies the page into the core as RGB, where the layout's mask fitting reads it.
 * Returns a view into WASM memory, valid until the next core call. */
export function loadHighResPage(
  core: EditorCoreExports, rgba: Uint8ClampedArray, width: number, height: number,
): Uint8Array {
  const pixels = width * height;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
      rgba.length !== pixels * 4) {
    throw new RangeError('Kích thước ảnh cho Layout HighRes không hợp lệ.');
  }
  wasmU8(core, core.highres_page_input(pixels), rgba.length).set(rgba);
  return wasmU8(core, core.highres_page_rgb(), pixels * 3);
}

/** Loads the page and returns the model's input, built in the core
 * (crates/pipeline/src/highres/input.rs) in bands to keep its memory small. */
export function prepareHighResInput(
  core: EditorCoreExports, rgba: Uint8ClampedArray, width: number, height: number, side = HIGHRES_SIDE,
): Float32Array<ArrayBuffer> {
  loadHighResPage(core, rgba, width, height);
  const area = side * side;
  const tensor = new Float32Array(area * 3);
  for (let first = 0; first < side; first += 32) {
    const rows = Math.min(32, side - first);
    const length = rows * side;
    const ptr = core.highres_input_band(width, height, side, first, rows);
    if (!ptr) throw new Error('Không chuẩn bị được ảnh cho Layout HighRes.');
    // WASM can grow its memory during a call. Never retain a view across calls.
    const band = wasmF32(core, ptr, 3 * length);
    for (let c = 0; c < 3; c++) {
      tensor.set(band.subarray(c * length, (c + 1) * length), c * area + first * side);
    }
  }
  return tensor;
}
