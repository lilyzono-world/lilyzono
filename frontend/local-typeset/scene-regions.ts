import { Tensor } from 'onnxruntime-web';
import { requireOffscreen2d } from '../types/dom.js';
import { asPixelBox, type DrawMask, type PixelBox, type ProgressCallback } from '../types/domain.js';
import { wasmF32, wasmU8, wasmU8Copy } from '../types/wasm.js';
import { editorCore, tensors } from './imaging.js';
import { predictScene, type ScenePrediction, type SceneTensor } from './scene-inference.js';
import { spreadSlices } from './spread-split.js';
import { requireEditorCore } from './wasm.js';
import { whiteInkView } from './white-ink.js';

// Japanese manga layout model by JustANormalTinkerer (AGPL-3.0).
const SIDE = 960;
let initialized = false;

export interface ScenePrototype {
  data: Float32Array;
  width: number;
  height: number;
  x: number;
  y: number;
  left: number;
  top: number;
  side: number;
  sx: number;
  sy: number;
}

export interface SceneCandidate {
  source: PixelBox;
  score: number;
  sfx: boolean;
  weights: Float32Array;
  prototype: ScenePrototype;
  stretch: boolean;
  inverse?: boolean;
  corroborated?: boolean;
}

export interface SceneRegionMask {
  source: PixelBox;
  box: PixelBox;
  readMask: DrawMask;
  drawMask: DrawMask;
}

const area = ({ left, top, right, bottom }: PixelBox): number => (right - left) * (bottom - top);
const sharedArea = (a: PixelBox, b: PixelBox): number =>
  Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
  Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

export const sceneCoverage = (source: PixelBox, other: PixelBox): number =>
  sharedArea(source, other) / area(source);

export function sceneOverlap(a: PixelBox, b: PixelBox): number {
  const intersection = sharedArea(a, b);
  return intersection / (area(a) + area(b) - intersection);
}

interface SceneView {
  x: number;
  y: number;
  left: number;
  top: number;
  side: number;
  sx: number;
  sy: number;
}

function sceneInput(
  image: OffscreenCanvas,
  stretch: boolean,
  {
    left = 0,
    top = 0,
    cropWidth = image.width,
    cropHeight = image.height,
    side = SIDE,
  }: { left?: number; top?: number; cropWidth?: number; cropHeight?: number; side?: number } = {},
): SceneView & { input: Tensor } {
  const context = requireOffscreen2d(new OffscreenCanvas(side, side), { willReadFrequently: true });
  const scale = side / Math.max(cropWidth, cropHeight);
  const width = stretch ? side : Math.max(1, Math.round(cropWidth * scale));
  const height = stretch ? side : Math.max(1, Math.round(cropHeight * scale));
  const x = Math.floor((side - width) / 2), y = Math.floor((side - height) / 2);
  context.fillStyle = '#727272';
  context.fillRect(0, 0, side, side);
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, left, top, cropWidth, cropHeight, x, y, width, height);
  const { data } = context.getImageData(0, 0, side, side);
  const plane = side * side;
  const core = requireEditorCore();
  wasmU8(core, core.prepare_rgba(plane), data.length).set(data);
  const { rgb } = tensors(core, side, plane);
  return {
    input: new Tensor('float32', rgb, [1, 3, side, side]),
    x,
    y,
    left,
    top,
    side,
    sx: width / cropWidth,
    sy: height / cropHeight,
  };
}

