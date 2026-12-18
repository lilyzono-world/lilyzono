import { asNormalizedBox, type NormalizedBox, type Point } from '../types/domain.js';
import { wasmF64 } from '../types/wasm.js';
import { requireEditorCore } from './wasm.js';

export const MAX_MASK_POINTS = 4096;

export function maskBounds(points: unknown): NormalizedBox | null {
  if (!Array.isArray(points) || points.length < 3 || points.length > MAX_MASK_POINTS) return null;
  const core = requireEditorCore();
  const buf = wasmF64(core, core.prepare_boundaries_input(points.length * 2), points.length * 2);
  for (let i = 0; i < points.length; i++) {
    const point = points[i];
    if (
      !Array.isArray(point) ||
      point.length !== 2 ||
      typeof point[0] !== 'number' ||
      typeof point[1] !== 'number'
    ) {
      return null;
    }
    buf[i * 2] = point[0];
    buf[i * 2 + 1] = point[1];
  }
  if (!core.cleanup_mask_bounds(points.length)) return null;
  const [left, top, right, bottom] = wasmF64(core, core.boundaries_output(), 4);
  return asNormalizedBox({ left, top, right, bottom });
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
