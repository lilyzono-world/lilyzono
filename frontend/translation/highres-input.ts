import { type EditorCoreExports, wasmF32, wasmU8 } from '../types/wasm.js';

/** The model's input side, and the side of each query's mask logits. */
export const HIGHRES_SIDE = 1920;
export const HIGHRES_MASK_SIDE = 480;

const even = (n: number): number => n - Math.floor(n) === 0.5 ? 2 * Math.round(n / 2) : Math.round(n);
/** Koharu's top-left white letterbox, area downscale / linear upscale, ImageNet RGB. */
export function highResInput(rgba: Uint8ClampedArray, width: number, height: number, side = HIGHRES_SIDE): Float32Array {
  const scale = side / Math.max(width, height);
  const w = Math.max(1, even(width * scale)), h = Math.max(1, even(height * scale));
  const weights = (input: number, output: number): Array<Array<[number, number]>> => Array.from({ length: output }, (_, i) => {
    if (scale >= 1) {
      const at = Math.max(0, (i + 0.5) * input / output - 0.5), lo = Math.floor(at), f = at - lo;
      return [[Math.min(input - 1, lo), 1 - f], [Math.min(input - 1, lo + 1), f]];
    }
    const start = i * input / output, end = (i + 1) * input / output, cell = Math.min(input - start, input / output);
    const result: Array<[number, number]> = [];
    for (let j = Math.floor(start); j < Math.min(input, Math.ceil(end)); j++) {
      const share = Math.min(end, j + 1) - Math.max(start, j);
      if (share > 1e-3) result.push([j, share / cell]);
    }
    return result;
  });
  const columns = weights(width, w), rows = weights(height, h);
  const temporary = new Float32Array(h * width * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < width; x++) {
    let red = 0, green = 0, blue = 0;
    for (const [sy, weight] of rows[y]) {
      const offset = (sy * width + x) * 4;
      red += rgba[offset] * weight;
      green += rgba[offset + 1] * weight;
      blue += rgba[offset + 2] * weight;
    }
    const offset = (y * width + x) * 3;
    temporary[offset] = red;
    temporary[offset + 1] = green;
    temporary[offset + 2] = blue;
  }
  const area = side * side, result = new Float32Array(area * 3);
  result.fill((1 - 0.485) / 0.229, 0, area);
  result.fill((1 - 0.456) / 0.224, area, 2 * area);
  result.fill((1 - 0.406) / 0.225, 2 * area);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let red = 0, green = 0, blue = 0;
    for (const [sx, weight] of columns[x]) {
      const offset = (y * width + sx) * 3;
      red += temporary[offset] * weight;
      green += temporary[offset + 1] * weight;
      blue += temporary[offset + 2] * weight;
    }
    const index = y * side + x;
    result[index] = (even(red) / 255 - 0.485) / 0.229;
    result[area + index] = (even(green) / 255 - 0.456) / 0.224;
    result[2 * area + index] = (even(blue) / 255 - 0.406) / 0.225;
  }
  return result;
}

/** Copies the page into the core as RGB, where the layout's mask fitting reads it.
 * Returns a view into WASM memory, valid until the next core call. */
export function loadHighResPage(
  core: EditorCoreExports, rgba: Uint8ClampedArray, width: number, height: number, side = HIGHRES_SIDE,
): Uint8Array {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
      !Number.isInteger(side) || side < 1 || side > HIGHRES_SIDE || rgba.length !== width * height * 4) {
    throw new RangeError('Invalid HighRes input dimensions');
  }
  const bytes = width * height * 3;
  const rgb = wasmU8(core, core.highres_page_input(bytes), bytes);
  for (let source = 0, dest = 0; source < rgba.length; source += 4, dest += 3) {
    rgb[dest] = rgba[source];
    rgb[dest + 1] = rgba[source + 1];
    rgb[dest + 2] = rgba[source + 2];
  }
  return rgb;
}

/** The layout worker owns the core for one page at a time. Preserve RGB for
 * the layout's mask fitting; no intermediate full-size RGB array on the JS heap. */
export function prepareHighResInput(
  core: EditorCoreExports, rgba: Uint8ClampedArray, width: number, height: number, side = HIGHRES_SIDE,
): { tensor: Float32Array; engine: 'rust' | 'typescript' } {
  loadHighResPage(core, rgba, width, height, side);
  // Compatibility with the previous engine during a service worker update.
  if (!core.highres_input_band || width > 65536 || height > 65536) {
    return { tensor: highResInput(rgba, width, height, side), engine: 'typescript' };
  }
  const area = side * side;
  const tensor = new Float32Array(area * 3);
  for (let first = 0; first < side; first += 32) {
    const rows = Math.min(32, side - first);
    const length = rows * side;
    const ptr = core.highres_input_band(width, height, side, first, rows);
    if (!ptr) throw new Error('HighRes preprocessing failed');
    // WASM can grow its memory during a call. Never retain a view across calls.
    const band = wasmF32(core, ptr, 3 * length);
    for (let c = 0; c < 3; c++) {
      tensor.set(band.subarray(c * length, (c + 1) * length), c * area + first * side);
    }
  }
  return { tensor, engine: 'rust' };
}
