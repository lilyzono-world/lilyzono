import { requireOffscreen2d } from '../types/dom.js';
import { type PixelBox } from '../types/domain.js';
import { uploadPixels } from './imaging.js';

export async function isNonTextLineRegion(
  image: OffscreenCanvas,
  box: PixelBox,
): Promise<boolean> {
  const left = Math.max(0, Math.floor(box.left));
  const top = Math.max(0, Math.floor(box.top));
  const right = Math.min(image.width, Math.ceil(box.right));
  const bottom = Math.min(image.height, Math.ceil(box.bottom));
  const width = right - left;
  const height = bottom - top;
  if (width <= 0 || height <= 0) return false;

  const vertical = height > width;
  const length = vertical ? height : width;
  const thickness = vertical ? width : height;
  const ctx = requireOffscreen2d(image, { willReadFrequently: true });

  if (thickness >= 20 && thickness <= 128 && length >= thickness * 2 && length <= 512) {
    const x = Math.max(0, left - 12);
    const y = Math.max(0, top - 12);
    const w = Math.min(image.width, right + 12) - x;
    const h = Math.min(image.height, bottom + 12) - y;
    const pixels = ctx.getImageData(x, y, w, h);
    const core = await uploadPixels(pixels.data);
    const bounds: [number, number, number, number] = vertical
      ? [left - x, right - x, top - y, bottom - y]
      : [top - y, bottom - y, left - x, right - x];
    if (core.effect_is_ruled_tone(w, h, ...bounds, vertical)) return true;
  }

  if (thickness >= 6 && thickness <= 64 && length >= thickness * 3) {
    const margin = Math.max(8, Math.floor(length / 5));
    const x = vertical ? left : Math.max(0, left - margin);
    const y = vertical ? Math.max(0, top - margin) : top;
    const rightEdge = vertical ? right : Math.min(image.width, right + margin);
    const bottomEdge = vertical ? Math.min(image.height, bottom + margin) : bottom;
    const pixels = ctx.getImageData(x, y, rightEdge - x, bottomEdge - y);
    const core = await uploadPixels(pixels.data);
    if (
      core.effect_is_line(
        pixels.width,
        pixels.height,
        vertical ? top - y : left - x,
        vertical ? bottom - y : right - x,
        vertical,
      )
    ) {
      return true;
    }
  }

  if (
    width >= 12 &&
    height >= 12 &&
    (height * 5 >= width * 9 || width * 5 >= height * 9) &&
    width * height <= 512 * 512
  ) {
    const pixels = ctx.getImageData(left, top, width, height);
    const core = await uploadPixels(pixels.data);
    if (core.effect_is_speedlines(width, height, 0, 0, width, height)) return true;
  }

  return false;
}
