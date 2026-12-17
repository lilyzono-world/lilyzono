import { detectPageCrop } from './reader-fit.js';
import type { ScanRegion } from './scan-pro.js';

// All four measurements are distances IN from the original edges. Round
// outwards, and convert the far edges to coordinates only in result().
type Insets = { left: number; top: number; right: number; bottom: number };
const inset = (pixels: number, size: number) => Math.floor(1000 * pixels / size);
type Pixel = (along: number, depth: number) => number;

// Walk in from the outside only. Allow sparse icons and codec noise, but
// require an abrupt, sustained change across most of the screen.
function flatBand(pixel: Pixel, span: number, limit: number) {
  const samples = Array.from({ length: 11 }, (_, i) => pixel(Math.floor(span * (i + .5) / 11), 1));
  const base = samples.sort((a, b) => a - b)[5];
  if (base > 80 && base < 185) return;
  function changed(depth: number, tolerance: number) {
    let count = 0;
    for (let i = 0; i < span; i++) if (Math.abs(pixel(i, depth) - base) > tolerance) count++;
    return count / span;
  }
  let noise = 0;
  for (let depth = 0; depth < limit; depth++) {
    const fraction = changed(depth, 22);
    if (fraction < .5) { noise += fraction; continue; }
    if (depth < 4 || noise > depth * .17 || changed(depth + 1, 38) < .5 || changed(depth + 2, 38) < .4) return;
    return { depth, base, noise: noise / depth };
  }
}

function phoneBar(pixel: Pixel, w: number, h: number, bottom: boolean) {
  const band = flatBand(pixel, w, h * .12);
  if (!band || band.depth < h * .012) return;
  // Ignore the possibly blended boundary row. Look for clock + battery at
  // opposite ends, three navigation buttons, or a centred gesture handle.
  let left = 0, middle = 0, right = 0, handle = false, rows = 0;
  for (let d = 1; d < band.depth - 1; d++) {
    let run = 0, ink = 0;
    for (let x = 0; x < w; x++) {
      if (Math.abs(pixel(x, d) - band.base) < 55) { run = 0; continue; }
      if (x < w * .34) left++;
      else if (x >= w * .66) right++;
      else middle++;
      run++; ink++;
      if (run >= w * .08 && x >= w * .5 && x - run < w * .5) handle = true;
    }
    if (ink >= w * .01) rows++;
  }
  // Vertical panel edges continue through the whole margin, unlike icons.
  if (rows > (band.depth - 2) * .8) return;
  const min = Math.max(2, w * band.depth * .001);
  const ends = left >= min && right >= min;
  const marked = bottom ? handle || (ends && middle >= min) : ends && middle <= left + right;
  return { ...band, marked };
}

// Phone viewers often put the page inside a second rectangle below the URL
// bar. Look for a sustained transition from the surrounding matte to paper
// or artwork, not just the first change in colour at the status bar.
function pageEdge(pixel: Pixel, span: number, limit: number) {
  const points = Array.from({ length: 48 }, (_, i) => Math.floor(span * (i + .5) / 48));
  let base = 0, run = 0, busy = 0, layers = 0;
  function count(d: number, ref: number, tolerance: number) {
    let different = 0;
    for (const x of points) if (Math.abs(pixel(x, d) - ref) > tolerance) different++;
    return different;
  }
  for (let depth = 0; depth < limit; depth++) {
    const row = points.map(x => pixel(x, depth)).sort((a, b) => a - b);
    const median = row[24];
    const noisy = count(depth, median, 17);
    if (run >= 3 && count(depth, base, 22) >= 23 && count(depth + 1, base, 22) >= 21 &&
        count(depth + 2, base, 22) >= 21) {
      // A new dark/grey, nearly solid layer is often just the viewer
      // background. Stop at the first paper edge; never trace internal panels.
      if (median >= 225 || noisy >= 8 || count(depth + 2, median, 20) >= 12) {
        return { depth, base, layers };
      }
      layers++;
    }
    if (noisy > 13) {
      if (++busy > 2) return;
      continue;
    }
    busy = 0;
    if (Math.abs(median - base) > 14) { run = 0; base = median; }
    run++;
  }
}

function comicBounds(tone: Pixel, w: number, h: number, outer: Insets): Insets {
  const top = pageEdge(tone, w, h * .35);
  const bottom = pageEdge((x, d) => tone(x, h - d - 1), w, h * .35);
  const ui = outer.top || outer.bottom;
  const start = top?.depth ?? 0, end = bottom?.depth ?? 0;
  const height = h - start - end;
  const padded = top && bottom && height >= h * .4 && Math.abs(top.base - bottom.base) < 22 &&
    Math.max(top.base, bottom.base) < 216 && Math.min(start, end) >= h * .065 &&
    (start + end >= h * .18 || ui || top.layers || bottom.layers);
  // A narrow, plain enclosing border is ambiguous. Require evidence of UI,
  // substantial letterboxing, or an additional distinct background layer.
  if (!padded && !ui) return outer;
  const a = padded || (top?.layers && start > h * .07) ? start : Math.round(outer.top * h / 1000);
  const b = padded || (bottom?.layers && end > h * .07) ? end : Math.round(outer.bottom * h / 1000);
  if (h - a - b < h * .4) return outer;
  const edges = { ...outer, top: inset(a, h), bottom: inset(b, h) };
  const left = pageEdge((y, d) => tone(d, a + y), h - a - b, w * .3);
  const right = pageEdge((y, d) => tone(w - 1 - d, a + y), h - a - b, w * .3);
  if (left && right && Math.max(left.base, right.base) < 216 && Math.abs(left.base - right.base) < 22 &&
      Math.abs(left.depth - right.depth) <= w * .055 && Math.min(left.depth, right.depth) >= w * .012) {
    edges.left = inset(left.depth, w);
    edges.right = inset(right.depth, w);
  }
  return edges;
}

