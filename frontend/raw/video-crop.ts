import { wasmMemory, wasmU8 } from '../types/wasm.js';
import { requireReaderCore } from './reader-wasm.js';
import type { ScanRegion } from './scan-pro.js';

type Insets = { left: number; top: number; right: number; bottom: number };

/** One accumulator per recording. add() never writes to or retains the saved frame. */
export function createVideoCrop() {
  const samples: Insets[] = [];
  let seen = 0, next = 1, attempts = 0;

  function add(frame: HTMLCanvasElement, individual = false): ScanRegion | undefined {
    // Only accepted pages request an individual box. The common fallback
    // remains bounded to the same spread of at most 16 small samples.
    const vote = ++seen === next && attempts < 16;
    if (!vote && !individual) return;
    if (vote) {
      attempts++;
      next += Math.max(1, Math.floor(next * .65));
    }
    const scale = Math.min(1, 400 / Math.max(frame.width, frame.height));
    const w = Math.round(frame.width * scale), h = Math.round(frame.height * scale);
    if (w < 100 || h < 80) return;
    let canvas: HTMLCanvasElement | undefined;
    try {
      canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(frame, 0, 0, w, h);
      const { data } = ctx.getImageData(0, 0, w, h);
      if (data.length !== w * h * 4) return;
      const core = requireReaderCore();
      wasmU8(core, core.reader_u8_input(data.length), data.length).set(data);
      const out = new Int32Array(wasmMemory(core), core.video_crop_measure(w, h), 4);
      const edges: Insets = { left: out[0], top: out[1], right: out[2], bottom: out[3] };
      if (vote) samples.push(edges);
      const { left, top, right, bottom } = edges;
      if (individual && (left || top || right || bottom)) {
        return { left, top, right: 1000 - right, bottom: 1000 - bottom };
      }
    } catch { /* Optional suggestion: a failed readback must not interrupt extraction. */ }
    finally { if (canvas) canvas.width = canvas.height = 0; }
  }

  function result(): ScanRegion | undefined {
    if (!samples.length) return;
    const core = requireReaderCore();
    const ptr = core.reader_i32_input(samples.length * 4);
    const view = new Int32Array(wasmMemory(core), ptr, samples.length * 4);
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      view[i * 4] = s.left;
      view[i * 4 + 1] = s.top;
      view[i * 4 + 2] = s.right;
      view[i * 4 + 3] = s.bottom;
    }
    if (!core.video_crop_vote(samples.length)) return;
    const out = new Int32Array(wasmMemory(core), core.reader_i32_output(), 4);
    return { left: out[0], top: out[1], right: out[2], bottom: out[3] };
  }
  return { add, result };
}
