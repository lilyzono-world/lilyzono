export interface SpreadSlice {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Splits a wide double-page spread (`width > height * 1.25`) into left and right
 * overlapping page halves so detectors operate at single-page resolution.
 */
export function spreadSlices(
  width: number,
  height: number,
  overlapRatio = 0.04,
  minOverlap = 16,
): SpreadSlice[] {
  if (width <= height * 1.25 || width < 480) {
    return [{ left: 0, top: 0, width, height }];
  }
  const mid = Math.round(width / 2);
  const pad = Math.min(Math.floor(width * 0.08), Math.max(minOverlap, Math.round(width * overlapRatio)));
  const leftWidth = Math.min(width, mid + pad);
  const rightLeft = Math.max(0, mid - pad);
  return [
    { left: 0, top: 0, width: leftWidth, height },
    { left: rightLeft, top: 0, width: width - rightLeft, height },
  ];
}
