import { InferenceSession, Tensor } from 'onnxruntime-web';
import { visionThreads } from '../translation/vision-runtime.js';
import { preferParallelCpu, preferredGpuAdapter } from '../translation/gpu-device.js';
import { requireOffscreen2d } from '../types/dom.js';
import {
  asPixelBox, type BoxBoundsTuple, type DrawMask, type PixelBox, type ProgressCallback, type RedrawWindow,
} from '../types/domain.js';
import type { LamaGpuWorkerResponse } from '../types/worker.js';
import { wasmF32, wasmU8 } from '../types/wasm.js';
import { dilateAlphaBuffer, isSmoothBoundaryForTelea, teleaInpaintRegion } from './cleanup-pro.js';
import { tensors, uploadMask, uploadPixels } from './imaging.js';
import { inferenceWeights } from './inference-weights.js';
import { allowLamaWindows, MODEL_URL } from './lama-shape.js';
import { restoreParallelLines } from './line-continuation.js';
import { maskedPatch } from './masked-patch.js';
import {
  MODEL_SIDE as SIZE, overlaps, redrawInputSize, redrawWindows, wideContextRedrawWindows,
} from './redraw-windows.js';

let session: InferenceSession | undefined;
let lamaGpuWorker: Worker | undefined;
let allowLamaGpu = !/[?&](?:cpu=1|lamaGpu=0)(?:&|$)/.test(globalThis.location?.search || '');
let fixedWindows = false;

function sampleAround(
  context: OffscreenCanvasRenderingContext2D,
  { left, top, right, bottom }: PixelBox,
  margin = 4,
): { x: number; y: number; pixels: ImageData; bounds: BoxBoundsTuple } {
  const x = Math.max(0, left - margin);
  const y = Math.max(0, top - margin);
  const width = Math.min(context.canvas.width, right + margin) - x;
  const height = Math.min(context.canvas.height, bottom + margin) - y;
  return {
    x,
    y,
    pixels: context.getImageData(x, y, width, height),
    bounds: [left - x, top - y, right - x, bottom - y],
  };
}

async function paperFill(
  context: OffscreenCanvasRenderingContext2D,
  box: PixelBox,
  drawMask: DrawMask,
  tolerance: number,
  dark = false,
): Promise<DrawMask | null> {
  const { left, top, right, bottom } = box;
  const w = right - left, h = bottom - top;
  if (w <= 0 || h <= 0 || w * h > 1_200_000 || Math.max(w, h) > 4096) return null;
  // The enclosed-paper test needs enough context to see the balloon outline.
  let margin = dark ? Math.min(256, Math.ceil(Math.max(w, h) * 1.5)) : 4;
  while (dark && margin > 12 && (w + 2 * margin) * (h + 2 * margin) > 1_600_000) {
    margin = Math.max(12, Math.floor(margin * 0.75));
  }
  const { x, y, pixels: sample, bounds } = sampleAround(context, box, margin);
  const { width, height } = sample;
  const core = await uploadPixels(sample.data);
  const mask = new OffscreenCanvas(width, height);
  const alpha = requireOffscreen2d(mask, { willReadFrequently: true });
  let result: number;
  if (dark) {
    result = core.dark_balloon_fill(width, height, ...bounds);
  } else {
    alpha.translate(-x, -y);
    drawMask(alpha);
    uploadMask(core, alpha.getImageData(0, 0, width, height).data);
    result = core.paper_fill(width, height, tolerance);
  }
  if (!result) return null;
  sample.data.set(wasmU8(core, result, sample.data.length));
  alpha.putImageData(sample, 0, 0);
  return target => target.drawImage(mask, x, y);
}

