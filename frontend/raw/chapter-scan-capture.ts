import { computeLumaGridFromRgba } from './live-tab-helpers.js';
import { pageCrop, type PageCrop } from './reader-fit.js';
import { scanBounds, type ScanRegion } from './scan-pro.js';
import { MAX_STRIP, preciseOverlap, ROW_WIDTH, rowCosts, stripBreak } from './chapter-scan-seams.js';
import { isEmptyScan, sameScan, scanOverlap, scanSharpness, SCAN_H, SCAN_W, type ScanMode } from './chapter-scan-matcher.js';
import { readerCore } from './reader-wasm.js';

export interface ScanImage {
  blob: Blob;
  grid: Uint8Array;
  width: number;
  height: number;
  soft?: boolean;
  // A detected box belongs to its source, even after reordering. Only the
  // cached copy is optional; a cache miss still crops at native resolution.
  comic?: { region: ScanRegion; blob?: Blob };
}

// Sample a few native-pixel patches on acceptance, never the entire RGBA
// frame. Smooth gradients have little second-difference energy; empty patches
// alone are not evidence of blur. Keep the full grid for non-destructive review.
export function scanMetrics(source: HTMLCanvasElement | ImageBitmap, region?: ScanRegion, fullGrid?: Uint8Array) {
  const canvas = document.createElement('canvas');
  canvas.width = SCAN_W; canvas.height = SCAN_H;
  try {
    const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    if (!ctx) throw new Error('Canvas unavailable');
    const sample = () => computeLumaGridFromRgba(ctx.getImageData(0, 0, SCAN_W, SCAN_H).data, SCAN_W, SCAN_H);
    if (!fullGrid) {
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source, 0, 0, SCAN_W, SCAN_H);
      fullGrid = sample();
    }
    const box = scanBounds(source, region), h = SCAN_H / 4;
    if (box.width < SCAN_W || box.height < h) return { grid: fullGrid, soft: true };
    for (let i = 0; i < 4; i++) {
      const x = box.x + Math.round((box.width - SCAN_W) * (i % 2 ? .63 : .37));
      const y = box.y + Math.round((box.height - h) * (i < 2 ? .35 : .65));
      ctx.drawImage(source, x, y, SCAN_W, h, 0, i * h, SCAN_W, h);
    }
    const patch = sample();
    let gradient = 0, detail = 0;
    for (let i = 1; i < patch.length - 1; i++) {
      if (i % SCAN_W === 0 || i % SCAN_W === SCAN_W - 1) continue;
      gradient += (patch[i] - patch[i - 1]) ** 2;
      detail += (2 * patch[i] - patch[i - 1] - patch[i + 1]) ** 2;
    }
    return { grid: fullGrid, soft: gradient > patch.length * 3 && detail < gradient * .48 };
  } finally { canvas.width = canvas.height = 0; }
}

