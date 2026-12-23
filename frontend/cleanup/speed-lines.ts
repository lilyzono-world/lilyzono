import { requireOffscreen2d } from '../types/dom.js';
import { type DrawMask, type PixelBox } from '../types/domain.js';
import { wasmF64, wasmU8 } from '../types/wasm.js';
import { requireEditorCore } from '../core/wasm.js';

export interface Strokes {
  draw: DrawMask;
  /** Boxes with nothing left for LaMa to draw, by their place in the list. */
  complete: Set<number>;
}

/** The ruled strokes that run behind the letters in these boxes, as a layer over the page. */
export function redrawStrokes(source: OffscreenCanvasRenderingContext2D, boxes: PixelBox[], drawMask: DrawMask): Strokes {
  const { width, height } = source.canvas;
  const core = requireEditorCore();
  const drawn: { canvas: OffscreenCanvas; left: number; top: number }[] = [];
  const complete = new Set<number>();
  wasmF64(core, core.mask_prepare_f64(boxes.length * 4), boxes.length * 4)
    .set(boxes.flatMap(box => [box.left, box.top, box.right, box.bottom]));
  const count = core.mask_stroke_patches(boxes.length, width, height);
  const patches = wasmF64(core, core.mask_f64_output(), count * 8).slice();
  for (let at = 0; at < patches.length; at += 8) {
    const [left, top, right, bottom, ...inner] = patches.subarray(at, at + 8);
    const w = right - left, h = bottom - top;
    const canvas = new OffscreenCanvas(w, h);
    const patch = requireOffscreen2d(canvas, { willReadFrequently: true });
    patch.translate(-left, -top);
    drawMask(patch);
    patch.resetTransform();
    const mask = patch.getImageData(0, 0, w, h).data;
    wasmU8(core, core.mask_prepare_alpha(w * h), mask.length).set(mask);
    const pixels = source.getImageData(left, top, w, h);
    wasmU8(core, core.mask_prepare_rgba(w * h), mask.length).set(pixels.data);
    const layer = core.mask_redraw_strokes(w, h, inner[0], inner[1], inner[2], inner[3]);
    if (!layer) continue;
    pixels.data.set(wasmU8(core, layer, mask.length));
    patch.putImageData(pixels, 0, 0);
    drawn.push({ canvas, left, top });
    for (const [i, box] of boxes.entries()) {
      if (box.left >= left + inner[0] && box.top >= top + inner[1] && box.right <= left + inner[2] && box.bottom <= top + inner[3] &&
        core.mask_strokes_cover(box.left - left, box.top - top, box.right - left, box.bottom - top)) complete.add(i);
    }
  }
  return {
    draw: target => { for (const { canvas, left, top } of drawn) target.drawImage(canvas, left, top); },
    complete,
  };
}
