import { wasmF32, wasmU8 } from '../types/wasm.js';
import { requireReaderCore } from './reader-wasm.js';

// Keep the original vertical resolution. Reducing the width alone makes a
// pixel-accurate search inexpensive without quantizing the scroll distance.
export const ROW_WIDTH = 128;
export const MAX_STRIP = 3600;

/** Verify a coarse overlap in actual image rows. Flat gutters, a stationary
 * toolbar and near-duplicate patterns must not make an arbitrary shift win. */
export function preciseOverlap(a: Uint8Array, b: Uint8Array, estimate: number): number {
  const core = requireReaderCore();
  wasmU8(core, core.reader_u8_input(a.length), a.length).set(a);
  wasmU8(core, core.reader_u8_input_b(b.length), b.length).set(b);
  return core.seam_precise_overlap(estimate);
}

/** Ink/edge cost per row. Ignore the outermost scrollbar and downweight the
 * constant vertical edges of a tab's side margins. */
export function rowCosts(rows: Uint8Array): Float32Array {
  const core = requireReaderCore();
  wasmU8(core, core.reader_u8_input(rows.length), rows.length).set(rows);
  const len = core.seam_row_costs();
  return wasmF32(core, core.reader_f32_output(), len).slice();
}

/** Prefer a quiet band between panels. If there is no blank gap, minimize
 * ink across both sides of the break. The next strip starts at this exact row. */
export function stripBreak(cost: Float32Array): number {
  const core = requireReaderCore();
  wasmF32(core, core.reader_f32_input(cost.length), cost.length).set(cost);
  return core.seam_strip_break();
}