export async function readScanReplacement(file: File, region?: ScanRegion): Promise<ScanImage> {
  await readerCore();
  if (!file.size || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('Unsupported scan');
  const bitmap = await createImageBitmap(file);
  try {
    const { width, height } = bitmap;
    if (Math.min(width, height) < 16 || Math.max(width, height) > 16384 || width * height > 32_000_000) throw new Error('Invalid frame size');
    return { blob: file, width, height, ...scanMetrics(bitmap, region) };
  } finally { bitmap.close(); }
}

// Keep only a single full-resolution candidate. A shared tab can emit just one
// video frame when a page changes and none while it remains perfectly still.
export function createScanSampler(
  mode: ScanMode,
  previous: () => Uint8Array | undefined,
  save: (grid: Uint8Array) => void,
  skipped: () => void,
) {
  let pending: { grid: Uint8Array; since: number; sharpness: number; overlaps: boolean; keyframe: boolean } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => { clearTimeout(timer); pending = undefined; };
  const flush = () => {
    const ready = pending;
    clear();
    if (ready) save(ready.grid);
  };
  function observe(grid: Uint8Array, snapshot: () => void, now = performance.now(), detail?: () => number): void {
    if (pending && sameScan(pending.grid, grid)) {
      const sharpness = detail ? detail() : scanSharpness(grid);
      if (sharpness > pending.sharpness * 1.06) {
        snapshot();
        pending.sharpness = sharpness;
        pending.grid = grid;
      }
      if (now - pending.since >= (detail ? 200 : 110)) flush();
      return;
    }
    if (pending) {
      // Fast scrolling can begin before the first frame's stability timer.
      // Keep the origin if the next frame confirms forward movement.
      if (pending.keyframe || now - pending.since >= 85 || (mode !== 'page' && !previous() && scanOverlap(pending.grid, grid))) flush();
      else {
        if (!pending.overlaps && mode !== 'scroll') skipped();
        clear();
      }
    }
    if (isEmptyScan(grid)) return;
    const last = previous();
    if (last && sameScan(last, grid)) return;
    const overlap = last && mode !== 'page' ? scanOverlap(last, grid) : 0;
    // Save a keyframe every ~half viewport. Keep a smaller final movement
    // pending so that stopping at the bottom still captures the last panel.
    if (overlap >= SCAN_H - 2) return;
    snapshot();
    const keyframe = overlap > 0 && overlap <= SCAN_H * 0.58;
    pending = { grid, since: now, sharpness: detail ? detail() : scanSharpness(grid), overlaps: overlap > 0, keyframe };
    // HD may see a sharper repaint when the scroll stops. Commit a keyframe
    // before the next movement, even if that movement happens immediately.
    if (keyframe && !detail) flush();
    else timer = setTimeout(flush, detail ? 220 : 125);
  }
  return { observe, flush, clear };
}

export function encodeScan(canvas: HTMLCanvasElement, lossless = false): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob(blob => {
    if (blob?.size) resolve(blob);
    else reject(new Error('Unable to encode image'));
  }, lossless ? 'image/png' : 'image/jpeg', lossless ? undefined : 0.95));
}

type TrackProcessor = new (options: { track: MediaStreamTrack; maxBufferSize: number }) => {
  readable: ReadableStream<VideoFrame>;
};

