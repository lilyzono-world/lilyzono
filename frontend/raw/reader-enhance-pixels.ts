import { wasmClampedCopy, wasmMemory, wasmU8 } from '../types/wasm.js';
import { readerCore, requireReaderCore } from './reader-wasm.js';

export interface RecoverySettings {
  scale: 1 | 2 | 4;
  denoise: boolean;
  sharpen: boolean;
  tones: boolean;
}

export const MAX_SOURCE_BYTES = 32 * 1024 * 1024;

export function fitsRecovery(width: number, height: number, scale: number): boolean {
  return requireReaderCore().enhance_fits(width, height, scale) !== 0;
}

/** Reject oversized common raster headers before asking the browser to decode.
 * Natural (orientation-aware) dimensions are checked again before canvas allocation. */
export async function checkRecoverySource(image: Blob): Promise<void> {
  if (!image.size || image.size > MAX_SOURCE_BYTES) throw new RangeError();
  const core = await readerCore();
  const header = new Uint8Array(await image.slice(0, 256 * 1024).arrayBuffer());
  wasmU8(core, core.reader_u8_input(header.length), header.length).set(header);
  const status = core.enhance_check_header(image.size);
  if (status === 1) throw new RangeError();
  if (status === 2) throw new Error('Invalid image');
  if (status === 3) throw new Error('Unsupported image header');
}

/** Full-width tiles with a halo for cleanup + both neural passes. Discard the
 * halo when compositing so the result does not depend on the strip height. */
export function* recoveryStrips(width: number, height: number, scale: number) {
  if (!fitsRecovery(width, height, scale)) throw new RangeError();
  const core = requireReaderCore();
  const count = core.enhance_strips(width, height, scale);
  if (!count) throw new RangeError();
  const out = new Int32Array(wasmMemory(core), core.reader_i32_output(), count * 4).slice();
  for (let i = 0; i < count; i++) {
    yield { start: out[i * 4], height: out[i * 4 + 1], skip: out[i * 4 + 2], rows: out[i * 4 + 3] };
  }
}

export function recoverStrip(source: Uint8ClampedArray, width: number, height: number, opts: RecoverySettings) {
  const core = requireReaderCore();
  if (!fitsRecovery(width, height, opts.scale) || source.length !== width * height * 4) throw new RangeError();
  wasmU8(core, core.reader_u8_input(source.length), source.length).set(source);
  const outLen = core.enhance_recover(
    width,
    height,
    opts.scale,
    opts.denoise ? 1 : 0,
    opts.sharpen ? 1 : 0,
    opts.tones ? 1 : 0,
  );
  if (!outLen) throw new RangeError();
  return wasmClampedCopy(core, core.reader_u8_output(), outLen);
}
