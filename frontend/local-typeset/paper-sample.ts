import { type BoxBoundsTuple, type PixelBox } from '../types/domain.js';

export function sampleAround(
  context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  { left, top, right, bottom }: PixelBox,
  margin = 4,
): { x: number; y: number; pixels: ImageData; bounds: BoxBoundsTuple } {
  const x = Math.max(0, left - margin);
  const y = Math.max(0, top - margin);
  const width = Math.min(context.canvas.width, right + margin) - x;
  const height = Math.min(context.canvas.height, bottom + margin) - y;
  return {
    x,
    y,
    pixels: context.getImageData(x, y, width, height),
    bounds: [left - x, top - y, right - x, bottom - y],
  };
}

/** Sample a two-pixel ring. Any border ink, screentone or artwork falls back to normal cleanup. */
export function flatLiveBalloonColor(
  context: Pick<OffscreenCanvasRenderingContext2D, 'canvas' | 'getImageData'>,
  { left, top, right, bottom }: PixelBox,
): string | null {
  const w = right - left, h = bottom - top;
  const margin = 2;
  if (left < margin || top < margin || right + margin > context.canvas.width ||
      bottom + margin > context.canvas.height || w < 6 || h < 6) return null;
  const ring = [
    context.getImageData(left - margin, top - margin, w + 2 * margin, margin),
    context.getImageData(left - margin, bottom, w + 2 * margin, margin),
    context.getImageData(left - margin, top, margin, h),
    context.getImageData(right, top, margin, h),
  ];
  const min = [255, 255, 255], max = [0, 0, 0], sum = [0, 0, 0];
  let count = 0;
  for (const { data } of ring) {
    for (let i = 0; i < data.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        const value = data[i + c];
        min[c] = Math.min(min[c], value);
        max[c] = Math.max(max[c], value);
        if (max[c] - min[c] > 12) return null;
        sum[c] += value;
      }
      count++;
    }
  }
  const rgb = sum.map(value => Math.round(value / count));
  if (!(Math.min(...rgb) >= 210 || Math.max(...rgb) <= 40)) return null;
  return 'rgb(' + rgb.join(', ') + ')';
}

/**
 * A tight detector box can graze an oval rim even though its lettering is on
 * white paper. Find complete ink islands in the larger balloon sample, so
 * a stroke connected to the rim or artwork is never painted as text.
 */
export function whiteDialogueInkMask(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  source: PixelBox,
): Uint8ClampedArray | null {
  const { left, top, right, bottom } = source;
  const area = width * height;
  if (area > 160_000 || rgba.length !== area * 4 || left < 2 || top < 2 ||
      right > width - 2 || bottom > height - 2 || right - left < 4 || bottom - top < 4) return null;

  const ink = new Uint8Array(area);
  let paper = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const p = i * 4;
      const light = Math.min(rgba[p], rgba[p + 1], rgba[p + 2]) >= 247;
      if (light) {
        if (x >= left && x < right && y >= top && y < bottom) paper++;
      } else ink[i] = 1;
    }
  }
  if (paper * 5 < (right - left) * (bottom - top) * 3) return null;

  const padding = 4;
  const l = Math.max(2, left - padding), t = Math.max(2, top - padding);
  const r = Math.min(width - 2, right + padding), b = Math.min(height - 2, bottom + padding);
  const insetX = Math.floor((right - left) / 5);
  const insetY = Math.floor((bottom - top) / 5);
  const alpha = new Uint8ClampedArray(rgba.length);
  const component: number[] = [];
  const fringe: number[][] = [];
  let confirmed = 0;

  for (let sy = top; sy < bottom; sy++) {
    for (let sx = left; sx < right; sx++) {
      const seed = sy * width + sx;
      if (!ink[seed]) continue;
      component.length = 0;
      component.push(seed);
      ink[seed] = 0;
      let fits = true;
      let colored = false;
      let dark = 0;
      let crossesCenter = false;
      for (let cursor = 0; cursor < component.length; cursor++) {
        const i = component[cursor];
        const x = i % width, y = Math.floor(i / width);
        const p = i * 4;
        const min = Math.min(rgba[p], rgba[p + 1], rgba[p + 2]);
        const max = Math.max(rgba[p], rgba[p + 1], rgba[p + 2]);
        fits &&= x >= l && x < r && y >= t && y < b;
        colored ||= max - min > 18;
        if (max < 190) {
          dark++;
          crossesCenter ||= x >= left + insetX && x < right - insetX &&
            y >= top + insetY && y < bottom - insetY;
        }
        for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++) {
          for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
            const neighbor = ny * width + nx;
            if (!ink[neighbor]) continue;
            ink[neighbor] = 0;
            component.push(neighbor);
          }
        }
      }
      if (!fits || colored) {
        if (crossesCenter) return null;
        continue;
      }
      if (dark < 3) {
        if (component.length <= 4) fringe.push(component.slice());
        continue;
      }
      for (const i of component) alpha[i * 4 + 3] = 255;
      confirmed += dark;
    }
  }
  if (confirmed < 6) return null;
  // A separated pixel can be part of the antialiased rim of a glyph. Keep
  // distant dots, including screentone, and avoid chaining across the paper.
  const nearInk = fringe.filter(group => group.some(i => {
    const x = i % width, y = Math.floor(i / width);
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        if (alpha[((y + dy) * width + x + dx) * 4 + 3]) return true;
      }
    }
    return false;
  }));
  for (const group of nearInk) {
    for (const i of group) alpha[i * 4 + 3] = 255;
  }
  return alpha;
}
