import { requireOffscreen2d } from '../types/dom.js';
import {
  asPixelBox,
  type CleanupBudget,
  type CleanupGroup,
  type CleanupRegionInput,
  type DialogueKind,
  type DrawMask,
  type PixelBox,
  type ProgressCallback,
} from '../types/domain.js';
import { wasmU8, wasmU8Copy } from '../types/wasm.js';
import { isolatedSceneInk, segmentGlyphCrops } from './automatic-mask.js';
import { maskForGroup } from './cleanup-boundaries.js';
import { CLEANUP_REVIEW_LIMIT } from './cleanup-limit.js';
import { estimateGlyphTime } from './glyph-inference.js';
import { editorCore, uploadPixels } from './imaging.js';
import { sampleAround } from './paper-sample.js';
import { requireEditorCore } from './wasm.js';

const MAX_CROP = 384;
const MAX_CROPS = 4;

export function cleanupBudget(startedAt?: number): CleanupBudget | null {
  if (!Number.isFinite(startedAt)) return null;
  const deadline = (startedAt as number) + CLEANUP_REVIEW_LIMIT;
  let perPixel = 0.03;
  return {
    allows: milliseconds => Date.now() + milliseconds + 650 < deadline,
    redrawTime: area => Math.max(650, area * perPixel * 1.35),
    record: (area, ms) => {
      perPixel = Math.max(0.007, perPixel * 0.55 + (0.45 * ms) / area);
    },
  };
}

export function regionPixels(
  context: OffscreenCanvasRenderingContext2D,
  { left, top, right, bottom }: PixelBox,
): Uint8ClampedArray {
  return context.getImageData(left, top, right - left, bottom - top).data;
}

export function rasterMask(box: PixelBox, draw: DrawMask): ImageData {
  const context = requireOffscreen2d(
    new OffscreenCanvas(box.right - box.left, box.bottom - box.top),
    { willReadFrequently: true },
  );
  context.translate(-box.left, -box.top);
  draw(context);
  return context.getImageData(0, 0, context.canvas.width, context.canvas.height);
}

// Score a proposed reconstruction against visible neighboring pixels, never
// against the hidden lettering. Smooth neighbors provide the strongest cue.
export function seamError(
  original: Uint8ClampedArray,
  painted: Uint8ClampedArray,
  mask: Uint8ClampedArray,
  width: number,
  height: number,
): number {
  const area = width * height;
  const len = area * 4;
  if (width < 5 || height < 5 || original.length !== len || painted.length !== len || mask.length !== len) {
    return 0;
  }
  const core = requireEditorCore();
  const rgbaPtr = core.prepare_rgba(area * 2);
  wasmU8(core, rgbaPtr, len).set(original);
  wasmU8(core, rgbaPtr + len, len).set(painted);
  wasmU8(core, core.prepare_image_mask(area), len).set(mask);
  return core.seam_error(width, height);
}

// Retained high-contrast strokes close to a first-pass mask are worth an
// original-scale second look. Thick continuous tones fail the ridge test.
export function retainedInk(
  original: Uint8ClampedArray,
  current: Uint8ClampedArray,
  previous: Uint8ClampedArray,
  width: number,
  height: number,
  skipped?: boolean,
): { map: Uint8Array; count: number } {
  const area = width * height;
  const len = area * 4;
  if (width <= 10 || height <= 10 || original.length !== len || current.length !== len || previous.length !== len) {
    return { map: new Uint8Array(area), count: 0 };
  }
  const core = requireEditorCore();
  const rgbaPtr = core.prepare_rgba(area * 2);
  wasmU8(core, rgbaPtr, len).set(original);
  wasmU8(core, rgbaPtr + len, len).set(current);
  wasmU8(core, core.prepare_image_mask(area), len).set(previous);
  const count = core.retained_ink(width, height, Boolean(skipped));
  return { map: wasmU8Copy(core, core.image_mask_ptr(), area), count };
}

