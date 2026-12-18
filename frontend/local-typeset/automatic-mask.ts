import { requireOffscreen2d } from '../types/dom.js';
import {
  asPixelBox,
  type DialogueKind,
  type DrawMask,
  type PixelBox,
  type ProgressCallback,
} from '../types/domain.js';
import { type EditorCoreExports, wasmClampedCopy, wasmF32, wasmF64, wasmU32, wasmU8 } from '../types/wasm.js';
import { planVerticalUnetTiles } from './mask-ops.js';
import { predictGlyphs } from './glyph-inference.js';
import { editorCore, tensors, uploadPixels } from './imaging.js';
import { requireEditorCore } from './wasm.js';

const SIDE = 1024;
const AREA = SIDE * SIDE;

export type PrintedInkKind = DialogueKind | 'beside-outline' | 'outlined' | 'repeated';

export interface GlyphSegmentation {
  canvas: OffscreenCanvas;
  rgba: Uint8ClampedArray<ArrayBuffer>;
  seeds: Uint8ClampedArray<ArrayBuffer>;
  source: Uint8ClampedArray<ArrayBuffer>;
  sourceStride?: number;
  core: EditorCoreExports;
  blocks?: Float32Array;
  sx: number;
  sy: number;
}

export interface GlyphMaskRegion {
  source: PixelBox;
  box: PixelBox;
  drawMask: DrawMask;
  readMask?: DrawMask;
}

export interface UnclaimedGlyphCandidate {
  source: PixelBox;
  box: PixelBox;
  drawMask: DrawMask;
  parts: UnclaimedGlyphCandidate[];
}

export interface GlyphBlockProposal {
  source: PixelBox;
  score: number;
}

// Reading the glyph mask happens in lilyzono_pipeline::cleanup::glyphs; this
// file runs the model, moves masks across the WASM boundary and draws them.

/** Halo in px kept around glyphs `span` px across. */
export const glyphRim = (span: number): number => requireEditorCore().glyph_rim(span);

const output = (core: EditorCoreExports, count: number): Float64Array => wasmF64(core, core.glyph_output(), count);

const boxesOut = (core: EditorCoreExports, count: number, at = 0): PixelBox[] => {
  const values = output(core, at + count * 4);
  return Array.from({ length: count }, (_, i) => {
    const k = at + i * 4;
    return asPixelBox({ left: values[k], top: values[k + 1], right: values[k + 2], bottom: values[k + 3] });
  });
};

const boxesIn = (core: EditorCoreExports, boxes: ReadonlyArray<PixelBox>): void => {
  const input = wasmF64(core, core.prepare_glyph_boxes(boxes.length), boxes.length * 4);
  boxes.forEach((box, i) => input.set([box.left, box.top, box.right, box.bottom], i * 4));
};

// The core keeps the last glyph mask it was given; masks are not changed
// after segmentation, so the same array is copied in only once.
let residentMask: { core: EditorCoreExports; rgba: Uint8ClampedArray } | undefined;

function useGlyphMask(core: EditorCoreExports, rgba: Uint8ClampedArray, width: number, height: number): void {
  if (residentMask?.core === core && residentMask.rgba === rgba) return;
  const length = width * height * 4;
  if (rgba.length < length) throw new Error('Kích thước mặt nạ chữ không khớp.');
  wasmU8(core, core.prepare_glyph_mask(width, height), length).set(rgba.subarray(0, length));
  residentMask = { core, rgba };
}

