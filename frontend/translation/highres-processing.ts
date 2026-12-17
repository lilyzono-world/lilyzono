import { asPixelBox, type PixelBox } from '../types/domain.js';

// Koharu 3fb220a6: processor.rs, suppress.rs and detect/layers.rs (MIT).
// Keep logits until page-space bilinear interpolation; thresholding first
// changes the thin strokes that this model was trained to segment.
export const HIGHRES_SIDE = 1920;
export const HIGHRES_MASK_SIDE = 480;
export const HIGHRES_DILATION = 10;
export const HIGHRES_THRESHOLDS = [0.25, 0.3, 0.5, 0.4, Infinity];
export interface InstanceMask { box: PixelBox; pixels: Uint8Array }
export interface HighResDetection { query: number; label: number; score: number; box: PixelBox; mask: InstanceMask }
const area = (b: PixelBox): number => Math.max(0, b.right - b.left) * Math.max(0, b.bottom - b.top);
export const intersection = (a: PixelBox, b: PixelBox): number =>
  Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
  Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
const overlap = (a: PixelBox, b: PixelBox): [number, number] => {
  const n = intersection(a, b), aa = area(a), ab = area(b);
  return [n / Math.max(1, aa + ab - n), n / Math.max(1, Math.min(aa, ab))];
};
const union = (a: PixelBox, b: PixelBox): PixelBox => asPixelBox({
  left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom),
});
export function selectedQueries(logits: Float32Array): Array<{ query: number; label: number; score: number }> {
  const ranked = Array.from(logits, (v, i) => ({ query: Math.floor(i / 5), label: i % 5, score: 1 / (1 + Math.exp(-v)) }))
    .sort((a, b) => b.score - a.score).slice(0, 160).filter(d => d.score > HIGHRES_THRESHOLDS[d.label]);
  const chosen = new Map<number, typeof ranked[number]>();
  for (const d of ranked) if (!chosen.has(d.query) || d.label === 0) chosen.set(d.query, d);
  return ranked.filter(d => chosen.get(d.query) === d);
}

/** Consider compact missed lettering only when a second query agrees on its location. */
export function corroboratedLettering(
  logits: Float32Array, boxes: Float32Array, width: number, height: number, retained: Set<number>,
): Array<{ query: number; label: number; score: number; support: number[] }> {
  const side = Math.max(width, height);
  const options = Array.from({ length: boxes.length / 4 }, (_, query) => {
    const [x, y, w, h] = boxes.subarray(query * 4, query * 4 + 4);
    const box = asPixelBox({ left: (x - w / 2) * side, top: (y - h / 2) * side,
      right: (x + w / 2) * side, bottom: (y + h / 2) * side });
    const scores = [0, 1].map(label => 1 / (1 + Math.exp(-logits[query * 5 + label])));
    return { query, box, scores, w: w * side, h: h * side };
  });
  const agrees = (a: PixelBox, b: PixelBox): boolean => {
    const [iou, nested] = overlap(a, b);
    return iou >= 0.42 || nested >= 0.8 && iou >= 0.26;
  };
  const weak = options.flatMap(candidate => {
    const { query, box, scores, w, h } = candidate;
    const label = scores[0] >= scores[1] ? 0 : 1;
    const score = scores[label];
    if (retained.has(query) || score < (label === 0 ? 0.18 : 0.19) ||
      Math.min(w, h) < side * 0.023 || Math.max(w, h) > side * 0.34 ||
      w * h > width * height * 0.055 || Math.max(w, h) > Math.min(w, h) * 4) return [];
    const support = options.filter(other => other.query !== query && other.scores[label] >= 0.135 && agrees(box, other.box))
      .sort((a, b) => b.scores[label] - a.scores[label]);
    return support.length ? [{ query, label, score, box,
      support: label === 0 ? support.filter(other => {
        const centers = h >= w ? [box.top + box.bottom, other.box.top + other.box.bottom]
          : [box.left + box.right, other.box.left + other.box.right];
        return other.scores[label] >= 0.15 && Math.abs(centers[0] - centers[1]) <= Math.max(w, h) * 0.28;
      }).slice(0, 3).map(other => other.query) : [],
    }] : [];
  });
  const chosen: typeof weak = [];
  for (const candidate of weak.sort((a, b) => b.score - a.score)) {
    if (!chosen.some(other => agrees(candidate.box, other.box))) chosen.push(candidate);
    if (chosen.length === 6) break;
  }
  return chosen.map(({ query, label, score, support }) => ({ query, label, score, support }));
}

