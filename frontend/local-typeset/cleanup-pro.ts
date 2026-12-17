import { dilateAlphaBuffer } from './mask-editor.js';

const lumaAt = (rgba: Uint8ClampedArray, idx4: number): number =>
  0.299 * rgba[idx4] + 0.587 * rgba[idx4 + 1] + 0.114 * rgba[idx4 + 2];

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

/**
 * Protects speech balloon outlines and panel borders from accidental user mask overhang:
 * trims dark ink pixels sitting in the outer 3px rim of a mask whenever they connect directly
 * to continuous unmasked dark border pixels outside the mask.
 */
export function guardMaskAgainstBorders(
  pageRgba: Uint8ClampedArray,
  maskRgba: Uint8ClampedArray,
  width: number,
  height: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(maskRgba);
  const total = width * height;
  if (total <= 0 || pageRgba.length < total * 4 || maskRgba.length < total * 4) return out;

  const isDarkBorderOutside = (ux: number, uy: number): boolean => {
    let darkCount = 0;
    for (let dy = -2; dy <= 2; dy++) {
      const yy = uy + dy;
      if (yy < 0 || yy >= height) continue;
      for (let dx = -2; dx <= 2; dx++) {
        const xx = ux + dx;
        if (xx < 0 || xx >= width) continue;
        const n4 = (yy * width + xx) * 4;
        if (maskRgba[n4 + 3] < 16 && lumaAt(pageRgba, n4) < 75) {
          darkCount++;
          if (darkCount >= 3) return true;
        }
      }
    }
    return false;
  };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i4 = (y * width + x) * 4;
      if (maskRgba[i4 + 3] < 16) continue;
      if (lumaAt(pageRgba, i4) >= 65) continue;

      let inOuterRim = false;
      for (let dy = -3; dy <= 3 && !inOuterRim; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) {
          inOuterRim = true;
          break;
        }
        for (let dx = -3; dx <= 3; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= width || maskRgba[(yy * width + xx) * 4 + 3] < 16) {
            inOuterRim = true;
            break;
          }
        }
      }
      if (!inOuterRim) continue;

      let connectedToBorder = false;
      for (let dy = -3; dy <= 3 && !connectedToBorder; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        for (let dx = -3; dx <= 3; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= width) continue;
          const n4 = (yy * width + xx) * 4;
          if (maskRgba[n4 + 3] < 16 && lumaAt(pageRgba, n4) < 65 && isDarkBorderOutside(xx, yy)) {
            connectedToBorder = true;
            break;
          }
        }
      }

      if (connectedToBorder) {
        out[i4 + 3] = 0;
      }
    }
  }

  return out;
}

/**
 * Starts from a uniform base dilation and selectively adds up to `maxExtra` pixels
 * where high-contrast outlined or drop-shadowed typography leaves bright white halos (luma >= 215)
 * or dark outlines (luma <= 70) clinging to a contrasting masked stroke core.
 */
export function computeAdaptiveMaskDilation(
  pageRgba: Uint8ClampedArray,
  maskRgba: Uint8ClampedArray,
  width: number,
  height: number,
  baseRadius = 3,
  maxExtra = 3,
): Uint8ClampedArray {
  let cur = dilateAlphaBuffer(maskRgba, width, height, baseRadius);
  if (maxExtra <= 0 || pageRgba.length < width * height * 4) return cur;

  for (let pass = 0; pass < maxExtra; pass++) {
    const next = new Uint8ClampedArray(cur);
    let grew = false;
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const idx = y * width + x;
        const i4 = idx * 4;
        if (cur[i4 + 3] >= 16) continue;

        const lum = lumaAt(pageRgba, i4);
        const isWhiteHalo = lum >= 215;
        const isDarkHalo = lum <= 70;
        if (!isWhiteHalo && !isDarkHalo) continue;

        let adjMask = false;
        for (const [dx, dy] of [
          [-1, 0],
          [1, 0],
          [0, -1],
          [0, 1],
        ]) {
          const n4 = ((y + dy) * width + (x + dx)) * 4;
          if (cur[n4 + 3] >= 16) {
            adjMask = true;
            break;
          }
        }
        if (!adjMask) continue;

        let adjContrastCore = false;
        for (let dy = -3; dy <= 3 && !adjContrastCore; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= height) continue;
          for (let dx = -3; dx <= 3; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= width) continue;
            const n4 = (yy * width + xx) * 4;
            if (cur[n4 + 3] < 16) continue;
            const nLum = lumaAt(pageRgba, n4);
            if ((isWhiteHalo && nLum <= 115) || (isDarkHalo && nLum >= 175)) {
              adjContrastCore = true;
              break;
            }
          }
        }
        if (!adjContrastCore) continue;

        // Avoid growing dark pixels that look like straight outside panel borders
        if (isDarkHalo) {
          let darkOutside = 0;
          for (let oy = -2; oy <= 2; oy++) {
            const yy = y + oy;
            if (yy < 0 || yy >= height) continue;
            for (let ox = -2; ox <= 2; ox++) {
              const xx = x + ox;
              if (xx < 0 || xx >= width) continue;
              const o4 = (yy * width + xx) * 4;
              if (cur[o4 + 3] < 16 && lumaAt(pageRgba, o4) <= 70) darkOutside++;
            }
          }
          if (darkOutside >= 5) continue;
        }

        next[i4] = 239;
        next[i4 + 1] = 68;
        next[i4 + 2] = 68;
        next[i4 + 3] = 255;
        grew = true;
      }
    }
    cur = next;
    if (!grew) break;
  }

  return cur;
}

/**
 * Splits tall webtoon or high-DPI scan pages into overlapping vertical strips so UNet glyph
 * segmentation retains crisp resolution on tiny text and furigana instead of downscaling to 1024px once.
 */
export function planVerticalUnetTiles(
  width: number,
  height: number,
  maxSide = 1024,
): Array<{ top: number; height: number }> {
  if (width <= 0 || height <= 0) return [];
  if (height <= width * 1.65 || height <= 1600) {
    return [{ top: 0, height }];
  }
  const tileH = Math.min(height, Math.max(width, Math.max(maxSide, 1280)));
  if (tileH >= height) return [{ top: 0, height }];

  const overlap = 160;
  const step = Math.max(256, tileH - overlap);
  const tiles: Array<{ top: number; height: number }> = [];
  let top = 0;

  while (tiles.length < 6) {
    if (top + tileH >= height) {
      tiles.push({ top: Math.max(0, height - tileH), height: Math.min(tileH, height) });
      break;
    }
    tiles.push({ top, height: tileH });
    top += step;
  }

  if (tiles.length === 6) {
    const last = tiles[tiles.length - 1];
    if (last.top + last.height < height) {
      tiles[tiles.length - 1] = { top: Math.max(0, height - tileH), height: Math.min(tileH, height) };
    }
  }
  return tiles;
}
