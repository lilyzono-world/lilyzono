import { wasmF32 } from '../types/wasm.js';
import { requireReaderCore } from './reader-wasm.js';

/** 3×3 patch minus centre → four subpixel differences in raster order via reader-core.wasm. */
export function makePredictor(): (patch: Float32Array) => Float32Array {
  const out = new Float32Array(4);
  return patch => {
    const core = requireReaderCore();
    wasmF32(core, core.reader_f32_input(8), 8).set(patch);
    out.set(wasmF32(core, core.enhance_predict(), 4));
    return out;
  };
}
