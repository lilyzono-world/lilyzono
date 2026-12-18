import { requireOffscreen2d } from '../types/dom.js';
import { asPixelBox, type DrawMask, type PixelBox } from '../types/domain.js';
import { type EditorCoreExports, wasmF64, wasmU8 } from '../types/wasm.js';
import { includeIsolatedTextMarks } from './caption-mask.js';
import { requireEditorCore } from './wasm.js';

const boxOut = (core: EditorCoreExports): PixelBox => {
  const [left, top, right, bottom] = wasmF64(core, core.scene_output(), 4);
  return asPixelBox({ left, top, right, bottom });
};

// Continue ink already selected inside a detected text box. The component
// must be separated from the surrounding drawing by a lighter keyline.
export function completeSceneStrokes(
  context: OffscreenCanvasRenderingContext2D,
  source: PixelBox,
  box: PixelBox,
  drawMask: DrawMask,
  minimumCoverage = 0.05,
): DrawMask {
  const { left, top, right, bottom } = box;
  const width = right - left, height = bottom - top;
  const area = width * height;
  if (width < 16 || height < 16 || area > 1_000_000) return drawMask;

  const mask = new OffscreenCanvas(width, height);
  const target = requireOffscreen2d(mask, { willReadFrequently: true });
  target.translate(-left, -top);
  drawMask(target);
  const { data: alpha } = target.getImageData(0, 0, width, height);
  const { data: pixels } = context.getImageData(left, top, width, height);
  const core = requireEditorCore();
  wasmU8(core, core.prepare_rgba(area), pixels.length).set(pixels);
  wasmU8(core, core.prepare_image_mask(area), alpha.length).set(alpha);
  const ptr = core.complete_scene_strokes(
    width,
    height,
    source.left - left,
    source.top - top,
    source.right - left,
    source.bottom - top,
    minimumCoverage,
  );
  if (!ptr) return drawMask;
  alpha.set(wasmU8(core, ptr, alpha.length));
  target.putImageData(new ImageData(alpha, width, height), 0, 0);
  return output => output.drawImage(mask, left, top);
}

// A detected SFX can end in the middle of a long, connected stroke. Search
// beyond the detector box, but grow only already selected ink with a light
// separating outline. Unselected components and strokes touching the probe
// edge remain untouched.
export function completeVerifiedEffect<
  T extends { source: PixelBox; box: PixelBox; readMask: DrawMask; drawMask: DrawMask },
>(context: OffscreenCanvasRenderingContext2D, region: T): T {
  const { source, box, readMask, drawMask } = region;
  const core = requireEditorCore();
  core.scene_effect_probe(source.left, source.top, source.right, source.bottom, box.left, box.top, box.right, box.bottom, context.canvas.width, context.canvas.height);
  const expanded = boxOut(core);
  const completed = completeSceneStrokes(context, source, expanded, readMask, 0.20);
  const connected: T = completed === readMask
    ? region
    : {
        ...region,
        box: expanded,
        drawMask: target => {
          drawMask(target);
          completed(target);
        },
        readMask: completed,
      };
  return completeWhiteEffectTail(context, connected);
}

// Inverse (white-ink) detections need the isolated tail guard as well, but
// must not run the connected dark-stroke expansion above.
export function completeWhiteEffectTail<
  T extends { source: PixelBox; box: PixelBox; readMask: DrawMask; drawMask: DrawMask },
>(context: OffscreenCanvasRenderingContext2D, connected: T): T {
  const { source } = connected;
  // Small white kana/dakuten can fall just beyond the last selected stroke.
  // Probe only the trailing band of an elongated, independently verified SFX.
  // The existing punctuation guard requires isolated ink on a flat surround,
  // close to the original mask; it cannot chain into distant marks or lines.
  const core = requireEditorCore();
  if (!core.scene_effect_tail(source.left, source.top, source.right, source.bottom, context.canvas.width, context.canvas.height)) {
    return connected;
  }
  const tail = boxOut(core);
  const marks = includeIsolatedTextMarks(context, tail, tail, connected.readMask, undefined, true);
  if (marks.drawMask === connected.readMask) return connected;
  const combined: DrawMask = target => {
    connected.drawMask(target);
    marks.drawMask(target);
  };
  return {
    ...connected,
    box: (core.scene_union(
      connected.box.left, connected.box.top, connected.box.right, connected.box.bottom,
      marks.box.left, marks.box.top, marks.box.right, marks.box.bottom,
    ), boxOut(core)),
    drawMask: combined,
    readMask: target => { connected.readMask(target); marks.drawMask(target); },
  };
}
