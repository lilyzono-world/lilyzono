import { SCAN_H } from './chapter-scan-matcher.js';

// Keep the original vertical resolution. Reducing the width alone makes a
// pixel-accurate search inexpensive without quantizing the scroll distance.
export const ROW_WIDTH = 128;
export const MAX_STRIP = 3600;

/** Verify a coarse overlap in actual image rows. Flat gutters, a stationary
 * toolbar and near-duplicate patterns must not make an arbitrary shift win. */
export function preciseOverlap(a: Uint8Array, b: Uint8Array, estimate: number): number {
  const { abs, min } = Math;
  const height = a.length / ROW_WIDTH;
  if (!estimate || a.length !== b.length || !Number.isInteger(height) || estimate >= height) return 0;
  const radius = Math.ceil(height / SCAN_H * 1.5) + 1;
  const margin = Math.max(2, Math.floor(estimate * 0.15));
  const end = estimate - margin - radius;
  if (end - margin < 8) return 0;
  const scores: number[] = [];
  let best = 0, peak = 0;
  for (let overlap = Math.max(1, estimate - radius); overlap <= Math.min(height - 1, estimate + radius); overlap++) {
    const shift = (height - overlap) * ROW_WIDTH;
    let error = 0, signal = 0, support = 0;
    for (let y = margin; y < end; y++) {
      let texture = 0, mismatch = 0;
      for (let x = 4; x < ROW_WIDTH - 4; x++) {
        const j = y * ROW_WIDTH + x, i = j + shift;
        // Compare vertical changes as well as tones. A solid margin provides
        // no evidence, no matter how much of the tab it occupies.
        const u = a[i] - a[i - ROW_WIDTH], v = b[j] - b[j - ROW_WIDTH];
        const strength = abs(u) + abs(v), delta = abs(a[i] - b[j]);
        if (strength < 12 && delta < 12) continue;
        texture += strength;
        mismatch += abs(u - v) + min(64, delta);
      }
      if (texture > 80 && mismatch < 0.65 * texture) support++;
      signal += texture;
      error += mismatch;
    }
    if (support < Math.max(6, (end - margin) * 0.12)) continue;
    const score = 1 - error / signal;
    scores[overlap] = score;
    if (score > peak) { peak = score; best = overlap; }
  }
  if (peak < 0.54 || scores.some((score, i) => i !== best && score > peak - 0.06)) return 0;
  return best;
}

/** Ink/edge cost per row. Ignore the outermost scrollbar and downweight the
 * constant vertical edges of a tab's side margins. */
export function rowCosts(rows: Uint8Array): Float32Array {
  const { abs, min, max } = Math;
  const cost = new Float32Array(rows.length / ROW_WIDTH);
  for (let y = 0; y < cost.length; y++) {
    for (let x = 4; x < ROW_WIDTH - 4; x++) {
      const i = y * ROW_WIDTH + x;
      const dx = abs(rows[i] - rows[i - 1]);
      const dy = y ? abs(rows[i] - rows[i - ROW_WIDTH]) : 0;
      cost[y] += min(32, max(0, max(dx, dy) - 6));
    }
  }
  return cost;
}

/** Prefer a quiet band between panels. If there is no blank gap, minimize
 * ink across both sides of the break. The next strip starts at this exact row. */
export function stripBreak(cost: Float32Array): number {
  const limit = cost.length;
  const target = Math.floor(limit * 0.84);
  let best = target, score = Infinity;
  for (let y = Math.floor(limit * 0.6); y <= limit - 8; y++) {
    let sum = 0;
    for (let k = -7; k <= 7; k++) sum += cost[y + k] * (8 - Math.abs(k));
    const candidate = sum / 64 + 8 * Math.abs(y - target) / limit;
    if (candidate < score) { best = y; score = candidate; }
  }
  return best;
}
