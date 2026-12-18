import { CleanupCapture } from './cleanup-capture.js';
import { env, InferenceSession, Tensor } from 'onnxruntime-web';
import {
  corroboratedJapaneseBlock,
  corroboratedJapanesePhrase,
  corroboratedOutlinedJapanese,
  confirmedJapanese,
  confirmedWhiteJapanese,
  numericCaptionEvidence,
} from '../translation/japanese-evidence.js';
import { readCleanupRegion, readMaskedCleanupRegion } from '../translation/manga-ocr.js';
import { readSceneText } from '../translation/scene-ocr.js';
import { visionThreads } from '../translation/vision-runtime.js';
import { preferParallelCpu, preferredGpuAdapter } from '../translation/gpu-device.js';
import { requireOffscreen2d } from '../types/dom.js';
import {
  asPixelBox,
  type CleanupRegionInput,
  type CleanupResult,
  type CleanupStrategy,
  type DialogueEntry,
  type DialogueKind,
  type DrawMask,
  type NormalizedBox,
  type OcrEvidenceRead,
  type PixelBox,
  type ProgressCallback,
  type RedrawWindow,
} from '../types/domain.js';
import type { LamaGpuWorkerRequest, LamaGpuWorkerResponse } from '../types/worker.js';
import { wasmF32, wasmU8, wasmU8Copy } from '../types/wasm.js';
import {
  detectedGlyphBlocks,
  type GlyphBlockProposal,
  type GlyphMaskRegion,
  type GlyphSegmentation,
  glyphMaskRegion,
  glyphRim,
  glyphsInBox,
  horizontalGlyphLines,
  isolatedSceneInk,
  matchingGlyphBlock,
  refineCaptionMask,
  segmentGlyphs,
  tightenMaskAtPageScale,
  unclaimedGlyphs,
} from './automatic-mask.js';
import { restoreBackgroundBands } from './background-bands.js';
import { includeIsolatedTextMarks } from './caption-mask.js';
import { cleanupBoundaries, maskForGroup } from './cleanup-boundaries.js';
import {
  computeAdaptiveMaskDilation,
  guardMaskAgainstBorders,
  isSmoothBoundaryForTelea,
  teleaInpaintRegion,
} from './cleanup-pro.js';
import { completeWhiteEffectTail } from './scene-strokes.js';
import { traceMask } from './cleanup-mask.js';
import {
  cleanupBudget,
  rasterMask,
  regionPixels,
  residualImproved,
  reviewResiduals,
  seamError,
} from './cleanup-review.js';
import { elongatedStripChunks, pixelBox, relativeBox } from './geometry.js';
import { editorCore, tensors, uploadMask, uploadPixels } from './imaging.js';
import { inferenceWeights } from './inference-weights.js';
import { allowLamaWindows, MODEL_URL } from './lama-shape.js';
import { disableEngine, engineLama, engineReady } from '../translation/native-engine.js';
import { completeLetterKeylines } from './letter-keylines.js';
import { dilateAlphaBuffer, erodeAlphaBuffer } from './mask-editor.js';
import { restoreParallelLines } from './line-continuation.js';
import { isNonTextLineRegion } from './line-filter.js';
import { maskedPatch } from './masked-patch.js';
import { flatLiveBalloonColor, sampleAround, whiteDialogueInkMask } from './paper-sample.js';
import {
  MODEL_SIDE as SIZE,
  compactRedrawWindows,
  contextualRedrawWindow,
  fullRedrawWindow,
  overlaps,
  redrawInputSize,
  redrawWindows,
  wideContextRedrawWindows,
} from './redraw-windows.js';
import { captionInk, recoverSceneRegions, sceneVerifier } from './scene-recovery.js';
import { sceneOverlap } from './scene-regions.js';
import { completeSceneStrokes } from './scene-strokes.js';
import { whiteInkView, whiteLetterMask } from './white-ink.js';

let session: InferenceSession | undefined;
let lamaWeights: Promise<ArrayBuffer> | undefined;
let lamaGpuWorker: Worker | undefined;
let preparingLaMa = false;
let allowLamaGpu = !/[?&](?:cpu=1|lamaGpu=0)(?:&|$)/.test(globalThis.location?.search || '');
let fixedWindows = false;
/** Set while a cleanup pass sends LaMa windows to the app's engine. */
let lamaEngine: { cpu: boolean } | undefined;

interface VerifiedMaskRegion {
  source: PixelBox;
  box: PixelBox;
  drawMask: DrawMask;
  readMask?: DrawMask;
}

interface QueuedModelRegion {
  index: number;
  box: PixelBox;
  drawMask: DrawMask;
  panel?: PixelBox | null;
  outlined?: boolean;
  rectangular?: boolean;
}

function inkBounds({ box, drawMask }: { box: PixelBox; drawMask: DrawMask }): PixelBox | null {
  const { left, top, right, bottom } = box;
  const width = right - left, height = bottom - top;
  if (width <= 0 || height <= 0 || width * height > 4_000_000) return box;
  const mask = requireOffscreen2d(new OffscreenCanvas(width, height), { willReadFrequently: true });
  mask.translate(-left, -top);
  drawMask(mask);
  const { data } = mask.getImageData(0, 0, width, height);
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!data[(y * width + x) * 4 + 3]) continue;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  }
  return x1 < 0
    ? null
    : asPixelBox({ left: left + x0, top: top + y0, right: left + x1 + 1, bottom: top + y1 + 1 });
}

async function fillSeparateInk(
  context: OffscreenCanvasRenderingContext2D,
  region: QueuedModelRegion,
  patches: OffscreenCanvasRenderingContext2D,
  capture?: CleanupCapture,
): Promise<void> {
  const { box, drawMask, rectangular } = region;
  const { left, top, right, bottom } = box;
  if (rectangular || (right - left) * (bottom - top) > 512 * 512) return;
  const { x, y, pixels } = sampleAround(context, box);
  const { width, height } = pixels;
  const core = await uploadPixels(pixels.data);
  const mask = new OffscreenCanvas(width, height);
  const alpha = requireOffscreen2d(mask, { willReadFrequently: true });
  alpha.translate(-x, -y);
  drawMask(alpha);
  const maskAddress = uploadMask(core, alpha.getImageData(0, 0, width, height).data);
  const repair = core.separate_flat_ink(width, height);
  if (!repair) return;
  const leftover = new Uint8ClampedArray(wasmU8Copy(core, maskAddress, pixels.data.length));
  pixels.data.set(wasmU8(core, repair, pixels.data.length));
  alpha.putImageData(pixels, 0, 0);
  capture?.record(region.index, asPixelBox({left:x, top:y, right:x+width, bottom:y+height}), target => target.drawImage(mask, x, y));
  patches.drawImage(mask, x, y);
  context.drawImage(mask, x, y);
  alpha.putImageData(new ImageData(leftover, width, height), 0, 0);
  region.drawMask = target => target.drawImage(mask, x, y);
}

type PaperKind = 'white' | 'enclosed' | 'dark' | 'isolated' | 'balloon';

