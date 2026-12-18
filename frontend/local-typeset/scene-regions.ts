import { Tensor } from 'onnxruntime-web';
import { requireOffscreen2d } from '../types/dom.js';
import { asPixelBox, type DrawMask, type PixelBox, type ProgressCallback } from '../types/domain.js';
import { type EditorCoreExports, wasmClampedCopy, wasmF32, wasmF64, wasmU8 } from '../types/wasm.js';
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

// Reading the model's output and building masks happens in
// lilyzono_pipeline::scene; this file runs the model and draws.

const output = (core: EditorCoreExports, count: number): Float64Array => wasmF64(core, core.scene_output(), count);

const input = (core: EditorCoreExports, values: ArrayLike<number>): void => {
  wasmF64(core, core.prepare_scene_input(values.length), values.length).set(values);
};

const edges = ({ left, top, right, bottom }: PixelBox): number[] => [left, top, right, bottom];

/** Share of `source` that `other` covers. */
export const sceneCoverage = (source: PixelBox, other: PixelBox): number =>
  requireEditorCore().scene_coverage(source.left, source.top, source.right, source.bottom, other.left, other.top, other.right, other.bottom);

/** Intersection over union. */
export const sceneOverlap = (a: PixelBox, b: PixelBox): number =>
  requireEditorCore().scene_overlap(a.left, a.top, a.right, a.bottom, b.left, b.top, b.right, b.bottom);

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
  const core = requireEditorCore();
  core.scene_view(cropWidth, cropHeight, side, stretch);
  const [x, y, width, height, sx, sy] = output(core, 6);
  context.fillStyle = '#727272';
  context.fillRect(0, 0, side, side);
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, left, top, cropWidth, cropHeight, x, y, width, height);
  const { data } = context.getImageData(0, 0, side, side);
  const plane = side * side;
  wasmU8(core, core.prepare_rgba(plane), data.length).set(data);
  const { rgb } = tensors(core, side, plane);
  return {
    input: new Tensor('float32', rgb, [1, 3, side, side]),
    x,
    y,
    left,
    top,
    side,
    sx,
    sy,
  };
}

function proposals(
  { dims, data }: SceneTensor,
  view: SceneView,
  width: number,
  height: number,
): Array<{ source: PixelBox; score: number; sfx: boolean; weights: Float32Array }> {
  const [batch, channels, anchors] = dims;
  const core = requireEditorCore();
  const values = data as Float32Array;
  wasmF32(core, core.prepare_scene_model_output(values.length), values.length).set(values);
  const count = batch === 1
    ? core.scene_proposals(channels, anchors, view.x, view.y, view.left, view.top, view.side, view.sx, view.sy, width, height)
    : -1;
  if (count < 0) throw new Error('Đầu ra phân vùng chữ cảnh không hợp lệ.');
  const found = output(core, count * 38);
  return Array.from({ length: count }, (_, i) => {
    const at = i * 38;
    return {
      source: asPixelBox({ left: found[at], top: found[at + 1], right: found[at + 2], bottom: found[at + 3] }),
      score: found[at + 4],
      sfx: found[at + 5] === 1,
      weights: Float32Array.from(found.subarray(at + 6, at + 38)),
    };
  });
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
  const core = requireEditorCore();
  input(core, candidates.flatMap(({ source }) => edges(source)));
  return Array.from(output(core, core.scene_clear_of_seam(slice.left, slice.width, imageWidth)), i => candidates[i]);
}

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

  const core = requireEditorCore();
  const prototypes: ScenePrototype[] = [];
  input(core, full.flatMap(({ source, score, inverse, stretch, prototype }) => {
    if (!prototypes.includes(prototype)) prototypes.push(prototype);
    return [...edges(source), score, inverse ? 1 : 0, stretch ? 1 : 0, prototypes.indexOf(prototype), (prototype.side / prototype.width) / prototype.sx];
  }));
  const count = core.scene_join();
  const joined = output(core, count * 4);
  return Array.from({ length: count }, (_, i) => ({
    ...full[joined[i * 4]],
    score: joined[i * 4 + 1],
    inverse: joined[i * 4 + 2] === 1,
    corroborated: joined[i * 4 + 3] === 1,
  }));
}

export async function zoomSceneEffect(
  image: OffscreenCanvas,
  source: PixelBox,
): Promise<SceneCandidate | undefined> {
  if (!initialized) return undefined;
  const core = requireEditorCore();
  core.scene_zoom_crop(source.left, source.top, source.right, source.bottom, image.width, image.height);
  const [left, top, cropWidth, cropHeight] = output(core, 4);
  const found = await scanView(() => {}, image, false, { left, top, cropWidth, cropHeight, side: 640 });
  input(core, found.flatMap(candidate => [...edges(candidate.source), candidate.score, candidate.sfx ? 1 : 0]));
  return found[core.scene_zoom_match(source.left, source.top, source.right, source.bottom)];
}

// The core keeps the prototypes of the last scan a mask was read from.
let residentPrototype: { core: EditorCoreExports; data: Float32Array } | undefined;

export function sceneRegionMask(
  { source, prototype, weights }: SceneCandidate,
  imageWidth: number,
  imageHeight: number,
): SceneRegionMask | null {
  const { width, height, data, sx, sy, x, y, left: originX, top: originY, side } = prototype;
  const core = requireEditorCore();
  if (residentPrototype?.core !== core || residentPrototype.data !== data) {
    wasmF32(core, core.prepare_scene_prototype(width, height), data.length).set(data);
    residentPrototype = { core, data };
  }
  wasmF32(core, core.prepare_scene_weights(), weights.length).set(weights);
  const found = core.scene_mask(source.left, source.top, source.right, source.bottom, imageWidth, imageHeight, x, y, originX, originY, side, sx, sy);
  if (!found) return null;
  const [w, h, left, top, maskWidth, maskHeight, ...bounds] = output(core, 10);
  const mask = new OffscreenCanvas(w, h);
  requireOffscreen2d(mask).putImageData(new ImageData(wasmClampedCopy(core, found, w * h * 4), w, h), 0, 0);
  const box = asPixelBox({ left: bounds[0], top: bounds[1], right: bounds[2], bottom: bounds[3] });
  const bw = box.right - box.left;
  const bh = box.bottom - box.top;

  const seedCanvas = new OffscreenCanvas(bw, bh);
  const seedCtx = requireOffscreen2d(seedCanvas, { willReadFrequently: true });
  seedCtx.drawImage(mask, left - box.left, top - box.top, maskWidth, maskHeight);
  const seedImage = seedCtx.getImageData(0, 0, bw, bh);
  wasmU8(core, core.prepare_scene_seed(), seedImage.data.length).set(seedImage.data);
  const seeded = core.scene_seed(3);
  if (!seeded) return null;
  seedImage.data.set(wasmU8(core, seeded, seedImage.data.length));
  seedCtx.putImageData(seedImage, 0, 0);

  const expanded = new OffscreenCanvas(bw, bh);
  requireOffscreen2d(expanded).putImageData(new ImageData(wasmClampedCopy(core, core.scene_expanded(), bw * bh * 4), bw, bh), 0, 0);

  return {
    source,
    box,
    readMask: target => target.drawImage(seedCanvas, box.left, box.top),
    drawMask: target => target.drawImage(expanded, box.left, box.top),
  };
}
