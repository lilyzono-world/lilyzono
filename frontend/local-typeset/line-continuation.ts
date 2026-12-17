import { requireOffscreen2d } from '../types/dom.js';
import { type DrawMask, type PixelBox } from '../types/domain.js';

const CELL = 24;
const BLEND_MARGIN = 6;
const MAX_GAP = 144;

type Axis = { x: number; y: number };

/** Estimate the tangent of a field of parallel, alternating light and dark strokes. */
function lineAxis(
  gray: Float32Array, known: Uint8Array, w: number, h: number, x: number, y: number, radius: number,
): Axis | undefined {
  let xx = 0, yy = 0, xy = 0, n = 0;
  for (let j = Math.max(2, y - radius); j < Math.min(h - 2, y + radius); j += 2) {
    for (let i = Math.max(2, x - radius); i < Math.min(w - 2, x + radius); i += 2) {
      const p = j * w + i;
      if (!known[p - 1] || !known[p + 1] || !known[p - w] || !known[p + w]) continue;
      const dx = gray[p + 1] - gray[p - 1];
      const dy = gray[p + w] - gray[p - w];
      const strength = Math.hypot(dx, dy);
      if (strength < 15) continue;
      // Cap the influence of a single heavy panel border.
      const weight = 1 / Math.max(24, strength);
      xx += dx * dx * weight;
      yy += dy * dy * weight;
      xy += dx * dy * weight;
      n++;
    }
  }
  if (n < 52 || Math.hypot(xx - yy, 2 * xy) < (xx + yy) * 0.74) return;
  const angle = 0.5 * Math.atan2(2 * xy, xx - yy);
  return { x: -Math.sin(angle), y: Math.cos(angle) };
}

interface Sample { value: number; distance: number }

/** Sample only the source side of the mask, with enough room for interpolation. */
function trace(
  gray: Float32Array, known: Uint8Array, w: number, h: number, x: number, y: number, axis: Axis, sign: number,
): Sample | undefined {
  for (let distance = 2; distance <= MAX_GAP; distance += 2) {
    const xx = x + axis.x * sign * distance, yy = y + axis.y * sign * distance;
    const left = Math.floor(xx), top = Math.floor(yy);
    if (left < 1 || top < 1 || left + 2 >= w || top + 2 >= h) return;
    const i = top * w + left;
    const nextX = Math.round(xx + axis.x * sign * 2), nextY = Math.round(yy + axis.y * sign * 2);
    if (nextX < 0 || nextY < 0 || nextX >= w || nextY >= h) return;
    if (!known[i] || !known[i + 1] || !known[i + w] || !known[i + w + 1] || !known[nextY * w + nextX]) continue;
    const u = xx - left, v = yy - top;
    const value = (1 - v) * ((1 - u) * gray[i] + u * gray[i + 1]) +
      v * ((1 - u) * gray[i + w] + u * gray[i + w + 1]);
    return { value, distance };
  }
}

/** Continue speed lines through large glyph masks when visible strokes agree on both sides. */
export function restoreParallelLines(
  source: OffscreenCanvasRenderingContext2D,
  target: OffscreenCanvasRenderingContext2D,
  box: PixelBox,
  drawMask: DrawMask,
): void {
  const { width, height } = source.canvas;
  const left = Math.max(0, box.left - MAX_GAP);
  const top = Math.max(0, box.top - MAX_GAP);
  const w = Math.min(width, box.right + MAX_GAP) - left;
  const h = Math.min(height, box.bottom + MAX_GAP) - top;
  const original = source.getImageData(left, top, w, h).data;
  const output = target.getImageData(left, top, w, h);
  const alpha = requireOffscreen2d(new OffscreenCanvas(w, h));
  alpha.translate(-left, -top);
  drawMask(alpha);
  const mask = alpha.getImageData(0, 0, w, h).data;
  const gray = new Float32Array(w * h);
  const known = new Uint8Array(w * h);
  for (let i = 0; i < known.length; i++) {
    const r = original[i * 4], g = original[i * 4 + 1], b = original[i * 4 + 2];
    gray[i] = (77 * r + 150 * g + 29 * b) / 256;
    known[i] = mask[i * 4 + 3] < 128 && Math.max(r, g, b) - Math.min(r, g, b) < 16 ? 1 : 0;
  }
  const repair = new Float32Array(w * h);
  const confidence = new Float32Array(w * h);
  for (let y = box.top - top; y < box.bottom - top; y += CELL) {
    for (let x = box.left - left; x < box.right - left; x += CELL) {
      const bottom = Math.min(y + CELL, box.bottom - top);
      const right = Math.min(x + CELL, box.right - left);
      let masked = false;
      for (let j = y; j < bottom && !masked; j++) {
        for (let i = x; i < right; i++) if (mask[(j * w + i) * 4 + 3] >= 128) { masked = true; break; }
      }
      if (!masked) continue;
      const cx = (x + right) >> 1, cy = (y + bottom) >> 1;
      const axis = lineAxis(gray, known, w, h, cx, cy, 28) ??
        lineAxis(gray, known, w, h, cx, cy, 52) ?? lineAxis(gray, known, w, h, cx, cy, 72);
      if (!axis) continue;
      let seen = 0, matches = 0, visibleInk = 0;
      for (let j = y; j < bottom; j += 2) for (let i = x; i < right; i += 2) {
        if (mask[(j * w + i) * 4 + 3] < 128) continue;
        const a = trace(gray, known, w, h, i, j, axis, -1);
        const b = trace(gray, known, w, h, i, j, axis, 1);
        if (!a || !b) continue;
        seen++;
        if (Math.abs(a.value - b.value) < 65) matches++;
        if (Math.min(a.value, b.value) < 225) visibleInk++;
      }
      if (seen < 8 || matches < seen * 0.56 || visibleInk < seen * 0.13) continue;
      const y0 = Math.max(box.top - top, y - BLEND_MARGIN);
      const x0 = Math.max(box.left - left, x - BLEND_MARGIN);
      const y1 = Math.min(box.bottom - top, bottom + BLEND_MARGIN);
      const x1 = Math.min(box.right - left, right + BLEND_MARGIN);
      for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) {
        const index = j * w + i;
        const rgba = index * 4;
        if (mask[rgba + 3] < 128 || !output.data[rgba + 3]) continue;
        const a = trace(gray, known, w, h, i, j, axis, -1);
        const b = trace(gray, known, w, h, i, j, axis, 1);
        const near = a && (!b || a.distance <= b.distance) ? a : b;
        if (!near) continue;
        let value = near.value;
        if (a && b && Math.abs(a.value - b.value) <= 80) {
          value = (a.value * b.distance + b.value * a.distance) / (a.distance + b.distance);
        } else if (near.distance > 20) continue;
        const distance = Math.min(i - x + BLEND_MARGIN, right + BLEND_MARGIN - i,
          j - y + BLEND_MARGIN, bottom + BLEND_MARGIN - j);
        const weight = Math.min(1, (distance + 1) / (2 * BLEND_MARGIN));
        repair[index] += value * weight;
        confidence[index] += weight;
      }
    }
  }
  for (let i = 0; i < confidence.length; i++) {
    if (!confidence[i]) continue;
    const value = repair[i] / confidence[i];
    const mix = Math.min(1, confidence[i]) * 0.85;
    for (let channel = 0; channel < 3; channel++) {
      const j = i * 4 + channel;
      output.data[j] = output.data[j] * (1 - mix) + value * mix;
    }
  }
  target.putImageData(output, left, top);
  alpha.canvas.width = alpha.canvas.height = 0;
}
