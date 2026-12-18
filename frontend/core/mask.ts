import { requireEditorCore } from '../local-typeset/wasm.js';
import { wasmU8 } from '../types/wasm.js';

const MASK_CHUNK_BYTES = 4 * 1024 * 1024;

/**
 * Selection is binary, irrespective of mask color or brush opacity. In particular,
 * a one-pixel stroke with alpha 1 must survive the WASM and patch alpha thresholds.
 */
export function normalizeMaskAlpha(rgba: Uint8ClampedArray): void {
  if (rgba.length < 4) return;
  const core = requireEditorCore();
  for (let offset = 0; offset < rgba.length; offset += MASK_CHUNK_BYTES) {
    const len = Math.min(MASK_CHUNK_BYTES, rgba.length - offset);
    const ptr = core.prepare_lettering_u8(len);
    wasmU8(core, ptr, len).set(rgba.subarray(offset, offset + len));
    const out = core.lettering_normalize_mask_alpha(len);
    rgba.set(wasmU8(core, out, len), offset);
  }
}
