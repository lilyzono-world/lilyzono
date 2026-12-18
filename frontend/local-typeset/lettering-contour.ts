import { type DialogueEntry } from '../types/domain.js';
import { type BalloonContour, type EditorCoreExports, wasmU8 } from '../types/wasm.js';
import { LetteringJsonOp } from '../types/wasm-lettering.js';
import { pixelBox } from './geometry.js';
import { pageJson, requireEditorCore } from './wasm.js';

const cache = new WeakMap<Blob, Map<string, BalloonContour | null>>();

export function contourRows(mask: Uint8Array, width: number, height: number, x: number, y: number): BalloonContour {
  const core = requireEditorCore();
  const ptr = core.prepare_image_mask(width * height);
  wasmU8(core, ptr, mask.length).set(mask);
  return pageJson(core, LetteringJsonOp.CONTOUR_ROWS, { width, height, x, y });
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
  return entries.map(entry => {
    if (entry.kind !== 'dialogue' || entry.manual || !entry.balloon) return null;
    const source = pixelBox(entry.source, pageWidth, pageHeight);
    const balloon = pixelBox(entry.balloon, pageWidth, pageHeight);
    const key = JSON.stringify([pageWidth, pageHeight, source, balloon]);
    if (saved.has(key)) return saved.get(key)!;
    const x = Math.max(0, Math.min(source.left, balloon.left) - 12);
    const y = Math.max(0, Math.min(source.top, balloon.top) - 12);
    const width = Math.min(pageWidth, Math.max(source.right, balloon.right) + 12) - x;
    const height = Math.min(pageHeight, Math.max(source.bottom, balloon.bottom) + 12) - y;
    let contour: BalloonContour | null = null;
    if (width > 0 && height > 0 && width * height <= 1_000_000 && source.right > source.left && source.bottom > source.top) {
      const pixels = context.getImageData(x, y, width, height).data;
      const bounds = [source.left - x, source.top - y, source.right - x, source.bottom - y] as const;
      const read = (): number => {
        wasmU8(core, core.prepare_rgba(width * height), pixels.length).set(pixels);
        return core.cleanup_balloon(width, height, ...bounds);
      };
      let address = read();
      if (!address) {
        // The same closed-interior detector can read black balloons after
        // inversion. It still rejects open backgrounds instead of guessing.
        for (let i = 0; i < pixels.length; i += 4) {
          pixels[i] = 255 - pixels[i]; pixels[i + 1] = 255 - pixels[i + 1]; pixels[i + 2] = 255 - pixels[i + 2];
        }
        address = read();
      }
      if (address) contour = pageJson(core, LetteringJsonOp.CONTOUR_ROWS, { width, height, x, y });
    }
    saved.set(key, contour);
    return contour;
  });
}
