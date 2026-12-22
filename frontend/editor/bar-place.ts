interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Space between the bar and the box, and between the bar and the edge of the board. */
const GAP = 10;
/** A corner is free while the bar keeps this far from it, so its handle can be grabbed. */
const HANDLE = 8;

/**
 * Where a bar goes beside the box it edits, measured from the board's top left corner: under it,
 * above it, or to its right or left. When the board has no room for any of these, the bar goes
 * where it hides the fewest corners, since those are what the box is dragged by.
 */
export function barPlace(
  bar: { width: number; height: number },
  box: Box,
  board: Box,
): { left: number; top: number } {
  const within = (value: number, size: number, from: number, to: number): number =>
    Math.max(from + GAP, Math.min(to - size - GAP, value));
  const at = (left: number, top: number): { left: number; top: number } => ({
    left: within(left, bar.width, board.left, board.right),
    top: within(top, bar.height, board.top, board.bottom),
  });
  const across = (box.left + box.right - bar.width) / 2;
  const down = (box.top + box.bottom - bar.height) / 2;
  const places = [
    at(across, box.bottom + GAP),
    at(across, box.top - GAP - bar.height),
    at(across, down),
    at(box.right + GAP, down),
    at(box.left - GAP - bar.width, down),
  ];
  const hides = ({ left, top }: { left: number; top: number }): number => {
    const right = left + bar.width;
    const bottom = top + bar.height;
    const corners = [box.left, box.right].flatMap((x) => [box.top, box.bottom].map((y) => ({ x, y })));
    const hidden = corners.filter(({ x, y }) =>
      x > board.left && x < board.right && y > board.top && y < board.bottom &&
      x > left - HANDLE && x < right + HANDLE && y > top - HANDLE && y < bottom + HANDLE).length;
    const overlap = Math.max(0, Math.min(right, box.right) - Math.max(left, box.left)) *
      Math.max(0, Math.min(bottom, box.bottom) - Math.max(top, box.top));
    return hidden * 1e9 + overlap;
  };
  return places.reduce((best, place) => (hides(place) < hides(best) ? place : best));
}