async function screentoneFill(
  context: OffscreenCanvasRenderingContext2D,
  box: PixelBox,
  drawMask: DrawMask,
): Promise<DrawMask | null> {
  const { left, top, right, bottom } = box;
  if (right - left > SIZE || bottom - top > SIZE) return null;
  const margin = 20;
  const x = Math.max(0, left - margin);
  const y = Math.max(0, top - margin);
  const endX = Math.min(context.canvas.width, right + margin);
  const endY = Math.min(context.canvas.height, bottom + margin);
  const width = endX - x;
  const height = endY - y;
  if (width < 20 || height < 20 || width * height > 512 * 512) return null;

  const sample = context.getImageData(x, y, width, height);
  const maskCanvas = new OffscreenCanvas(width, height);
  const maskCtx = requireOffscreen2d(maskCanvas, { willReadFrequently: true });
  maskCtx.translate(-x, -y);
  drawMask(maskCtx);

  const core = await uploadPixels(sample.data);
  uploadMask(core, maskCtx.getImageData(0, 0, width, height).data);
  const result = core.screentone_fill(width, height);
  if (!result) return null;

  sample.data.set(wasmU8(core, result, sample.data.length));
  maskCtx.setTransform(1, 0, 0, 1, 0, 0);
  maskCtx.putImageData(sample, 0, 0);
  return target => target.drawImage(maskCanvas, x, y);
}

