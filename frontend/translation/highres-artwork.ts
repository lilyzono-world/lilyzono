import { asPixelBox, type PixelBox } from '../types/domain.js';
import { growMask, maskAt, type InstanceMask } from './highres-processing.js';

/** A broad effect can contain several large glyphs and unrelated small, distant islands. */
export function trimLargeEffectIslands(mask: InstanceMask, width: number, height: number): void {
  const { box, pixels } = mask;
  const w = box.right - box.left, h = box.bottom - box.top;
  if (w * h < width * height * 0.035 || !pixels.length || pixels.length > 4_000_000) return;
  const labels = new Int32Array(pixels.length);
  const queue = new Int32Array(pixels.length);
  const components: Array<{ area: number; left: number; top: number; right: number; bottom: number }> = [];
  for (let start = 0; start < pixels.length; start++) {
    if (!pixels[start] || labels[start]) continue;
    const id = components.length + 1;
    const bounds = { area: 1, left: w, top: h, right: 0, bottom: 0 };
    labels[start] = id; queue[0] = start;
    for (let head = 0; head < bounds.area; head++) {
      const index = queue[head], x = index % w, y = Math.floor(index / w);
      bounds.left = Math.min(bounds.left, x); bounds.right = Math.max(bounds.right, x + 1);
      bounds.top = Math.min(bounds.top, y); bounds.bottom = Math.max(bounds.bottom, y + 1);
      for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) {
        for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) {
          const next = yy * w + xx;
          if (pixels[next] && !labels[next]) { labels[next] = id; queue[bounds.area++] = next; }
        }
      }
    }
    components.push(bounds);
  }
  const largest = components.reduce((size, part) => Math.max(size, part.area), 0);
  const glyphs = components.filter(part => part.area >= largest * 0.3);
  // Avoid guessing the structure of a single large glyph with small marks.
  if (glyphs.length < 2) return;
  const near = Math.max(8, Math.round(Math.max(width, height) * 0.008));
  const keep = components.map(part => glyphs.some(glyph =>
    part.left <= glyph.right + near && part.right >= glyph.left - near &&
    part.top <= glyph.bottom + near && part.bottom >= glyph.top - near));
  for (let i = 0; i < labels.length; i++) if (labels[i] && !keep[labels[i] - 1]) pixels[i] = 0;
}

/** Remove continuous dark artwork passing through the automatic mask, with its antialiasing rim. */
export function protectConnectedArtwork(
  mask: InstanceMask, rgba: Uint8ClampedArray, width: number, height: number, glyphs?: InstanceMask,
): void {
  const b = mask.box;
  const context = 24;
  const left = Math.max(0, b.left - context), top = Math.max(0, b.top - context);
  const w = Math.min(width, b.right + context) - left, h = Math.min(height, b.bottom + context) - top;
  if (!mask.pixels.length || w * h > 4_000_000) return;
  const ink = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = ((top + y) * width + left + x) * 4;
    if ((rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) < 96 * 256) ink[y * w + x] = 1;
  }
  const queue = new Int32Array(ink.length);
  const mw = b.right - b.left;
  for (let start = 0; start < ink.length; start++) {
    if (!ink[start]) continue;
    ink[start] = 0; queue[0] = start;
    let count = 1, inside = 0, minX = w, maxX = 0, minY = h, maxY = 0;
    for (let head = 0; head < count; head++) {
      const index = queue[head], x = index % w, y = Math.floor(index / w);
      if (maskAt(mask, left + x, top + y)) inside++;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) {
        for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) {
          const next = yy * w + xx;
          if (ink[next]) { ink[next] = 0; queue[count++] = next; }
        }
      }
    }
    // Glyphs are mostly covered by the mask. A long stroke with most of its
    // ink continuing outside the mask is likely panel/balloon or drawing ink.
    if (!inside || inside * 3 >= count || Math.max(maxX - minX, maxY - minY) < 32) continue;
    for (let i = 0; i < count; i++) {
      const x = left + queue[i] % w, y = top + Math.floor(queue[i] / w);
      for (let yy = Math.max(b.top, y - 2); yy < Math.min(b.bottom, y + 3); yy++) {
        const from = Math.max(b.left, x - 2), to = Math.min(b.right, x + 3);
        for (let xx = from; xx < to; xx++) {
          // Artwork may touch a real outlined glyph. Preserve the stroke in
          // the dilation rim without restoring the classified glyph itself.
          if (!glyphs || !maskAt(glyphs, xx, yy)) mask.pixels[(yy - b.top) * mw + xx - b.left] = 0;
        }
      }
    }
  }
}

