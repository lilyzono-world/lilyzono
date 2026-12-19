import { type DialogueEntry, type NormalizedBox } from '../types/domain.js';
import { type BalloonContour, type EditorCoreExports, wasmF64, wasmI32, wasmU8 } from '../types/wasm.js';
import { pixelBox } from './geometry.js';
import { requireEditorCore } from './wasm.js';

const cache = new WeakMap<Blob, Map<string, BalloonContour | null>>();

function readContourRows(core: EditorCoreExports, count: number, top: number): BalloonContour {
  const flat = wasmI32(core, core.studio_rows_output(), count * 2);
  const rows: Array<[number, number]> = new Array(count);
  for (let i = 0; i < count; i++) rows[i] = [flat[i * 2], flat[i * 2 + 1]];
  return { top, rows };
}

// Keep one contiguous interior span per raster row. A line must fit every
// row it covers; a notch or tail cannot be hidden by a rectangular envelope.
export function contourRows(mask: Uint8Array, width: number, height: number, x: number, y: number): BalloonContour {
  const core = requireEditorCore();
  const len = width * height * 4;
  const ptr = core.prepare_rgba(width * height);
  wasmU8(core, ptr, len).set(mask.subarray(0, len));
  const count = core.studio_contour_rows(width, height, x, y);
  return readContourRows(core, count, y);
}

export function letteringContours(
  core: EditorCoreExports,
  context: CanvasRenderingContext2D,
  image: Blob,
  entries: ReadonlyArray<DialogueEntry>,
): Array<BalloonContour | null> {
  let saved = cache.get(image);
  if (!saved) cache.set(image, (saved = new Map()));
  const { width: pageWidth, height: pageHeight } = context.canvas;
  const edges = (box: NormalizedBox): number[] => {
    const { left, top, right, bottom } = pixelBox(box, pageWidth, pageHeight);
    return [left, top, right, bottom];
  };
  return entries.map(entry => {
    if (entry.kind !== 'dialogue' || entry.manual || !entry.balloon) return null;
    const source = pixelBox(entry.source, pageWidth, pageHeight);
    const balloon = pixelBox(entry.balloon, pageWidth, pageHeight);
    // A joined balloon is shared with the other lines in it.
    const others = entries.flatMap(other =>
      other !== entry && other.kind === 'dialogue' && other.balloon ? [...edges(other.source), ...edges(other.balloon)] : []);
    const key = JSON.stringify([pageWidth, pageHeight, source, balloon, others]);
    if (saved.has(key)) return saved.get(key)!;
    let contour: BalloonContour | null = null;
    wasmF64(core, core.prepare_studio_input(others.length), others.length).set(others);
    if (
      core.studio_balloon_contour_patch(
        source.left,
        source.top,
        source.right,
        source.bottom,
        balloon.left,
        balloon.top,
        balloon.right,
        balloon.bottom,
        pageWidth,
        pageHeight,
      )
    ) {
      const [x, y, width, height, sl, st, sr, sb] = wasmF64(core, core.studio_output(), 8).slice();
      const pixels = context.getImageData(x, y, width, height).data;
      wasmU8(core, core.prepare_rgba(width * height), pixels.length).set(pixels);
      const count = core.studio_balloon_contour(width, height, sl, st, sr, sb, x, y, pageWidth, pageHeight);
      if (count) {
        const [left, top, right, bottom] = wasmF64(core, core.studio_output(), 4);
        contour = { ...readContourRows(core, count, y), room: { left, top, right, bottom } };
      }
    }
    saved.set(key, contour);
    return contour;
  });
}