export async function isolatedSceneInk(
  context: OffscreenCanvasRenderingContext2D,
  box: PixelBox,
  printedKind?: PrintedInkKind,
): Promise<DrawMask | null> {
  const { left, top, right, bottom } = box;
  const width = right - left, height = bottom - top;
  if (width < 20 || height < 20 || width > 512 || height > 512) return null;
  const patch = context.getImageData(left, top, width, height);
  const core = await uploadPixels(patch.data);
  const modes: Record<string, number> = {
    dialogue: 1,
    'beside-outline': 2,
    outlined: 3,
    repeated: 4,
  };
  const ptr = printedKind
    ? core.printed_ink_mask(width, height, modes[printedKind] ?? 0)
    : core.isolated_scene_ink(width, height);
  if (!ptr) return null;
  patch.data.set(wasmU8(core, ptr, patch.data.length));
  const mask = new OffscreenCanvas(width, height);
  requireOffscreen2d(mask).putImageData(patch, 0, 0);
  return target => target.drawImage(mask, left, top);
}

export async function segmentGlyphs(
  image: ImageBitmap | OffscreenCanvas,
  progress: ProgressCallback,
  completeOutline = false,
): Promise<GlyphSegmentation> {
  await editorCore();
  const tiles = planVerticalUnetTiles(image.width, image.height, SIDE);
  if (tiles.length > 1) {
    const scale = Math.min(1, SIDE / Math.max(1, image.width));
    const outW = Math.max(1, Math.round(image.width * scale));
    const outH = Math.max(1, Math.round(image.height * scale));
    const outArea = outW * outH;
    const core = requireEditorCore();
    core.glyph_merge_begin(outW, outH);
    const fullCanvas = new OffscreenCanvas(outW, outH);
    const fullCtx = requireOffscreen2d(fullCanvas, { willReadFrequently: true });
    fullCtx.drawImage(image, 0, 0, outW, outH);
    const mergedSource = fullCtx.getImageData(0, 0, outW, outH).data;
    fullCanvas.width = fullCanvas.height = 0;
    const tileCanvas = new OffscreenCanvas(SIDE, SIDE);
    const tileCtx = requireOffscreen2d(tileCanvas, { willReadFrequently: true });
    let lastCore: EditorCoreExports | undefined;
    try {
      for (let ti = 0; ti < tiles.length; ti++) {
        const tile = tiles[ti];
        const tScale = Math.min(1, SIDE / Math.max(image.width, tile.height));
        const tW = Math.max(1, Math.round(image.width * tScale));
        const tH = Math.max(1, Math.round(tile.height * tScale));
        tileCtx.fillStyle = '#727272';
        tileCtx.fillRect(0, 0, SIDE, SIDE);
        tileCtx.drawImage(image, 0, tile.top, image.width, tile.height, 0, 0, tW, tH);
        const tSource = tileCtx.getImageData(0, 0, SIDE, SIDE).data;
        const tPixels = await uploadPixels(tSource);
        lastCore = tPixels;
        const { rgb } = tensors(tPixels, SIDE, AREA);
        const seg = await predictGlyphs(rgb, SIDE, progress, false);
        try {
          if (
            seg.dims.length !== 4 ||
            seg.dims[0] !== 1 ||
            seg.dims[1] !== 1 ||
            seg.dims[2] !== SIDE ||
            seg.dims[3] !== SIDE
          ) {
            throw new Error('Kích thước mặt nạ của model không hợp lệ.');
          }
          const ptr = tPixels.prepare_model_output(AREA);
          wasmF32(tPixels, ptr, AREA).set(seg.data);
          const mask = tPixels.glyph_mask(tW, tH, SIDE);
          const rgba = wasmClampedCopy(tPixels, mask, tW * tH * 4);
          const tileSeeds = completeOutline ? rgba.slice() : rgba;
          if (completeOutline) {
            const raw = tPixels.prepare_rgba(tW * tH);
            const selected = tPixels.prepare_image_mask(tW * tH);
            const rawInput = wasmU8(tPixels, raw, rgba.length);
            for (let y = 0; y < tH; y++) {
              rawInput.set(tSource.subarray(y * SIDE * 4, (y * SIDE + tW) * 4), y * tW * 4);
            }
            wasmU8(tPixels, selected, rgba.length).set(rgba);
            const grown = tPixels.complete_outlined_glyphs(tW, tH);
            rgba.set(wasmU8(tPixels, grown, rgba.length));
          }
          wasmU8(tPixels, tPixels.prepare_glyph_band(tW, tH), rgba.length).set(rgba);
          wasmU8(tPixels, tPixels.glyph_band_seeds(), rgba.length).set(tileSeeds);
          tPixels.glyph_merge_band(tile.top, tile.height, image.height);
        } finally {
          seg.dispose();
        }
      }
      const mergedRgba = wasmClampedCopy(core, core.glyph_merged(), outArea * 4);
      const mergedSeeds = wasmClampedCopy(core, core.glyph_merged_seeds(), outArea * 4);
      const canvas = new OffscreenCanvas(outW, outH);
      requireOffscreen2d(canvas).putImageData(new ImageData(mergedRgba, outW, outH), 0, 0);
      return {
        canvas,
        rgba: mergedRgba,
        seeds: mergedSeeds,
        source: mergedSource,
        sourceStride: outW,
        core: lastCore!,
        sx: outW / image.width,
        sy: outH / image.height,
      };
    } finally {
      tileCanvas.width = tileCanvas.height = 0;
    }
  }

  const scale = Math.min(1, SIDE / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const input = new OffscreenCanvas(SIDE, SIDE);
  const ctx = requireOffscreen2d(input, { willReadFrequently: true });
  ctx.fillStyle = '#727272';
  ctx.fillRect(0, 0, SIDE, SIDE);
  ctx.drawImage(image, 0, 0, width, height);
  const source = ctx.getImageData(0, 0, SIDE, SIDE).data;
  const pixels = await uploadPixels(source);
  const { rgb } = tensors(pixels, SIDE, AREA);
  const seg = await predictGlyphs(rgb, SIDE, progress, completeOutline);
  try {
    if (
      seg.dims.length !== 4 ||
      seg.dims[0] !== 1 ||
      seg.dims[1] !== 1 ||
      seg.dims[2] !== SIDE ||
      seg.dims[3] !== SIDE
    ) {
      throw new Error('Kích thước mặt nạ của model không hợp lệ.');
    }
    const ptr = pixels.prepare_model_output(AREA);
    wasmF32(pixels, ptr, AREA).set(seg.data);
    const mask = pixels.glyph_mask(width, height, SIDE);
    const rgba = wasmClampedCopy(pixels, mask, width * height * 4);
    const seeds = completeOutline ? rgba.slice() : rgba;
    if (completeOutline) {
      const raw = pixels.prepare_rgba(width * height);
      const selected = pixels.prepare_image_mask(width * height);
      const rawInput = wasmU8(pixels, raw, rgba.length);
      for (let y = 0; y < height; y++) {
        rawInput.set(source.subarray(y * SIDE * 4, (y * SIDE + width) * 4), y * width * 4);
      }
      wasmU8(pixels, selected, rgba.length).set(rgba);
      const grown = pixels.complete_outlined_glyphs(width, height);
      rgba.set(wasmU8(pixels, grown, rgba.length));
    }
    const canvas = new OffscreenCanvas(width, height);
    requireOffscreen2d(canvas).putImageData(new ImageData(rgba, width, height), 0, 0);
    return {
      canvas,
      rgba,
      seeds,
      source,
      core: pixels,
      blocks: seg.blocks?.slice(),
      sx: width / image.width,
      sy: height / image.height,
    };
  } finally {
    seg.dispose();
  }
}

export async function unclaimedGlyphs(
  segmentation: GlyphSegmentation,
  groups: ReadonlyArray<{ source: PixelBox }>,
  imageWidth: number,
  imageHeight: number,
): Promise<UnclaimedGlyphCandidate[]> {
  const { canvas, sx, sy } = segmentation;
  const { width, height } = canvas;
  const uncovered = new OffscreenCanvas(width, height);
  const context = requireOffscreen2d(uncovered, { willReadFrequently: true });
  context.drawImage(canvas, 0, 0);
  for (const { source } of groups) {
    const left = Math.floor(source.left * sx) - 2;
    const top = Math.floor(source.top * sy) - 2;
    context.clearRect(
      left,
      top,
      Math.ceil(source.right * sx) + 2 - left,
      Math.ceil(source.bottom * sy) + 2 - top,
    );
  }
  const rgba = context.getImageData(0, 0, width, height).data;
  const core = await uploadPixels(rgba);
  const address = core.unclaimed_glyph_groups(width, height);
  const [count] = wasmU32(core, address, 1);
  const boxes = wasmU32(core, address + 4, count * 4).slice();
  const mask: GlyphSegmentation = { ...segmentation, rgba, canvas: uncovered };
  const candidate = (
    [left, top, right, bottom]: Uint32Array | number[],
    split = false,
  ): UnclaimedGlyphCandidate | null => {
    core.glyph_candidate(left, top, right, bottom, split, sx, sy, imageWidth, imageHeight);
    const [source, box] = boxesOut(core, 2);
    const rim = output(core, 9)[8];
    const drawMask = glyphsInBox(mask, box, 'free_text', rim);
    return drawMask && { source, box, drawMask, parts: [] };
  };
  const found: UnclaimedGlyphCandidate[] = [];
  for (let i = 0; i < boxes.length; i += 4) {
    const bounds = boxes.subarray(i, i + 4);
    const group = candidate(bounds);
    if (!group) continue;
    useGlyphMask(core, rgba, width, height);
    group.parts = boxesOut(core, core.glyph_columns(bounds[0], bounds[1], bounds[2], bounds[3]))
      .map(({ left, top, right, bottom }) => candidate([left, top, right, bottom], true))
      .filter((part): part is UnclaimedGlyphCandidate => Boolean(part));
    found.push(group);
  }
  return found;
}

/**
 * Japanese text blocks the glyph model proposes that no `claimed` box covers,
 * best first and without near duplicates.
 */
export function detectedGlyphBlocks(
  segmentation: GlyphSegmentation,
  claimed: ReadonlyArray<PixelBox>,
  imageWidth: number,
  imageHeight: number,
  limit = 12,
): GlyphBlockProposal[] {
  const { blocks, sx, sy } = segmentation;
  if (!blocks || blocks.length % 7) return [];
  const core = requireEditorCore();
  wasmF32(core, core.prepare_glyph_blocks(blocks.length / 7), blocks.length).set(blocks);
  boxesIn(core, claimed);
  const count = core.glyph_block_proposals(sx, sy, imageWidth, imageHeight, limit);
  if (count < 0) throw new Error('Model chữ trả về khối văn bản không hợp lệ.');
  const values = output(core, count * 5);
  return Array.from({ length: count }, (_, i) => ({
    source: asPixelBox({ left: values[i * 5], top: values[i * 5 + 1], right: values[i * 5 + 2], bottom: values[i * 5 + 3] }),
    score: values[i * 5 + 4],
  }));
}

/** The first block overlapping `box` by at least 60 % of their union. */
export function matchingGlyphBlock(
  blocks: ReadonlyArray<GlyphBlockProposal>,
  box: PixelBox,
): GlyphBlockProposal | undefined {
  const core = requireEditorCore();
  boxesIn(core, blocks.map(({ source }) => source));
  return blocks[core.glyph_matching_block(box.left, box.top, box.right, box.bottom)];
}

export function glyphMaskRegion(
  segmentation: GlyphSegmentation,
  source: PixelBox,
  width: number,
  height: number,
  rim = 4,
): GlyphMaskRegion | null {
  const core = requireEditorCore();
  core.glyph_region_box(source.left, source.top, source.right, source.bottom, segmentation.sx, segmentation.sy, width, height, rim);
  const [box] = boxesOut(core, 1);
  const drawMask = glyphsInBox({ ...segmentation, rgba: segmentation.seeds }, box, 'free_text', rim);
  return drawMask && { source, box, drawMask };
}

/** The two to four lines of a wide caption, each as wide as `source`; none otherwise. */
export function horizontalGlyphLines(
  { canvas, rgba, sx, sy }: GlyphSegmentation,
  source: PixelBox,
): PixelBox[] {
  const core = requireEditorCore();
  useGlyphMask(core, rgba, canvas.width, canvas.height);
  return boxesOut(core, core.glyph_lines(source.left, source.top, source.right, source.bottom, sx, sy));
}

// Inspect up to four regions at the source scale in one model call.
export async function segmentGlyphCrops(
  image: OffscreenCanvas,
  boxes: ReadonlyArray<PixelBox>,
  progress: ProgressCallback,
): Promise<Array<(kind: DialogueKind) => DrawMask | null>> {
  const atlas = new OffscreenCanvas(SIDE, SIDE);
  const context = requireOffscreen2d(atlas);
  context.fillStyle = '#727272';
  context.fillRect(0, 0, SIDE, SIDE);
  const core = requireEditorCore();
  boxesIn(core, boxes);
  const slots = boxesOut(core, core.glyph_atlas_slots());
  boxes.forEach(({ left, top, right, bottom }, index) => {
    const { left: x, top: y } = slots[index];
    context.drawImage(image, left, top, right - left, bottom - top, x, y, right - left, bottom - top);
  });
  const segmentation = await segmentGlyphs(atlas, progress);
  return slots.map((slotBox, index) => kind => {
    const draw = glyphsInBox(segmentation, slotBox, kind);
    if (!draw) return null;
    return target => {
      target.save();
      target.translate(boxes[index].left - slotBox.left, boxes[index].top - slotBox.top);
      draw(target);
      target.restore();
    };
  });
}

export async function refineCaptionMask(
  image: OffscreenCanvas,
  region: GlyphMaskRegion,
  progress: ProgressCallback,
): Promise<GlyphMaskRegion> {
  const { box, source } = region;
  const core = requireEditorCore();
  const crops = boxesOut(core, core.glyph_caption_crops(box.left, box.top, box.right, box.bottom, image.width, image.height));
  if (!crops.length) return region;
  progress('Đang rà lại chữ đè trên nền ở độ phân giải gốc…');
  const draws = (await segmentGlyphCrops(image, crops, progress))
    .map(make => make('free_text'))
    .filter((draw): draw is DrawMask => Boolean(draw));
  if (!draws.length) return region;
  return {
    ...region,
    drawMask(target) {
      region.drawMask(target);
      target.save();
      target.beginPath();
      target.rect(source.left, source.top, source.right - source.left, source.bottom - source.top);
      target.clip();
      for (const draw of draws) draw(target);
      target.restore();
    },
  };
}

function sceneMask(
  segmentation: GlyphSegmentation,
  x: number,
  y: number,
  width: number,
  height: number,
  coreRim: number,
  haloRim: number,
): OffscreenCanvas | null {
  const { canvas, rgba, source, core } = segmentation;
  const srcStride = segmentation.sourceStride ?? SIDE;
  if (width <= 0 || height <= 0 || source.length < ((y + height - 1) * srcStride + x + width) * 4) {
    return null;
  }
  const area = width * height;
  const raw = core.prepare_rgba(area);
  const selected = core.prepare_image_mask(area);
  const image = wasmU8(core, raw, area * 4);
  const mask = wasmU8(core, selected, area * 4);
  for (let row = 0; row < height; row++) {
    const imageStart = ((y + row) * srcStride + x) * 4;
    const maskStart = ((y + row) * canvas.width + x) * 4;
    image.set(source.subarray(imageStart, imageStart + width * 4), row * width * 4);
    mask.set(rgba.subarray(maskStart, maskStart + width * 4), row * width * 4);
  }
  const result = core.tight_scene_mask(width, height, coreRim, haloRim);
  if (!result) return null;
  const alpha = wasmClampedCopy(core, result, area * 4);
  const protectedMask = new OffscreenCanvas(width, height);
  requireOffscreen2d(protectedMask).putImageData(new ImageData(alpha, width, height), 0, 0);
  return protectedMask;
}

export function glyphsInBox(
  segmentation: GlyphSegmentation | null | undefined,
  box: PixelBox,
  kind: DialogueKind,
  haloRim = 4,
): DrawMask | null {
  if (!segmentation) return null;
  const { canvas, rgba, sx, sy } = segmentation;
  const { left, top, right, bottom } = box;
  const core = requireEditorCore();
  useGlyphMask(core, rgba, canvas.width, canvas.height);
  if (!core.glyph_window(left, top, right, bottom, sx, sy, kind === 'free_text')) return null;
  const [x0, y0, x1, y1] = output(core, 4);
  const protectedMask =
    kind === 'free_text' ? sceneMask(segmentation, x0, y0, x1 - x0, y1 - y0, 2, haloRim) : null;
  const x = left * sx - (protectedMask ? x0 : 0);
  const y = top * sy - (protectedMask ? y0 : 0);
  return context => {
    const prevSmoothing = context.imageSmoothingEnabled;
    context.imageSmoothingEnabled = false;
    try {
      context.drawImage(
        protectedMask || canvas,
        x,
        y,
        (right - left) * sx,
        (bottom - top) * sy,
        left,
        top,
        right - left,
        bottom - top,
      );
    } finally {
      context.imageSmoothingEnabled = prevSmoothing;
    }
  };
}

/**
 * Rasterizes `drawMask` at native page resolution, carves out outside-connected artwork lines
 * intruding into the mask fringe, and crops `box` to the tightest active pixel bounds.
 */
export async function tightenMaskAtPageScale(
  context: OffscreenCanvasRenderingContext2D,
  box: PixelBox,
  drawMask: DrawMask,
  tightenArtwork = true,
  coreRadius = 2,
): Promise<{ box: PixelBox; drawMask: DrawMask } | null> {
  const pad = tightenArtwork ? 6 : 0;
  const px = Math.max(0, box.left - pad);
  const py = Math.max(0, box.top - pad);
  const right = Math.min(context.canvas.width, box.right + pad);
  const bottom = Math.min(context.canvas.height, box.bottom + pad);
  const w = right - px, h = bottom - py;
  if (w <= 0 || h <= 0 || w * h > 1_000_000) return { box, drawMask };

  const maskCanvas = new OffscreenCanvas(w, h);
  const maskCtx = requireOffscreen2d(maskCanvas, { willReadFrequently: true });
  maskCtx.translate(-px, -py);
  drawMask(maskCtx);
  const maskImage = maskCtx.getImageData(0, 0, w, h);
  const tighten = tightenArtwork && w >= 6 && h >= 6;
  const core = tighten ? await uploadPixels(context.getImageData(px, py, w, h).data) : requireEditorCore();
  wasmU8(core, core.prepare_image_mask(w * h), maskImage.data.length).set(maskImage.data);
  const trimmed = core.trim_mask(w, h, coreRadius, tighten);
  if (!trimmed) return null;
  const [x0, y0, x1, y1] = wasmF64(core, core.trim_bounds_ptr(), 4);
  const tw = x1 - x0, th = y1 - y0;
  const tightCanvas = new OffscreenCanvas(tw, th);
  requireOffscreen2d(tightCanvas).putImageData(new ImageData(wasmClampedCopy(core, trimmed, tw * th * 4), tw, th), 0, 0);
  const tightBox = asPixelBox({
    left: px + x0,
    top: py + y0,
    right: px + x1,
    bottom: py + y1,
  });
  return {
    box: tightBox,
    drawMask: target => target.drawImage(tightCanvas, tightBox.left, tightBox.top),
  };
}
