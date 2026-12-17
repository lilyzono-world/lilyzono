import { type RawBox } from './types/domain.js';

export type LobeRow = [number, number, number];

export interface BalloonLobeResult {
  x: number;
  y: number;
  rows: LobeRow[];
  width: number;
}

function edgeDistances(mask: Uint8Array, width: number, height: number): Uint16Array {
  const distance = Uint16Array.from(mask, pixel => (pixel === 255 ? 0 : 30_000));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!distance[i]) continue;
      distance[i] = Math.min(
        distance[i],
        x ? distance[i - 1] + 10 : 10,
        y ? distance[i - width] + 10 : 10,
        x && y ? distance[i - width - 1] + 14 : 30_000,
        x + 1 < width && y ? distance[i - width + 1] + 14 : 30_000,
      );
    }
  }
  for (let y = height - 1; y >= 0; y--) {
    for (let x = width - 1; x >= 0; x--) {
      const i = y * width + x;
      if (!distance[i]) continue;
      distance[i] = Math.min(
        distance[i],
        x + 1 < width ? distance[i + 1] + 10 : 10,
        y + 1 < height ? distance[i + width] + 10 : 10,
        x && y + 1 < height ? distance[i + width - 1] + 14 : 30_000,
        x + 1 < width && y + 1 < height ? distance[i + width + 1] + 14 : 30_000,
      );
    }
  }
  return distance;
}

// Label the thick parts first. With a thin neck removed, two independent bodies
// surround the Japanese text. Grow those bodies back to the observed outline.
export function balloonLobe(
  mask: Uint8Array,
  width: number,
  height: number,
  left: number,
  top: number,
  source: RawBox,
  peers: ReadonlyArray<RawBox>,
): BalloonLobeResult | null {
  if (!peers.length) return null;
  const distance = edgeDistances(mask, width, height);
  const poles = [source, ...peers].map(box => {
    const cx = (box.left + box.right) / 2 - left, cy = (box.top + box.bottom) / 2 - top;
    const seed = Math.floor(cy) * width + Math.floor(cx);
    if (cx < 0 || cx >= width || cy < 0 || cy >= height || !distance[seed]) return -1;
    let peak = seed, score = 0;
    for (let y = Math.max(0, box.top - top); y < Math.min(height, box.bottom - top); y++) {
      for (let x = Math.max(0, box.left - left); x < Math.min(width, box.right - left); x++) {
        const i = y * width + x;
        const fit = distance[i] - 2 * Math.hypot(x - cx, y - cy);
        if (fit > score) {
          peak = i;
          score = fit;
        }
      }
    }
    return peak;
  });
  if (poles[0] < 0) return null;

  const queue = new Int32Array(mask.length);
  const visited = new Uint32Array(mask.length);
  let round = 0;
  function grow(seed: number, cutoff: number, target: number): number {
    let head = 0, end = 1;
    visited[seed] = ++round;
    queue[0] = seed;
    const visit = (i: number): void => {
      if (visited[i] !== round && distance[i] >= cutoff) {
        visited[i] = round;
        queue[end++] = i;
      }
    };
    while (head < end) {
      const i = queue[head++], x = i % width;
      if (i === target) return end;
      if (x) visit(i - 1);
      if (x + 1 < width) visit(i + 1);
      if (i >= width) visit(i - width);
      if (i + width < mask.length) visit(i + width);
    }
    return end;
  }
  const own = poles[0];
  const peersInBalloon = poles.slice(1).filter(peer => peer >= 0);
  const separatePoles = new Set(peersInBalloon);
  if (!separatePoles.size || separatePoles.has(own) || separatePoles.size !== peersInBalloon.length) {
    return null;
  }
  const seeds = [own, ...separatePoles].map(peak => ({ peak, cut: 0 }));
  function separation(a: number, b: number): number {
    const limit = Math.min(distance[a], distance[b]);
    let low = 1, high = Math.ceil(limit * 0.78);
    if (high < 35) return 0;
    grow(a, high, b);
    if (visited[b] === round) return 0;
    while (low + 6 < high) {
      const mid = (low + high) >> 1;
      grow(a, mid, b);
      if (visited[b] === round) low = mid;
      else high = mid;
    }
    return high;
  }
  for (let i = 0; i < seeds.length; i++) {
    for (let j = i + 1; j < seeds.length; j++) {
      const cut = separation(seeds[i].peak, seeds[j].peak);
      if (!cut) return null;
      seeds[i].cut = Math.max(seeds[i].cut, cut);
      seeds[j].cut = Math.max(seeds[j].cut, cut);
    }
  }
  const owners = new Uint8Array(mask.length);
  let vx = 0, vy = 0, weight = 0;
  for (const [index, { peak, cut }] of seeds.entries()) {
    const n = grow(peak, Math.max(cut, Math.floor(distance[peak] * 0.73)), -1);
    for (let j = 0; j < n; j++) {
      const i = queue[j];
      if (owners[i]) continue;
      owners[i] = index === 0 ? 1 : 2;
      if (index) continue;
      const x = i % width, value = distance[i];
      vx += x * value;
      vy += ((i - x) / width) * value;
      weight += value;
    }
  }
  let tail = 0;
  for (let i = 0; i < owners.length; i++) {
    if (owners[i]) queue[tail++] = i;
  }
  function assign(i: number, owner: number): void {
    if (!owners[i] && distance[i]) {
      owners[i] = owner;
      queue[tail++] = i;
    }
  }
  for (let head = 0; head < tail; head++) {
    const i = queue[head], x = i % width, owner = owners[i];
    if (x) assign(i - 1, owner);
    if (x + 1 < width) assign(i + 1, owner);
    if (i >= width) assign(i - width, owner);
    if (i + width < owners.length) assign(i + width, owner);
  }
  let x = Math.round(vx / weight), y = Math.round(vy / weight);
  if (owners[y * width + x] !== 1) {
    x = own % width;
    y = (own - x) / width;
  }
  const rows: LobeRow[] = [];
  for (let row = 0; row < height; row++) {
    const offset = row * width;
    if (owners[offset + x] !== 1) continue;
    let a = x, b = x + 1;
    while (a > 0 && owners[offset + a - 1] === 1) a--;
    while (b < width && owners[offset + b] === 1) b++;
    if (b - a >= 8) rows.push([row + top, a + left, b + left]);
  }
  if (!rows.length) return null;
  return {
    x: x + left,
    y: y + top,
    rows,
    width: rows.reduce((max, row) => Math.max(max, row[2] - row[1]), 0),
  };
}