export function confirmedMask(
  image: ImageData,
  evidence: Uint8Array,
  support: Uint8ClampedArray | undefined,
  box: PixelBox,
): { confirmed: number; seeds: Uint8Array; drawMask: DrawMask } | null {
  const { data, width, height } = image;
  const area = width * height;
  const len = area * 4;
  if (
    width <= 0 ||
    height <= 0 ||
    data.length !== len ||
    evidence.length !== area ||
    (support && support.length !== len)
  ) {
    return null;
  }
  const core = requireEditorCore();
  const rgbaPtr = core.prepare_rgba(support ? area * 2 : area);
  if (!rgbaPtr) return null;
  wasmU8(core, rgbaPtr, len).set(data);
  if (support) wasmU8(core, rgbaPtr + len, len).set(support);
  const maskPtr = core.prepare_mask_bytes(area);
  wasmU8(core, maskPtr, area).set(evidence);
  const confirmed = core.confirmed_mask(width, height, Boolean(support));
  if (confirmed < 12) return null;
  data.set(wasmU8(core, core.image_rgba_ptr(), len));
  const seeds = wasmU8Copy(core, core.image_mask_ptr(), area);
  const canvas = new OffscreenCanvas(width, height);
  requireOffscreen2d(canvas).putImageData(image, 0, 0);
  return { confirmed, seeds, drawMask: target => target.drawImage(canvas, box.left, box.top) };
}

export function residualImproved(
  before: Uint8ClampedArray,
  after: Uint8ClampedArray,
  seeds: Uint8Array,
  confirmed: number,
): boolean {
  const len = seeds.length;
  if (!len || before.length !== len * 4 || after.length !== len * 4) return false;
  const core = requireEditorCore();
  wasmU8(core, core.cleanup_prepare_rgba(len), before.length).set(before);
  wasmU8(core, core.cleanup_prepare_alt_rgba(len), after.length).set(after);
  wasmU8(core, core.cleanup_prepare_bytes(len), seeds.length).set(seeds);
  return Boolean(core.cleanup_residual_improved(len, confirmed));
}

// The second look can expose plain paper that the first run couldn't safely
// classify. This also handles fragmented glyph edges too small for the model.
export async function reviewWhitePaper(
  output: OffscreenCanvasRenderingContext2D,
  groups: ReadonlyArray<CleanupGroup>,
  index: number,
  box: PixelBox,
  evidence: Uint8Array,
): Promise<DrawMask | null> {
  const source = groups[index].source;
  const { x, y, pixels, bounds } = sampleAround(output, source);
  const core = await uploadPixels(pixels.data);
  const address = core.white_balloon_fill(pixels.width, pixels.height, ...bounds, false);
  if (!address) return null;
  pixels.data.set(wasmU8(core, address, pixels.data.length));
  const patch = new OffscreenCanvas(pixels.width, pixels.height);
  requireOffscreen2d(patch).putImageData(pixels, 0, 0);
  const eligible = maskForGroup(groups, index, box, target => target.drawImage(patch, x, y));
  const raster = rasterMask(box, eligible);
  const before = regionPixels(output, box);
  const len = evidence.length;
  if (!len || before.length !== len * 4 || raster.data.length !== len * 4) return null;
  wasmU8(core, core.cleanup_prepare_rgba(len), before.length).set(before);
  wasmU8(core, core.cleanup_prepare_alt_rgba(len), raster.data.length).set(raster.data);
  wasmU8(core, core.cleanup_prepare_bytes(len), len).set(evidence);
  if (!core.cleanup_white_paper_covered(len)) return null;
  const accepted = new OffscreenCanvas(raster.width, raster.height);
  requireOffscreen2d(accepted).putImageData(raster, 0, 0);
  return target => target.drawImage(accepted, box.left, box.top);
}

export interface ResidualCandidate {
  index: number;
  box: PixelBox;
  map: Uint8Array;
  count: number;
  support?: Uint8ClampedArray;
  failed: boolean;
  kind: DialogueKind;
  panel?: PixelBox | null;
  confirmed: number;
  seeds: Uint8Array;
  drawMask: DrawMask;
}

