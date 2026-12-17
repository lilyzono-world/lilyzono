import { makePredictor } from './reader-enhance-model.js';

export interface RecoverySettings {
  scale: 1 | 2 | 4;
  denoise: boolean;
  sharpen: boolean;
  tones: boolean;
}

export const MAX_SOURCE_BYTES = 32 * 1024 * 1024;
const MAX_SIDE = 16384;
const MAX_PIXELS = 16 * 1024 * 1024;
const STRIP_PIXELS = 256 * 1024;

export function fitsRecovery(width: number, height: number, scale: number): boolean {
  return (scale === 1 || scale === 2 || scale === 4) &&
    Number.isInteger(width) && width > 0 && width * scale <= MAX_SIDE &&
    Number.isInteger(height) && height > 0 && height * scale <= MAX_SIDE &&
    width * height * scale * scale <= MAX_PIXELS;
}

/** Reject oversized common raster headers before asking the browser to decode.
 * Natural (orientation-aware) dimensions are checked again before canvas allocation. */
export async function checkRecoverySource(image: Blob): Promise<void> {
  if (!image.size || image.size > MAX_SOURCE_BYTES) throw new RangeError();
  const bytes = new DataView(await image.slice(0, 256 * 1024).arrayBuffer());
  if (bytes.byteLength < 12) throw new Error('Invalid image');
  const check = (w: number, h: number) => { if (!fitsRecovery(w, h, 1)) throw new RangeError(); };
  const tag = bytes.getUint32(0);
  if (tag === 0x89504e47) return check(bytes.getUint32(16), bytes.getUint32(20)); // PNG
  if (tag >>> 8 === 0x474946) return check(bytes.getUint16(6, true), bytes.getUint16(8, true));
  if (tag >>> 16 === 0xffd8) { // JPEG: skip APP/EXIF and quantisation tables up to SOF
    for (let pos = 2; pos + 9 < bytes.byteLength && bytes.getUint8(pos) === 255;) {
      const marker = bytes.getUint8(++pos);
      if (marker === 255) continue;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return check(bytes.getUint16(pos + 6), bytes.getUint16(pos + 4));
      }
      if (marker === 0xda) break;
      pos += 1 + bytes.getUint16(pos + 1);
    }
  }
  if (tag === 0x52494646 && bytes.getUint32(8) === 0x57454250) { // WebP
    const chunk = bytes.getUint32(12);
    if (chunk === 0x56503858) return check(1 + (bytes.getUint32(23, true) >>> 8), 1 + (bytes.getUint32(26, true) >>> 8));
    if (chunk === 0x5650384c) {
      const size = bytes.getUint32(21, true);
      return check(1 + (size & 16383), 1 + ((size >>> 14) & 16383));
    }
    if (chunk === 0x56503820) return check(bytes.getUint16(26, true) & 16383, bytes.getUint16(28, true) & 16383);
  }
  if (bytes.getUint32(4) === 0x66747970) { // AVIF image spatial extent properties
    let found = false;
    for (let i = 8; i + 16 <= bytes.byteLength; i++) {
      if (bytes.getUint32(i) !== 0x69737065 || bytes.getUint32(i - 4) !== 20) continue;
      check(bytes.getUint32(i + 8), bytes.getUint32(i + 12));
      found = true;
    }
    if (found) return;
  }
  throw new Error('Unsupported image header');
}

const luma = (data: Uint8ClampedArray, i: number) =>
  (77 * data[i] + 150 * data[i + 1] + 29 * data[i + 2]) / 256;

// Alternating 2×2 cells (dots or crosshatching), not just a single hard edge.
function screened(p: Float32Array): boolean {
  let count = 0;
  for (let i = 0; i < 4; i++) {
    const a = p[i & 1 ? 4 : 3], b = p[i & 2 ? 6 : 1];
    const d = p[corners[i]];
    if (a * b > 100 && Math.abs(a - b) < Math.abs(a + b) * 0.42 && Math.abs(d) < Math.abs(a + b) * 0.28) count++;
  }
  return count >= 2;
}

const corners = [0, 2, 5, 7];

/** One stride-1 cleanup pass or one stride-2 subpixel pass. Never modify the
 * source. Border replication also handles a one-pixel-wide or high strip. */