async function paperFill(
  context: OffscreenCanvasRenderingContext2D,
  box: PixelBox,
  drawMask: DrawMask,
  tolerance: number,
  paperKind?: PaperKind,
): Promise<DrawMask | null> {
  const { left, top, right, bottom } = box;
  const w = right - left, h = bottom - top;
  if (w <= 0 || h <= 0 || w * h > 1_200_000 || Math.max(w, h) > 4096) return null;
  const enclosed = paperKind === 'enclosed' || paperKind === 'dark';
  // Joined balloons can extend a second text column beyond the detection.
  let margin = enclosed ? Math.min(256, Math.ceil(Math.max(w, h) * 1.5)) : 4;
  while (enclosed && margin > 12 && (w + 2 * margin) * (h + 2 * margin) > 1_600_000) {
    margin = Math.max(12, Math.floor(margin * 0.75));
  }
  const { x, y, pixels: sample, bounds } = sampleAround(context, box, margin);
  const { width, height } = sample;
  const core = await uploadPixels(sample.data);
  const mask = new OffscreenCanvas(width, height);
  const alpha = requireOffscreen2d(mask, { willReadFrequently: true });
  const white = paperKind === 'white' || paperKind === 'enclosed';
  let result = paperKind === 'dark'
    ? core.dark_balloon_fill(width, height, ...bounds)
    : white
      ? core.white_balloon_fill(width, height, ...bounds, paperKind === 'enclosed')
      : paperKind === 'isolated'
        ? core.isolated_balloon_fill(width, height, ...bounds)
        : paperKind === 'balloon'
          ? core.balloon_fill(width, height, ...bounds, true)
          : 0;
  if ((paperKind === 'isolated' || paperKind === 'dark' || white) && !result) return null;
  if (!result) {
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
  panel?: PixelBox | null,
): Promise<DrawMask | null> {
  const { left, top, right, bottom } = box;
  if (right - left > SIZE || bottom - top > SIZE) return null;
  const margin = 20;
  let x = Math.max(0, left - margin);
  let y = Math.max(0, top - margin);
  let endX = Math.min(context.canvas.width, right + margin);
  let endY = Math.min(context.canvas.height, bottom + margin);
  if (panel) {
    const insetLeft = panel.left + 2;
    const insetTop = panel.top + 2;
    const insetRight = panel.right - 2;
    const insetBottom = panel.bottom - 2;
    const useInset =
      insetLeft <= left && insetTop <= top && insetRight >= right && insetBottom >= bottom;
    x = Math.max(x, useInset ? insetLeft : panel.left);
    y = Math.max(y, useInset ? insetTop : panel.top);
    endX = Math.min(endX, useInset ? insetRight : panel.right);
    endY = Math.min(endY, useInset ? insetBottom : panel.bottom);
  }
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

async function marginFill(
  context: OffscreenCanvasRenderingContext2D,
  source: PixelBox,
): Promise<DrawMask | null> {
  const { width, height } = context.canvas;
  const boxW = source.right - source.left;
  const boxH = source.bottom - source.top;
  const distances = [source.left, width - source.right, source.top, height - source.bottom];
  if (Math.min(...distances) > 12 || boxW * boxH > 1_200_000 || Math.max(boxW, boxH) > 4096) {
    return null;
  }
  const { x, y, pixels, bounds } = sampleAround(context, source, 12);
  const core = await uploadPixels(pixels.data);
  for (const [edge, distance] of distances.entries()) {
    if (distance > 12) continue;
    const address = core.white_margin_fill(pixels.width, pixels.height, ...bounds, edge);
    if (!address) continue;
    pixels.data.set(wasmU8(core, address, pixels.data.length));
    const patch = new OffscreenCanvas(pixels.width, pixels.height);
    requireOffscreen2d(patch).putImageData(pixels, 0, 0);
    return target => target.drawImage(patch, x, y);
  }
  return null;
}

function fetchLaMaWeights(): Promise<ArrayBuffer> {
  lamaWeights ??= inferenceWeights(MODEL_URL).catch(error => {
    lamaWeights = undefined;
    throw error;
  });
  return lamaWeights;
}

async function initializeLaMa(bytes: ArrayBuffer): Promise<InferenceSession> {
  try {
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
    throw new Error(`Không nạp được LaMa Manga: ${message}`);
  } finally {
    lamaWeights = undefined;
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

/** Begin loading on an explicit cleanup action. CPU inference stays sequential. */
export function prepareLaMaForCleanup(cpuOnly = false): void {
  if (preparingLaMa || (lamaGpuWorker && !cpuOnly)) return;
  preparingLaMa = true;
  // The app's engine loads its own copy; skip the browser download then.
  const available = engineReady('lama').then(native => native ? undefined : cpuOnly ? false : canUseLamaGpu());
  void available.then(supported => {
    if (supported === undefined) return;
    if (!supported) {
      // Fetch early when there is headroom. Defer the 208 MB allocation on low memory devices.
      const memory = (globalThis.navigator as Navigator & { deviceMemory?: number } | undefined)?.deviceMemory;
      if (!session && (memory ?? 0) >= 8) void fetchLaMaWeights().catch(() => {});
      return;
    }
    if (lamaGpuWorker) return;
    const worker = getLamaGpuWorker();
    const discard = () => {
      worker.terminate();
      if (lamaGpuWorker === worker) lamaGpuWorker = undefined;
    };
    worker.onerror = worker.onmessageerror = discard;
    try {
      const request: LamaGpuWorkerRequest = { prepare: true, url: MODEL_URL, fixedWindows };
      worker.postMessage(request);
    } catch {
      discard();
    }
  }).catch(() => {}).finally(() => {
    preparingLaMa = false;
  });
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
    const heartbeat = setInterval(() => onProgress('LaMa GPU đang xử lý…'), 15_000);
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
  const originalPatch = patch.data.slice();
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
    if (lamaEngine) {
      outData = await engineLama(rgb, inputMask!, width, height, lamaEngine.cpu);
    } else if (model) {
      imageTensor = new Tensor('float32', rgb, [1, 3, height, width]);
      maskTensor = new Tensor('float32', inputMask!, [1, 1, height, width]);
      ({ output } = await model.run({ image: imageTensor, mask: maskTensor }));
      outData = output.data as Float32Array;
      if (outData.length !== area * 3) throw new Error('Kích thước đầu ra LaMa không khớp.');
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
    toneBuffer.set(originalPatch, 0);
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

function rectangularMask({ left, top, right, bottom }: PixelBox): DrawMask {
  return target => target.fillRect(left, top, right - left, bottom - top);
}

async function needsOutlineRedraw(
  context: OffscreenCanvasRenderingContext2D,
  box: PixelBox,
): Promise<boolean> {
  const limit = Math.min(SIZE / 2, Math.max(SIZE / 4, context.canvas.width * 0.15));
  if (box.right - box.left > limit || box.bottom - box.top > limit) return false;
  const { pixels, bounds } = sampleAround(context, box);
  const core = await uploadPixels(pixels.data);
  return Boolean(core.scene_outline(pixels.width, pixels.height, ...bounds));
}

const pixelsIn = (box: PixelBox): number => (box.right - box.left) * (box.bottom - box.top);

function windowEdgeScore(
  context: OffscreenCanvasRenderingContext2D,
  painted: OffscreenCanvasRenderingContext2D,
  { regions }: RedrawWindow,
): number {
  let score = 0;
  for (const { box, drawMask } of regions) {
    const sample = asPixelBox({
      left: Math.max(0, box.left - 3),
      top: Math.max(0, box.top - 3),
      right: Math.min(context.canvas.width, box.right + 3),
      bottom: Math.min(context.canvas.height, box.bottom + 3),
    });
    const mask = rasterMask(sample, target => {
      target.beginPath();
      target.rect(box.left, box.top, box.right - box.left, box.bottom - box.top);
      target.clip();
      drawMask(target);
    });
    const error = seamError(
      regionPixels(context, sample),
      regionPixels(painted, sample),
      mask.data,
      mask.width,
      mask.height,
    );
    score = Math.max(score, error);
  }
  return score;
}

export { dilateAlphaBuffer, erodeAlphaBuffer };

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

export async function detectMask(
  {
    image,
    dilationPx = 3,
    boxes = [],
    adaptive = false,
  }: {
    image: Blob;
    dilationPx?: number;
    boxes?: NormalizedBox[];
    adaptive?: boolean;
  },
  progress: ProgressCallback,
  wasmPaths: typeof env.wasm.wasmPaths,
): Promise<{ mask: Blob }> {
  env.wasm.numThreads = visionThreads;
  env.wasm.wasmPaths = wasmPaths;
  await editorCore();
  const bitmap = await createImageBitmap(image);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = requireOffscreen2d(canvas, { alpha: false, willReadFrequently: true });
  try {
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0);
  } finally {
    bitmap.close();
  }

  const maskCanvas = new OffscreenCanvas(canvas.width, canvas.height);
  try {
    progress('Đang tạo lớp Mask chữ bằng AI (Lilyzono x NVIDIA)…');
    const segmentation = await segmentGlyphs(canvas, progress, true).catch(() => null);
    const maskCtx = requireOffscreen2d(maskCanvas, { willReadFrequently: true });
    if (segmentation) {
      maskCtx.drawImage(segmentation.canvas, 0, 0, canvas.width, canvas.height);
    }
    const imgData = maskCtx.getImageData(0, 0, canvas.width, canvas.height);
    if (!segmentation && boxes.length) {
      maskCtx.fillStyle = 'rgba(239, 68, 68, 1)';
      for (const norm of boxes) {
        const box = pixelBox(norm, canvas.width, canvas.height, 2);
        maskCtx.fillRect(box.left, box.top, box.right - box.left, box.bottom - box.top);
      }
    }
    const latest = maskCtx.getImageData(0, 0, canvas.width, canvas.height);
    const dilated = adaptive
      ? computeAdaptiveMaskDilation(context.getImageData(0, 0, canvas.width, canvas.height).data, latest.data, canvas.width, canvas.height, dilationPx, 3)
      : dilateAlphaBuffer(latest.data, canvas.width, canvas.height, dilationPx);
    for (let i = 0; i < dilated.length; i += 4) {
      if (dilated[i + 3] >= 16) {
        imgData.data[i] = 239;
        imgData.data[i + 1] = 68;
        imgData.data[i + 2] = 68;
        imgData.data[i + 3] = 255;
      } else {
        imgData.data[i] = 0;
        imgData.data[i + 1] = 0;
        imgData.data[i + 2] = 0;
        imgData.data[i + 3] = 0;
      }
    }
    maskCtx.putImageData(imgData, 0, 0);
    return { mask: await maskCanvas.convertToBlob({ type: 'image/png' }) };
  } finally {
    canvas.width = canvas.height = 0;
    maskCanvas.width = maskCanvas.height = 0;
  }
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

export async function inpaintMask(
  {
    image,
    baseClean,
    mask,
    keepScreentone = true,
    protectBorders = true,
    feather = true,
    patchOnly = false,
    artworkRegions,
    recoverLinework = false,
    cpuOnly = false,
  }: {
    image: Blob;
    baseClean?: Blob | null;
    mask: Blob;
    keepScreentone?: boolean;
    protectBorders?: boolean;
    feather?: boolean;
    patchOnly?: boolean;
    artworkRegions?: PixelBox[];
    recoverLinework?: boolean;
    cpuOnly?: boolean;
  },
  progress: ProgressCallback,
  wasmPaths: typeof env.wasm.wasmPaths,
): Promise<{
  overlay: Blob;
  regionsInpainted: number;
  fastFilled: number;
  screentoneFilled: number;
  teleaFilled: number;
  lamaInpainted: number;
}> {
  env.wasm.numThreads = visionThreads;
  env.wasm.wasmPaths = wasmPaths;
  await editorCore();

  const bitmap = await createImageBitmap(image);
  const width = bitmap.width;
  const height = bitmap.height;
  const workCanvas = new OffscreenCanvas(width, height);
  const workCtx = requireOffscreen2d(workCanvas, { alpha: false, willReadFrequently: true });
  try {
    workCtx.fillStyle = '#fff';
    workCtx.fillRect(0, 0, width, height);
    workCtx.drawImage(bitmap, 0, 0);
  } finally {
    bitmap.close();
  }

  const layerCanvas = new OffscreenCanvas(width, height);
  const layerCtx = requireOffscreen2d(layerCanvas);
  if (baseClean) {
    const cleanBmp = await createImageBitmap(baseClean);
    try {
      workCtx.drawImage(cleanBmp, 0, 0, width, height);
      if (!patchOnly) layerCtx.drawImage(cleanBmp, 0, 0, width, height);
    } finally {
      cleanBmp.close();
    }
  }

  const maskBmp = await createImageBitmap(mask);
  const maskCanvas = new OffscreenCanvas(width, height);
  const maskCtx = requireOffscreen2d(maskCanvas, { willReadFrequently: true });
  try {
    maskCtx.drawImage(maskBmp, 0, 0, width, height);
  } finally {
    maskBmp.close();
  }

  const rawMaskData = maskCtx.getImageData(0, 0, width, height);
  let maskPixels = rawMaskData.data;
  if (protectBorders) {
    const pagePixels = workCtx.getImageData(0, 0, width, height).data;
    const guarded = guardMaskAgainstBorders(pagePixels, maskPixels, width, height);
    if (guarded.some((v, idx) => (idx & 3) === 3 && v >= 16)) {
      rawMaskData.data.set(guarded);
      maskCtx.putImageData(rawMaskData, 0, 0);
      maskPixels = rawMaskData.data;
    }
  }
  const rawBoxes = extractMaskRegions(maskPixels, width, height);
  const boxes = splitOversizedMaskBoxes(rawBoxes);
  if (!boxes.length) {
    try {
      return {
        overlay: (!patchOnly && baseClean) || (await layerCanvas.convertToBlob({ type: 'image/png' })),
        regionsInpainted: 0,
        fastFilled: 0,
        screentoneFilled: 0,
        teleaFilled: 0,
        lamaInpainted: 0,
      };
    } finally {
      workCanvas.width = workCanvas.height = 0;
      layerCanvas.width = layerCanvas.height = 0;
      maskCanvas.width = maskCanvas.height = 0;
    }
  }

  let featherCanvas: OffscreenCanvas | undefined;
  let drawSourceCanvas = maskCanvas;
  if (keepScreentone && feather) {
    featherCanvas = new OffscreenCanvas(width, height);
    const fCtx = requireOffscreen2d(featherCanvas);
    const feathered = fCtx.createImageData(width, height);
    feathered.data.set(featherMaskAlpha(maskPixels, width, height, 1));
    fCtx.putImageData(feathered, 0, 0);
    drawSourceCanvas = featherCanvas;
  }

  const pieces = boxes.map((box, idx) => ({
    index: idx,
    box,
    binaryMask: ((target: OffscreenCanvasRenderingContext2D) => {
      target.drawImage(
        maskCanvas,
        box.left,
        box.top,
        box.right - box.left,
        box.bottom - box.top,
        box.left,
        box.top,
        box.right - box.left,
        box.bottom - box.top,
      );
    }) as DrawMask,
    drawMask: ((target: OffscreenCanvasRenderingContext2D) => {
      target.drawImage(
        drawSourceCanvas,
        box.left,
        box.top,
        box.right - box.left,
        box.bottom - box.top,
        box.left,
        box.top,
        box.right - box.left,
        box.bottom - box.top,
      );
    }) as DrawMask,
  }));

  const lamaPieces: typeof pieces = [];
  let fastFilled = 0;
  let screentoneFilled = 0;
  let teleaFilled = 0;
  const flatTolerance = keepScreentone ? 14 : 24;
  progress(`Đang kiểm tra nền phẳng, lưới chấm & dải màu cho ${pieces.length} vùng Mask…`);
  for (const piece of pieces) {
    let paint = await paperFill(workCtx, piece.box, piece.binaryMask, flatTolerance);
    if (!paint) paint = await paperFill(workCtx, piece.box, piece.binaryMask, 0, 'dark');
    if (paint) {
      const apply = maskedPatch(piece.box, piece.drawMask, paint);
      apply(layerCtx);
      apply(workCtx);
      fastFilled++;
      continue;
    }
    if (keepScreentone) {
      const tonePaint = await screentoneFill(workCtx, piece.box, piece.binaryMask).catch(() => null);
      if (tonePaint) {
        const apply = maskedPatch(piece.box, piece.drawMask, tonePaint);
        apply(layerCtx);
        apply(workCtx);
        screentoneFilled++;
        continue;
      }
    }
    const teleaPaint = teleaFill(workCtx, piece.box, piece.binaryMask);
    if (teleaPaint) {
      const apply = maskedPatch(piece.box, piece.drawMask, teleaPaint);
      apply(layerCtx);
      apply(workCtx);
      teleaFilled++;
      continue;
    }
    lamaPieces.push(piece);
  }

  const tile = new OffscreenCanvas(SIZE, SIZE);
  let usedGpu = false;
  const restoreLocalScreentone = async (): Promise<void> => {
    if (!keepScreentone || !artworkRegions?.length) return;
    // A large block can span both regular tone and drawn edges. The whole
    // region rejects the lattice fit in that case, but smaller neighborhoods
    // with enough visible tone can still restore their original pattern.
    const step = 48;
    let probes = 0;
    const drawAll: DrawMask = target => target.drawImage(maskCanvas, 0, 0);
    for (const piece of lamaPieces) {
      const b = piece.box;
      if (Math.max(b.right - b.left, b.bottom - b.top) < 144 || !artworkRegions.some(region => overlaps(region, b))) continue;
      for (let top = b.top; top < b.bottom; top += step) {
        for (let left = b.left; left < b.right; left += step) {
          const right = Math.min(b.right, left + step), bottom = Math.min(b.bottom, top + step);
          let covered = 0;
          for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
            if (maskPixels[(y * width + x) * 4 + 3] >= 128) covered++;
          }
          if (covered < 16) continue;
          if (++probes > 48) return;
          const box = asPixelBox({ left, top, right, bottom });
          const paint = await screentoneFill(workCtx, box, drawAll);
          if (paint) maskedPatch(box, piece.drawMask, paint)(layerCtx);
        }
      }
    }
  };
  const renderMask = async (): Promise<void> => {
    if (!lamaPieces.length) return;
    const windows = fixedWindows
      ? redrawWindows(lamaPieces, width, height, true)
      : wideContextRedrawWindows(lamaPieces, width, height);
    if (!windows.length) return;
    lamaEngine = await engineReady('lama') ? { cpu: cpuOnly } : undefined;
    usedGpu = !lamaEngine && !cpuOnly && await canUseLamaGpu();
    let model: InferenceSession | null = null;
    if (lamaEngine) {
      progress('LaMa Manga trong app…');
    } else if (usedGpu) {
      progress('Đang nạp LaMa Manga trên GPU…');
    } else {
      if (!session) {
        progress('Đang nạp LaMa Manga (~208 MB lần đầu)…');
        await initializeLaMa(await fetchLaMaWeights());
      }
      model = session!;
    }
    for (const [i, win] of windows.entries()) {
      progress(`${usedGpu ? 'LaMa GPU' : 'LaMa'} · đang vá vùng Mask ${i + 1}/${windows.length}…`);
      const wideLettering = artworkRegions?.some(region => win.regions.some(piece => overlaps(region, piece.box)));
      const paint = await redraw(workCanvas, win, lamaPieces, model, tile, progress, wideLettering ? 10 : 0);
      for (const { box, drawMask } of win.regions) {
        maskedPatch(box, drawMask, paint)(layerCtx);
      }
    }
  };

  try {
    if (lamaPieces.length) {
      try {
        await renderMask();
      } catch (error) {
        if (lamaEngine) {
          disableEngine(error);
          lamaEngine = undefined;
          await renderMask();
        } else if (usedGpu) {
          console.warn('Lilyzono WebGPU Mask LaMa:', error);
          allowLamaGpu = false;
          lamaGpuWorker?.terminate();
          lamaGpuWorker = undefined;
          await renderMask();
        } else if (!fixedWindows && session) {
          console.warn('Lilyzono adaptive Mask LaMa:', error);
          fixedWindows = true;
          await session.release().catch(() => {});
          session = undefined;
          await renderMask();
        } else {
          throw error;
        }
      }
    }

    await restoreLocalScreentone();
    if (recoverLinework) {
      const drawMask: DrawMask = target => target.drawImage(maskCanvas, 0, 0);
      for (const { box } of lamaPieces) {
        if (Math.max(box.right - box.left, box.bottom - box.top) >= 56) {
          restoreParallelLines(workCtx, layerCtx, box, drawMask);
        }
      }
    }
    return {
      overlay: await layerCanvas.convertToBlob({ type: 'image/png' }),
      regionsInpainted: pieces.length,
      fastFilled,
      screentoneFilled,
      teleaFilled,
      lamaInpainted: lamaPieces.length,
    };
  } finally {
    workCanvas.width = workCanvas.height = 0;
    layerCanvas.width = layerCanvas.height = 0;
    maskCanvas.width = maskCanvas.height = 0;
    tile.width = tile.height = 0;
    if (featherCanvas) featherCanvas.width = featherCanvas.height = 0;
  }
}

export async function cleanPage(
  {
    image,
    entries: initialEntries,
    keepScreentone = true,
    strategy = 'safe',
    liveTab = false,
    unclippedExtra = false,
    reviewStartedAt,
    captureBlocks = false,
    protectedBoxes = [],
  }: {
    image: Blob;
    entries: ReadonlyArray<CleanupRegionInput>;
    keepScreentone?: boolean;
    strategy?: CleanupStrategy;
    liveTab?: boolean;
    unclippedExtra?: boolean;
    reviewStartedAt?: number;
    captureBlocks?: boolean;
    protectedBoxes?: PixelBox[];
  },
  progress: ProgressCallback,
  wasmPaths: typeof env.wasm.wasmPaths,
): Promise<CleanupResult> {
  const bitmap = await createImageBitmap(image);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = requireOffscreen2d(canvas, { alpha: false, willReadFrequently: true });
  try {
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0);
  } finally {
    bitmap.close();
  }
  const layer = new OffscreenCanvas(canvas.width, canvas.height);
  const patches = requireOffscreen2d(layer);
  const capture = captureBlocks ? new CleanupCapture(canvas.width, canvas.height) : undefined;
  const tile = new OffscreenCanvas(SIZE, SIZE);
  const automatic = Number.isFinite(reviewStartedAt);
  let entries: Array<CleanupRegionInput | DialogueEntry> = [...initialEntries];
  const detectedCount = entries.length;
  const added: DialogueEntry[] = [];
  const rejected = new Set<number>();
  const preserveCaptions = new Set<number>();
  const verifiedMasks = new Map<number, VerifiedMaskRegion>();
  env.wasm.numThreads = visionThreads;
  env.wasm.wasmPaths = wasmPaths;
  let original: OffscreenCanvasRenderingContext2D | undefined;
  let segmentationTask: Promise<GlyphSegmentation | null> | undefined;
  const getSegmentation = (
    img: OffscreenCanvas,
    discover: boolean,
  ): Promise<GlyphSegmentation | null> =>
    (segmentationTask ??= segmentGlyphs(img, progress, discover).catch(error => {
      console.warn('Lilyzono glyph masks:', error);
      progress('Không nạp được model tách nét chữ. Giữ chữ gốc ở vùng chưa có mặt nạ.');
      return null;
    }));
  const readJapanese = async ({
    source,
    kind,
    ...options
  }: {
    source: NormalizedBox;
    kind: DialogueKind;
    japanesePage?: boolean;
    separated?: boolean;
  }): Promise<OcrEvidenceRead[]> => {
    const reads: OcrEvidenceRead[] = [];
    for (let view = 0; view < 3; view++) {
      reads.push(await readCleanupRegion(canvas, source, progress, view));
      if (view > 0 && confirmedJapanese(reads, kind, options)) break;
    }
    return reads;
  };
  const verifyMasked = async (
    segmentation: GlyphSegmentation,
    source: PixelBox,
    reads: OcrEvidenceRead[],
    kind: DialogueKind,
    options: { japanesePage?: boolean; detected?: boolean; inBalloon?: boolean },
    acceptPhrase = false,
  ): Promise<boolean> => {
    const mask = glyphsInBox(segmentation, source, 'dialogue');
    if (!mask) return false;
    const candidates = [...reads];
    const art = original?.canvas || canvas;
    for (const inverse of [false, true]) {
      candidates.push(await readMaskedCleanupRegion(art, source, mask, progress, inverse));
      if (
        confirmedJapanese(candidates, kind, options) ||
        (acceptPhrase && corroboratedJapanesePhrase(candidates))
      ) {
        return true;
      }
    }
    return false;
  };
  const verifyLines = async (segmentation: GlyphSegmentation, source: PixelBox): Promise<boolean> => {
    const lines = horizontalGlyphLines(segmentation, source);
    const art = original?.canvas || canvas;
    if (lines.length < 2) return false;
    for (const line of lines) {
      const mask = glyphsInBox(segmentation, line, 'dialogue');
      if (!mask) return false;
      const bounds = relativeBox(line, canvas.width, canvas.height);
      const raw = await readCleanupRegion(art, bounds, progress);
      const isolated = await readMaskedCleanupRegion(art, line, mask, progress);
      const reads = [raw, isolated];
      if (!confirmedJapanese(reads, 'free_text') && !corroboratedJapanesePhrase(reads)) return false;
    }
    return true;
  };
  let japanesePage = false;
  let koharuMaskTask: Promise<OffscreenCanvas | null> | undefined;
  // Flat balloon checks can produce a complete mask without inference. Defer
  // UNet until a region needs it, while building it from the unpainted page.
  const getKoharuMask = (): Promise<OffscreenCanvas | null> => koharuMaskTask ??= (async () => {
    progress('Đang tạo lớp Mask Lilyzono x NVIDIA (UNet + mở rộng viền thích ứng)…');
    const mask = new OffscreenCanvas(canvas.width, canvas.height);
    const alpha = requireOffscreen2d(mask, { willReadFrequently: true });
    const source = await createImageBitmap(image);
    try {
      alpha.fillStyle = '#fff';
      alpha.fillRect(0, 0, mask.width, mask.height);
      alpha.drawImage(source, 0, 0);
    } finally {
      source.close();
    }
    const seg = await getSegmentation(mask, automatic || unclippedExtra);
    if (!seg) return null;
    const pagePixels = alpha.getImageData(0, 0, mask.width, mask.height).data;
    alpha.clearRect(0, 0, mask.width, mask.height);
    if (entries.length > 0 && !unclippedExtra) {
      alpha.save();
      alpha.beginPath();
      for (const entry of entries) {
        const box = pixelBox(entry.source, mask.width, mask.height, 14);
        alpha.rect(box.left, box.top, box.right - box.left, box.bottom - box.top);
      }
      alpha.clip();
      alpha.drawImage(seg.canvas, 0, 0, mask.width, mask.height);
      alpha.restore();
    } else {
      alpha.drawImage(seg.canvas, 0, 0, mask.width, mask.height);
    }
    const rawMask = alpha.getImageData(0, 0, mask.width, mask.height);
    rawMask.data.set(computeAdaptiveMaskDilation(pagePixels, rawMask.data, mask.width, mask.height, 3, 3));
    alpha.putImageData(rawMask, 0, 0);
    return mask;
  })();
  if (strategy === 'koharu' && unclippedExtra) {
    const mask = await getKoharuMask();
    if (mask) {
      const raw = requireOffscreen2d(mask).getImageData(0, 0, mask.width, mask.height);
      const extras = splitOversizedMaskBoxes(extractMaskRegions(raw.data, mask.width, mask.height, 16));
      let addedExtra = 0;
      for (const box of extras) {
        if (addedExtra >= 24) break;
        if (box.right - box.left < 12 || box.bottom - box.top < 12) continue;
        const norm = relativeBox(box, mask.width, mask.height);
        if (!entries.some(entry => overlaps(entry.source, norm))) {
          entries.push({ kind: 'free_text', source: norm });
          addedExtra++;
        }
      }
    }
  }
  if (strategy !== 'koharu' && automatic) {
    const unresolved: Array<{ index: number; reads: OcrEvidenceRead[] }> = [];
    let blocks: GlyphBlockProposal[] | undefined;
    for (const [index, entry] of entries.entries()) {
      if (entry.polygon || !entry.kind) continue;
      // Translation already read this dialogue from the same source image.
      // Re-reading short exclamations can return punctuation alone and undo
      // a valid translation. This hint never exempts SFX or unbounded text.
      if ('recognizedDialogue' in entry && entry.recognizedDialogue && entry.kind === 'dialogue' && entry.balloon) {
        japanesePage = true;
        continue;
      }
      progress(`Đang xác nhận chữ Nhật ở vùng ${index + 1}/${entries.length}…`);
      const reads = await readJapanese({ source: entry.source, kind: entry.kind });
      if (!confirmedJapanese(reads, entry.kind)) unresolved.push({ index, reads });
      else if (entry.kind === 'dialogue') japanesePage = true;
    }
    for (const { index, reads } of unresolved) {
      const entry = entries[index];
      const kind = entry.kind!;
      const options = { japanesePage, detected: true, inBalloon: Boolean(entry.balloon) };
      if (confirmedJapanese(reads, kind, options)) continue;
      if (kind === 'free_text') {
        const isolated = await readCleanupRegion(canvas, entry.source, progress, 3);
        if (entry.corroboratedSmall && japanesePage && isolated.confidence) {
          const contrast = await readCleanupRegion(canvas, entry.source, progress, 4);
          if (corroboratedOutlinedJapanese(reads, isolated, contrast)) continue;
          // One source pixel can change an outlined stroke on a small scan.
          const inward = await readCleanupRegion(canvas, entry.source, progress, 5);
          if (corroboratedOutlinedJapanese(reads, isolated, inward)) continue;
        }
        reads.push(isolated);
      }
      if (confirmedJapanese(reads, kind, options)) continue;
      if (japanesePage && (kind === 'free_text' || entry.balloon)) {
        if (kind === 'dialogue' && corroboratedJapanesePhrase(reads)) continue;
        if (kind === 'free_text') {
          const chunks = elongatedStripChunks(pixelBox(entry.source, canvas.width, canvas.height));
          if (chunks.length >= 2) {
            let confirmedChunks = 0;
            for (const chunk of chunks) {
              const chunkReads = await readJapanese({
                source: relativeBox(chunk, canvas.width, canvas.height),
                kind: 'free_text',
                japanesePage,
              });
              if (
                confirmedJapanese(chunkReads, 'free_text', { japanesePage, detected: true }) ||
                corroboratedJapanesePhrase(chunkReads)
              ) {
                if (++confirmedChunks >= 2) break;
              }
            }
            if (confirmedChunks >= 2) continue;
          }
        }
        const segmentation = await getSegmentation(canvas, true);
        if (segmentation) {
          const source = pixelBox(entry.source, canvas.width, canvas.height);
          const region = glyphMaskRegion(segmentation, source, canvas.width, canvas.height);
          blocks ??= detectedGlyphBlocks(segmentation, [], canvas.width, canvas.height, 48);
          const block = matchingGlyphBlock(blocks, source);
          if (
            region &&
            (corroboratedJapanesePhrase(reads) ||
              (block && corroboratedJapaneseBlock(reads, block.score)) ||
              (await verifyMasked(segmentation, source, reads, kind, options, true)) ||
              (await verifyLines(segmentation, source)))
          ) {
            if (kind === 'free_text') verifiedMasks.set(index, region);
            continue;
          }
        }
      }
      rejected.add(index);
      if (kind === 'free_text' && numericCaptionEvidence(reads)) preserveCaptions.add(index);
    }
    const verifyScene = sceneVerifier(canvas, progress, japanesePage);
    const segmentation = await getSegmentation(canvas, true);
    const scene = await recoverSceneRegions(
      canvas,
      entries.map((entry, index) => ({ ...entry, preserveCaption: preserveCaptions.has(index) })),
      rejected,
      segmentation,
      verifyScene,
      progress,
    );
    for (const { index, ...region } of scene) {
      let targetIndex = index;
      if (targetIndex === undefined) {
        let bestOverlap = 0.72;
        for (const candidateIndex of rejected) {
          const entry = entries[candidateIndex];
          if (entry.polygon || entry.kind !== 'free_text' || preserveCaptions.has(candidateIndex)) continue;
          const overlap = sceneOverlap(pixelBox(entry.source, canvas.width, canvas.height), region.source);
          if (overlap >= bestOverlap) {
            bestOverlap = overlap;
            targetIndex = candidateIndex;
          }
        }
      }
      if (targetIndex === undefined) {
        const source = relativeBox(region.source, canvas.width, canvas.height);
        verifiedMasks.set(detectedCount + added.length, region);
        added.push({ source, room: source, kind: 'free_text', ja: '', translation: '' });
      } else {
        rejected.delete(targetIndex);
        verifiedMasks.set(targetIndex, region);
      }
    }
    let inverseSegmentation: GlyphSegmentation | null | undefined;
    let inverseCanvas: OffscreenCanvas | undefined;
    for (const index of rejected) {
      const entry = entries[index];
      const source = pixelBox(entry.source, canvas.width, canvas.height);
      const region =
        segmentation && glyphMaskRegion(segmentation, source, canvas.width, canvas.height, 6);
      if (entry.kind === 'free_text') {
        progress(`Đang kiểm tra chữ trắng vùng ${index + 1}/${entries.length}…`);
        inverseCanvas ??= whiteInkView(canvas);
        const sw = source.right - source.left;
        const sh = source.bottom - source.top;
        const padX =
          sh > sw * 1.25
            ? Math.min(16, Math.ceil(sw * 0.25))
            : sw > sh * 1.25
              ? Math.min(48, Math.max(12, Math.ceil(sw * 0.15)))
              : Math.min(32, Math.max(12, Math.ceil(Math.max(sw, sh) * 0.35)));
        const padY =
          sh > sw * 1.25
            ? Math.min(48, Math.max(12, Math.ceil(sh * 0.15)))
            : sw > sh * 1.25
              ? Math.min(16, Math.ceil(sh * 0.25))
              : padX;
        const wider = asPixelBox({
          left: Math.max(0, source.left - padX),
          top: Math.max(0, source.top - padY),
          right: Math.min(canvas.width, source.right + padX),
          bottom: Math.min(canvas.height, source.bottom + padY),
        });
        const whiteMask = whiteLetterMask(inverseCanvas, wider);
        const whiteBounds = whiteMask && inkBounds({ box: wider, drawMask: whiteMask });
        const whiteReads: OcrEvidenceRead[] = [];
        if (whiteBounds && japanesePage) {
          for (const margin of [0, 3, 7, 12, 16, 20]) {
            const readingBox = {
              left: Math.max(0, whiteBounds.left - 12),
              top: Math.max(0, whiteBounds.top - 12),
              right: Math.min(canvas.width, whiteBounds.right + 12),
              bottom: Math.min(canvas.height, whiteBounds.bottom + 12),
            };
            whiteReads.push(await readSceneText(inverseCanvas, readingBox, progress, margin));
            if (confirmedWhiteJapanese(whiteReads)) break;
          }
        }
        if (whiteBounds && (confirmedWhiteJapanese(whiteReads) || (await verifyScene(whiteBounds)))) {
          rejected.delete(index);
          // A detector can cut the start of a line. Read the tight mask,
          // then include isolated letter components just beyond that crop along its lettering axis.
          const padCompleteY = sh > sw * 1.25 ? Math.min(24, Math.ceil(sh * 0.15)) : 0;
          const padCompleteX = sh > sw * 1.25 ? 0 : Math.min(20, Math.ceil(sw * 0.30));
          const completeBox = asPixelBox({
            left: Math.max(0, wider.left - padCompleteX),
            top: Math.max(0, wider.top - padCompleteY),
            right: Math.min(canvas.width, wider.right + padCompleteX),
            bottom: Math.min(canvas.height, wider.bottom + padCompleteY),
          });
          const completeMask = whiteLetterMask(inverseCanvas, completeBox, whiteMask);
          const selected = completeMask || whiteMask!;
          verifiedMasks.set(index, {
            source: whiteBounds,
            box: completeMask ? completeBox : wider,
            drawMask: selected,
            readMask: selected,
          });
          continue;
        }
        // White captions confirmed above already have a usable mask.
        // Run whole-page segmentation only for the remaining fallback, and
        // retain null on failure so later regions do not retry the same model.
        if (inverseSegmentation === undefined) {
          inverseSegmentation = await segmentGlyphs(inverseCanvas, progress, true).catch(error => {
            console.warn('Lilyzono white glyph masks:', error);
            return null;
          });
        }
        const negativeRegion =
          inverseSegmentation &&
          glyphMaskRegion(inverseSegmentation, source, canvas.width, canvas.height, 6);
        // These OCR readings can only authorize negativeRegion. Without a
        // mask, go straight to the independent scene verification below.
        if (negativeRegion) {
          const options = { japanesePage, detected: true };
          const negativeReads = [
            await readCleanupRegion(inverseCanvas, entry.source, progress),
            await readCleanupRegion(inverseCanvas, entry.source, progress, 1),
          ];
          if (
            confirmedJapanese(negativeReads, 'free_text', options) ||
            (await verifyMasked(inverseSegmentation!, source, negativeReads, 'free_text', options, true))
          ) {
            rejected.delete(index);
            verifiedMasks.set(index, negativeRegion);
            continue;
          }
        }
      }
      if (!region || !(await verifyScene(source))) continue;
      rejected.delete(index);
      verifiedMasks.set(index, region);
    }
    // Refine every confirmed wide caption, including captions accepted by
    // the first OCR pass. Recovery-only refinement leaves their line ends
    // at the downscaled whole-page resolution.
    for (const [index, entry] of entries.entries()) {
      if (rejected.has(index) || entry.kind !== 'free_text' || entry.polygon) continue;
      const region =
        verifiedMasks.get(index) ||
        (segmentation &&
          glyphMaskRegion(
            segmentation,
            pixelBox(entry.source, canvas.width, canvas.height),
            canvas.width,
            canvas.height,
          ));
      if (!region || region.readMask) continue;
      const improved = await (async () => {
        const precise = await captionInk(canvas, region, segmentation, progress);
        return precise !== region ? precise : refineCaptionMask(canvas, region as GlyphMaskRegion, progress);
      })().catch(error => {
        console.warn('Lilyzono caption masks:', error);
        return region;
      });
      if (improved !== region || verifiedMasks.has(index)) verifiedMasks.set(index, improved);
    }
    if (added.length) entries = [...entries, ...added];
    // All independently verified masks share this final tail pass, including
    // white-glyph fallbacks that never enter scene recovery's SFX branch.
    for (const [index, region] of verifiedMasks) {
      const entry = entries[index];
      if (entry.kind !== 'free_text' || entry.polygon) continue;
      verifiedMasks.set(index, completeWhiteEffectTail(context, {
        ...region,
        source: pixelBox(entry.source, canvas.width, canvas.height),
        readMask: region.readMask ?? region.drawMask,
      }));
    }
  }
  const verifyJapanese = async (source: NormalizedBox, separated = false): Promise<boolean> => {
    const kind = 'free_text';
    const options = { japanesePage, separated };
    return confirmedJapanese(await readJapanese({ source, kind, ...options }), kind, options);
  };
  const budget = cleanupBudget(automatic ? Date.now() : undefined);
  await editorCore();
  if (budget && canvas.width * canvas.height <= 8_000_000) {
    original = requireOffscreen2d(new OffscreenCanvas(canvas.width, canvas.height), {
      willReadFrequently: true,
    });
    original.drawImage(canvas, 0, 0);
  }
  const timedRedraw = async (
    art: OffscreenCanvas,
    window: RedrawWindow,
    ink: ReadonlyArray<{ box: PixelBox; drawMask: DrawMask }>,
    model: InferenceSession | null,
  ): Promise<DrawMask> => {
    const began = performance.now();
    const paint = await redraw(art, window, ink, model, tile, progress);
    budget?.record(pixelsIn(window.box), performance.now() - began);
    return paint;
  };
  const remaining: Array<[number, CleanupRegionInput]> = [];
  const skipped: number[] = [];
  const modelRegions: QueuedModelRegion[] = [];
  const groups = await cleanupBoundaries(context, entries);
  for (const index of rejected) groups[index].protected = true;
  for (const [index, { readMask }] of verifiedMasks) {
    if (readMask) groups[index].confirmedInk = readMask;
  }
  const applyPaper = (index: number, box: PixelBox, drawMask: DrawMask, paint: DrawMask): void => {
    const apply = maskedPatch(box, maskForGroup(groups, index, box, drawMask), paint);
    apply(context);
    apply(patches);
    capture?.record(index, box, apply);
  };
  function fillIsolatedDialogue(index: number, entry: CleanupRegionInput): boolean {
    if (!entry.balloon) return false;
    const { width, height } = canvas;
    const source = pixelBox(entry.source, width, height);
    const balloon = pixelBox(entry.balloon, width, height);
    const region = asPixelBox({
      left: Math.min(source.left, balloon.left),
      top: Math.min(source.top, balloon.top),
      right: Math.max(source.right, balloon.right),
      bottom: Math.max(source.bottom, balloon.bottom),
    });
    if ((region.right - region.left + 8) * (region.bottom - region.top + 8) > 160_000) return false;
    const { x, y, pixels } = sampleAround(context, region);
    const localSource = asPixelBox({
      left: source.left - x, top: source.top - y, right: source.right - x, bottom: source.bottom - y,
    });
    const ink = whiteDialogueInkMask(pixels.data, pixels.width, pixels.height, localSource);
    if (!ink) return false;
    pixels.data.set(ink);
    const mask = new OffscreenCanvas(pixels.width, pixels.height);
    requireOffscreen2d(mask).putImageData(pixels, 0, 0);
    const patchBox = asPixelBox({ left: x, top: y, right: x + mask.width, bottom: y + mask.height });
    applyPaper(index, patchBox, target => target.drawImage(mask, x, y), target => {
      target.fillStyle = '#fff';
      target.fillRect(x, y, mask.width, mask.height);
    });
    return true;
  }
  const queue = (
    index: number,
    box: PixelBox,
    drawMask: DrawMask,
    options?: { outlined?: boolean; rectangular?: boolean },
  ): void => {
    if (
      index < detectedCount &&
      entries[index].kind === 'free_text' &&
      !entries[index].polygon &&
      !verifiedMasks.has(index)
    ) {
      drawMask = completeSceneStrokes(context, groups[index].source, box, drawMask);
    }
    if (automatic && entries[index].kind === 'free_text' && !entries[index].polygon) {
      ({ box, drawMask } = completeLetterKeylines(context, groups[index].source, box, drawMask));
    }
    const clipped = maskForGroup(groups, index, box, drawMask);
    if (!inkBounds({ box, drawMask: clipped })) {
      skipped.push(index);
      return;
    }
    modelRegions.push({ index, box, drawMask: clipped, panel: groups[index].panel, ...options });
  };
  const plainFreeText = async (index: number, tight: PixelBox): Promise<DrawMask | null> =>
    (await paperFill(context, tight, rectangularMask(tight), 0, 'white')) ||
    (await paperFill(context, tight, rectangularMask(tight), 0, 'dark')) ||
    (groups[index].panel
      ? null
      : (await marginFill(context, tight)) || (await paperFill(context, tight, rectangularMask(tight), 0, 'balloon')));
  // Check the perimeter of tight OCR boxes before relying on a glyph model.
  // It can miss small furigana even when the balloon's paper is easy to fill.
  for (const [index, entry] of entries.entries()) {
    if (rejected.has(index)) continue;
    if (strategy === 'koharu' && !entry.polygon && entry.kind) {
      const spanW = Math.round((entry.source.right - entry.source.left) * canvas.width);
      const spanH = Math.round((entry.source.bottom - entry.source.top) * canvas.height);
      const pad = Math.min(12, Math.max(4, Math.round(Math.max(spanW, spanH) * 0.04)));
      const box = pixelBox(entry.source, canvas.width, canvas.height, pad);
      if (entry.kind === 'dialogue') {
        const drawRect = rectangularMask(box);
        const flat = await paperFill(context, box, drawRect, 14, 'balloon');
        if (flat) {
          applyPaper(index, box, drawRect, flat);
          continue;
        }
        if (fillIsolatedDialogue(index, entry)) continue;
      }
      const koharuMaskCanvas = await getKoharuMask();
      if (koharuMaskCanvas) {
        const regionMask: DrawMask = target =>
          target.drawImage(
            koharuMaskCanvas,
            box.left,
            box.top,
            box.right - box.left,
            box.bottom - box.top,
            box.left,
            box.top,
            box.right - box.left,
            box.bottom - box.top,
          );
        const tightenedBox = inkBounds({ box, drawMask: regionMask });
        if (tightenedBox) {
          const clipped = maskForGroup(groups, index, tightenedBox, regionMask);
          if (inkBounds({ box: tightenedBox, drawMask: clipped })) {
            const paper = await paperFill(context, tightenedBox, clipped, keepScreentone ? 14 : 24);
            if (paper) applyPaper(index, tightenedBox, regionMask, paper);
            else queue(index, tightenedBox, regionMask);
            continue;
          }
        }
      }
      remaining.push([index, entry]);
      continue;
    }
    if (entry.kind === 'free_text' && !entry.polygon && index < detectedCount) {
      let tight = pixelBox(entry.source, canvas.width, canvas.height);
      for (let j = 0; j < detectedCount; j++) {
        if (j === index || rejected.has(j)) continue;
        const other = groups[j].source;
        if (!overlaps(tight, other)) continue;
        if (other.top <= tight.top && other.bottom < tight.bottom - 12 && other.bottom > tight.top) {
          tight = asPixelBox({ ...tight, top: other.bottom + 1 });
        } else if (other.bottom >= tight.bottom && other.top > tight.top + 12 && other.top < tight.bottom) {
          tight = asPixelBox({ ...tight, bottom: other.top - 1 });
        }
      }
      if (tight.right > tight.left && tight.bottom > tight.top) {
        const plain = await plainFreeText(index, tight);
        if (plain) {
          applyPaper(index, tight, rectangularMask(tight), plain);
          continue;
        }
      }
    }
    const verified = verifiedMasks.get(index);
    if (verified) {
      const { box, drawMask } = verified;
      // A white keyline is part of lettering, not evidence of white paper.
      const paint = entry.kind !== 'free_text' && await paperFill(context, box, drawMask, 4);
      if (paint) applyPaper(index, box, drawMask, paint);
      else queue(index, box, drawMask, { outlined: true });
      continue;
    }
    if (!entry.kind || !['dialogue', 'free_text'].includes(entry.kind) || entry.polygon) {
      remaining.push([index, entry]);
      continue;
    }
    if (entry.kind === 'dialogue') {
      const box = pixelBox(entry.source, canvas.width, canvas.height, 4);
      const drawMask = rectangularMask(box);
      // Require the entire padded text rectangle and sample ring to be inside
      // the detected balloon. The normal boundary mask still protects neighbors.
      const balloon = entry.balloon && pixelBox(entry.balloon, canvas.width, canvas.height);
      if (liveTab && strategy === 'safe' && balloon &&
          box.left >= balloon.left + 2 && box.top >= balloon.top + 2 &&
          box.right <= balloon.right - 2 && box.bottom <= balloon.bottom - 2) {
        const color = flatLiveBalloonColor(context, box);
        if (color) {
          applyPaper(index, box, drawMask, target => {
            target.fillStyle = color;
            target.fillRect(box.left, box.top, box.right - box.left, box.bottom - box.top);
          });
          continue;
        }
      }
      const paint =
        (await paperFill(context, box, drawMask, 0, 'white')) ||
        (await paperFill(context, box, drawMask, 0, 'enclosed')) ||
        (await paperFill(context, box, drawMask, 0, 'dark'));
      if (paint) {
        progress(`Đang tô trắng vùng chữ ${index + 1}/${entries.length}…`);
        applyPaper(index, box, drawMask, paint);
        continue;
      }
      if (fillIsolatedDialogue(index, entry)) continue;
    }
    if (entry.kind === 'free_text') {
      const box = pixelBox(entry.source, canvas.width, canvas.height, 6);
      const tight = pixelBox(entry.source, canvas.width, canvas.height);
      const plain = await plainFreeText(index, tight);
      if (plain) {
        applyPaper(index, tight, rectangularMask(tight), plain);
        continue;
      }
      const outlined =
        (entry.outlinedEffect && (await isolatedSceneInk(context, box, 'repeated'))) ||
        ((entry.outlinedEffect || automatic) && (await isolatedSceneInk(context, box, 'outlined')));
      if (outlined) {
        queue(index, box, outlined, { outlined: true });
        continue;
      }
    }
    // Automatic SFX cleanup can finish an outline inside its detection, but
    // should not extend the glyph search into adjacent object or motion lines.
    const padding = entry.kind === 'dialogue' ? 0 : automatic ? 2 : 24;
    const printedBox = pixelBox(entry.source, canvas.width, canvas.height, padding);
    const printed = await isolatedSceneInk(context, printedBox, entry.kind);
    if (printed) {
      queue(index, printedBox, printed);
      continue;
    }
    const contour = pixelBox(entry.source, canvas.width, canvas.height, 2);
    if (await needsOutlineRedraw(context, contour)) {
      // Include the antialiased edge where the reconstructed stroke joins the original.
      const box = pixelBox(entry.source, canvas.width, canvas.height, 3);
      const drawMask = rectangularMask(box);
      const paint = entry.kind === 'dialogue' && (await paperFill(context, box, drawMask, 14, 'isolated'));
      if (paint) applyPaper(index, box, drawMask, paint);
      else {
        const ink = await isolatedSceneInk(context, box, 'beside-outline');
        if (ink) queue(index, box, ink);
        else remaining.push([index, entry]);
      }
      continue;
    }
    if (entry.kind === 'free_text') {
      progress(`Đang tách nét chữ cảnh vùng ${index + 1}/${entries.length}…`);
      const box = pixelBox(entry.source, canvas.width, canvas.height);
      const rect = rectangularMask(box);
      const flat = await paperFill(context, box, rect, 4, 'isolated');
      if (flat) {
        applyPaper(index, box, rect, flat);
        continue;
      }
      const drawMask =
        (await isolatedSceneInk(context, box)) || (await isolatedSceneInk(context, box, 'beside-outline'));
      if (drawMask) {
        const paint = await paperFill(context, box, drawMask, 4);
        if (paint) applyPaper(index, box, drawMask, paint);
        else queue(index, box, drawMask);
      } else {
        remaining.push([index, entry]);
      }
      continue;
    }
    const box = pixelBox(entry.source, canvas.width, canvas.height, 4);
    const drawMask = rectangularMask(box);
    progress(`Đang kiểm tra nền vùng ${index + 1}/${entries.length}…`);
    const paint = await paperFill(context, box, drawMask, 14, 'balloon');
    if (paint) {
      applyPaper(index, box, drawMask, paint);
      continue;
    }
    // Near a rounded edge the paper sample around the whole rectangle may
    // include artwork. A tight ink mask lets us inspect only the glyph edges.
    const tightBox = pixelBox(entry.source, canvas.width, canvas.height);
    const outlined = await isolatedSceneInk(context, tightBox, 'outlined');
    if (outlined) {
      queue(index, tightBox, outlined, { outlined: true });
      continue;
    }
    const glyphMask = await isolatedSceneInk(context, tightBox);
    if (!glyphMask) {
      remaining.push([index, entry]);
      continue;
    }
    const glyphFill = await paperFill(context, tightBox, glyphMask, 4);
    if (glyphFill) applyPaper(index, tightBox, glyphMask, glyphFill);
    else queue(index, tightBox, glyphMask);
  }
  let segmentation: GlyphSegmentation | null | undefined;
  const needsGlyphs = remaining.some(([, entry]) => entry.kind && !entry.polygon);
  const discover = automatic;
  if (needsGlyphs || discover) {
    if (
      !session &&
      (!allowLamaGpu || !globalThis.navigator?.gpu) &&
      (modelRegions.length ||
        remaining.length > 1 ||
        (discover && entries.some(entry => entry.kind === 'free_text')))
    ) {
      fetchLaMaWeights().catch(() => {});
    }
    segmentation = await getSegmentation(original?.canvas || canvas, discover);
  }
  if (discover && segmentation) {
    const rawArt = original?.canvas || canvas;
    const verifyScene = sceneVerifier(rawArt, progress, japanesePage);
    const found: Array<{ source: PixelBox; box: PixelBox; drawMask: DrawMask }> = [];
    if (japanesePage) {
      const claimed = groups.map(group => group.source);
      for (const { source } of detectedGlyphBlocks(segmentation, claimed, canvas.width, canvas.height)) {
        if (await isNonTextLineRegion(rawArt, source)) continue;
        const region = glyphMaskRegion(segmentation, source, canvas.width, canvas.height);
        if (!region) continue;
        const kind = 'free_text';
        const options = { japanesePage };
        const reads = await readJapanese({
          source: relativeBox(source, canvas.width, canvas.height),
          kind,
          ...options,
        });
        if (
          confirmedJapanese(reads, kind, options) ||
          (await verifyMasked(segmentation, source, reads, kind, options, true))
        ) {
          found.push(region);
        }
      }
    }
    const candidates = await unclaimedGlyphs(
      segmentation,
      [...groups, ...found],
      canvas.width,
      canvas.height,
    );
    for (const [index, candidate] of candidates.entries()) {
      const source = relativeBox(candidate.source, canvas.width, canvas.height);
      progress(`Đang kiểm tra chữ Nhật ngoài bóng thoại ${index + 1}/${candidates.length}…`);
      const parts = [];
      for (const part of candidate.parts) {
        if (!(await isNonTextLineRegion(rawArt, part.source))) parts.push(part);
      }
      const confirmedParts = [];
      for (const part of parts) {
        const bounds = relativeBox(part.source, canvas.width, canvas.height);
        if (await verifyJapanese(bounds, true)) confirmedParts.push(part);
      }
      if (confirmedParts.length) found.push(...confirmedParts);
      else if (!(await isNonTextLineRegion(rawArt, candidate.source))) {
        const kind = 'free_text';
        const options = { japanesePage };
        const reads = await readJapanese({ source, kind, ...options });
        if (
          confirmedJapanese(reads, kind, options) ||
          (japanesePage && (await verifyMasked(segmentation, candidate.source, reads, kind, options))) ||
          (await verifyScene(candidate.source))
        ) {
          found.push(candidate);
        }
      }
    }
    if (found.length) {
      for (const { source } of found) {
        const bounds = relativeBox(source, canvas.width, canvas.height);
        added.push({ source: bounds, room: bounds, kind: 'free_text', ja: '', translation: '' });
      }
      const first = entries.length;
      const latest = added.slice(-found.length);
      entries = [...entries, ...latest];
      groups.push(...(await cleanupBoundaries(context, latest)));
      progress(`Tìm thêm ${found.length} cụm chữ từ mặt nạ của model…`);
      for (const [i, { box, drawMask }] of found.entries()) {
        const index = first + i;
        const paint = await paperFill(context, box, drawMask, 4);
        if (paint) applyPaper(index, box, drawMask, paint);
        else queue(index, box, drawMask, { outlined: true });
      }
    }
  }
  for (const [index, { source, polygon, kind }] of remaining) {
    const tight = groups[index].source;
    const scale = Math.min(segmentation?.sx ?? 1, segmentation?.sy ?? 1);
    const span = Math.min(tight.right - tight.left, tight.bottom - tight.top);
    const rim = glyphRim(span * scale);
    const padding = discover && kind === 'free_text' ? Math.ceil((rim + 1) / scale) : 6;
    const box = pixelBox(
      source,
      canvas.width,
      canvas.height,
      polygon ? 0 : segmentation ? padding : 2,
    );
    const { left, top, right, bottom } = box;
    if (right <= left || bottom <= top) continue;
    const glyphs = !polygon && kind ? glyphsInBox(segmentation, box, kind, discover ? rim : 4) : null;
    if (!polygon && !glyphs) {
      skipped.push(index);
      continue;
    }
    const drawMask: DrawMask = polygon
      ? target => {
          traceMask(target, polygon, canvas.width, canvas.height);
          target.fill('evenodd');
        }
      : glyphs!;
    progress(`Đang kiểm tra nền vùng ${index + 1}/${entries.length}…`);
    // Even light screentone can surround outlined scene lettering. Only skip
    // inference here when the ring around the expanded glyphs fits smooth paper.
    const tolerance = kind === 'free_text' ? 4 : keepScreentone ? 14 : 26;
    const paint = await paperFill(context, box, drawMask, tolerance);
    if (paint) applyPaper(index, box, drawMask, paint);
    else queue(index, box, drawMask);
  }
  if (modelRegions.length) {
    const tightened: QueuedModelRegion[] = [];
    for (const region of modelRegions) {
      if (strategy === 'koharu' || entries[region.index].polygon) {
        tightened.push(region);
        continue;
      }
      let nextBox = region.box;
      let nextMask = region.drawMask;
      if (automatic && entries[region.index].kind === 'free_text') {
        const expandedMarks = includeIsolatedTextMarks(
          context,
          groups[region.index].source,
          nextBox,
          nextMask,
          region.panel,
        );
        if (expandedMarks.drawMask !== nextMask) {
          nextBox = expandedMarks.box;
          nextMask = maskForGroup(groups, region.index, nextBox, expandedMarks.drawMask);
        }
      }
      const tightArtwork =
        !region.outlined && !verifiedMasks.has(region.index) && entries[region.index].kind === 'free_text';
      const refined = await tightenMaskAtPageScale(
        context,
        nextBox,
        nextMask,
        tightArtwork,
      );
      if (!refined) {
        skipped.push(region.index);
        continue;
      }
      tightened.push({ ...region, box: refined.box, drawMask: refined.drawMask });
    }
    const unfilled: QueuedModelRegion[] = [];
    for (const region of tightened) {
      if (!region.outlined) await fillSeparateInk(context, region, patches, capture);
      const bounds = inkBounds(region);
      if (bounds) unfilled.push({ ...region, box: bounds });
    }
    if (keepScreentone) {
      const remainingModelRegions: QueuedModelRegion[] = [];
      for (const region of unfilled) {
        const tonePaint =
          !groups[region.index].balloon &&
          (await screentoneFill(context, region.box, region.drawMask, region.panel));
        if (tonePaint) {
          const apply = maskedPatch(region.box, region.drawMask, tonePaint);
          apply(context);
          apply(patches);
          capture?.record(region.index!, region.box, apply);
        } else {
          remainingModelRegions.push(region);
        }
      }
      modelRegions.splice(0, modelRegions.length, ...remainingModelRegions);
    } else {
      modelRegions.splice(0, modelRegions.length, ...unfilled);
    }
    if (modelRegions.length) {
      const afterTelea: QueuedModelRegion[] = [];
      for (const region of modelRegions) {
        const teleaPaint = teleaFill(context, region.box, region.drawMask);
        if (teleaPaint) {
          const apply = maskedPatch(region.box, region.drawMask, teleaPaint);
          apply(context);
          apply(patches);
          capture?.record(region.index!, region.box, apply);
        } else {
          afterTelea.push(region);
        }
      }
      modelRegions.splice(0, modelRegions.length, ...afterTelea);
    }
  }
  if (modelRegions.length) {
    const ink = modelRegions.flatMap(region => {
      const box = inkBounds(region);
      return box ? [{ ...region, box }] : [];
    });
    let usedGpu = false;
    const render = async (): Promise<void> => {
      let windows = wideContextRedrawWindows(ink, canvas.width, canvas.height);
      if (!windows.length) return;
      usedGpu = await canUseLamaGpu();
      let model: InferenceSession | null = null;
      if (usedGpu) {
        progress('Đang nạp LaMa Manga trên GPU (~208 MB lần đầu)…');
      } else {
        if (!session) {
          progress('Đang nạp LaMa Manga (~208 MB lần đầu)…');
          await initializeLaMa(await fetchLaMaWeights());
        }
        model = session!;
      }
      if (fixedWindows) windows = redrawWindows(ink, canvas.width, canvas.height, true);
      windows = windows.map(window => window.regions.some(piece => {
        const region = ink.find(item => item.index === piece.index);
        return region?.outlined && Math.max(region.box.right - region.box.left, region.box.bottom - region.box.top) >= 160;
      }) ? contextualRedrawWindow(window, canvas.width, canvas.height) : window);
      const canvasPatch = new OffscreenCanvas(canvas.width, canvas.height);
      const target = requireOffscreen2d(canvasPatch, { willReadFrequently: !!budget });
      const uncertain: Array<{ wider: RedrawWindow; score: number }> = [];
      for (const [index, window] of windows.entries()) {
        progress(`${usedGpu ? 'LaMa GPU' : 'LaMa'} · phục hồi cụm chữ ${index + 1}/${windows.length}…`);
        const paint = await timedRedraw(canvas, window, ink, model);
        for (const region of window.regions) {
          const apply = maskedPatch(region.box, region.drawMask, paint);
          apply(target); capture?.record(region.index!, region.box, apply);
        }
        const wider = budget && !fixedWindows &&
          Math.max(window.box.right - window.box.left, window.box.bottom - window.box.top) <= SIZE &&
          fullRedrawWindow(window, canvas.width, canvas.height);
        if (wider) {
          const score = windowEdgeScore(context, target, window);
          if (score >= 6) uncertain.push({ wider, score });
        }
      }
      // First-pass inference must not consume the separate seam-review budget.
      // Still bound the extra work to three candidates, and retain the first
      // reconstruction unless visible neighboring artwork supports the new one.
      const seamBudget = cleanupBudget(budget ? Date.now() : undefined);
      for (const { wider, score } of uncertain.sort((a, b) => b.score - a.score).slice(0, 3)) {
        if (!seamBudget?.allows(seamBudget.redrawTime(pixelsIn(wider.box)))) continue;
        progress('Đang kiểm tra đường nối với vùng ngữ cảnh rộng hơn…');
        try {
          const alternative = requireOffscreen2d(new OffscreenCanvas(canvas.width, canvas.height), {
            willReadFrequently: true,
          });
          const began = performance.now();
          const paint = await timedRedraw(canvas, wider, ink, model);
          seamBudget.record(pixelsIn(wider.box), performance.now() - began);
          const edits = wider.regions.map(({ box, drawMask }) => maskedPatch(box, drawMask, paint));
          for (const apply of edits) apply(alternative);
          const alternativeScore = windowEdgeScore(context, alternative, wider);
          if (alternativeScore < score * 0.88) {
            for (const apply of edits) apply(target);
            progress('Đã cải thiện đường nối ở vùng phục hồi.');
          }
        } catch (error) {
          console.warn('Lilyzono context review:', error);
        }
      }
      if (automatic) {
        for (const region of ink) {
          if (entries[region.index].kind === 'free_text' && !entries[region.index].polygon) {
            restoreBackgroundBands(context, target, { ...region, source: groups[region.index].source });
          }
        }
      }
      patches.drawImage(canvasPatch, 0, 0);
    };
    try {
      await render();
    } catch (error) {
      if (usedGpu) {
        console.warn('Lilyzono WebGPU LaMa:', error);
        allowLamaGpu = false;
        lamaGpuWorker?.terminate();
        lamaGpuWorker = undefined;
        await render();
      } else {
        if (fixedWindows || !session) throw error;
        console.warn('Lilyzono adaptive LaMa:', error);
        fixedWindows = true;
        await session.release().catch(() => {});
        session = undefined;
        await render();
      }
    }
  }
  if (original && budget?.allows(3_000)) {
    try {
      const output = requireOffscreen2d(new OffscreenCanvas(canvas.width, canvas.height), {
        willReadFrequently: true,
      });
      output.drawImage(original.canvas, 0, 0);
      output.drawImage(layer, 0, 0);
      const protectedGroups = new Set(
        modelRegions
          .filter(region => region.outlined && entries[region.index].outlinedEffect)
          .map(region => region.index),
      );
      for (const index of verifiedMasks.keys()) protectedGroups.add(index);
      for (const index of rejected) protectedGroups.add(index);
      const modelGroups = new Set(modelRegions.map(region => region.index));
      const residuals = await reviewResiduals({
        original,
        output,
        layer: patches,
        entries,
        groups,
        skipped,
        modelGroups,
        protectedGroups,
        budget,
        progress,
      });
      for (const item of residuals) {
        if (!budget.allows(1_100)) break;
        const { box, drawMask } = item;
        const before = regionPixels(output, box);
        const next = requireOffscreen2d(new OffscreenCanvas(box.right - box.left, box.bottom - box.top));
        next.translate(-box.left, -box.top);
        next.drawImage(output.canvas, 0, 0);
        const tolerance = item.kind === 'free_text' ? 4 : keepScreentone ? 14 : 26;
        let paint = await paperFill(output, box, drawMask, tolerance);
        if (!paint && (session || (allowLamaGpu && lamaGpuWorker))) {
          const [window] = fixedWindows
            ? redrawWindows([item], canvas.width, canvas.height)
            : compactRedrawWindows([item], canvas.width, canvas.height);
          if (!budget.allows(budget.redrawTime(pixelsIn(window.box)))) continue;
          paint = await timedRedraw(output.canvas, window, [item], session ?? null);
        }
        if (!paint) continue;
        const edit = maskedPatch(box, drawMask, paint);
        edit(next);
        const mask = rasterMask(box, drawMask);
        const after = next.getImageData(0, 0, mask.width, mask.height).data;
        if (
          residualImproved(before, after, item.seeds, item.confirmed) &&
          seamError(before, after, mask.data, mask.width, mask.height) <=
            seamError(before, before, mask.data, mask.width, mask.height) + 1.5
        ) {
          edit(patches);
          capture?.record(item.index, box, edit);
          edit(output);
          progress(`Đã làm sạch thêm nét chữ ở vùng ${item.index + 1}.`);
          // A partial repair in a previously skipped group still needs review.
        }
      }
    } catch (error) {
      console.warn('Lilyzono lettering review:', error);
    }
  }
  for (const box of protectedBoxes) patches.clearRect(box.left, box.top, box.right-box.left, box.bottom-box.top);
  return {
    ...(capture ? { blocks: await capture.finish(layer) } : {}),
    overlay: await layer.convertToBlob({ type: 'image/png' }),
    skipped: [...new Set(skipped)].sort((a, b) => a - b),
    added,
    rejected: [...rejected],
  };
}