function proposals(
  output: SceneTensor,
  view: SceneView,
  width: number,
  height: number,
): Array<{ source: PixelBox; score: number; sfx: boolean; weights: Float32Array }> {
  const [batch, channels, anchors] = output.dims;
  if (batch !== 1 || channels !== 40) throw new Error('Đầu ra phân vùng chữ cảnh không hợp lệ.');
  const data = output.data as Float32Array;
  const candidates: Array<{ source: PixelBox; score: number; sfx: boolean; anchor: number }> = [];
  for (let i = 0; i < anchors; i++) {
    const text = data[4 * anchors + i], sound = data[5 * anchors + i];
    const score = Math.max(text, sound);
    if (score < 0.23 || score < data[6 * anchors + i] || score < data[7 * anchors + i]) continue;
    const w = data[2 * anchors + i], h = data[3 * anchors + i];
    if (w <= 3 || h <= 3) continue;
    const x = data[i] - view.x, y = data[anchors + i] - view.y;
    const source = asPixelBox({
      left: Math.max(0, Math.floor(view.left + (x - w / 2) / view.sx)),
      top: Math.max(0, Math.floor(view.top + (y - h / 2) / view.sy)),
      right: Math.min(width, Math.ceil(view.left + (x + w / 2) / view.sx)),
      bottom: Math.min(height, Math.ceil(view.top + (y + h / 2) / view.sy)),
    });
    if (source.right - source.left < 6 || source.bottom - source.top < 6) continue;
    candidates.push({ source, score, sfx: sound > text, anchor: i });
  }
  const kept: Array<{ source: PixelBox; score: number; sfx: boolean; weights: Float32Array }> = [];
  for (const candidate of candidates.sort((a, b) => b.score - a.score)) {
    if (kept.some(other => sceneOverlap(other.source, candidate.source) >= 0.52)) continue;
    const { anchor } = candidate;
    const weights = Float32Array.from({ length: 32 }, (_, i) => data[(i + 8) * anchors + anchor]);
    kept.push({ source: candidate.source, score: candidate.score, sfx: candidate.sfx, weights });
  }
  return kept;
}

async function scanView(
  progress: ProgressCallback,
  image: OffscreenCanvas,
  stretch: boolean,
  crop?: { left?: number; top?: number; cropWidth?: number; cropHeight?: number; side?: number },
  inverse = false,
): Promise<SceneCandidate[]> {
  await editorCore();
  const { input, ...view } = sceneInput(image, stretch, crop);
  let result: ScenePrediction | undefined;
  try {
    result = await predictScene(input, progress);
    const { output0, output1 } = result;
    const [batch, channels, height, width] = output1.dims;
    if (batch !== 1 || channels !== 32) throw new Error('Mặt nạ chữ cảnh không hợp lệ.');
    const prototype: ScenePrototype = {
      data: (output1.data as Float32Array).slice(),
      width,
      height,
      ...view,
    };
    return proposals(output0, view, image.width, image.height).map(candidate => ({
      ...candidate,
      prototype,
      stretch,
      inverse,
    }));
  } finally {
    input.dispose();
    result?.dispose();
  }
}

function trimInnerSeam(
  candidates: ReadonlyArray<SceneCandidate>,
  slice: { left: number; width: number },
  imageWidth: number,
): SceneCandidate[] {
  return candidates.filter(({ source: { left, right } }) => !(
    (slice.left > 0 && left < slice.left + 5) ||
    (slice.left + slice.width < imageWidth && right > slice.left + slice.width - 5)
  ));
}

const prototypeCellSpan = ({ prototype }: SceneCandidate): number =>
  (prototype.side / prototype.width) / prototype.sx;

export async function detectSceneRegions(
  image: OffscreenCanvas,
  progress: ProgressCallback,
): Promise<SceneCandidate[]> {
  initialized = true;
  const slices = spreadSlices(image.width, image.height);
  const full: SceneCandidate[] = [];
  if (slices.length > 1) {
    progress('Đang quét từng trang đôi ở độ phân giải cao…');
    full.push(...(await scanView(progress, image, false)));
    for (const slice of slices) {
      const sliceCandidates = await scanView(progress, image, false, {
        left: slice.left,
        top: slice.top,
        cropWidth: slice.width,
        cropHeight: slice.height,
      });
      full.push(...trimInnerSeam(sliceCandidates, slice, image.width));
    }
    progress('Đang dò SFX trắng trên nền tối…');
    const inverse = whiteInkView(image);
    for (const slice of slices) {
      const sliceCandidates = await scanView(
        progress,
        inverse,
        false,
        { left: slice.left, top: slice.top, cropWidth: slice.width, cropHeight: slice.height },
        true,
      );
      full.push(...trimInnerSeam(sliceCandidates, slice, image.width));
    }
  } else {
    progress('Đang quét chữ cảnh và SFX ở hai tỉ lệ…');
    full.push(...(await scanView(progress, image, false)));
    if (Math.abs(image.width / image.height - 1) > 0.12) {
      full.push(...(await scanView(progress, image, true)));
    }
    progress('Đang dò SFX trắng trên nền tối…');
    const inverse = whiteInkView(image);
    full.push(...(await scanView(progress, inverse, false, undefined, true)));
  }

  const kept: SceneCandidate[] = [];
  for (const candidate of full.sort((a, b) => b.score - a.score)) {
    const previous = kept.find(other => sceneOverlap(other.source, candidate.source) >= 0.54);
    if (previous) {
      if (!previous.inverse && !candidate.inverse) {
        const finer = prototypeCellSpan(candidate) < prototypeCellSpan(previous);
        const corroborated = previous.stretch !== candidate.stretch || previous.prototype !== candidate.prototype;
        if (finer) {
          previous.source = candidate.source;
          previous.sfx = candidate.sfx;
          previous.weights = candidate.weights;
          previous.prototype = candidate.prototype;
          previous.stretch = candidate.stretch;
        }
        previous.score = Math.max(previous.score, candidate.score);
        if (corroborated) previous.corroborated = true;
      } else if (previous.inverse && !candidate.inverse) {
        previous.source = candidate.source;
        previous.score = Math.max(previous.score, candidate.score);
        previous.sfx = candidate.sfx;
        previous.weights = candidate.weights;
        previous.prototype = candidate.prototype;
        previous.stretch = candidate.stretch;
        previous.inverse = false;
        previous.corroborated = false;
      }
    } else {
      kept.push({ ...candidate });
    }
  }
  return kept;
}