function pass(data: Uint8ClampedArray, width: number, height: number, opts: RecoverySettings, up: boolean) {
  const out = new Uint8ClampedArray(data.length * (up ? 4 : 1));
  const predict = up ? makePredictor() : undefined;
  const patch = new Float32Array(8), neighbours = new Int32Array(8);
  const stride = width * 4;
  for (let y = 0; y < height; y++) {
    const top = y ? -stride : 0, bottom = y + 1 < height ? stride : 0;
    for (let x = 0; x < width; x++) {
      const i = y * stride + 4 * x, left = x ? -4 : 0, right = x + 1 < width ? 4 : 0;
      neighbours[0] = i + top + left; neighbours[1] = i + top; neighbours[2] = i + top + right;
      neighbours[3] = i + left; neighbours[4] = i + right;
      neighbours[5] = i + bottom + left; neighbours[6] = i + bottom; neighbours[7] = i + bottom + right;
      const centre = luma(data, i);
      let opaque = data[i + 3] === 255, low = 0, high = 0;
      for (let k = 0; k < 8; k++) {
        const pos = neighbours[k];
        if (data[pos + 3] !== 255) opaque = false;
        const d = patch[k] = luma(data, pos) - centre;
        low = Math.min(low, d); high = Math.max(high, d);
      }
      // Preserve transparent edges without bleeding the hidden RGB of adjacent pixels.
      const protect = !opaque || (opts.tones && screened(patch));
      if (predict) {
        const residual = protect || low === high ? null : predict(patch);
        for (let p = 0; p < 4; p++) {
          const dest = 4 * ((y * 2 + (p >> 1)) * width * 2 + x * 2 + (p & 1));
          const a = p & 1 ? 4 : 3, b = p & 2 ? 6 : 1, c = corners[p];
          // Reconstruct luma with the net, interpolate chroma bilinearly. Clamp to the
          // local ink range to avoid ringing, including on the second (4×) pass.
          const delta = residual ? Math.min(high, Math.max(low, residual[p])) -
            (3 * patch[a] + 3 * patch[b] + patch[c]) / 16 : 0;
          for (let ch = 0; ch < 3; ch++) {
            out[dest + ch] = protect ? data[i + ch] : delta + (9 * data[i + ch] +
              3 * data[neighbours[a] + ch] + 3 * data[neighbours[b] + ch] + data[neighbours[c] + ch]) / 16;
          }
          out[dest + 3] = data[i + 3];
        }
        continue;
      }
      // Bilateral JPEG cleanup: only average similar colours. A separate, gated
      // high-pass on luma tightens lines without amplifying flat-field noise.
      let r = 0, g = 0, b = 0, weight = 2;
      if (opts.denoise && !protect) {
        for (let k = 0; k < 8; k++) {
          const j = neighbours[k];
          const dr = data[j] - data[i], dg = data[j + 1] - data[i + 1], db = data[j + 2] - data[i + 2];
          const w = Math.max(0, 1 - (dr * dr + dg * dg + db * db) / (3 * 30 * 30));
          r += dr * w; g += dg * w; b += db * w; weight += w;
        }
      }
      const line = opts.sharpen && !protect && high - low > 38
        ? Math.min(26, Math.max(-26, -0.14 * (patch[1] + patch[3] + patch[4] + patch[6]))) : 0;
      out[i] = data[i] + r / weight + line;
      out[i + 1] = data[i + 1] + g / weight + line;
      out[i + 2] = data[i + 2] + b / weight + line;
      out[i + 3] = data[i + 3];
    }
  }
  return out;
}

/** Full-width tiles with a halo for cleanup + both neural passes. Discard the
 * halo when compositing so the result does not depend on the strip height. */
export function* recoveryStrips(width: number, height: number, scale: number) {
  if (!fitsRecovery(width, height, scale)) throw new RangeError();
  const step = Math.max(1, Math.floor(STRIP_PIXELS / (width * scale * scale)));
  for (let y = 0; y < height; y += step) {
    const rows = Math.min(step, height - y);
    const start = Math.max(0, y - 3), end = Math.min(height, y + rows + 3);
    yield { start, height: end - start, skip: y - start, rows };
  }
}

export function recoverStrip(source: Uint8ClampedArray, width: number, height: number, opts: RecoverySettings) {
  if (!fitsRecovery(width, height, opts.scale) || source.length !== width * height * 4) throw new RangeError();
  let data = opts.denoise || opts.sharpen ? pass(source, width, height, opts, false) : source;
  for (let scale = 1; scale < opts.scale; scale *= 2) {
    data = pass(data, width * scale, height * scale, opts, true);
  }
  return data;
}