// Prefer the actual shared video frames, not a foreground animation loop:
// the user will usually be flipping pages in another tab while we scan.
export function watchScanTrack(track: MediaStreamTrack, mode: ScanMode, hooks: {
  hd?: boolean;
  region?: () => ScanRegion | undefined;
  previous: () => Uint8Array | undefined;
  accept: (grid: Uint8Array, canvas: HTMLCanvasElement) => void;
  skipped: () => void;
  onError: () => void;
  onEnd: () => void;
}) {
  const small = document.createElement('canvas');
  small.width = SCAN_W;
  small.height = SCAN_H;
  const sample = small.getContext('2d', { willReadFrequently: true, alpha: false });
  const image = document.createElement('canvas');
  const ctx = image.getContext('2d', { alpha: false });
  if (!sample || !ctx) throw new Error('Canvas unavailable');
  // Average fine line art instead of sampling isolated pixels as the tab scrolls.
  if (mode !== 'page') sample.imageSmoothingQuality = 'high';
  let stopped = false, paused = false;
  const sampler = createScanSampler(mode, hooks.previous, grid => hooks.accept(grid, image), hooks.skipped);
  const receive = (source: CanvasImageSource, width: number, height: number): void => {
    if (paused || stopped || width < 16 || height < 16) return;
    const box = scanBounds({ width, height }, hooks.region?.());
    sample.drawImage(source, box.x, box.y, box.width, box.height, 0, 0, SCAN_W, SCAN_H);
    const grid = computeLumaGridFromRgba(sample.getImageData(0, 0, SCAN_W, SCAN_H).data, SCAN_W, SCAN_H);
    // The tiny overview is for matching, not judging fine ink. Reuse its
    // canvas for four native-pixel patches without reading back a full frame.
    const detail = hooks.hd && box.width >= SCAN_W && box.height >= SCAN_H ? () => {
      const h = SCAN_H / 4;
      for (let i = 0; i < 4; i++) {
        const x = box.x + Math.round((box.width - SCAN_W) * (i % 2 ? 0.63 : 0.37));
        const y = box.y + Math.round((box.height - h) * (i < 2 ? 0.35 : 0.65));
        sample.drawImage(source, x, y, SCAN_W, h, 0, i * h, SCAN_W, h);
      }
      const patches = computeLumaGridFromRgba(sample.getImageData(0, 0, SCAN_W, SCAN_H).data, SCAN_W, SCAN_H);
      return scanSharpness(patches) + 0.1 * scanSharpness(grid);
    } : undefined;
    sampler.observe(grid, () => {
      const scale = hooks.hd ? 1 : Math.min(1, 2160 / Math.max(width, height));
      const w = Math.round(width * scale), h = Math.round(height * scale);
      if (image.width !== w || image.height !== h) { image.width = w; image.height = h; }
      ctx.drawImage(source, 0, 0, w, h);
    }, performance.now(), detail);
  };
  let reader: ReadableStreamDefaultReader<VideoFrame> | undefined;
  let video: HTMLVideoElement | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let callback: number | undefined;
  const Processor = (window as Window & { MediaStreamTrackProcessor?: TrackProcessor }).MediaStreamTrackProcessor;
  if (Processor) {
    try { reader = new Processor({ track, maxBufferSize: 2 }).readable.getReader(); } catch { /* use the video fallback */ }
  }
  if (reader) {
    const stream = reader;
    void (async () => {
      while (!stopped) {
        const { done, value } = await stream.read();
        if (done) { if (!stopped) hooks.onEnd(); return; }
        try { receive(value, value.displayWidth, value.displayHeight); } finally { value.close(); }
      }
    })().catch(() => { if (!stopped) hooks.onError(); });
  } else {
    const el = video = document.createElement('video');
    el.muted = true;
    el.playsInline = true;
    el.srcObject = new MediaStream([track]);
    const sampleVideo = () => {
      if (!stopped && el.readyState >= 2) {
        try { receive(el, el.videoWidth, el.videoHeight); } catch { hooks.onError(); }
      }
    };
    if (el.requestVideoFrameCallback) {
      const next = () => {
        sampleVideo();
        if (!stopped) callback = el.requestVideoFrameCallback(next);
      };
      callback = el.requestVideoFrameCallback(next);
    }
    // In some browsers video frame callbacks pause when the document is hidden.
    timer = setInterval(() => { if (document.hidden || callback === undefined) sampleVideo(); }, 70);
    void el.play().catch(() => { if (!stopped) hooks.onError(); });
  }
  return {
    fallback: !reader,
    flush: sampler.flush,
    pause(value: boolean) {
      paused = value;
      if (paused) sampler.flush();
    },
    stop(keep: boolean) {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      void reader?.cancel().catch(() => {});
      if (video) {
        if (callback !== undefined) video.cancelVideoFrameCallback(callback);
        video.srcObject = null;
      }
      if (keep) sampler.flush(); else sampler.clear();
      image.width = image.height = 0;
    },
  };
}

type ScanView = Pick<ScanImage, 'width' | 'height' | 'grid'>;

export function overlapRows(a: ScanView | undefined, b: ScanView, mode: ScanMode): number {
  if (mode === 'page' || !a || a.width !== b.width || a.height !== b.height) return 0;
  return Math.round(scanOverlap(a.grid, b.grid) * b.height / SCAN_H);
}

// Reader can display the unmodified captured files without decoding or stitching.
export function scanFile(blob: Blob, index: number): File {
  const extension = blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg';
  return new File([blob], `${String(index + 1).padStart(3, '0')}.${extension}`, { type: blob.type });
}

