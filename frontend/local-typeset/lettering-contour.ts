import { type DialogueEntry } from '../types/domain.js';
import { type BalloonContour, type EditorCoreExports, wasmU8 } from '../types/wasm.js';
import { pixelBox } from './geometry.js';

const cache = new WeakMap<Blob, Map<string, BalloonContour | null>>();

// Keep one contiguous interior span per raster row. A line must fit every
// row it covers; a notch or tail cannot be hidden by a rectangular envelope.
export function contourRows(mask: Uint8Array, width: number, height: number, x: number, y: number): BalloonContour {
  const rows: Array<[number, number]> = [];
  for (let row = 0; row < height; row++) {
    let bestLeft = 0, bestRight = 0, start = -1;
    for (let col = 0; col <= width; col++) {
      const inside = col < width && mask[(row * width + col) * 4 + 3] >= 128;
      if (inside && start < 0) start = col;
      if (!inside && start >= 0) {
        if (col - start > bestRight - bestLeft) { bestLeft = start; bestRight = col; }
        start = -1;
      }
    }
    rows.push([x + bestLeft, x + bestRight]);
  }
  return { top: y, rows };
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
      if (address) contour = contourRows(wasmU8(core, address, pixels.length), width, height, x, y);
    }
    saved.set(key, contour);
    return contour;
  });
}
