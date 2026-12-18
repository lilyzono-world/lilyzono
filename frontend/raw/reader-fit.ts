import { wasmI32, wasmU8 } from '../types/wasm.js';
import { requireReaderCore } from './reader-wasm.js';

export interface PageCrop { x: number; y: number; width: number; height: number }

// Trace the background on BOTH sides of the page via reader-core.wasm while
// preserving Canvas2D pixel readback in TS.
export function detectPageCrop(data: Uint8ClampedArray, w: number, h: number): PageCrop | null {
  if (w < 100 || h < 80 || data.length !== w * h * 4) return null;
  const core = requireReaderCore();
  const ptr = core.reader_u8_input(data.length);
  wasmU8(core, ptr, data.length).set(data);
  if (!core.page_crop_detect(w, h)) return null;
  const out = wasmI32(core, core.reader_i32_output(), 4);
  return { x: out[0], y: out[1], width: out[2], height: out[3] };
}

export function pageCrop(image: HTMLImageElement | ImageBitmap): PageCrop | null {
  const width = 'naturalWidth' in image ? image.naturalWidth : image.width;
  const height = 'naturalHeight' in image ? image.naturalHeight : image.height;
  if (!width || !height || width < height * 0.8) return null;
  const canvas = document.createElement('canvas');
  try {
    const w = canvas.width = Math.min(width, 1024), h = canvas.height = Math.min(height, 768);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(image, 0, 0, w, h);
    const box = detectPageCrop(ctx.getImageData(0, 0, w, h).data, w, h);
    if (!box) return null;
    const core = requireReaderCore();
    const out = wasmI32(core, core.page_crop_scale(box.x, box.y, box.width, box.height, width, height, w, h), 4);
    return { x: out[0], y: out[1], width: out[2], height: out[3] };
  } catch {
    return null;
  } finally { canvas.width = canvas.height = 0; }
}