// Keep the crop as coordinates on the original bitmap. Only a standalone
// crop needs its own encode; connected frames go straight into the strip.
interface ScanFrame {
  image: ScanImage;
  bitmap?: ImageBitmap;
  crop?: PageCrop & ScanView;
  ready?: Blob;
  rows?: Uint8Array;
}

function sampleRegion(bitmap: ImageBitmap, box: PageCrop, w: number, h: number): Uint8Array {
  const sample = document.createElement('canvas');
  try {
    sample.width = w;
    sample.height = h;
    const ctx = sample.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Canvas unavailable');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, box.x, box.y, box.width, box.height, 0, 0, w, h);
    return computeLumaGridFromRgba(ctx.getImageData(0, 0, w, h).data, w, h);
  } finally { sample.width = sample.height = 0; }
}

async function prepareCrop(frame: ScanFrame, region?: ScanRegion): Promise<void> {
  const { image } = frame;
  if (!region && image.width < image.height * .8) return;
  if (region && region === image.comic?.region) frame.ready = image.comic.blob;
  const bitmap = frame.bitmap = await createImageBitmap(image.blob);
  const box = region ? scanBounds(bitmap, region) : pageCrop(bitmap);
  if (!box) return;
  // Page turns and explicit seams don't need a new matching grid.
  let grid: Uint8Array | undefined;
  frame.crop = { ...box, get grid() { return grid ??= sampleRegion(bitmap, box, SCAN_W, SCAN_H); } };
}

async function decodeRows(frame: ScanFrame): Promise<Uint8Array> {
  const bitmap = frame.bitmap ??= await createImageBitmap(frame.image.blob);
  const box = frame.crop ?? scanBounds(bitmap);
  return sampleRegion(bitmap, box, ROW_WIDTH, box.height);
}

async function frameBlob({ image, bitmap, crop, ready }: ScanFrame): Promise<Blob> {
  if (ready) return ready;
  if (!crop || !bitmap) return image.blob;
  return encodeRegion(bitmap, crop, image.blob.type === 'image/png');
}

export async function encodeRegion(bitmap: HTMLCanvasElement | ImageBitmap, crop: PageCrop, lossless: boolean): Promise<Blob> {
  const { x, y, width, height } = crop;
  const canvas = document.createElement('canvas');
  try {
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Canvas unavailable');
    ctx.drawImage(bitmap, x, y, width, height, 0, 0, width, height);
    return await encodeScan(canvas, lossless);
  } finally { canvas.width = canvas.height = 0; }
}

export async function cropScan(image: ScanImage, region?: ScanRegion): Promise<ScanImage> {
  await readerCore();
  const frame: ScanFrame = { image };
  try {
    await prepareCrop(frame, region);
    if (!frame.crop) return image;
    const blob = await frameBlob(frame);
    const { width, height, grid } = frame.crop;
    return { blob, width, height, grid };
  } finally { frame.bitmap?.close(); }
}

