import { computeLumaGridFromRgba } from './live-tab-helpers.js';
import { pageCrop, type PageCrop } from './reader-fit.js';
import { scanBounds, type ScanRegion } from './scan-pro.js';
import { MAX_STRIP, preciseOverlap, ROW_WIDTH } from './chapter-scan-seams.js';
import { SCAN_H, SCAN_W, type ScanMode } from './chapter-scan-matcher.js';
import { readerCore, requireReaderCore } from './reader-wasm.js';
import { wasmF32, wasmF64, wasmI32, wasmU8 } from '../types/wasm.js';
import { decodeScanAscii, encodeScanText, scanModeCode } from '../types/wasm-scan.js';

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
  const core = requireReaderCore();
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
    if (!core.scan_patch_origins(box.x, box.y, box.width, box.height, h)) return { grid: fullGrid, soft: true };
    const origins = wasmF64(core, core.reader_f64_output(), 8).slice();
    for (let i = 0; i < 4; i++) {
      ctx.drawImage(source, origins[i * 2], origins[i * 2 + 1], SCAN_W, h, 0, i * h, SCAN_W, h);
    }
    const patch = sample();
    wasmU8(core, core.reader_u8_input(patch.length), patch.length).set(patch);
    return { grid: fullGrid, soft: core.scan_is_soft_patch() !== 0 };
  } finally { canvas.width = canvas.height = 0; }
}

