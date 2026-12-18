import { Tensor } from 'onnxruntime-web';
import { requireOffscreen2d } from '../types/dom.js';
import { asPixelBox, type DrawMask, type PixelBox, type ProgressCallback } from '../types/domain.js';
import { wasmF32, wasmF64, wasmU8, wasmU8Copy } from '../types/wasm.js';
import { CleanupJsonOp } from '../types/wasm-cleanup.js';
import { editorCore, tensors } from './imaging.js';
import { predictScene, type ScenePrediction, type SceneTensor } from './scene-inference.js';
import { spreadSlices } from './spread-split.js';
import { pageJson, requireEditorCore } from './wasm.js';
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

export const sceneCoverage = (source: PixelBox, other: PixelBox): number =>
  requireEditorCore().cleanup_scene_coverage(
    source.left,
    source.top,
    source.right,
    source.bottom,
    other.left,
    other.top,
    other.right,
    other.bottom,
  );

export function sceneOverlap(a: PixelBox, b: PixelBox): number {
  return requireEditorCore().cleanup_scene_overlap(
    a.left,
    a.top,
    a.right,
    a.bottom,
    b.left,
    b.top,
    b.right,
    b.bottom,
  );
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
  const core = requireEditorCore();
  wasmF32(core, core.cleanup_prepare_f32(data.length), data.length).set(data);
  const count = core.cleanup_decode_scene_proposals(
    anchors,
    view.x,
    view.y,
    view.left,
    view.top,
    view.sx,
    view.sy,
    width,
    height,
  );
  if (!count) return [];
  const meta = wasmF64(core, core.cleanup_f64_ptr(), count * 6);
  const weights = wasmF32(core, core.cleanup_f32_ptr(), count * 32);
  return Array.from({ length: count }, (_, i) => ({
    source: asPixelBox({
      left: meta[i * 6],
      top: meta[i * 6 + 1],
      right: meta[i * 6 + 2],
      bottom: meta[i * 6 + 3],
    }),
    score: meta[i * 6 + 4],
    sfx: meta[i * 6 + 5] !== 0,
    weights: weights.slice(i * 32, (i + 1) * 32),
  }));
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

  const protoIds = new Map<ScenePrototype, number>();
  const protoIdOf = (proto: ScenePrototype): number => {
    let id = protoIds.get(proto);
    if (id === undefined) {
      id = protoIds.size;
      protoIds.set(proto, id);
    }
    return id;
  };
  const merged = pageJson(requireEditorCore(), CleanupJsonOp.MERGE_SCENE_CANDIDATES, {
    candidates: full.map(c => ({
      source: c.source,
      score: c.score,
      cellSpan: prototypeCellSpan(c),
      stretch: c.stretch,
      protoId: protoIdOf(c.prototype),
      inverse: c.inverse,
    })),
  });
  return merged.map(item => ({
    ...full[item.weightIndex],
    score: item.score,
    corroborated: item.corroborated || undefined,
    inverse: item.inverse,
  }));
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
  const core = requireEditorCore();
  const ptr = core.cleanup_directional_mask_bounds(
    source.left,
    source.top,
    source.right,
    source.bottom,
    imageWidth,
    imageHeight,
    grow,
  );
  const b = wasmF64(core, ptr, 8);
  return {
    seedBounds: asPixelBox({ left: b[0], top: b[1], right: b[2], bottom: b[3] }),
    finalBounds: asPixelBox({ left: b[4], top: b[5], right: b[6], bottom: b[7] }),
  };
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
  const core = requireEditorCore();
  wasmF32(core, core.cleanup_prepare_f32(data.length), data.length).set(data);
  wasmF32(core, core.cleanup_prepare_f32_alt(weights.length), weights.length).set(weights);
  const samplesPtr = core.cleanup_project_prototype_samples(width, height, weights.length, x0, y0, x1, y1);
  if (!samplesPtr) return null;
  const samples = wasmF32(core, samplesPtr, w * h).slice();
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
  wasmU8(core, core.cleanup_prepare_rgba(bw * bh), seedImage.data.length).set(seedImage.data);
  const seedPtr = core.cleanup_build_scene_seed(
    bw,
    bh,
    box.left,
    box.top,
    seedBounds.left,
    seedBounds.top,
    seedBounds.right,
    seedBounds.bottom,
  );
  if (!seedPtr) return null;
  seedImage.data.set(wasmU8(core, core.cleanup_rgba_ptr(), seedImage.data.length));
  const seed = wasmU8Copy(core, seedPtr, bw * bh);
  seedCtx.putImageData(seedImage, 0, 0);

  const expanded = new OffscreenCanvas(bw, bh);
  const expCtx = requireOffscreen2d(expanded, { willReadFrequently: true });
  const nativeData = expCtx.createImageData(bw, bh);
  // Separable Koharu-style GROW = 3 px L-inf dilation at native page resolution within directional bounds.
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
