/**
 * Checks whether the unmasked neighborhood immediately surrounding a masked region
 * is a smooth color gradient or shaded background suitable for Telea Fast-Marching inpainting,
 * rejecting textured screentones or sharp high-contrast line art (which belong to screentoneFill / LaMa).
 */
export function isSmoothBoundaryForTelea(
  rgba: Uint8ClampedArray,
  maskAlpha: Uint8ClampedArray,
  width: number,
  height: number,
  maxGrad = 26,
): boolean {
  if (width <= 0 || height <= 0 || Math.min(width, height) > 220) return false;
  if (rgba.length < width * height * 4 || maskAlpha.length < width * height * 4) return false;

  let interiorCount = 0;
  for (let i = 0; i < width * height; i++) {
    if (maskAlpha[i * 4 + 3] >= 128) interiorCount++;
  }
  if (interiorCount === 0 || interiorCount > 45_000) return false;

  let pairs = 0;
  let smoothPairs = 0;
  let worstDiff = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (maskAlpha[idx * 4 + 3] >= 128) continue;

      let nearMask = false;
      for (let dy = -2; dy <= 2 && !nearMask; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          if (maskAlpha[(ny * width + nx) * 4 + 3] >= 128) {
            nearMask = true;
            break;
          }
        }
      }
      if (!nearMask) continue;

      const cIdx = idx * 4;
      for (const [nx, ny] of [
        [x + 1, y],
        [x, y + 1],
      ]) {
        if (nx >= width || ny >= height) continue;
        const nIdx = ny * width + nx;
        if (maskAlpha[nIdx * 4 + 3] >= 128) continue;
        const n4 = nIdx * 4;
        const diff = Math.max(
          Math.abs(rgba[cIdx] - rgba[n4]),
          Math.abs(rgba[cIdx + 1] - rgba[n4 + 1]),
          Math.abs(rgba[cIdx + 2] - rgba[n4 + 2]),
        );
        pairs++;
        if (diff <= maxGrad) smoothPairs++;
        if (diff > worstDiff) worstDiff = diff;
      }
    }
  }

  if (pairs < 8) return false;
  return smoothPairs / pairs >= 0.85 && worstDiff <= maxGrad * 3.2;
}

const KNOWN = 0;
const BAND = 1;
const INSIDE = 2;
const FMM_INF = 1e6;

function solveEikonal(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  width: number,
  height: number,
  flags: Uint8Array,
  dist: Float32Array,
): number {
  if (x1 < 0 || x1 >= width || y1 < 0 || y1 >= height) return FMM_INF;
  const f1 = flags[y1 * width + x1];
  const has2 = x2 >= 0 && x2 < width && y2 >= 0 && y2 < height && flags[y2 * width + x2] === KNOWN;
  const has1 = f1 === KNOWN;

  if (has1 && has2) {
    const t1 = dist[y1 * width + x1];
    const t2 = dist[y2 * width + x2];
    const d = 2 - (t1 - t2) * (t1 - t2);
    if (d > 0) {
      const r = Math.sqrt(d);
      const s = (t1 + t2 + r) * 0.5;
      if (s >= t1 && s >= t2) return s;
      const sMin = (t1 + t2 - r) * 0.5;
      if (sMin >= t1 && sMin >= t2) return sMin;
    }
    return 1 + Math.min(t1, t2);
  }
  if (has1) return 1 + dist[y1 * width + x1];
  if (has2) return 1 + dist[y2 * width + x2];
  return FMM_INF;
}

class FmmMinHeap {
  private readonly items: Array<{ idx: number; t: number }> = [];

  get length(): number {
    return this.items.length;
  }

  push(idx: number, t: number): void {
    this.items.push({ idx, t });
    let i = this.items.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.items[parent].t <= this.items[i].t) break;
      const tmp = this.items[parent];
      this.items[parent] = this.items[i];
      this.items[i] = tmp;
      i = parent;
    }
  }

  pop(): { idx: number; t: number } | undefined {
    const top = this.items[0];
    const last = this.items.pop();
    if (this.items.length > 0 && last) {
      this.items[0] = last;
      let i = 0;
      const n = this.items.length;
      while (true) {
        let best = i;
        const left = i * 2 + 1;
        const right = i * 2 + 2;
        if (left < n && this.items[left].t < this.items[best].t) best = left;
        if (right < n && this.items[right].t < this.items[best].t) best = right;
        if (best === i) break;
        const tmp = this.items[i];
        this.items[i] = this.items[best];
        this.items[best] = tmp;
        i = best;
      }
    }
    return top;
  }
}