async function initializeLaMa(): Promise<InferenceSession> {
  try {
    const bytes = await inferenceWeights(MODEL_URL);
    const options: InferenceSession.SessionOptions = {
      executionProviders: ['wasm'],
      freeDimensionOverrides: { batch: 1 },
    };
    if (!fixedWindows) {
      try {
        session = await InferenceSession.create(allowLamaWindows(bytes), options);
        return session;
      } catch (error) {
        console.warn('Lilyzono adaptive LaMa:', error);
        fixedWindows = true;
        session = await InferenceSession.create(await inferenceWeights(MODEL_URL), options);
        return session;
      }
    }
    session = await InferenceSession.create(bytes, options);
    return session;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not load LaMa Manga: ${message}`);
  }
}

async function canUseLamaGpu(): Promise<boolean> {
  if (!allowLamaGpu || typeof Worker !== 'function' || !navigator.gpu) return false;
  if (lamaGpuWorker) return true;
  try {
    const adapter = await preferredGpuAdapter();
    if (adapter && !('info' in adapter && adapter.info?.isFallbackAdapter) && !preferParallelCpu(adapter.info, visionThreads)) return true;
  } catch {}
  allowLamaGpu = false;
  return false;
}

function getLamaGpuWorker(): Worker {
  const lamaVersion = typeof __HASH_LAMA_GPU_WORKER__ === 'string' ? __HASH_LAMA_GPU_WORKER__ : 'dev';
  return lamaGpuWorker ??= new Worker(`/assets/lama-gpu-worker.js?v=${lamaVersion}`, { type: 'module' });
}

function runLaMaOnGpu(
  rgb: Float32Array,
  mask: Float32Array,
  width: number,
  height: number,
  useFixed: boolean,
  onProgress: ProgressCallback,
): Promise<Float32Array> {
  const active = getLamaGpuWorker();
  const rgbCopy = rgb.slice();
  const maskCopy = mask.slice();
  return new Promise((resolve, reject) => {
    // Model download/compilation is not an inference timeout. Allow the first
    // GPU run to compile shaders, then keep a tighter limit for warm windows.
    let timer = setTimeout(() => finish(reject, new Error('WebGPU LaMa timed out')), 120_000);
    const deadline = setTimeout(() => finish(reject, new Error('WebGPU LaMa timed out')), 210_000);
    const heartbeat = setInterval(() => onProgress('LaMa GPU is processing…'), 15_000);
    const finish = <T>(cb: (value: T) => void, value: T): void => {
      clearTimeout(timer);
      clearTimeout(deadline);
      clearInterval(heartbeat);
      active.onmessage = active.onerror = active.onmessageerror = null;
      cb(value);
    };
    active.onmessage = ({ data }: MessageEvent<LamaGpuWorkerResponse>) => {
      if ('phase' in data) {
        clearTimeout(timer);
        timer = setTimeout(() => finish(reject, new Error('WebGPU LaMa timed out')),
          data.phase === 'loading' ? 120_000 : data.warm ? 45_000 : 90_000);
        return;
      }
      if (data.error !== undefined) finish(reject, new Error(data.error));
      else finish(resolve, data.output);
    };
    active.onerror = ({ message }) => finish(reject, new Error(message || 'WebGPU LaMa worker error'));
    active.onmessageerror = () => finish(reject, new Error('Invalid WebGPU LaMa response'));
    try {
      active.postMessage(
        { url: MODEL_URL, rgb: rgbCopy, mask: maskCopy, width, height, fixedWindows: useFixed },
        [rgbCopy.buffer, maskCopy.buffer],
      );
    } catch (error) {
      finish(reject, error);
    }
  });
}

async function redraw(
  canvas: OffscreenCanvas,
  { box, panel }: RedrawWindow,
  regions: ReadonlyArray<{ box: PixelBox; drawMask: DrawMask }>,
  model: InferenceSession | null,
  tile: OffscreenCanvas,
  progress: ProgressCallback,
  inferenceMargin = 0,
): Promise<DrawMask> {
  const { left, top } = box;
  const nativeWidth = box.right - left, nativeHeight = box.bottom - top;
  const { width, height } = redrawInputSize(box, fixedWindows);
  const sx = width / nativeWidth, sy = height / nativeHeight;
  const area = width * height;
  if (tile.width !== width || tile.height !== height) {
    tile.width = width;
    tile.height = height;
  }
  const cut = requireOffscreen2d(tile, { willReadFrequently: true });
  cut.fillStyle = '#fff';
  cut.fillRect(0, 0, width, height);
  if (panel) {
    const x = Math.max(left, panel.left), y = Math.max(top, panel.top);
    const w = Math.min(box.right, panel.right) - x, h = Math.min(box.bottom, panel.bottom) - y;
    cut.drawImage(canvas, x, y, w, h, (x - left) * sx, (y - top) * sy, w * sx, h * sy);
  } else {
    cut.drawImage(canvas, left, top, nativeWidth, nativeHeight, 0, 0, width, height);
  }
  const patch = cut.getImageData(0, 0, width, height);
  const mask = new OffscreenCanvas(width, height);
  const alpha = requireOffscreen2d(mask, { willReadFrequently: true });
  alpha.scale(sx, sy);
  alpha.translate(-left, -top);
  if (panel) {
    alpha.rect(panel.left, panel.top, panel.right - panel.left, panel.bottom - panel.top);
    alpha.clip();
  }
  for (const region of regions) {
    if (overlaps(box, region.box)) region.drawMask(alpha);
  }
  const appliedMask = alpha.getImageData(0, 0, width, height).data;
  // A little extra context around large white outlines keeps the network from
  // copying their bright edges into the patch. Only the original alpha is pasted.
  const maskPixels = inferenceMargin
    ? dilateAlphaBuffer(appliedMask, width, height, inferenceMargin) : appliedMask;
  const core = await uploadPixels(patch.data);
  const { rgb, mask: inputMask } = tensors(core, width, area, undefined, maskPixels);
  let imageTensor: Tensor | undefined;
  let maskTensor: Tensor | undefined;
  let output: Tensor | undefined;
  try {
    let outData: Float32Array;
    if (model) {
      imageTensor = new Tensor('float32', rgb, [1, 3, height, width]);
      maskTensor = new Tensor('float32', inputMask!, [1, 1, height, width]);
      ({ output } = await model.run({ image: imageTensor, mask: maskTensor }));
      outData = output.data as Float32Array;
      if (outData.length !== area * 3 || !outData.every(Number.isFinite)) {
        throw new Error('Invalid LaMa output.');
      }
    } else {
      outData = await runLaMaOnGpu(rgb, inputMask!, width, height, fixedWindows, progress);
    }
    const rgba = core.prepare_rgba(area);
    wasmU8(core, rgba, area * 4).set(patch.data);
    const ptr = core.prepare_model_output(area);
    wasmF32(core, ptr, area * 3).set(outData);
    const decoded = new Uint8ClampedArray(wasmU8(core, core.decoded_pixels(), area * 4));
    const toneInputPtr = core.prepare_rgba(area * 2);
    const toneBuffer = wasmU8(core, toneInputPtr, area * 8);
    toneBuffer.set(patch.data, 0);
    toneBuffer.set(decoded, area * 4);
    uploadMask(core, maskPixels);
    const matchedPtr = core.match_inpaint_tone(width, height);
    patch.data.set(matchedPtr ? wasmU8(core, matchedPtr, area * 4) : decoded);
    cut.putImageData(patch, 0, 0);
  } finally {
    imageTensor?.dispose();
    maskTensor?.dispose();
    output?.dispose();
  }
  return context => context.drawImage(tile, 0, 0, width, height, left, top, nativeWidth, nativeHeight);
}

/**
 * Softens 1-bit mask edges by averaging alpha values across a small box neighborhood so
 * LaMa patches blend into screentone/halftone textures without hard rectangular seams.
 */
export function featherMaskAlpha(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  radius = 1,
): Uint8ClampedArray {
  const r = Math.max(1, Math.min(4, Math.round(radius)));
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) return rgba.slice();
  const out = new Uint8ClampedArray(rgba.length);
  out.set(rgba);
  const kernelCount = (2 * r + 1) * (2 * r + 1);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4 + 3;
      const center = rgba[idx];
      if (center === 255) {
        let allSolid = true;
        for (let ky = Math.max(0, y - r); ky <= Math.min(height - 1, y + r) && allSolid; ky++) {
          for (let kx = Math.max(0, x - r); kx <= Math.min(width - 1, x + r); kx++) {
            if (rgba[(ky * width + kx) * 4 + 3] < 255) {
              allSolid = false;
              break;
            }
          }
        }
        if (allSolid) continue;
      }
      if (center === 0) {
        let anyNear = false;
        for (let ky = Math.max(0, y - r); ky <= Math.min(height - 1, y + r) && !anyNear; ky++) {
          for (let kx = Math.max(0, x - r); kx <= Math.min(width - 1, x + r); kx++) {
            if (rgba[(ky * width + kx) * 4 + 3] > 0) anyNear = true;
          }
        }
        if (!anyNear) continue;
      }
      let sum = 0;
      for (let ky = y - r; ky <= y + r; ky++) {
        const sy = ky < 0 ? 0 : ky >= height ? height - 1 : ky;
        const rowOff = sy * width;
        for (let kx = x - r; kx <= x + r; kx++) {
          const sx = kx < 0 ? 0 : kx >= width ? width - 1 : kx;
          sum += rgba[(rowOff + sx) * 4 + 3];
        }
      }
      out[idx] = Math.min(255, Math.max(0, Math.round(sum / kernelCount)));
    }
  }
  return out;
}

/**
 * Splits oversized mask bounding boxes into overlapping high-detail tiles so large SFX or
 * wide captions are inpainted at crisp resolution instead of being downscaled below 512px.
 */
export function splitOversizedMaskBoxes(
  boxes: ReadonlyArray<PixelBox>,
  maxSpan = 420,
  overlap = 48,
): PixelBox[] {
  const limit = Math.max(128, Math.round(maxSpan));
  const ov = Math.max(0, Math.min(Math.floor(limit / 3), Math.round(overlap)));
  const stride = Math.max(64, limit - ov);
  const result: PixelBox[] = [];
  for (const box of boxes) {
    const w = box.right - box.left;
    const h = box.bottom - box.top;
    if (w <= limit && h <= limit) {
      result.push(box);
      continue;
    }
    const xs: Array<[number, number]> = [];
    if (w <= limit) {
      xs.push([box.left, box.right]);
    } else {
      for (let x = box.left; x < box.right; x += stride) {
        const right = Math.min(box.right, x + limit);
        const left = right === box.right ? Math.max(box.left, right - limit) : x;
        xs.push([left, right]);
        if (right >= box.right) break;
      }
    }
    const ys: Array<[number, number]> = [];
    if (h <= limit) {
      ys.push([box.top, box.bottom]);
    } else {
      for (let y = box.top; y < box.bottom; y += stride) {
        const bottom = Math.min(box.bottom, y + limit);
        const top = bottom === box.bottom ? Math.max(box.top, bottom - limit) : y;
        ys.push([top, bottom]);
        if (bottom >= box.bottom) break;
      }
    }
    for (const [top, bottom] of ys) {
      for (const [left, right] of xs) {
        result.push(asPixelBox({ left, top, right, bottom }));
      }
    }
  }
  return result;
}

export function extractMaskRegions(
  maskData: Uint8ClampedArray,
  width: number,
  height: number,
  cellSize = 16,
): PixelBox[] {
  if (width <= 0 || height <= 0 || maskData.length < width * height * 4) return [];
  const step = Math.max(4, Math.min(64, Math.round(cellSize)));
  const cols = Math.ceil(width / step);
  const rows = Math.ceil(height / step);
  const active = new Uint8Array(cols * rows);
  const cellMinX = new Int32Array(cols * rows).fill(width);
  const cellMinY = new Int32Array(cols * rows).fill(height);
  const cellMaxX = new Int32Array(cols * rows).fill(-1);
  const cellMaxY = new Int32Array(cols * rows).fill(-1);

  for (let y = 0; y < height; y++) {
    const cr = Math.floor(y / step);
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      if (maskData[(rowOff + x) * 4 + 3] === 0) continue;
      const cell = cr * cols + Math.floor(x / step);
      active[cell] = 1;
      if (x < cellMinX[cell]) cellMinX[cell] = x;
      if (y < cellMinY[cell]) cellMinY[cell] = y;
      if (x > cellMaxX[cell]) cellMaxX[cell] = x;
      if (y > cellMaxY[cell]) cellMaxY[cell] = y;
    }
  }

  const visited = new Uint8Array(cols * rows);
  const boxes: PixelBox[] = [];
  const queueArr: number[] = [];

  for (let idx = 0; idx < active.length; idx++) {
    if (!active[idx] || visited[idx]) continue;
    visited[idx] = 1;
    queueArr.length = 0;
    queueArr.push(idx);
    let minX = width, minY = height, maxX = -1, maxY = -1;
    for (let q = 0; q < queueArr.length; q++) {
      const cur = queueArr[q];
      if (cellMinX[cur] < minX) minX = cellMinX[cur];
      if (cellMinY[cur] < minY) minY = cellMinY[cur];
      if (cellMaxX[cur] > maxX) maxX = cellMaxX[cur];
      if (cellMaxY[cur] > maxY) maxY = cellMaxY[cur];
      const cr = Math.floor(cur / cols);
      const cc = cur % cols;
      for (let dr = -1; dr <= 1; dr++) {
        const nr = cr + dr;
        if (nr < 0 || nr >= rows) continue;
        for (let dc = -1; dc <= 1; dc++) {
          const nc = cc + dc;
          if (nc < 0 || nc >= cols) continue;
          const nIdx = nr * cols + nc;
          if (active[nIdx] && !visited[nIdx]) {
            visited[nIdx] = 1;
            queueArr.push(nIdx);
          }
        }
      }
    }
    if (maxX >= minX && maxY >= minY) {
      boxes.push(
        asPixelBox({
          left: Math.max(0, minX - 2),
          top: Math.max(0, minY - 2),
          right: Math.min(width, maxX + 3),
          bottom: Math.min(height, maxY + 3),
        }),
      );
    }
  }
  return boxes;
}

function teleaFill(
  context: OffscreenCanvasRenderingContext2D,
  box: PixelBox,
  drawMask: DrawMask,
): DrawMask | null {
  const cw = box.right - box.left;
  const ch = box.bottom - box.top;
  if (cw <= 0 || ch <= 0 || Math.min(cw, ch) > 210 || cw * ch > 45_000) return null;
  const pad = 4;
  const left = Math.max(0, box.left - pad);
  const top = Math.max(0, box.top - pad);
  const right = Math.min(context.canvas.width, box.right + pad);
  const bottom = Math.min(context.canvas.height, box.bottom + pad);
  const w = right - left;
  const h = bottom - top;
  if (w < 6 || h < 6 || Math.min(w, h) > 220) return null;

  const maskCanvas = new OffscreenCanvas(w, h);
  const maskCtx = requireOffscreen2d(maskCanvas, { willReadFrequently: true });
  maskCtx.translate(-left, -top);
  maskCtx.beginPath();
  maskCtx.rect(box.left, box.top, cw, ch);
  maskCtx.clip();
  drawMask(maskCtx);

  const pageData = context.getImageData(left, top, w, h);
  const maskData = maskCtx.getImageData(0, 0, w, h).data;
  if (!isSmoothBoundaryForTelea(pageData.data, maskData, w, h)) {
    maskCanvas.width = maskCanvas.height = 0;
    return null;
  }

  const repaired = teleaInpaintRegion(pageData.data, maskData, w, h, 4);
  pageData.data.set(repaired);
  requireOffscreen2d(maskCanvas).putImageData(pageData, 0, 0);
  return target => target.drawImage(maskCanvas, left, top);
}

export interface RestoreRequest {
  image: Blob;
  mask: Blob;
  cpuOnly?: boolean;
  keepScreentone?: boolean;
}

interface MaskPiece {
  box: PixelBox;
  drawMask: DrawMask;
}

// Selection is binary, irrespective of mask color or brush opacity. In particular,
// a one-pixel stroke with alpha 1 must survive the WASM and patch alpha thresholds.
export function normalizeMaskAlpha(rgba: Uint8ClampedArray): void {
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i]) rgba[i] = 255;
  }
}

async function renderLaMa(
  workCanvas: OffscreenCanvas,
  layer: OffscreenCanvasRenderingContext2D,
  pieces: MaskPiece[],
  cpuOnly: boolean,
  progress: ProgressCallback,
): Promise<void> {
  const { width, height } = workCanvas;
  const tile = new OffscreenCanvas(SIZE, SIZE);
  let useGpu = !cpuOnly && await canUseLamaGpu();
  try {
    // Both fallbacks are one-way: GPU -> CPU, adaptive -> fixed 512x512.
    // Re-plan after changing shape and repaint all windows on a retry.
    for (;;) {
      if (useGpu) progress('Loading LaMa Manga on GPU…');
      else if (!session) {
        progress('Loading LaMa Manga (~208 MB on first use)…');
        await initializeLaMa();
      }
      const windows = fixedWindows
        ? redrawWindows(pieces, width, height, true)
        : wideContextRedrawWindows(pieces, width, height);
      try {
        for (const [i, win] of windows.entries()) {
          progress(`LaMa ${useGpu ? 'GPU' : 'CPU'} · restoring ${i + 1}/${windows.length}…`);
          const wideLettering = win.regions.some(({ box }) => {
            const w = box.right - box.left, h = box.bottom - box.top;
            return Math.max(w, h) >= 240 && Math.min(w, h) >= 100;
          });
          const paint = await redraw(workCanvas, win, pieces, useGpu ? null : session!, tile, progress, wideLettering ? 10 : 0);
          for (const { box, drawMask } of win.regions) {
            maskedPatch(box, drawMask, paint)(layer);
          }
        }
        return;
      } catch (error) {
        if (useGpu) {
          console.warn('WebGPU LaMa failed; retrying on CPU:', error);
          allowLamaGpu = useGpu = false;
          lamaGpuWorker?.terminate();
          lamaGpuWorker = undefined;
        } else if (!fixedWindows && session) {
          console.warn('Adaptive LaMa failed; retrying at fixed size:', error);
          fixedWindows = true;
          await session.release().catch(() => {});
          session = undefined;
        } else {
          throw error;
        }
      }
    }
  } finally {
    tile.width = tile.height = 0;
  }
}

// A large block can span both regular tone and drawn edges. The whole region
// rejects the lattice fit in that case, but smaller neighborhoods may still fit.
async function restoreLocalScreentone(
  work: OffscreenCanvasRenderingContext2D,
  layer: OffscreenCanvasRenderingContext2D,
  pieces: MaskPiece[],
  maskPixels: Uint8ClampedArray,
  drawAll: DrawMask,
): Promise<void> {
  const step = 48;
  let probes = 0;
  for (const piece of pieces) {
    const b = piece.box;
    if (Math.max(b.right - b.left, b.bottom - b.top) < 144) continue;
    for (let top = b.top; top < b.bottom; top += step) {
      for (let left = b.left; left < b.right; left += step) {
        const right = Math.min(b.right, left + step), bottom = Math.min(b.bottom, top + step);
        let covered = 0;
        for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
          if (maskPixels[(y * work.canvas.width + x) * 4 + 3]) covered++;
        }
        if (covered < 16) continue;
        if (++probes > 48) return;
        const box = asPixelBox({ left, top, right, bottom });
        const paint = await screentoneFill(work, box, drawAll);
        if (paint) maskedPatch(box, piece.drawMask, paint)(layer);
      }
    }
  }
}

/** Restore an explicit, page-sized selection. The output is a complete PNG, not an overlay. */
export async function inpaintMask(
  { image, mask, cpuOnly = false, keepScreentone = true }: RestoreRequest,
  progress: ProgressCallback = () => {},
): Promise<Blob> {
  if (!(image instanceof Blob) || !(mask instanceof Blob)) {
    throw new Error('Provide both an image and a mask as Blobs.');
  }
  const original = await createImageBitmap(image);
  const { width, height } = original;
  const maskCanvas = new OffscreenCanvas(width, height);
  const workCanvas = new OffscreenCanvas(width, height);
  const layerCanvas = new OffscreenCanvas(width, height);
  try {
    const maskCtx = requireOffscreen2d(maskCanvas, { willReadFrequently: true });
    const selection = await createImageBitmap(mask);
    try {
      if (selection.width !== width || selection.height !== height) {
        throw new Error('The mask must have the same dimensions as the image.');
      }
      maskCtx.drawImage(selection, 0, 0);
    } finally {
      selection.close();
    }
    const pixels = maskCtx.getImageData(0, 0, width, height);
    normalizeMaskAlpha(pixels.data);
    const regions = extractMaskRegions(pixels.data, width, height);
    const boxes = splitOversizedMaskBoxes(regions);
    const layer = requireOffscreen2d(layerCanvas);
    if (boxes.length) {
      maskCtx.putImageData(pixels, 0, 0);
      const work = requireOffscreen2d(workCanvas, { alpha: false, willReadFrequently: true });
      work.fillStyle = '#fff';
      work.fillRect(0, 0, width, height);
      work.drawImage(original, 0, 0);
      const lamaPieces: MaskPiece[] = [];
      const flatTolerance = keepScreentone ? 14 : 24;
      progress(`Checking ${boxes.length} region(s) for flat paper, tones and gradients…`);
      for (const box of boxes) {
        const { left, top, right, bottom } = box;
        const w = right - left, h = bottom - top;
        const drawMask: DrawMask = target => target.drawImage(maskCanvas, left, top, w, h, left, top, w, h);
        let paint = await paperFill(work, box, drawMask, flatTolerance);
        if (!paint) paint = await paperFill(work, box, drawMask, 0, true);
        if (!paint && keepScreentone) paint = await screentoneFill(work, box, drawMask);
        if (!paint) paint = teleaFill(work, box, drawMask);
        if (paint) {
          const apply = maskedPatch(box, drawMask, paint);
          apply(layer);
          apply(work);
        } else {
          lamaPieces.push({ box, drawMask });
        }
      }
      if (lamaPieces.length) {
        await renderLaMa(workCanvas, layer, lamaPieces, cpuOnly, progress);
        const drawAll: DrawMask = target => target.drawImage(maskCanvas, 0, 0);
        if (keepScreentone) await restoreLocalScreentone(work, layer, lamaPieces, pixels.data, drawAll);
        const recoverLinework = regions.some(box =>
          (box.right - box.left) * (box.bottom - box.top) >= width * height * 0.30);
        if (recoverLinework) {
          for (const { box } of lamaPieces) {
            if (Math.max(box.right - box.left, box.bottom - box.top) >= 56) {
              restoreParallelLines(work, layer, box, drawAll);
            }
          }
        }
      }
      // Never use a dilated inference mask as permission to modify the page.
      layer.globalCompositeOperation = 'destination-in';
      layer.drawImage(maskCanvas, 0, 0);
    }
    // Only the model's input was flattened against white. Preserve source alpha
    // and all untouched details, including holes inside a selected region.
    layer.globalCompositeOperation = 'destination-over';
    layer.drawImage(original, 0, 0);
    progress('Encoding restored PNG…');
    return await layerCanvas.convertToBlob({ type: 'image/png' });
  } finally {
    original.close();
    maskCanvas.width = maskCanvas.height = 0;
    workCanvas.width = workCanvas.height = 0;
    layerCanvas.width = layerCanvas.height = 0;
  }
}
