import { asNormalizedBox, type NormalizedBox, type Point } from '../types/domain.js';

export const MAX_MASK_POINTS = 4096;

export function maskBounds(points: unknown): NormalizedBox | null {
  if (!Array.isArray(points) || points.length < 3 || points.length > MAX_MASK_POINTS) return null;
  let left = 1, top = 1, right = 0, bottom = 0;
  for (const point of points) {
    if (
      !Array.isArray(point) ||
      point.length !== 2 ||
      !point.every((value): value is number => Number.isFinite(value) && value >= 0 && value <= 1)
    ) {
      return null;
    }
    const [x, y] = point as Point;
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  return right > left && bottom > top ? asNormalizedBox({ left, top, right, bottom }) : null;
}

export function traceMask(
  context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  points: ReadonlyArray<Point>,
  width: number,
  height: number,
): void {
  context.beginPath();
  context.moveTo(points[0][0] * width, points[0][1] * height);
  for (let i = 1; i < points.length; i++) context.lineTo(points[i][0] * width, points[i][1] * height);
  context.closePath();
}