/** Tighten open-art SFX to model-supported pixels before adding the repair margin. */
export function restrictEffectMask(fitted: InstanceMask, proposal: InstanceMask, width: number, height: number): InstanceMask {
  // The fitted mask closes counters and finds stroke edges. Restrict its
  // additions which stray well beyond the model's actual glyph segmentation.
  const support = growMask(proposal, asPixelBox({ left: 0, top: 0, right: width, bottom: height }), width, height, 5);
  const pixels = fitted.pixels.slice();
  const box = fitted.box, w = box.right - box.left;
  for (let y = box.top; y < box.bottom; y++) for (let x = box.left; x < box.right; x++) {
    if (!maskAt(support, x, y)) pixels[(y - box.top) * w + x - box.left] = 0;
  }
  return { box, pixels };
}

/** Keep a compact horizontal SFX together without absorbing distant art islands. */
export function trimDetachedEffectInk(mask: InstanceMask, source: PixelBox): void {
  const { box, pixels } = mask, w = box.right - box.left, h = box.bottom - box.top;
  const line = source.bottom - source.top;
  if (source.right - source.left < 2 * line || line < 1 || pixels.length > 1_000_000) return;
  // Group glyphs along a line using their occupied columns. A natural break
  // between glyphs is shorter than a detached drawing fragment's gap.
  const occupied = new Uint32Array(w);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (pixels[y * w + x]) occupied[x]++;
  const runs: Array<{ start: number; end: number; area: number }> = [];
  const gap = Math.max(12, Math.round(line * 0.55));
  for (let x = 0; x < w; x++) {
    if (!occupied[x]) continue;
    const last = runs.at(-1);
    if (last && x - last.end <= gap) { last.end = x + 1; last.area += occupied[x]; }
    else runs.push({ start: x, end: x + 1, area: occupied[x] });
  }
  if (runs.length < 2) return;
  const main = runs.reduce((a, b) => a.area >= b.area ? a : b);
  for (const run of runs) {
    if (run.area * 2 > main.area) continue;
    for (let y = 0; y < h; y++) pixels.fill(0, y * w + run.start, y * w + run.end);
  }
}

/** Include blank counters inside large hollow SFX without touching open or textured areas. */
export function fillOutlinedCounters(mask: InstanceMask, rgba: Uint8ClampedArray, pageWidth: number): void {
  const { box, pixels } = mask;
  const w = box.right - box.left;
  const h = box.bottom - box.top;
  if (!pixels.length || pixels.length > 4_000_000) return;
  const seen = new Uint8Array(pixels.length);
  const queue = new Int32Array(pixels.length);
  for (let seed = 0; seed < pixels.length; seed++) {
    if (seen[seed] || pixels[seed]) continue;
    let count = 1, bright = 0, open = false;
    queue[0] = seed;
    seen[seed] = 1;
    for (let head = 0; head < count; head++) {
      const i = queue[head], x = i % w, y = Math.floor(i / w);
      const p = ((box.top + y) * pageWidth + box.left + x) * 4;
      if (Math.min(rgba[p], rgba[p + 1], rgba[p + 2]) >= 220) bright++;
      if (x === 0 || y === 0 || x + 1 === w || y + 1 === h) open = true;
      const visit = (next: number) => {
        if (!pixels[next] && !seen[next]) { seen[next] = 1; queue[count++] = next; }
      };
      if (x > 0) visit(i - 1);
      if (x + 1 < w) visit(i + 1);
      if (y > 0) visit(i - w);
      if (y + 1 < h) visit(i + w);
    }
    if (!open && count >= 12 && count <= pageWidth ** 2 * 0.015 && bright >= count * 0.86) {
      for (let i = 0; i < count; i++) pixels[queue[i]] = 255;
    }
  }
}
