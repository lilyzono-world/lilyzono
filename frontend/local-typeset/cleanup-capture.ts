import { requireOffscreen2d } from '../types/dom.js';
import { asPixelBox, type BlockRaster, type DrawMask, type PixelBox } from '../types/domain.js';

export interface CapturedCleanup {
  index: number;
  mask: BlockRaster;
  cleanup: BlockRaster;
}

/** Record ownership as the safe pipeline paints, including its accepted review repairs.
 * Split the final overlay, not intermediate model predictions: composition is lossless.
 */
export class CleanupCapture {
  private readonly owners: Int32Array;
  constructor(private readonly width: number, private readonly height: number) {
    this.owners = new Int32Array(width * height).fill(-1);
  }

  record(index: number, box: PixelBox, draw: DrawMask): void {
    const canvas = new OffscreenCanvas(box.right - box.left, box.bottom - box.top);
    try {
      const ctx = requireOffscreen2d(canvas, { willReadFrequently: true });
      ctx.translate(-box.left, -box.top);
      draw(ctx);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
        const px = box.left + x, py = box.top + y;
        if (px >= 0 && py >= 0 && px < this.width && py < this.height && data[(y * canvas.width + x) * 4 + 3]) {
          this.owners[py * this.width + px] = index;
        }
      }
    } finally { canvas.width = canvas.height = 0; }
  }

  async finish(layer: OffscreenCanvas): Promise<CapturedCleanup[]> {
    const data = requireOffscreen2d(layer).getImageData(0, 0, this.width, this.height).data;
    const bounds = new Map<number, PixelBox>();
    for (let y = 0; y < this.height; y++) for (let x = 0; x < this.width; x++) {
      const i = y * this.width + x;
      if (!data[i * 4 + 3]) continue;
      const owner = this.owners[i];
      if (owner < 0) throw new Error('Không xác định được khối sở hữu vùng nền đã làm sạch.');
      const box = bounds.get(owner);
      if (box) {
        box.left = Math.min(box.left, x);
        box.top = Math.min(box.top, y);
        box.right = Math.max(box.right, x + 1);
        box.bottom = Math.max(box.bottom, y + 1);
      } else bounds.set(owner, asPixelBox({ left: x, top: y, right: x + 1, bottom: y + 1 }));
    }
    const result: CapturedCleanup[] = [];
    for (const [index, box] of bounds) {
      const patch = new OffscreenCanvas(box.right - box.left, box.bottom - box.top);
      const mask = new OffscreenCanvas(patch.width, patch.height);
      try {
        const p = requireOffscreen2d(patch), m = requireOffscreen2d(mask);
        const rgba = p.createImageData(patch.width, patch.height), alpha = m.createImageData(patch.width, patch.height);
        for (let y = 0; y < patch.height; y++) for (let x = 0; x < patch.width; x++) {
          const source = (box.top + y) * this.width + box.left + x, dest = (y * patch.width + x) * 4;
          if (this.owners[source] !== index || !data[source * 4 + 3]) continue;
          rgba.data.set(data.subarray(source * 4, source * 4 + 4), dest);
          alpha.data.fill(255, dest, dest + 4);
        }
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
  }
}
