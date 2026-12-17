/**
 * Selection is binary, irrespective of mask color or brush opacity. In particular,
 * a one-pixel stroke with alpha 1 must survive the WASM and patch alpha thresholds.
 */
export function normalizeMaskAlpha(rgba: Uint8ClampedArray): void {
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i]) rgba[i] = 255;
  }
}