export async function zoomSceneEffect(
  image: OffscreenCanvas,
  source: PixelBox,
): Promise<SceneCandidate | undefined> {
  if (!initialized) return undefined;
  const w = source.right - source.left, h = source.bottom - source.top;
  const cropWidth = Math.min(image.width, Math.max(192, Math.round(w * 3)));
  const cropHeight = Math.min(image.height, Math.max(192, Math.round(h * 2.55)));
  const left = Math.max(0, Math.min(image.width - cropWidth, Math.round((source.left + source.right - cropWidth) / 2)));
  const top = Math.max(0, Math.min(image.height - cropHeight, Math.round((source.top + source.bottom - cropHeight) / 2)));
  return (await scanView(() => {}, image, false, { left, top, cropWidth, cropHeight, side: 640 })).find(
    candidate => candidate.sfx && candidate.score >= 0.36 && sceneOverlap(candidate.source, source) >= 0.42,
  );
}

export function directionalMaskBounds(
  source: PixelBox,
  imageWidth: number,
  imageHeight: number,
  grow: number,
): { seedBounds: PixelBox; finalBounds: PixelBox } {
  const sw = source.right - source.left;
  const sh = source.bottom - source.top;
  let seedBounds: PixelBox;
  if (sh > sw * 1.25) {
    const endReach = Math.min(8, Math.round(sw * 0.25));
    seedBounds = asPixelBox({
      left: Math.max(0, source.left),
      top: Math.max(0, source.top - endReach),
      right: Math.min(imageWidth, source.right),
      bottom: Math.min(imageHeight, source.bottom + endReach),
    });
  } else if (sw > sh * 1.25) {
    const endReach = Math.min(8, Math.round(sh * 0.25));
    seedBounds = asPixelBox({
      left: Math.max(0, source.left - endReach),
      top: Math.max(0, source.top),
      right: Math.min(imageWidth, source.right + endReach),
      bottom: Math.min(imageHeight, source.bottom),
    });
  } else {
    seedBounds = asPixelBox({
      left: Math.max(0, source.left - 2),
      top: Math.max(0, source.top - 2),
      right: Math.min(imageWidth, source.right + 2),
      bottom: Math.min(imageHeight, source.bottom + 2),
    });
  }
  const finalBounds = asPixelBox({
    left: Math.max(0, seedBounds.left - grow),
    top: Math.max(0, seedBounds.top - grow),
    right: Math.min(imageWidth, seedBounds.right + grow),
    bottom: Math.min(imageHeight, seedBounds.bottom + grow),
  });
  return { seedBounds, finalBounds };
}

export function pruneWeakPrototypeComponents(samples: Float32Array, w: number, h: number): Uint8Array {
  const total = w * h;
  if (!total || samples.length < total) return new Uint8Array(total);
  const core = requireEditorCore();
  const ptr = core.prepare_model_output(total);
  wasmF32(core, ptr, total).set(samples.subarray(0, total));
  const activePtr = core.prune_weak_prototype_components(w, h);
  return activePtr ? wasmU8Copy(core, activePtr, total) : new Uint8Array(total);
}