export async function readScanReplacement(file: File, region?: ScanRegion): Promise<ScanImage> {
  const core = await readerCore();
  const mime = encodeScanText(file.type);
  wasmU8(core, core.reader_u8_input(mime.length), mime.length).set(mime);
  if (!core.scan_is_supported_replacement_file(file.size)) throw new Error('Unsupported scan');
  const bitmap = await createImageBitmap(file);
  try {
    const { width, height } = bitmap;
    if (!core.scan_is_valid_replacement_size(width, height)) throw new Error('Invalid frame size');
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
  const modeCode = scanModeCode(mode);
  let pending: { grid: Uint8Array; since: number; sharpness: number; overlaps: boolean; keyframe: boolean } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => { clearTimeout(timer); pending = undefined; };
  const flush = () => {
    const ready = pending;
    clear();
    if (ready) save(ready.grid);
  };
  function observe(grid: Uint8Array, snapshot: () => void, now = performance.now(), detail?: () => number): void {
    const core = requireReaderCore();
    const hasDetail = detail ? 1 : 0;
    if (pending) {
      const hasPrev = previous() ? 1 : 0;
      wasmU8(core, core.reader_u8_input(pending.grid.length), pending.grid.length).set(pending.grid);
      wasmU8(core, core.reader_u8_input_b(grid.length), grid.length).set(grid);
      const action = core.scan_sampler_pending(
        modeCode, hasPrev, pending.since, pending.sharpness,
        pending.overlaps ? 1 : 0, pending.keyframe ? 1 : 0, now, hasDetail,
      );
      if (action < 0) throw new Error(`Invalid scan mode: ${String(mode)}`);
      if (action === 0) {
        const flags = wasmI32(core, core.reader_i32_output(), 2);
        const replace = flags[0] !== 0, shouldFlush = flags[1] !== 0;
        const sharpness = wasmF64(core, core.reader_f64_output(), 1)[0];
        if (replace) {
          snapshot();
          pending.sharpness = sharpness;
          pending.grid = grid;
        }
        if (shouldFlush) flush();
        return;
      }
      if (action === 1) {
        const sharpness = detail!();
        const bits = core.scan_sampler_same_decision(sharpness, pending.sharpness, pending.since, now, 1);
        if (bits & 1) {
          snapshot();
          pending.sharpness = sharpness;
          pending.grid = grid;
        }
        if (bits & 2) flush();
        return;
      }
      if (action === 2) flush();
      else {
        if (action === 4) skipped();
        clear();
      }
    }
    const last = previous();
    wasmU8(core, core.reader_u8_input(grid.length), grid.length).set(grid);
    if (last) wasmU8(core, core.reader_u8_input_b(last.length), last.length).set(last);
    const accepted = core.scan_sampler_candidate(modeCode, last ? 1 : 0, hasDetail);
    if (accepted < 0) throw new Error(`Invalid scan mode: ${String(mode)}`);
    if (!accepted) return;
    const out = wasmI32(core, core.reader_i32_output(), 4);
    const overlaps = out[0] !== 0, keyframe = out[1] !== 0, flushNow = out[2] !== 0, delayMs = out[3];
    const baseSharpness = wasmF64(core, core.reader_f64_output(), 1)[0];
    snapshot();
    const sharpness = detail ? detail() : baseSharpness;
    pending = { grid, since: now, sharpness, overlaps, keyframe };
    if (flushNow) flush();
    else timer = setTimeout(flush, delayMs);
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
    if (paused || stopped) return;
    const core = requireReaderCore();
    if (!core.scan_is_valid_track_size(width, height)) return;
    const box = scanBounds({ width, height }, hooks.region?.());
    sample.drawImage(source, box.x, box.y, box.width, box.height, 0, 0, SCAN_W, SCAN_H);
    const grid = computeLumaGridFromRgba(sample.getImageData(0, 0, SCAN_W, SCAN_H).data, SCAN_W, SCAN_H);
    // The tiny overview is for matching, not judging fine ink. Reuse its
    // canvas for four native-pixel patches without reading back a full frame.
    const origins = hooks.hd && core.scan_patch_origins(box.x, box.y, box.width, box.height, SCAN_H)
      ? wasmF64(core, core.reader_f64_output(), 8).slice() : undefined;
    const detail = origins ? () => {
      const h = SCAN_H / 4;
      for (let i = 0; i < 4; i++) {
        sample.drawImage(source, origins[i * 2], origins[i * 2 + 1], SCAN_W, h, 0, i * h, SCAN_W, h);
      }
      const patches = computeLumaGridFromRgba(sample.getImageData(0, 0, SCAN_W, SCAN_H).data, SCAN_W, SCAN_H);
      wasmU8(core, core.reader_u8_input(patches.length), patches.length).set(patches);
      wasmU8(core, core.reader_u8_input_b(grid.length), grid.length).set(grid);
      return core.scan_hd_detail_sharpness();
    } : undefined;
    sampler.observe(grid, () => {
      if (!core.scan_capture_size(width, height, hooks.hd ? 1 : 0)) throw new Error('Invalid frame size');
      const size = wasmF64(core, core.reader_f64_output(), 2);
      const w = size[0], h = size[1];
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
  const modeCode = scanModeCode(mode);
  if (!a) return 0;
  const core = requireReaderCore();
  const applicable = core.scan_overlap_applicable(a.width, a.height, b.width, b.height, modeCode);
  if (applicable < 0) throw new Error(`Invalid scan mode: ${String(mode)}`);
  if (!applicable) return 0;
  const aGrid = a.grid, bGrid = b.grid;
  wasmU8(core, core.reader_u8_input(bGrid.length), bGrid.length).set(bGrid);
  wasmU8(core, core.reader_u8_input_b(aGrid.length), aGrid.length).set(aGrid);
  const rows = core.scan_overlap_rows(1, a.width, a.height, b.width, b.height, modeCode);
  if (Number.isNaN(rows)) throw new Error(`Invalid scan mode: ${String(mode)}`);
  return rows;
}

// Reader can display the unmodified captured files without decoding or stitching.
export function scanFile(blob: Blob, index: number): File {
  const core = requireReaderCore();
  const mime = encodeScanText(blob.type);
  wasmU8(core, core.reader_u8_input(mime.length), mime.length).set(mime);
  const len = core.scan_format_filename(index);
  const name = decodeScanAscii(wasmU8(core, core.reader_u8_output(), len));
  return new File([blob], name, { type: blob.type });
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
  if (!requireReaderCore().scan_should_prepare_crop(image.width, image.height, region ? 1 : 0)) return;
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
  const core = await readerCore();
  const modeCode = scanModeCode(mode);
  const files: File[] = [];
  const lossless = images.some(image => image.blob.type === 'image/png');
  const save = (blob: Blob) => files.push(scanFile(blob, files.length));
  const costs = new Float32Array(MAX_STRIP);
  let strip: HTMLCanvasElement | undefined;
  let used = 0;
  async function emit(ctx: CanvasRenderingContext2D, count: number, remaining: number): Promise<void> {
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
    if (remaining) {
      ctx.drawImage(canvas, 0, count, canvas.width, remaining, 0, 0, canvas.width, remaining);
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
      const rawOverride = core.scan_validate_manual_overlap(
        modeCode, image.width, image.height,
        following ? 1 : 0, following ? following.width : 0, following ? following.height : 0,
        requested !== undefined ? 1 : 0, requested ?? 0,
      );
      if (Number.isNaN(rawOverride)) throw new Error(`Invalid scan mode: ${String(mode)}`);
      const override = rawOverride >= 0 ? rawOverride : undefined;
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
        top = 0;
      } else if (current.bitmap && current.rows) {
        if (!strip) {
          strip = document.createElement('canvas');
          strip.height = MAX_STRIP;
        }
        if (strip.width !== image.width) strip.width = image.width;
        const ctx = strip.getContext('2d', { alpha: false });
        if (!ctx) throw new Error('Canvas unavailable');
        wasmU8(core, core.reader_u8_input(current.rows.length), current.rows.length).set(current.rows);
        wasmF32(core, core.reader_f32_input(costs.length), costs.length).set(costs);
        const planLen = core.scan_plan_frame_strip(used, top, image.height, overlap, connected ? 1 : 0);
        if (planLen < 3) throw new Error('Invalid strip assembly state');
        costs.set(wasmF32(core, core.reader_f32_output(), MAX_STRIP));
        const plan = wasmI32(core, core.reader_i32_output(), planLen).slice();
        const { x, y } = current.crop ?? { x: 0, y: 0 };
        const opCount = plan[2];
        for (let k = 0; k < opCount; k++) {
          const base = 3 + k * 4;
          if (plan[base] === 0) {
            const srcY = plan[base + 1], dstY = plan[base + 2], n = plan[base + 3];
            ctx.drawImage(current.bitmap, x, y + srcY, image.width, n, 0, dstY, image.width, n);
          } else {
            await emit(ctx, plan[base + 1], plan[base + 2]);
          }
        }
        used = plan[0];
        top = plan[1];
      } else {
        throw new Error('Missing decoded frame rows');
      }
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