/**
 * Alexandru Telea (2004) Fast-Marching Method image inpainting.
 * Reconstructs smooth gradients and shaded color fields cleanly without neural artifacts,
 * leaving every unmasked pixel byte-for-byte intact.
 */
export function teleaInpaintRegion(
  rgba: Uint8ClampedArray,
  maskAlpha: Uint8ClampedArray,
  width: number,
  height: number,
  radius = 4,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  const total = width * height;
  if (total <= 0) return out;

  const flags = new Uint8Array(total);
  const dist = new Float32Array(total);
  dist.fill(FMM_INF);

  for (let i = 0; i < total; i++) {
    if (maskAlpha[i * 4 + 3] >= 128) {
      flags[i] = INSIDE;
    } else {
      flags[i] = KNOWN;
      dist[i] = 0;
    }
  }

  const heap = new FmmMinHeap();
  const dirs = [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
  ] as const;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (flags[idx] !== INSIDE) continue;
      let touchesKnown = false;
      for (const [dx, dy] of dirs) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx >= 0 && nx < width && ny >= 0 && ny < height && flags[ny * width + nx] === KNOWN) {
          touchesKnown = true;
          break;
        }
      }
      if (touchesKnown) {
        flags[idx] = BAND;
        dist[idx] = 1;
        heap.push(idx, 1);
      }
    }
  }

  const r = Math.max(2, Math.min(8, Math.round(radius)));
  const rr = r * r;

  while (heap.length > 0) {
    const item = heap.pop()!;
    const idx = item.idx;
    if (flags[idx] === KNOWN) continue;

    const x = idx % width;
    const y = (idx / width) | 0;

    let gradTx = 0;
    let gradTy = 0;
    if (x > 0 && x + 1 < width && flags[idx - 1] !== INSIDE && flags[idx + 1] !== INSIDE) {
      gradTx = (dist[idx + 1] - dist[idx - 1]) * 0.5;
    } else if (x + 1 < width && flags[idx + 1] === KNOWN) {
      gradTx = dist[idx + 1] - dist[idx];
    } else if (x > 0 && flags[idx - 1] === KNOWN) {
      gradTx = dist[idx] - dist[idx - 1];
    }

    if (y > 0 && y + 1 < height && flags[idx - width] !== INSIDE && flags[idx + width] !== INSIDE) {
      gradTy = (dist[idx + width] - dist[idx - width]) * 0.5;
    } else if (y + 1 < height && flags[idx + width] === KNOWN) {
      gradTy = dist[idx + width] - dist[idx];
    } else if (y > 0 && flags[idx - width] === KNOWN) {
      gradTy = dist[idx] - dist[idx - width];
    }

    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let sumW = 0;

    const y0 = Math.max(0, y - r);
    const y1 = Math.min(height - 1, y + r);
    const x0 = Math.max(0, x - r);
    const x1 = Math.min(width - 1, x + r);

    for (let qy = y0; qy <= y1; qy++) {
      for (let qx = x0; qx <= x1; qx++) {
        const rx = x - qx;
        const ry = y - qy;
        const d2 = rx * rx + ry * ry;
        if (d2 === 0 || d2 > rr) continue;
        const qIdx = qy * width + qx;
        if (flags[qIdx] !== KNOWN) continue;

        const dLen = Math.sqrt(d2);
        const dirDot = Math.abs(rx * gradTx + ry * gradTy) / dLen;
        const wDir = Math.max(1e-3, dirDot);
        const wDst = 1 / (d2 * dLen);
        const wLev = 1 / (1 + Math.abs(dist[qIdx] - dist[idx]));
        const w = wDir * wDst * wLev;

        let gxR = 0;
        let gxG = 0;
        let gxB = 0;
        if (qx > 0 && qx + 1 < width && flags[qIdx - 1] === KNOWN && flags[qIdx + 1] === KNOWN) {
          gxR = (out[(qIdx + 1) * 4] - out[(qIdx - 1) * 4]) * 0.5;
          gxG = (out[(qIdx + 1) * 4 + 1] - out[(qIdx - 1) * 4 + 1]) * 0.5;
          gxB = (out[(qIdx + 1) * 4 + 2] - out[(qIdx - 1) * 4 + 2]) * 0.5;
        } else if (qx + 1 < width && flags[qIdx + 1] === KNOWN) {
          gxR = out[(qIdx + 1) * 4] - out[qIdx * 4];
          gxG = out[(qIdx + 1) * 4 + 1] - out[qIdx * 4 + 1];
          gxB = out[(qIdx + 1) * 4 + 2] - out[qIdx * 4 + 2];
        } else if (qx > 0 && flags[qIdx - 1] === KNOWN) {
          gxR = out[qIdx * 4] - out[(qIdx - 1) * 4];
          gxG = out[qIdx * 4 + 1] - out[(qIdx - 1) * 4 + 1];
          gxB = out[qIdx * 4 + 2] - out[(qIdx - 1) * 4 + 2];
        }
        let gyR = 0;
        let gyG = 0;
        let gyB = 0;
        if (qy > 0 && qy + 1 < height && flags[qIdx - width] === KNOWN && flags[qIdx + width] === KNOWN) {
          gyR = (out[(qIdx + width) * 4] - out[(qIdx - width) * 4]) * 0.5;
          gyG = (out[(qIdx + width) * 4 + 1] - out[(qIdx - width) * 4 + 1]) * 0.5;
          gyB = (out[(qIdx + width) * 4 + 2] - out[(qIdx - width) * 4 + 2]) * 0.5;
        } else if (qy + 1 < height && flags[qIdx + width] === KNOWN) {
          gyR = out[(qIdx + width) * 4] - out[qIdx * 4];
          gyG = out[(qIdx + width) * 4 + 1] - out[qIdx * 4 + 1];
          gyB = out[(qIdx + width) * 4 + 2] - out[qIdx * 4 + 2];
        } else if (qy > 0 && flags[qIdx - width] === KNOWN) {
          gyR = out[qIdx * 4] - out[(qIdx - width) * 4];
          gyG = out[qIdx * 4 + 1] - out[(qIdx - width) * 4 + 1];
          gyB = out[qIdx * 4 + 2] - out[(qIdx - width) * 4 + 2];
        }

        const q4 = qIdx * 4;
        sumR += w * (out[q4] + gxR * rx + gyR * ry);
        sumG += w * (out[q4 + 1] + gxG * rx + gyG * ry);
        sumB += w * (out[q4 + 2] + gxB * rx + gyB * ry);
        sumW += w;
      }
    }

    if (sumW > 0) {
      const dst4 = idx * 4;
      out[dst4] = Math.max(0, Math.min(255, Math.round(sumR / sumW)));
      out[dst4 + 1] = Math.max(0, Math.min(255, Math.round(sumG / sumW)));
      out[dst4 + 2] = Math.max(0, Math.min(255, Math.round(sumB / sumW)));
      out[dst4 + 3] = 255;
    }
    flags[idx] = KNOWN;

    for (const [dx, dy] of dirs) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const nIdx = ny * width + nx;
      if (flags[nIdx] === KNOWN) continue;
      const tNew = Math.min(
        solveEikonal(nx - 1, ny, nx, ny - 1, width, height, flags, dist),
        solveEikonal(nx + 1, ny, nx, ny - 1, width, height, flags, dist),
        solveEikonal(nx - 1, ny, nx, ny + 1, width, height, flags, dist),
        solveEikonal(nx + 1, ny, nx, ny + 1, width, height, flags, dist),
      );
      if (tNew < dist[nIdx] || flags[nIdx] === INSIDE) {
        dist[nIdx] = Math.min(dist[nIdx], tNew);
        flags[nIdx] = BAND;
        heap.push(nIdx, dist[nIdx]);
      }
    }
  }

  return out;
}

export function dilateAlphaBuffer(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
): Uint8ClampedArray {
  const r = Math.max(0, Math.min(12, Math.round(radius)));
  if (r <= 0 || width <= 0 || height <= 0) return rgba.slice();
  const horiz = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let maxA = 0;
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(width - 1, x + r);
      for (let kx = x0; kx <= x1; kx++) {
        const a = rgba[(row + kx) * 4 + 3];
        if (a > maxA) {
          maxA = a;
          if (maxA === 255) break;
        }
      }
      horiz[row + x] = maxA;
    }
  }
  const out = new Uint8ClampedArray(rgba.length);
  out.set(rgba);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(height - 1, y + r);
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let maxA = 0;
      for (let ky = y0; ky <= y1; ky++) {
        const a = horiz[ky * width + x];
        if (a > maxA) {
          maxA = a;
          if (maxA === 255) break;
        }
      }
      out[(row + x) * 4 + 3] = maxA;
    }
  }
  return out;
}
