import { requireOffscreen2d } from '../types/dom.js';
import { type DrawMask, type PixelBox } from '../types/domain.js';
import { wasmF64, wasmU8 } from '../types/wasm.js';
import { requireEditorCore } from './wasm.js';

/** Continue speed lines through large glyph masks when visible strokes agree on both sides. */
export function restoreParallelLines(
  source: OffscreenCanvasRenderingContext2D,
  target: OffscreenCanvasRenderingContext2D,
  box: PixelBox,
  drawMask: DrawMask,
): void {
  const { width, height } = source.canvas;
  const core = requireEditorCore();
  if (!core.mask_line_continuation_bounds(width, height, box.left, box.top, box.right, box.bottom)) {
    return;
  }
  const [left, top, w, h, boxLeft, boxTop, boxRight, boxBottom] = wasmF64(
    core,
    core.mask_f64_output(),
    8,
  ).slice();
  const original = source.getImageData(left, top, w, h).data;
  const output = target.getImageData(left, top, w, h);
  const alpha = requireOffscreen2d(new OffscreenCanvas(w, h));
  try {
    alpha.translate(-left, -top);
    drawMask(alpha);
    const mask = alpha.getImageData(0, 0, w, h).data;
    const area = w * h;
    const rgbaPtr = core.mask_prepare_rgba(area);
    const alphaPtr = core.mask_prepare_alpha(area);
    if (rgbaPtr && alphaPtr) {
      wasmU8(core, rgbaPtr, original.length).set(original);
      wasmU8(core, alphaPtr, mask.length).set(mask);
      const count = core.mask_line_continuation_prepare(w, h, boxLeft, boxTop, boxRight, boxBottom);
      if (count > 0) {
        const altPtr = core.mask_prepare_alt_rgba(area);
        const axesPtr = core.mask_prepare_f64(count * 2);
        if (altPtr && axesPtr) {
          wasmU8(core, altPtr, output.data.length).set(output.data);
          const tensors = wasmF64(core, core.mask_f64_output(), count * 2);
          const axes = wasmF64(core, axesPtr, count * 2);
          // Keep Math.atan2/sin/cos in JS so axis angles match V8 bit-for-bit.
          for (let i = 0; i < count; i++) {
            const angle = 0.5 * Math.atan2(tensors[i * 2], tensors[i * 2 + 1]);
            axes[i * 2] = -Math.sin(angle);
            axes[i * 2 + 1] = Math.cos(angle);
          }
          const repaired = core.mask_line_continuation_apply();
          if (repaired) output.data.set(wasmU8(core, repaired, output.data.length));
        }
      }
    }
    target.putImageData(output, left, top);
  } finally {
    alpha.canvas.width = alpha.canvas.height = 0;
  }
}
