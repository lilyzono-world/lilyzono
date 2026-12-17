import { pixelBox } from './local-typeset/geometry.js';
import { balloonLobe, type LobeRow } from './photoshop-lobes.js';
import { requireOffscreen2d } from './types/dom.js';
import { type DialogueEntry, type PixelBox, type RawBox } from './types/domain.js';

export interface BalloonProfile {
  x: number;
  y: number;
  outlined: boolean;
  lobe?: boolean;
  step: number;
  rows: LobeRow[];
}

interface InternalShape {
  x: number;
  y: number;
  rows: LobeRow[];
  lobe?: boolean;
  width: number;
}

const center = (box: RawBox): [number, number] => [
  (box.left + box.right) / 2,
  (box.top + box.bottom) / 2,
];
const clamp = (n: number, low: number, high: number): number => Math.max(low, Math.min(high, n));

function percentile(values: ReadonlyArray<number>, fraction: number): number {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) * fraction)];
}

export async function balloonProfiles(
  image: Blob,
  entries: ReadonlyArray<DialogueEntry>,
  width: number,
  height: number,
): Promise<Array<BalloonProfile | null>> {
  const bitmap = await createImageBitmap(image);
  const scale = Math.min(1, 1400 / Math.max(width, height));
  const w = Math.round(width * scale), h = Math.round(height * scale);
  const canvas = new OffscreenCanvas(w, h);
  const context = requireOffscreen2d(canvas, { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  const { data } = context.getImageData(0, 0, w, h);
  const gray = new Uint8Array(w * h);
  for (let i = 0; i < gray.length; i++) {
    gray[i] =
      data[i * 4 + 3] < 128 ? 255 : (3 * data[i * 4] + 6 * data[i * 4 + 1] + data[i * 4 + 2]) / 10;
  }
  const sources = entries.map(entry => pixelBox(entry.source, w, h));
  return entries.map((entry, index) => {
    if (!entry.translation?.trim() || entry.kind !== 'dialogue') return null;
    const source = sources[index];
    const hint = entry.balloon ? pixelBox(entry.balloon, w, h) : null;
    const peers = sources.filter((_, i) => i !== index && entries[i].kind === 'dialogue');
    let shape =
      profile(gray, w, h, source, hint, peers) ?? (hint && profile(gray, w, h, source, null, peers));
    const outlined = Boolean(hint && textured(gray, w, source));
    if (outlined && (!shape || shape.lobe || shape.width < 0.92 * (source.right - source.left))) {
      // White flood can find only a stripe of a translucent balloon. Use the
      // detected lettering core inside that balloon and keep text legible on the tone.
      shape = coreEllipse(source);
    }
    if (!shape) return null;
    return {
      x: (shape.x * width) / w,
      y: (shape.y * height) / h,
      outlined,
      lobe: shape.lobe,
      step: Math.ceil(height / h),
      rows: shape.rows.map(([y, left, right]): LobeRow => [
        Math.round((y * height) / h),
        Math.ceil((left * width) / w),
        Math.floor((right * width) / w),
      ]),
    };
  });
}

function textured(gray: Uint8Array, width: number, box: PixelBox): boolean {
  let sampled = 0, midtone = 0;
  const rim = Math.floor((box.right - box.left) * 0.23);
  if (rim < 3) return false;
  for (let y = box.top + 2; y < box.bottom - 2; y += 3) {
    for (let x = box.left + 1; x < box.right; x += 3) {
      if (x >= box.left + rim && x < box.right - rim) continue;
      const value = gray[y * width + x];
      if (value >= 108 && value < 213) midtone++;
      sampled++;
    }
  }
  return midtone > 0.46 * sampled;
}

function coreEllipse(box: PixelBox): InternalShape | null {
  const [x, y] = center(box);
  const rx = (box.right - box.left) * 0.49, ry = (box.bottom - box.top) * 0.49;
  const rows: LobeRow[] = [];
  for (let at = Math.ceil(y - ry); at <= Math.floor(y + ry); at++) {
    const half = rx * Math.sqrt(1 - ((y - at) / ry) ** 2);
    if (half >= 4) rows.push([at, Math.ceil(x - half), Math.floor(x + half)]);
  }
  return rows.length ? { x, y, rows, width: rx * 2 } : null;
}

function trimOpenSeam(rows: LobeRow[], edge: 1 | 2, sign: number, jump: number, span: number): void {
  for (let i = 1; i < rows.length - 5; i++) {
    const previous = rows[i - 1];
    const start = rows[i];
    if (previous[2] <= previous[1] || start[2] <= start[1] || sign * (start[edge] - previous[edge]) < jump) {
      continue;
    }
    const end = Math.min(rows.length - 2, i + span);
    for (let j = i + 5; j <= end; j++) {
      const next = rows[j], after = rows[j + 1];
      if (
        next[2] <= next[1] ||
        after[2] <= after[1] ||
        sign * (next[edge] - previous[edge]) > 2 ||
        sign * (after[edge] - previous[edge]) > 2
      ) {
        continue;
      }
      for (let k = i; k < j; k++) {
        const bridge = previous[edge] + ((next[edge] - previous[edge]) * (k - i + 1)) / (j - i + 1);
        rows[k][edge] =
          sign > 0 ? Math.min(rows[k][edge], Math.floor(bridge)) : Math.max(rows[k][edge], Math.ceil(bridge));
      }
      i = j;
      break;
    }
  }
}

function profile(
  gray: Uint8Array,
  width: number,
  height: number,
  source: PixelBox,
  hint: PixelBox | null,
  peers: ReadonlyArray<PixelBox>,
): InternalShape | null {
  const [sx, sy] = center(source);
  const sw = source.right - source.left, sh = source.bottom - source.top;
  const box = hint ?? source;
  const pad = Math.ceil(
    hint
      ? Math.max(12, Math.min(box.right - box.left, box.bottom - box.top) * 0.22)
      : Math.max(100, Math.max(sw, sh) * 1.6),
  );
  const left = Math.max(0, box.left - pad), right = Math.min(width, box.right + pad);
  const top = Math.max(0, box.top - pad), bottom = Math.min(height, box.bottom + pad);
  const w = right - left, h = bottom - top;
  const sourceArea = sw * sh;
  const limit = Math.min(
    w * h * 0.73,
    Math.max(14000, sourceArea * 60),
    width * height * 0.14,
    hint ? (hint.right - hint.left) * (hint.bottom - hint.top) * 1.4 : Infinity,
  );
  if (w < 5 || h < 5 || limit < 40) return null;

  // One-pixel gaps in the ink should not turn the adjacent white panel into a balloon.
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const pixel = (top + y) * width + left + x;
      if (
        gray[pixel] >= 219 &&
        !(x > 0 && x + 1 < w && gray[pixel - 1] < 180 && gray[pixel + 1] < 180) &&
        !(y > 0 && y + 1 < h && gray[pixel - width] < 180 && gray[pixel + width] < 180)
      ) {
        mask[y * w + x] = 1;
      }
    }
  }
  const seeds = [0, -0.25, 0.25, -0.47, 0.47].flatMap(dy =>
    [0, -0.25, 0.25, -0.47, 0.47].map(dx => Math.floor(sy + dy * sh - top) * w + Math.floor(sx + dx * sw - left)),
  );
  const queue = new Int32Array(mask.length);
  let best: Array<[number, number]> | undefined;
  let bestArea = 0;
  let bestLabel = 0;
  for (const [index, seed] of seeds.entries()) {
    if (mask[seed] !== 1) continue;
    let end = 1, touchedEdge = false;
    const label = index + 2;
    const rows: Array<[number, number]> = Array.from({ length: h }, () => [right, left]);
    queue[0] = seed;
    mask[seed] = label;
    const visit = (i: number): void => {
      if (mask[i] === 1) {
        mask[i] = label;
        queue[end++] = i;
      }
    };
    for (let begin = 0; begin < end; begin++) {
      const i = queue[begin], x = i % w, y = (i - x) / w;
      const row = rows[y];
      row[0] = Math.min(row[0], x + left);
      row[1] = Math.max(row[1], x + left + 1);
      if (x > 0) visit(i - 1);
      if (x + 1 < w) visit(i + 1);
      if (y > 0) visit(i - w);
      if (y + 1 < h) visit(i + w);
      if (
        (!x && left > 0) ||
        (x + 1 === w && right < width) ||
        (!y && top > 0) ||
        (y + 1 === h && bottom < height)
      ) {
        touchedEdge = true;
      }
    }
    if (touchedEdge || end > limit || end <= bestArea || end < Math.max(35, sourceArea * 0.55)) continue;
    const middle = rows[clamp(Math.floor(sy - top), 0, h - 1)];
    if (sx < middle[0] || sx > middle[1]) continue;
    best = rows;
    bestArea = end;
    bestLabel = label;
  }
  if (!best) return null;

  const siblings = peers.filter(peer => {
    const [x, y] = center(peer);
    const row = best![Math.floor(y - top)];
    return Boolean(row && x > row[0] && x < row[1]);
  });
  // Fill holes enclosed by this component, so original lettering inside the balloon does not block fit.
  let length = 0;
  const exterior = (i: number): void => {
    if (mask[i] === bestLabel || mask[i] === 255) return;
    mask[i] = 255;
    queue[length++] = i;
  };
  for (let x = 0; x < w; x++) {
    exterior(x);
    exterior((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    exterior(y * w);
    exterior(y * w + w - 1);
  }
  for (let i = 0; i < length; i++) {
    const point = queue[i], x = point % w, y = (point - x) / w;
    if (x > 0) exterior(point - 1);
    if (x + 1 < w) exterior(point + 1);
    if (y > 0) exterior(point - w);
    if (y + 1 < h) exterior(point + w);
  }
  const shared = siblings.filter(peer => {
    const [x, y] = center(peer);
    return mask[Math.floor(y - top) * w + Math.floor(x - left)] !== 255;
  });
  const lobe = balloonLobe(mask, w, h, left, top, source, shared);
  if (lobe) return { ...lobe, lobe: true };
  const rows: LobeRow[] = best.map(([leftEdge, rightEdge], i) => {
    const y = i + top, row = i * w;
    let l = leftEdge, r = rightEdge;
    for (const peer of shared) {
      const [px, py] = center(peer);
      const dx = px - sx, dy = py - sy;
      if (Math.abs(dx) < Math.abs(dy) * 0.4) {
        if ((y - (sy + py) / 2) * dy > -Math.abs(dy) * 2) return [y, 0, 0];
        continue;
      }
      const boundary = (sx + px) / 2 - ((y - (sy + py) / 2) * dy) / dx;
      if (dx > 0) r = Math.min(r, Math.floor(boundary - 2));
      else l = Math.max(l, Math.ceil(boundary + 2));
    }
    if (r <= l) return [y, 0, 0];
    const x = clamp(Math.floor(sx), l, r - 1);
    if (mask[row + x - left] === 255) return [y, 0, 0];
    let a = x, b = x + 1;
    while (a > l && mask[row + a - 1 - left] !== 255) a--;
    while (b < r && mask[row + b - left] !== 255) b++;
    return [y, a, b];
  });
  trimOpenSeam(rows, 1, -1, Math.max(8, sw * 0.10), Math.ceil(sh * 0.5));
  trimOpenSeam(rows, 2, 1, Math.max(8, sw * 0.10), Math.ceil(sh * 0.5));
  const body = rows.filter(([, l, r]) => r > l && sx >= l && sx <= r);
  if (body.length < 8) return null;
  const aroundSource = body.filter(([at]) => at >= source.top && at <= source.bottom);
  const sample = aroundSource.length ? aroundSource : body;
  // Open seams around a character icon can connect a few balloon rows to the panel.
  // Limit those flares using the widths supported throughout the source lettering.
  const leftLimit = Math.ceil(sx - percentile(sample.map(([, l]) => sx - l), 0.70) * 1.18);
  const rightLimit = Math.floor(sx + percentile(sample.map(([, , r]) => r - sx), 0.70) * 1.18);
  for (const row of rows) {
    if (row[2] <= row[1]) continue;
    row[1] = Math.max(row[1], leftLimit);
    row[2] = Math.min(row[2], rightLimit);
  }
  const widthAtCenter = percentile(sample.map(([, l, r]) => r - l), 0.75);
  const core = body.filter(
    ([at, l, r]) => r - l >= widthAtCenter * 0.75 && Math.abs(at - sy) <= Math.max(14, sh * 0.66),
  );
  const weight = core.reduce((sum, [, l, r]) => sum + r - l, 0);
  if (!weight) return null;
  const x = core.reduce((sum, [, l, r]) => sum + ((r - l) * (l + r)) / 2, 0) / weight;
  const y = core.reduce((sum, [row, l, r]) => sum + (r - l) * row, 0) / weight;
  const mid = rows[Math.floor(y - top)];
  if (mid[2] - mid[1] < 8) return null;
  const anchor = clamp(x * 0.72 + sx * 0.28, mid[1] + 2, mid[2] - 2);
  return {
    x: anchor,
    y,
    lobe: shared.length > 0,
    width: widthAtCenter,
    rows: rows.filter(([, l, r]) => r - l >= 4),
  };
}
