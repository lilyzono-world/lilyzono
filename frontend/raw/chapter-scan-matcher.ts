export const SCAN_W = 48;
export const SCAN_H = 128;
export type ScanMode = 'auto' | 'page' | 'scroll';

const SIZE = SCAN_W * SCAN_H;

/** Limit the contribution of each seam: a white loading page can have dark gutters on all sides. */
export function isEmptyScan(grid: Uint8Array): boolean {
  if (grid.length !== SIZE) return true;
  const columns = new Uint8Array(SCAN_W);
  const above = new Uint8Array(grid.subarray(0, SCAN_W));
  let edges = 0;
  for (let y = 0; y < SCAN_H; y++) {
    let rowEdges = 0;
    let left = grid[y * SCAN_W];
    for (let x = 0; x < SCAN_W; x++) {
      const value = grid[y * SCAN_W + x];
      // Measure from the last transition so gradual shading also counts.
      if (Math.abs(value - above[x]) >= 16) {
        above[x] = value;
        rowEdges++;
      }
      if (Math.abs(value - left) >= 16) {
        left = value;
        if (columns[x]++ < 16) edges++;
      }
    }
    edges += Math.min(rowEdges, 12);
    if (edges > 112) return false;
  }
  return true;
}

/** Allow capture noise and a small local overlay, not scattered edits across a page. */
export function sameScan(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== SIZE || b.length !== SIZE) return false;
  let error = 0;
  let changed = 0;
  let changedRows = 0;
  for (let y = 0; y < SCAN_H; y++) {
    const before = changed;
    for (let x = 0; x < SCAN_W; x++) {
      const i = y * SCAN_W + x;
      const delta = Math.abs(a[i] - b[i]);
      error += Math.min(delta, 64);
      if (delta >= 16) changed++;
    }
    if (changed > before) changedRows++;
    if (error > SIZE * 6 || changed > SIZE * 0.03 || changedRows > SCAN_H / 5) return false;
  }
  return true;
}

/** Mean squared edge strength, for choosing between captures of the same artwork. */
export function scanSharpness(grid: Uint8Array): number {
  if (grid.length !== SIZE) return 0;
  let energy = 0;
  for (let i = 0; i < SIZE; i++) {
    if (i % SCAN_W) energy += (grid[i] - grid[i - 1]) ** 2;
    if (i >= SCAN_W) energy += (grid[i] - grid[i - SCAN_W]) ** 2;
  }
  return energy / SIZE;
}

const STRIDE = SCAN_W - 3;
const MIN_ROWS = 12;

// Difference of two row pairs softens fractional shifts. Difference across columns
// removes horizontal rules; vertical gutters already cancel in the first difference.
function detail(grid: Uint8Array): Int16Array {
  const out = new Int16Array((SCAN_H - 4) * STRIDE);
  const row = new Int16Array(SCAN_W);
  let k = 0;
  for (let y = 2; y < SCAN_H - 2; y++) {
    for (let x = 0; x < SCAN_W; x++) {
      const i = y * SCAN_W + x;
      row[x] = grid[i + SCAN_W] + grid[i + 2 * SCAN_W] - grid[i - SCAN_W] - grid[i - 2 * SCAN_W];
      if (x >= 3) out[k++] = Math.max(-160, Math.min(160, row[x] - row[x - 3]));
    }
  }
  return out;
}

/** Number of leading rows already seen at the bottom of the previous viewport. */
export function scanOverlap(previous: Uint8Array, current: Uint8Array): number {
  if (previous.length !== SIZE || current.length !== SIZE || sameScan(previous, current)) return 0;
  const a = detail(previous);
  const b = detail(current);
  const limit = SCAN_H - MIN_ROWS;
  const scores = new Float32Array(2 * limit + 1);
  let best = 0;
  // Include zero and reverse motion as competitors, never as valid cuts.
  for (let shift = -limit; shift <= limit; shift++) {
    const rows = SCAN_H - 4 - Math.abs(shift);
    let i = Math.max(0, shift) * STRIDE;
    let j = Math.max(0, -shift) * STRIDE;
    let dot = 0;
    let energy = 0;
    let support = 0;
    for (let y = 0; y < rows; y++) {
      let rowDot = 0;
      for (let x = 0; x < STRIDE; x++) {
        const u = a[i++];
        const v = b[j++];
        rowDot += u * v;
        energy += u * u + v * v;
      }
      dot += rowDot;
      if (rowDot > STRIDE * 20 ** 2) support++;
    }
    if (support < Math.max(6, rows / 5)) continue;
    scores[limit + shift] = 2 * dot / energy;
    if (scores[limit + shift] > scores[limit + best]) best = shift;
  }
  const peak = scores[limit + best];
  if (best <= 0 || peak < 0.68) return 0;
  // A fractional offset may split a peak across neighbors, but a second peak is ambiguous.
  for (let shift = -limit; shift <= limit; shift++) {
    if (Math.abs(shift - best) > 1 && scores[limit + shift] > peak - 0.08) return 0;
  }
  // Check actual tones too: identical outlines can enclose very different art.
  // Average four rows per sample to tolerate the remaining half-row alignment error.
  const rows = SCAN_H - best;
  const samples = (rows - 3) * SCAN_W;
  let error = 0;
  for (let i = 0; i < samples; i++) {
    let delta = 0;
    for (let j = i; j < i + 4 * SCAN_W; j += SCAN_W) delta += previous[j + best * SCAN_W] - current[j];
    error += Math.abs(delta);
  }
  return error <= 4 * 16 * samples ? rows : 0;
}