function measure(data: Uint8ClampedArray, w: number, h: number): Insets {
  const edges = { left: 0, top: 0, right: 0, bottom: 0 };
  const tone = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    return (data[i] + 2 * data[i + 1] + data[i + 2]) / 4;
  };
  if (w >= h * .8) {
    // Keep the reader's full-page / two-page spread logic for desktop tabs.
    const page = detectPageCrop(data, w, h);
    const base = tone(Math.floor(w * .08), Math.floor(h * .34));
    if (!page || base > 200) return edges;
    // A dark surround on all four sides may be a panel border.
    const enclosed = [1, h - 2].every(y => {
      for (let x = page.x; x < page.x + page.width; x++) if (Math.abs(tone(x, y) - base) > 22) return false;
      return true;
    });
    if (enclosed) return edges;
    return { left: inset(page.x, w), right: inset(w - page.x - page.width, w),
      top: inset(page.y, h), bottom: inset(h - page.y - page.height, h) };
  }

  const top = phoneBar(tone, w, h, false);
  const bottom = phoneBar((x, d) => tone(x, h - 1 - d), w, h, true);
  // Plain black panel borders and white paper are not evidence of a UI.
  // Accept an unmarked companion only if it matches the marked bar.
  const matching = top && bottom && Math.abs(top.base - bottom.base) < 18;
  const start = top && (top.marked || (matching && bottom?.marked)) ? top.depth : 0;
  const end = bottom && (bottom.marked || (matching && top?.marked)) ? bottom.depth : 0;
  edges.top = inset(start, h); edges.bottom = inset(end, h);

  // Check the full retained height, not just the middle panel. Without UI
  // require wide gutters and reject a frame enclosing the artwork.
  const ui = start || end;
  const page = comicBounds(tone, w, h, edges);
  if (page.top !== edges.top || page.bottom !== edges.bottom || page.left) return page;
  if (!ui && (top || bottom)) return edges;
  const span = h - start - end;
  const left = flatBand((i, d) => tone(d, start + i), span, w * .3);
  const right = flatBand((i, d) => tone(w - 1 - d, start + i), span, w * .3);
  if (!left || !right || Math.max(left.base, right.base) > 80 || Math.abs(left.base - right.base) > 12
    || Math.max(left.noise, right.noise) > .04 || Math.abs(left.depth - right.depth) > w * .025) return edges;
  if (Math.min(left.depth, right.depth) < w * (ui ? .05 : .12)) return edges;
  edges.left = inset(left.depth, w);
  edges.right = inset(right.depth, w);
  return edges;
}

/** One accumulator per recording. add() never writes to or retains the saved frame. */
export function createVideoCrop() {
  const samples: Insets[] = [];
  let seen = 0, next = 1, attempts = 0;
  function add(frame: HTMLCanvasElement, individual = false): ScanRegion | undefined {
    // Only accepted pages request an individual box. The common fallback
    // remains bounded to the same spread of at most 16 small samples.
    const vote = ++seen === next && attempts < 16;
    if (!vote && !individual) return;
    if (vote) {
      attempts++;
      next += Math.max(1, Math.floor(next * .65));
    }
    const scale = Math.min(1, 400 / Math.max(frame.width, frame.height));
    const w = Math.round(frame.width * scale), h = Math.round(frame.height * scale);
    if (w < 100 || h < 80) return;
    let canvas: HTMLCanvasElement | undefined;
    try {
      canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(frame, 0, 0, w, h);
      const { data } = ctx.getImageData(0, 0, w, h);
      if (data.length !== w * h * 4) return;
      const edges = measure(data, w, h);
      if (vote) samples.push(edges);
      const { left, top, right, bottom } = edges;
      if (individual && (left || top || right || bottom)) {
        return { left, top, right: 1000 - right, bottom: 1000 - bottom };
      }
    } catch { /* Optional suggestion: a failed readback must not interrupt extraction. */ }
    finally { if (canvas) canvas.width = canvas.height = 0; }
  }

  function result(): ScanRegion | undefined {
    if (!samples.length) return;
    // Vote per edge so a changing footer cannot invalidate a stable status
    // bar. Include misses in the denominator and leave the outermost edge.
    function common(edge: keyof Insets) {
      const values = samples.map(s => s[edge]).sort((a, b) => a - b);
      const median = values[Math.floor(values.length / 2)];
      const close = values.filter(v => v > 0 && Math.abs(v - median) <= 7);
      return close.length >= samples.length * .7 ? close[0] : 0;
    }
    const top = common('top'), bottom = common('bottom');
    const left = common('left'), right = common('right');
    if (!top && !bottom && !(left && right)) return;
    return { top, bottom: 1000 - bottom, left: right ? left : 0, right: left ? 1000 - right : 1000 };
  }
  return { add, result };
}