export function sceneRegionMask(
  { source, prototype, weights }: SceneCandidate,
  imageWidth: number,
  imageHeight: number,
): SceneRegionMask | null {
  const { width, height, data, sx, sy, x, y, left: originX, top: originY, side } = prototype;
  const stepX = side / width, stepY = side / height;
  const padding = 1;
  const x0 = Math.max(0, Math.floor(((source.left - originX) * sx + x) / stepX) - padding);
  const x1 = Math.min(width, Math.ceil(((source.right - originX) * sx + x) / stepX) + padding);
  const y0 = Math.max(0, Math.floor(((source.top - originY) * sy + y) / stepY) - padding);
  const y1 = Math.min(height, Math.ceil(((source.bottom - originY) * sy + y) / stepY) + padding);
  const w = x1 - x0, h = y1 - y0;
  const samples = new Float32Array(w * h);
  const plane = width * height;
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      const index = (y0 + r) * width + x0 + c;
      let total = 0;
      for (let k = 0; k < weights.length; k++) total += data[plane * k + index] * weights[k];
      samples[r * w + c] = total;
    }
  }
  const active = pruneWeakPrototypeComponents(samples, w, h);
  const mask = new OffscreenCanvas(w, h);
  const context = requireOffscreen2d(mask);
  const pixels = context.createImageData(w, h);
  let ink = 0;
  for (let i = 0; i < samples.length; i++) {
    if (!active[i]) continue;
    pixels.data[i * 4 + 3] = 255;
    ink++;
  }
  if (ink < 3) return null;
  context.putImageData(pixels, 0, 0);

  const left = originX + (x0 * stepX - x) / sx;
  const top = originY + (y0 * stepY - y) / sy;
  const maskWidth = (w * stepX) / sx;
  const maskHeight = (h * stepY) / sy;
  const GROW = 3;
  const { seedBounds, finalBounds: box } = directionalMaskBounds(source, imageWidth, imageHeight, GROW);
  const bw = box.right - box.left;
  const bh = box.bottom - box.top;
  if (bw <= 0 || bh <= 0) return null;

  const seedCanvas = new OffscreenCanvas(bw, bh);
  const seedCtx = requireOffscreen2d(seedCanvas, { willReadFrequently: true });
  seedCtx.drawImage(mask, left - box.left, top - box.top, maskWidth, maskHeight);
  const seedImage = seedCtx.getImageData(0, 0, bw, bh);
  const seed = new Uint8Array(bw * bh);
  let seedCount = 0;
  for (let row = 0; row < bh; row++) {
    const py = box.top + row;
    const inY = py >= seedBounds.top && py < seedBounds.bottom;
    for (let col = 0; col < bw; col++) {
      const px = box.left + col;
      const i = row * bw + col;
      const active = inY && px >= seedBounds.left && px < seedBounds.right && seedImage.data[i * 4 + 3] >= 128;
      if (active) {
        seed[i] = 1;
        seedCount++;
        seedImage.data[i * 4 + 3] = 255;
      } else {
        seedImage.data[i * 4 + 3] = 0;
      }
    }
  }
  if (seedCount < 4) return null;
  seedCtx.putImageData(seedImage, 0, 0);

  const expanded = new OffscreenCanvas(bw, bh);
  const expCtx = requireOffscreen2d(expanded, { willReadFrequently: true });
  const nativeData = expCtx.createImageData(bw, bh);
  // Separable Koharu-style GROW = 3 px L-inf dilation at native page resolution within directional bounds.
  const core = requireEditorCore();
  wasmU8(core, core.prepare_image_mask(bw * bh), seed.length).set(seed);
  const dilatedPtr = core.dilate_scene_seed(bw, bh, GROW);
  if (dilatedPtr) nativeData.data.set(wasmU8(core, dilatedPtr, nativeData.data.length));
  expCtx.putImageData(nativeData, 0, 0);

  return {
    source,
    box,
    readMask: target => target.drawImage(seedCanvas, box.left, box.top),
    drawMask: target => target.drawImage(expanded, box.left, box.top),
  };
}
