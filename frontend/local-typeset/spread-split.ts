import { wasmF64 } from '../types/wasm.js';
import { requireEditorCore } from './wasm.js';

export interface SpreadSlice {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Splits a wide double-page spread (`width > height * 1.25`) into left and right
 * overlapping page halves so detectors operate at single-page resolution.
 */
export function spreadSlices(
  width: number,
  height: number,
  overlapRatio = 0.04,
  minOverlap = 16,
): SpreadSlice[] {
  const core = requireEditorCore();
  const count = core.scene_spread(width, height, overlapRatio, minOverlap);
  const values = wasmF64(core, core.scene_output(), count * 4);
  return Array.from({ length: count }, (_, i) => ({
    left: values[i * 4],
    top: values[i * 4 + 1],
    width: values[i * 4 + 2],
    height: values[i * 4 + 3],
  }));
}