// One bounded strip plus the two frames on either side of the current seam.
// Once a row is committed, later matches cannot erase it.
export async function assembleScans(
  images: ScanImage[], mode: ScanMode, onProgress: (done: number) => void, autoCrop = false,
  edits: { region?: ScanRegion; individual?: boolean; overlaps?: readonly (number | undefined)[] } = {},
): Promise<File[]> {
  await readerCore();
  const files: File[] = [];
  const lossless = images.some(image => image.blob.type === 'image/png');
  const save = (blob: Blob) => files.push(scanFile(blob, files.length));
  const costs = new Float32Array(MAX_STRIP);
  let strip: HTMLCanvasElement | undefined;
  let used = 0;
  async function emit(ctx: CanvasRenderingContext2D, count: number): Promise<void> {
    const canvas = ctx.canvas;
    const output = document.createElement('canvas');
    try {
      output.width = canvas.width;
      output.height = count;
      const out = output.getContext('2d', { alpha: false });
      if (!out) throw new Error('Canvas unavailable');
      out.drawImage(canvas, 0, 0, canvas.width, count, 0, 0, canvas.width, count);
      save(await encodeScan(output, lossless));
    } finally { output.width = output.height = 0; }
    used -= count;
    if (used) {
      ctx.drawImage(canvas, 0, count, canvas.width, used, 0, 0, canvas.width, used);
      costs.copyWithin(0, count, count + used);
    }
  }

  let current: ScanFrame | undefined, next: ScanFrame | undefined;
  let top = 0;
  try {
    // Prepare just the two neighboring scans, not a second chapter in memory.
    // Manual seam rows are in the preview's coordinate system. Auto-trimming
    // individual viewports would invalidate their offsets (and possibly widths).
    const manual = mode === 'page' ? undefined : edits.overlaps;
    const trim = autoCrop && !manual?.some(n => n !== undefined);
    async function prepare(frame: ScanFrame) {
      const region = edits.individual ? frame.image.comic?.region : edits.region;
      if (region || trim) await prepareCrop(frame, region);
    }
    if (edits.individual && mode === 'page') {
      for (const image of images) {
        if (image.comic && !image.comic.blob) {
          const frame: ScanFrame = { image };
          try { await prepare(frame); save(await frameBlob(frame)); }
          finally { frame.bitmap?.close(); }
        } else save(image.comic?.blob ?? image.blob);
        onProgress(files.length);
      }
      return files;
    }
    current = images.length ? { image: images[0] } : undefined;
    if (current) await prepare(current);
    for (let i = 0; current; i++) {
      next = images[i + 1] ? { image: images[i + 1] } : undefined;
      if (next) await prepare(next);
      const image = current.crop ?? current.image;
      const following = next?.crop ?? next?.image;
      const requested = manual?.[i];
      const override = following && image.width === following.width && requested !== undefined && Number.isInteger(requested)
        && requested >= 0 && requested < Math.min(image.height, following.height) ? requested : undefined;
      const estimate = override ?? (following ? overlapRows(image, following, mode) : 0);
      let overlap = 0;
      if ((estimate || override === 0) && next) {
        current.rows ??= await decodeRows(current);
        next.rows = await decodeRows(next);
        overlap = override ?? preciseOverlap(current.rows, next.rows, estimate);
      }
      // An explicit zero stacks adjacent frames without removing any rows.
      const connected = overlap > 0 || override === 0;
      if (!used && !connected) {
        // Without a crop, keep the complete original, byte for byte.
        save(await frameBlob(current));
      } else if (current.bitmap && current.rows) {
        if (!strip) {
          strip = document.createElement('canvas');
          strip.height = MAX_STRIP;
        }
        if (strip.width !== image.width) strip.width = image.width;
        const ctx = strip.getContext('2d', { alpha: false });
        if (!ctx) throw new Error('Canvas unavailable');
        // Join inside the overlap, not on the viewport edge where scroll
        // controls and sticky bars are often drawn. Keep odd rows exactly once.
        const bottom = image.height - Math.floor(overlap / 2);
        const ink = rowCosts(current.rows);
        const { x, y } = current.crop ?? { x: 0, y: 0 };
        while (top < bottom) {
          if (used === MAX_STRIP) await emit(ctx, stripBreak(costs));
          const n = Math.min(bottom - top, MAX_STRIP - used);
          ctx.drawImage(current.bitmap, x, y + top, image.width, n, 0, used, image.width, n);
          costs.set(ink.subarray(top, top + n), used);
          used += n;
          top += n;
        }
        if (!connected) await emit(ctx, used);
      }
      top = Math.ceil(overlap / 2);
      current.bitmap?.close();
      current = next;
      next = undefined;
      onProgress(i + 1);
    }
    return files;
  } finally {
    current?.bitmap?.close();
    next?.bitmap?.close();
    if (strip) strip.width = strip.height = 0;
  }
}
