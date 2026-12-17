import type { DetectedLayoutEntry, RawBox } from '../types/domain.js';

export type BubblePoint = { x: number; y: number };
export type BubbleImageRect = { left: number; top: number; width: number; height: number };

const clampUnit = (n: number): number => Math.max(0, Math.min(1, n));
const boxWidth = (box: RawBox): number => box.right - box.left;
const boxHeight = (box: RawBox): number => box.bottom - box.top;
const area = (box: RawBox): number => boxWidth(box) * boxHeight(box);

// The reader uses centered object-fit: contain in its fit-to-height layouts.
export function bubbleImageRect(image: HTMLImageElement): BubbleImageRect | undefined {
  const bounds = image.getBoundingClientRect();
  const scale = Math.min(bounds.width / image.naturalWidth, bounds.height / image.naturalHeight);
  const width = image.naturalWidth * scale;
  const height = image.naturalHeight * scale;
  if (!(width > 0 && height > 0)) return;
  return { left: bounds.left + (bounds.width - width) / 2, top: bounds.top + (bounds.height - height) / 2, width, height };
}

export function bubblePoint(rect: BubbleImageRect, x: number, y: number, clamp = false): BubblePoint | undefined {
  const rx = (x - rect.left) / rect.width;
  const ry = (y - rect.top) / rect.height;
  if (!clamp && (rx < 0 || rx > 1 || ry < 0 || ry > 1)) return;
  return { x: clampUnit(rx), y: clampUnit(ry) };
}

export function bubbleRectBetween(a: BubblePoint, b: BubblePoint): RawBox {
  return { left: Math.min(a.x, b.x), top: Math.min(a.y, b.y), right: Math.max(a.x, b.x), bottom: Math.max(a.y, b.y) };
}

export function bubbleTapWindow(point: BubblePoint, rect: BubbleImageRect): RawBox {
  const width = Math.min(0.54, 230 / rect.width);
  const height = Math.min(0.58, 200 / rect.height);
  const left = Math.max(0, Math.min(1 - width, point.x - width / 2));
  const top = Math.max(0, Math.min(1 - height, point.y - height / 2));
  return { left, top, right: left + width, bottom: top + height };
}

function contains(box: RawBox, { x, y }: BubblePoint): boolean {
  return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
}

export function bubbleTapRegion(around: RawBox, point: BubblePoint, regions: readonly DetectedLayoutEntry[]): RawBox | undefined {
  const inCrop = { x: (point.x - around.left) / boxWidth(around), y: (point.y - around.top) / boxHeight(around) };
  // Prefer the exact text hit, then a balloon hit. Never guess from the nearest unrelated text.
  const hits = regions.flatMap(region => {
    const box = contains(region.source, inCrop) ? region.source : region.balloon;
    return box && contains(box, inCrop) ? [{ source: region.source, box, rank: box === region.source ? 0 : 1 }] : [];
  });
  hits.sort((a, b) => a.rank - b.rank || area(a.box) - area(b.box));
  if (!hits.length) return;
  const { left, top, right, bottom } = hits[0].source;
  return {
    left: around.left + clampUnit(left) * boxWidth(around),
    top: around.top + clampUnit(top) * boxHeight(around),
    right: around.left + clampUnit(right) * boxWidth(around),
    bottom: around.top + clampUnit(bottom) * boxHeight(around),
  };
}

export function isBubbleCrop(box: RawBox, width: number, height: number): boolean {
  return box.left >= 0 && box.top >= 0 && box.right <= 1 && box.bottom <= 1 &&
    boxWidth(box) * width >= 8 && boxHeight(box) * height >= 8 && area(box) <= 0.4;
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
