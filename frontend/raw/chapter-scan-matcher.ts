import { wasmU8 } from '../types/wasm.js';
import { requireReaderCore } from './reader-wasm.js';

export const SCAN_W = 48;
export const SCAN_H = 128;
export type ScanMode = 'auto' | 'page' | 'scroll';

/** Limit the contribution of each seam: a white loading page can have dark gutters on all sides. */
export function isEmptyScan(grid: Uint8Array): boolean {
  const core = requireReaderCore();
  wasmU8(core, core.reader_u8_input(grid.length), grid.length).set(grid);
  return core.scan_is_empty() !== 0;
}

/** Allow capture noise and a small local overlay, not scattered edits across a page. */
export function sameScan(a: Uint8Array, b: Uint8Array): boolean {
  const core = requireReaderCore();
  wasmU8(core, core.reader_u8_input(a.length), a.length).set(a);
  wasmU8(core, core.reader_u8_input_b(b.length), b.length).set(b);
  return core.scan_same() !== 0;
}

/** Mean squared edge strength, for choosing between captures of the same artwork. */
export function scanSharpness(grid: Uint8Array): number {
  const core = requireReaderCore();
  wasmU8(core, core.reader_u8_input(grid.length), grid.length).set(grid);
  return core.scan_sharpness();
}

/** Number of leading rows already seen at the bottom of the previous viewport. */
export function scanOverlap(previous: Uint8Array, current: Uint8Array): number {
  const core = requireReaderCore();
  wasmU8(core, core.reader_u8_input(previous.length), previous.length).set(previous);
  wasmU8(core, core.reader_u8_input_b(current.length), current.length).set(current);
  return core.scan_overlap();
}