export function projectMask(logits: Float32Array, width: number, height: number, side = HIGHRES_MASK_SIDE): InstanceMask {
  const empty = (): InstanceMask => ({
    box: asPixelBox({ left: 0, top: 0, right: 0, bottom: 0 }), pixels: new Uint8Array(),
  });
  const scale = side / Math.max(width, height);
  let minX = side, minY = side, maxX = -1, maxY = -1;
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    if (logits[y * side + x] > 0) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
  }
  if (maxX < 0) return empty();
  // Bilinear interpolation can only be positive within one grid cell of
  // positive logits. Keep that border and use the original arithmetic inside.
  const fromX = Math.max(0, Math.floor((minX - 0.5) / scale - 0.5));
  const fromY = Math.max(0, Math.floor((minY - 0.5) / scale - 0.5));
  const untilX = Math.min(width, Math.ceil((maxX + 1.5) / scale - 0.5) + 1);
  const untilY = Math.min(height, Math.ceil((maxY + 1.5) / scale - 0.5) + 1);
  if (untilX <= fromX || untilY <= fromY) return empty();
  const stride = untilX - fromX;
  const projected = new Uint8Array(stride * (untilY - fromY));
  const columns = new Int32Array(stride), fractions = new Float64Array(stride);
  for (let x = fromX; x < untilX; x++) {
    const fx = Math.max(0, (x + 0.5) * scale - 0.5);
    columns[x - fromX] = Math.floor(fx);
    fractions[x - fromX] = fx - columns[x - fromX];
  }
  let l = width, t = height, r = 0, b = 0;
  for (let y = fromY; y < untilY; y++) {
    const fy = Math.max(0, (y + 0.5) * scale - 0.5), y0 = Math.floor(fy), y1 = Math.min(side - 1, y0 + 1), wy = fy - y0;
    for (let x = fromX; x < untilX; x++) {
      const x0 = columns[x - fromX], x1 = Math.min(side - 1, x0 + 1), wx = fractions[x - fromX];
      const value = (1 - wy) * ((1 - wx) * logits[y0 * side + x0] + wx * logits[y0 * side + x1]) +
        wy * ((1 - wx) * logits[y1 * side + x0] + wx * logits[y1 * side + x1]);
      if (value <= 0 || Number.isNaN(value)) continue;
      projected[(y - fromY) * stride + x - fromX] = 255;
      l = Math.min(l, x); t = Math.min(t, y); r = Math.max(r, x + 1); b = y + 1;
    }
  }
  if (r <= l) return empty();
  const pixels = new Uint8Array((r - l) * (b - t));
  for (let y = t; y < b; y++) {
    const offset = (y - fromY) * stride - fromX;
    pixels.set(projected.subarray(offset + l, offset + r), (y - t) * (r - l));
  }
  return { box: asPixelBox({ left: l, top: t, right: r, bottom: b }), pixels };
}
export function clipInstanceMask(mask: InstanceMask, limits: PixelBox): InstanceMask {
  const box = asPixelBox({ left: Math.max(limits.left, mask.box.left), top: Math.max(limits.top, mask.box.top),
    right: Math.min(limits.right, mask.box.right), bottom: Math.min(limits.bottom, mask.box.bottom) });
  const width = box.right - box.left;
  const height = box.bottom - box.top;
  if (width <= 0 || height <= 0) return { box: mask.box, pixels: new Uint8Array() };
  const pixels = new Uint8Array(width * height);
  const sourceWidth = mask.box.right - mask.box.left;
  for (let y = 0; y < height; y++) {
    const offset = (box.top + y - mask.box.top) * sourceWidth + box.left - mask.box.left;
    pixels.set(mask.pixels.subarray(offset, offset + width), y * width);
  }
  return { box, pixels };
}

export function combineInstanceMasks(a: InstanceMask, b: InstanceMask): InstanceMask {
  if (!b.pixels.length) return a;
  if (!a.pixels.length) return b;
  const box = union(a.box, b.box);
  const width = box.right - box.left;
  const pixels = new Uint8Array(width * (box.bottom - box.top));
  for (let y = box.top; y < box.bottom; y++) for (let x = box.left; x < box.right; x++) {
    pixels[(y - box.top) * width + x - box.left] = maskAt(a, x, y) || maskAt(b, x, y);
  }
  return { box, pixels };
}

