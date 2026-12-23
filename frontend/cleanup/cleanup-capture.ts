import { requireOffscreen2d } from '../types/dom.js';
import { asPixelBox, type BlockRaster, type DrawMask, type PixelBox } from '../types/domain.js';
import { wasmF64, wasmU8 } from '../types/wasm.js';
import { requireEditorCore } from '../core/wasm.js';

export interface CapturedCleanup {
  index: number;
  mask: BlockRaster;
  cleanup: BlockRaster;
}

/** Record ownership as the safe pipeline paints, including its accepted review repairs.
 * Split the final overlay, not intermediate model predictions: composition is lossless.
 */
export class CleanupCapture {
  constructor(private readonly width: number, private readonly height: number) {
    requireEditorCore().studio_capture_init(width, height);
  }

  record(index: number, box: PixelBox, draw: DrawMask): void {
    const canvas = new OffscreenCanvas(box.right - box.left, box.bottom - box.top);
    try {
      const ctx = requireOffscreen2d(canvas, { willReadFrequently: true });
      ctx.translate(-box.left, -box.top);
      draw(ctx);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const core = requireEditorCore();
      wasmU8(core, core.prepare_rgba(canvas.width * canvas.height), data.length).set(data);
      core.studio_capture_record(index, box.left, box.top, canvas.width, canvas.height);
    } finally { canvas.width = canvas.height = 0; }
  }

  async finish(layer: OffscreenCanvas): Promise<CapturedCleanup[]> {
    const core = requireEditorCore();
    try {
      const data = requireOffscreen2d(layer).getImageData(0, 0, this.width, this.height).data;
      wasmU8(core, core.prepare_rgba(this.width * this.height), data.length).set(data);
      const count = core.studio_capture_finish_bounds();
      if (count < 0) throw new Error('Không xác định được khối sở hữu vùng nền đã làm sạch.');
      const packed = count ? wasmF64(core, core.studio_output(), count * 5).slice() : new Float64Array(0);
      const result: CapturedCleanup[] = [];
      for (let i = 0; i < count; i++) {
        const at = i * 5;
        const index = packed[at];
        const box = asPixelBox({
          left: packed[at + 1],
          top: packed[at + 2],
          right: packed[at + 3],
          bottom: packed[at + 4],
        });
        const patch = new OffscreenCanvas(box.right - box.left, box.bottom - box.top);
        const mask = new OffscreenCanvas(patch.width, patch.height);
        try {
          const p = requireOffscreen2d(patch), m = requireOffscreen2d(mask);
          const rgba = p.createImageData(patch.width, patch.height);
          const alpha = m.createImageData(patch.width, patch.height);
          const byteLen = core.studio_capture_extract_block(index, box.left, box.top, box.right, box.bottom);
          const out = wasmU8(core, core.studio_capture_output(), byteLen * 2);
          rgba.data.set(out.subarray(0, byteLen));
          alpha.data.set(out.subarray(byteLen, byteLen * 2));
          p.putImageData(rgba, 0, 0);
          m.putImageData(alpha, 0, 0);
          result.push({
            index,
            mask: { box, blob: await mask.convertToBlob({ type: 'image/png' }) },
            cleanup: { box, blob: await patch.convertToBlob({ type: 'image/png' }) },
          });
        } finally { patch.width = patch.height = mask.width = mask.height = 0; }
      }
      return result;
    } finally {
      core.studio_capture_reset();
    }
  }
}
