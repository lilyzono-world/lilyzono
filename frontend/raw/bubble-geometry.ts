import type { DetectedLayoutEntry, RawBox } from '../types/domain.js';
import { wasmF64 } from '../types/wasm.js';
import { ReaderJsonOp } from '../types/wasm-reader.js';
import { readerJson, requireReaderCore } from './reader-wasm.js';

export type BubblePoint = { x: number; y: number };
export type BubbleImageRect = { left: number; top: number; width: number; height: number };

// The reader uses centered object-fit: contain in its fit-to-height layouts.
export function bubbleImageRect(image: HTMLImageElement): BubbleImageRect | undefined {
  const bounds = image.getBoundingClientRect();
  const core = requireReaderCore();
  if (!core.bubble_image_rect_calc(
    bounds.left,
    bounds.top,
    bounds.width,
    bounds.height,
    image.naturalWidth,
    image.naturalHeight,
  )) return;
  const out = wasmF64(core, core.reader_f64_output(), 4);
  return { left: out[0], top: out[1], width: out[2], height: out[3] };
}

export function bubblePoint(rect: BubbleImageRect, x: number, y: number, clamp = false): BubblePoint | undefined {
  const core = requireReaderCore();
  if (!core.bubble_point_calc(rect.left, rect.top, rect.width, rect.height, x, y, clamp ? 1 : 0)) return;
  const out = wasmF64(core, core.reader_f64_output(), 2);
  return { x: out[0], y: out[1] };
}

export function bubbleRectBetween(a: BubblePoint, b: BubblePoint): RawBox {
  const core = requireReaderCore();
  const out = wasmF64(core, core.bubble_rect_between_calc(a.x, a.y, b.x, b.y), 4);
  return { left: out[0], top: out[1], right: out[2], bottom: out[3] };
}

export function bubbleTapWindow(point: BubblePoint, rect: BubbleImageRect): RawBox {
  const core = requireReaderCore();
  const out = wasmF64(core, core.bubble_tap_window_calc(point.x, point.y, rect.width, rect.height), 4);
  return { left: out[0], top: out[1], right: out[2], bottom: out[3] };
}

export function bubbleTapRegion(around: RawBox, point: BubblePoint, regions: readonly DetectedLayoutEntry[]): RawBox | undefined {
  if (!regions.length) return;
  const core = requireReaderCore();
  return readerJson(core, ReaderJsonOp.BUBBLE_TAP_REGION, { around, point, regions }) ?? undefined;
}

export function isBubbleCrop(box: RawBox, width: number, height: number): boolean {
  return requireReaderCore().bubble_is_crop(box.left, box.top, box.right, box.bottom, width, height) !== 0;
}

export async function cropBubbleImage(image: HTMLImageElement, box: RawBox, signal: AbortSignal): Promise<Blob> {
  signal.throwIfAborted();
  if (!isBubbleCrop(box, image.naturalWidth, image.naturalHeight)) throw new Error('Invalid bubble crop');
  const left = Math.floor(box.left * image.naturalWidth);
  const top = Math.floor(box.top * image.naturalHeight);
  const width = Math.ceil(box.right * image.naturalWidth) - left;
  const height = Math.ceil(box.bottom * image.naturalHeight) - top;
  const scale = Math.min(1, 1600 / Math.max(width, height));
  const canvas = image.ownerDocument.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // Draw only the approved rectangle from the decoded DOM image; no URL is fetched.
    ctx.drawImage(image, left, top, width, height, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(value => value ? resolve(value) : reject(new Error('Could not encode crop')), 'image/png');
    });
    signal.throwIfAborted();
    return blob;
  } finally {
    canvas.width = canvas.height = 0;
  }
}