export function maskAt(mask: InstanceMask, x: number, y: number): number {
  const b = mask.box;
  return x >= b.left && x < b.right && y >= b.top && y < b.bottom ? mask.pixels[(y - b.top) * (b.right - b.left) + x - b.left] : 0;
}
function shared(a: InstanceMask, b: InstanceMask): number {
  let count = 0, ca = 0, cb = 0;
  for (let y = a.box.top; y < a.box.bottom; y++) for (let x = a.box.left; x < a.box.right; x++) {
    if (maskAt(a, x, y)) { ca++; if (maskAt(b, x, y)) count++; }
  }
  for (const value of b.pixels) if (value) cb++;
  return count / Math.max(1, Math.min(ca, cb));
}
export function suppressDetections(detections: HighResDetection[]): HighResDetection[] {
  const kept: HighResDetection[] = [];
  for (const candidate of [...detections].sort((a, b) => b.score - a.score)) {
    if (!kept.some(other => {
      if (other.label !== candidate.label || candidate.label === 1) return false;
      const [iou, nested] = overlap(other.box, candidate.box);
      return iou >= 0.5 || candidate.label === 0 && nested >= 0.8;
    })) kept.push(candidate);
  }
  return kept;
}
export function mergeEffects(detections: HighResDetection[]): HighResDetection[] {
  const other = detections.filter(d => d.label !== 1);
  let effects = detections.filter(d => d.label === 1);
  for (;;) {
    const kept: HighResDetection[] = [];
    for (const d of effects.sort((a, b) => b.score - a.score)) {
      const target = kept.find(k => { const [iou, nested] = overlap(k.box, d.box); return (iou >= 0.5 || nested >= 0.8) && shared(k.mask, d.mask) >= 0.5; });
      if (!target) { kept.push(d); continue; }
      const aa = area(target.box), ab = area(d.box);
      target.score = (target.score * aa + d.score * ab) / Math.max(1, aa + ab);
      target.box = union(target.box, d.box);
      target.mask = combineInstanceMasks(target.mask, d.mask);
    }
    if (kept.length === effects.length) return [...other, ...kept];
    effects = kept;
  }
}
export function disjointMasks(detections: HighResDetection[]): void {
  const texts = detections.filter(d => d.label < 2).sort((a, b) => area(a.box) - area(b.box));
  const distance = (b: PixelBox, x: number, y: number): number =>
    Math.max(0, b.left - x - 0.5, x + 0.5 - b.right) ** 2 + Math.max(0, b.top - y - 0.5, y + 0.5 - b.bottom) ** 2;
  for (let i = 0; i < texts.length; i++) for (const larger of texts.slice(i + 1)) {
    const small = texts[i], a = small.mask, b = larger.mask;
    for (let y = Math.max(a.box.top, b.box.top); y < Math.min(a.box.bottom, b.box.bottom); y++)
      for (let x = Math.max(a.box.left, b.box.left); x < Math.min(a.box.right, b.box.right); x++) {
        if (!maskAt(a, x, y) || !maskAt(b, x, y)) continue;
        const drop = distance(larger.box, x, y) < distance(small.box, x, y) ? a : b;
        drop.pixels[(y - drop.box.top) * (drop.box.right - drop.box.left) + x - drop.box.left] = 0;
      }
  }
}

/** Koharu detect/layers.rs: crop to the fitted box, then square (LInf) dilation. */
export function growMask(mask: InstanceMask, source: PixelBox, width: number, height: number, radius = HIGHRES_DILATION): InstanceMask {
  const b = mask.box;
  const box = asPixelBox({ left: Math.max(0, b.left - radius), top: Math.max(0, b.top - radius),
    right: Math.min(width, b.right + radius), bottom: Math.min(height, b.bottom + radius) });
  const w = box.right - box.left, h = box.bottom - box.top;
  const horizontal = new Uint8Array(w * h), pixels = new Uint8Array(w * h);
  // Two sliding windows implement the same square kernel in linear time.
  for (let y = box.top; y < box.bottom; y++) {
    const on = (x: number): number => x + 0.5 >= source.left && x + 0.5 <= source.right && y + 0.5 >= source.top && y + 0.5 <= source.bottom && maskAt(mask, x, y) ? 1 : 0;
    let count = 0;
    for (let x = box.left - radius; x <= box.left + radius; x++) count += on(x);
    for (let x = 0; x < w; x++) {
      horizontal[(y - box.top) * w + x] = count ? 255 : 0;
      count += on(box.left + x + radius + 1) - on(box.left + x - radius);
    }
  }
  for (let x = 0; x < w; x++) {
    let count = 0;
    for (let y = 0; y <= Math.min(radius, h - 1); y++) if (horizontal[y * w + x]) count++;
    for (let y = 0; y < h; y++) {
      pixels[y * w + x] = count ? 255 : 0;
      if (y + radius + 1 < h && horizontal[(y + radius + 1) * w + x]) count++;
      if (y - radius >= 0 && horizontal[(y - radius) * w + x]) count--;
    }
  }
  return { box, pixels };
}