export async function reviewResiduals({
  original,
  output,
  layer,
  entries,
  groups,
  skipped,
  modelGroups,
  protectedGroups,
  budget,
  progress,
}: {
  original: OffscreenCanvasRenderingContext2D;
  output: OffscreenCanvasRenderingContext2D;
  layer: OffscreenCanvasRenderingContext2D;
  entries: ReadonlyArray<CleanupRegionInput>;
  groups: ReadonlyArray<CleanupGroup>;
  skipped: ReadonlyArray<number>;
  modelGroups: Set<number>;
  protectedGroups: Set<number>;
  budget: CleanupBudget;
  progress: ProgressCallback;
}): Promise<ResidualCandidate[]> {
  await editorCore();
  const estimate = estimateGlyphTime();
  // Avoid cold loading for an optional second pass. Verified paper can be
  // repaired even when there is only time for the pixel-based check.
  const canSegment = (): boolean => estimate !== undefined && budget.allows(estimate * 1.35 + 2_500);
  const { width, height } = original.canvas;
  const possible: Array<{
    index: number;
    box: PixelBox;
    map: Uint8Array;
    count: number;
    support?: Uint8ClampedArray;
    failed: boolean;
    kind: DialogueKind;
    panel?: PixelBox | null;
  }> = [];
  const missed = new Set(skipped);
  for (const [index, entry] of entries.entries()) {
    if (!budget.allows(850)) break;
    if (!entry.kind || entry.polygon || protectedGroups.has(index)) continue;
    const { source } = groups[index];
    const box = asPixelBox({
      left: Math.max(0, source.left - 9),
      top: Math.max(0, source.top - 9),
      right: Math.min(width, source.right + 9),
      bottom: Math.min(height, source.bottom + 9),
    });
    const w = box.right - box.left, h = box.bottom - box.top;
    if (Math.min(w, h) < 20 || Math.max(w, h) > MAX_CROP) continue;
    const previous = regionPixels(layer, box);
    const failed = missed.has(index);
    if (!failed && !previous.some((value, i) => i % 4 === 3 && value >= 128)) continue;
    const { map, count } = retainedInk(
      regionPixels(original, box),
      regionPixels(output, box),
      previous,
      w,
      h,
      failed,
    );
    if (count < 12) continue;
    if (!failed) {
      const paper = await reviewWhitePaper(output, groups, index, box, map);
      if (paper) {
        paper(layer);
        paper(output);
        progress(`Đã xóa thêm nét còn sót trên nền trắng ở vùng ${index + 1}.`);
        continue;
      }
    }
    if (!canSegment() || (!failed && !modelGroups.has(index))) continue;
    // A skipped region also needs independent stroke evidence. A failed
    // detector proposal alone does not authorize drawing over neighboring art.
    let support: Uint8ClampedArray | undefined;
    if (failed) {
      const ink =
        (await isolatedSceneInk(output, box, entry.kind)) ||
        (await isolatedSceneInk(output, box, 'outlined'));
      if (!ink) continue;
      support = rasterMask(box, ink).data;
    }
    possible.push({
      index,
      box,
      map,
      count,
      support,
      failed,
      kind: entry.kind,
      panel: groups[index].panel,
    });
  }
  const selected = possible.sort((a, b) => b.count - a.count).slice(0, MAX_CROPS);
  if (!selected.length || !canSegment()) return [];
  progress('Đang rà lại nét chữ còn sót ở độ phân giải gốc…');
  const predictions = await segmentGlyphCrops(output.canvas, selected.map(item => item.box), () => {});
  return selected.flatMap((item, i) => {
    const draw = predictions[i](item.kind);
    if (!draw) return [];
    const mask = rasterMask(item.box, maskForGroup(groups, item.index, item.box, draw));
    const confirmed = confirmedMask(mask, item.map, item.support, item.box);
    if (!confirmed) return [];
    return [{ ...item, ...confirmed }];
  });
}
