import { requireOffscreen2d } from '../types/dom.js';
import { asPixelBox, type DrawMask, type PixelBox } from '../types/domain.js';
import { wasmU8 } from '../types/wasm.js';
import { includeIsolatedTextMarks } from './caption-mask.js';
import { requireEditorCore } from './wasm.js';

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
  const sw = source.right - source.left, sh = source.bottom - source.top;
  let padX: number;
  let padY: number;
  if (sh > sw * 1.25) {
    padX = Math.min(6, Math.max(2, Math.ceil(sw * 0.12)));
    padY = Math.min(128, Math.max(16, Math.ceil(sh * 0.12)));
  } else if (sw > sh * 1.25) {
    padX = Math.min(128, Math.max(16, Math.ceil(sw * 0.12)));
    padY = Math.min(6, Math.max(2, Math.ceil(sh * 0.12)));
  } else {
    padX = padY = Math.min(48, Math.max(12, Math.ceil(Math.max(sw, sh) * 0.12)));
  }
  const expanded = asPixelBox({
    left: Math.max(0, box.left - padX),
    top: Math.max(0, box.top - padY),
    right: Math.min(context.canvas.width, box.right + padX),
    bottom: Math.min(context.canvas.height, box.bottom + padY),
  });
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
  const sw = source.right - source.left, sh = source.bottom - source.top;
  // Small white kana/dakuten can fall just beyond the last selected stroke.
  // Probe only the trailing band of an elongated, independently verified SFX.
  // The existing punctuation guard requires isolated ink on a flat surround,
  // close to the original mask; it cannot chain into distant marks or lines.
  const vertical = sh > sw * 1.25;
  if (!vertical && sw <= sh * 1.25) return connected;
  const tail = asPixelBox(vertical ? {
    left: source.left, right: source.right,
    top: Math.max(source.top, source.bottom - 48),
    bottom: Math.min(context.canvas.height, source.bottom + 16),
  } : {
    left: Math.max(source.left, source.right - 48),
    right: Math.min(context.canvas.width, source.right + 16),
    top: source.top, bottom: source.bottom,
  });
  const marks = includeIsolatedTextMarks(context, tail, tail, connected.readMask, undefined, true);
  if (marks.drawMask === connected.readMask) return connected;
  const combined: DrawMask = target => {
    connected.drawMask(target);
    marks.drawMask(target);
  };
  return {
    ...connected,
    box: asPixelBox({
      left: Math.min(connected.box.left, marks.box.left),
      top: Math.min(connected.box.top, marks.box.top),
      right: Math.max(connected.box.right, marks.box.right),
      bottom: Math.max(connected.box.bottom, marks.box.bottom),
    }),
    drawMask: combined,
    readMask: target => { connected.readMask(target); marks.drawMask(target); },
  };
}
