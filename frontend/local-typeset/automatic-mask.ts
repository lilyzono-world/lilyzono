import { requireOffscreen2d } from '../types/dom.js';
import {
  asPixelBox,
  type BoxBoundsTuple,
  type DialogueKind,
  type DrawMask,
  type PixelBox,
  type ProgressCallback,
} from '../types/domain.js';
import { type EditorCoreExports, wasmClampedCopy, wasmF32, wasmU32, wasmU8 } from '../types/wasm.js';
import { planVerticalUnetTiles } from './mask-ops.js';
import { predictGlyphs } from './glyph-inference.js';
import { editorCore, tensors, uploadPixels } from './imaging.js';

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

export const glyphRim = (span: number): number => Math.min(6, Math.max(3, Math.round(span / 14)));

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
    const mergedRgba = new Uint8ClampedArray(outArea * 4);
    const mergedSeeds = new Uint8ClampedArray(outArea * 4);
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
          const outTop = Math.floor((tile.top / image.height) * outH);
          const outBottom = Math.min(outH, Math.ceil(((tile.top + tile.height) / image.height) * outH));
          for (let oy = outTop; oy < outBottom; oy++) {
            const sy = Math.min(tH - 1, Math.max(0, Math.floor(((oy - outTop) / Math.max(1, outBottom - outTop)) * tH)));
            for (let ox = 0; ox < outW; ox++) {
              const sx = Math.min(tW - 1, Math.max(0, Math.floor((ox / outW) * tW)));
              const srcIdx4 = (sy * tW + sx) * 4;
              const dst4 = (oy * outW + ox) * 4;
              const srcA = rgba[srcIdx4 + 3];
              if (srcA > mergedRgba[dst4 + 3]) {
                mergedRgba[dst4] = rgba[srcIdx4];
                mergedRgba[dst4 + 1] = rgba[srcIdx4 + 1];
                mergedRgba[dst4 + 2] = rgba[srcIdx4 + 2];
                mergedRgba[dst4 + 3] = srcA;
              }
              const seedA = tileSeeds[srcIdx4 + 3];
              if (seedA > mergedSeeds[dst4 + 3]) {
                mergedSeeds[dst4] = tileSeeds[srcIdx4];
                mergedSeeds[dst4 + 1] = tileSeeds[srcIdx4 + 1];
                mergedSeeds[dst4 + 2] = tileSeeds[srcIdx4 + 2];
                mergedSeeds[dst4 + 3] = seedA;
              }
            }
          }
        } finally {
          seg.dispose();
        }
      }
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

function splitGlyphColumns(
  rgba: Uint8ClampedArray,
  stride: number,
  left: number,
  top: number,
  right: number,
  bottom: number,
): BoxBoundsTuple[] {
  const width = right - left;
  const height = bottom - top;
  if (width < 65 || width < height * 0.65) return [];
  const shoulder = Math.max(24, Math.ceil(width * 0.22));
  let start = -1;
  let gap: [number, number] | [] = [];
  for (let x = left + shoulder; x <= right - shoulder; x++) {
    let ink = 0;
    for (let y = top; y < bottom && ink <= 2; y++) {
      if (rgba[(y * stride + x) * 4 + 3] >= 128) ink++;
    }
    if (ink <= 2 && x < right - shoulder) {
      if (start < 0) start = x;
    } else if (start >= 0) {
      if (x - start >= 8 && (!gap.length || x - start > gap[1] - gap[0])) gap = [start, x];
      start = -1;
    }
  }
  if (!gap.length) return [];
  return [
    [left, top, gap[0], bottom],
    [gap[1], top, right, bottom],
  ];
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
    [left, top, right, bottom]: BoxBoundsTuple | Uint32Array,
    split = false,
  ): UnclaimedGlyphCandidate | null => {
    const source = asPixelBox({
      left: Math.floor(left / sx),
      top: Math.floor(top / sy),
      right: Math.min(imageWidth, Math.ceil(right / sx)),
      bottom: Math.min(imageHeight, Math.ceil(bottom / sy)),
    });
    const rim = glyphRim(Math.min(right - left, bottom - top));
    const padding = rim + 1;
    const box = asPixelBox({
      left: split ? source.left : Math.max(0, Math.floor((left - padding) / sx)),
      top: Math.max(0, Math.floor((top - padding) / sy)),
      right: split ? source.right : Math.min(imageWidth, Math.ceil((right + padding) / sx)),
      bottom: Math.min(imageHeight, Math.ceil((bottom + padding) / sy)),
    });
    const drawMask = glyphsInBox(mask, box, 'free_text', rim);
    return drawMask && { source, box, drawMask, parts: [] };
  };
  const found: UnclaimedGlyphCandidate[] = [];
  for (let i = 0; i < boxes.length; i += 4) {
    const bounds = boxes.subarray(i, i + 4);
    const group = candidate(bounds);
    if (!group) continue;
    group.parts = splitGlyphColumns(rgba, width, bounds[0], bounds[1], bounds[2], bounds[3])
      .map(part => candidate(part, true))
      .filter((part): part is UnclaimedGlyphCandidate => Boolean(part));
    found.push(group);
  }
  return found;
}

const area = (box: PixelBox): number => (box.right - box.left) * (box.bottom - box.top);
const sharedArea = (a: PixelBox, b: PixelBox): number =>
  Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
  Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

export function detectedGlyphBlocks(
  segmentation: GlyphSegmentation,
  claimed: ReadonlyArray<PixelBox>,
  imageWidth: number,
  imageHeight: number,
  limit = 12,
): GlyphBlockProposal[] {
  const { blocks, sx, sy } = segmentation;
  if (!blocks || blocks.length % 7) return [];
  const proposals: GlyphBlockProposal[] = [];
  // The pinned detector's block head returns xywh, objectness, English and Japanese.
  for (let i = 0; i < blocks.length; i += 7) {
    const x = blocks[i], y = blocks[i + 1], w = blocks[i + 2], h = blocks[i + 3];
    const japanese = blocks[i + 6], english = blocks[i + 5];
    const score = blocks[i + 4] * japanese;
    if (score < 0.30 || japanese <= english || w < 9 || h < 9) continue;
    const source = asPixelBox({
      left: Math.max(0, Math.floor((x - w / 2) / sx)),
      top: Math.max(0, Math.floor((y - h / 2) / sy)),
      right: Math.min(imageWidth, Math.ceil((x + w / 2) / sx)),
      bottom: Math.min(imageHeight, Math.ceil((y + h / 2) / sy)),
    });
    if (source.right <= source.left || source.bottom <= source.top || area(source) > 0.16 * imageWidth * imageHeight) {
      continue;
    }
    if (claimed.some(box => sharedArea(box, source) >= 0.65 * Math.min(area(source), area(box)))) continue;
    proposals.push({ source, score });
  }
  proposals.sort((a, b) => b.score - a.score);
  const unique: GlyphBlockProposal[] = [];
  for (const candidate of proposals) {
    if (
      unique.some(
        ({ source }) => sharedArea(source, candidate.source) >= 0.52 * Math.min(area(source), area(candidate.source)),
      )
    ) {
      continue;
    }
    unique.push(candidate);
    if (unique.length === limit) break;
  }
  return unique;
}

export function matchingGlyphBlock(
  blocks: ReadonlyArray<GlyphBlockProposal>,
  box: PixelBox,
): GlyphBlockProposal | undefined {
  return blocks.find(({ source }) => {
    const shared = sharedArea(source, box);
    return shared >= 0.60 * (area(source) + area(box) - shared);
  });
}

export function glyphMaskRegion(
  segmentation: GlyphSegmentation,
  source: PixelBox,
  width: number,
  height: number,
  rim = 4,
): GlyphMaskRegion | null {
  const { sx, sy } = segmentation;
  const scale = Math.min(sx, sy);
  const padding = Math.ceil((rim + 1) / scale);
  const box = asPixelBox({
    left: Math.max(0, source.left - padding),
    top: Math.max(0, source.top - padding),
    right: Math.min(width, source.right + padding),
    bottom: Math.min(height, source.bottom + padding),
  });
  const drawMask = glyphsInBox({ ...segmentation, rgba: segmentation.seeds }, box, 'free_text', rim);
  return drawMask && { source, box, drawMask };
}

export function horizontalGlyphLines(
  { canvas, rgba, sx, sy }: GlyphSegmentation,
  source: PixelBox,
): PixelBox[] {
  const { left, top, right, bottom } = source;
  if (right - left < Math.max(110, 1.15 * (bottom - top))) return [];
  const x0 = Math.floor(left * sx), x1 = Math.min(canvas.width, Math.ceil(right * sx));
  const y0 = Math.floor(top * sy), y1 = Math.min(canvas.height, Math.ceil(bottom * sy));
  const minimumInk = Math.max(2, Math.round((x1 - x0) * 0.018));
  const minimumGap = Math.max(3, Math.round((y1 - y0) * 0.045));
  const minimumHeight = Math.max(7, Math.round((y1 - y0) * 0.12));
  const lines: Array<[number, number]> = [];
  let start = y0, last = y0 - minimumGap;
  for (let y = y0; y < y1; y++) {
    let ink = 0;
    for (let x = x0; x < x1 && ink < minimumInk; x++) {
      if (rgba[(y * canvas.width + x) * 4 + 3] >= 128) ink++;
    }
    if (ink < minimumInk) continue;
    if (y - last >= minimumGap) {
      if (last - start + 1 >= minimumHeight) lines.push([start, last + 1]);
      start = y;
    }
    last = y;
  }
  if (last - start + 1 >= minimumHeight) lines.push([start, last + 1]);
  if (lines.length < 2 || lines.length > 4) return [];
  return lines.map(([first, end]) =>
    asPixelBox({
      left,
      right,
      top: Math.max(top, Math.floor((first - 1) / sy)),
      bottom: Math.min(bottom, Math.ceil((end + 1) / sy)),
    }),
  );
}

// Inspect up to four regions at the source scale in one model call.
export async function segmentGlyphCrops(
  image: OffscreenCanvas,
  boxes: ReadonlyArray<PixelBox>,
  progress: ProgressCallback,
): Promise<Array<(kind: DialogueKind) => DrawMask | null>> {
  const slot = SIDE / 2;
  const atlas = new OffscreenCanvas(SIDE, SIDE);
  const context = requireOffscreen2d(atlas);
  context.fillStyle = '#727272';
  context.fillRect(0, 0, SIDE, SIDE);
  const slots = boxes.map(({ left, top, right, bottom }, index) => {
    const width = right - left, height = bottom - top;
    const x = (index % 2) * slot + Math.floor((slot - width) / 2);
    const y = Math.floor(index / 2) * slot + Math.floor((slot - height) / 2);
    context.drawImage(image, left, top, width, height, x, y, width, height);
    return asPixelBox({ left: x, top: y, right: x + width, bottom: y + height });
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
  const { left, top, right, bottom } = box;
  const w = right - left, h = bottom - top;
  if (
    Math.max(image.width, image.height) <= SIDE ||
    Math.max(w, h) > 1600 ||
    Math.max(w / image.width, h / image.height) < 0.28
  ) {
    return region;
  }
  const slot = SIDE / 2;
  const steps = (start: number, span: number): number[] => {
    if (span <= slot) return [start];
    const count = Math.min(4, Math.ceil(span / slot));
    return Array.from({ length: count }, (_, i) =>
      i === count - 1 ? start + span - slot : start + Math.round((i * (span - slot)) / (count - 1)),
    );
  };
  let xs = steps(left, w);
  let ys = steps(top, h);
  if (xs.length * ys.length > 4) {
    if (xs.length >= 2) xs = [left, right - slot];
    if (ys.length >= 2 && xs.length * ys.length > 4) ys = [top, bottom - slot];
  }
  const crops = xs.flatMap(x =>
    ys.map(y =>
      asPixelBox({
        left: x,
        top: y,
        right: Math.min(right, x + slot),
        bottom: Math.min(bottom, y + slot),
      }),
    ),
  );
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
  const x0 = Math.floor(left * sx);
  const y0 = Math.floor(top * sy);
  const x1 = Math.min(canvas.width, Math.ceil(right * sx));
  const y1 = Math.min(canvas.height, Math.ceil(bottom * sy));
  let ink = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      if (rgba[(y * canvas.width + x) * 4 + 3]) ink++;
    }
  }
  const boxArea = (x1 - x0) * (y1 - y0);
  if (ink < Math.max(4, boxArea * 0.015) || (kind === 'free_text' && ink > 0.8 * boxArea)) return null;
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
  for (let i = 3; i < maskImage.data.length; i += 4) {
    maskImage.data[i] = maskImage.data[i] >= 128 ? 255 : 0;
  }

  let data = maskImage.data;
  if (tightenArtwork && w >= 6 && h >= 6) {
    const pixels = context.getImageData(px, py, w, h).data;
    const core = await uploadPixels(pixels);
    const maskAddr = core.prepare_image_mask(w * h);
    wasmU8(core, maskAddr, data.length).set(data);
    const outPtr = core.tighten_mask_on_page(w, h, coreRadius);
    if (outPtr) data = wasmClampedCopy(core, outPtr, data.length);
  }

  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] < 128) continue;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  }
  if (x1 < 0) return null;

  const tw = x1 - x0 + 1, th = y1 - y0 + 1;
  const tightCanvas = new OffscreenCanvas(tw, th);
  const tightCtx = requireOffscreen2d(tightCanvas);
  const tightImage = tightCtx.createImageData(tw, th);
  for (let row = 0; row < th; row++) {
    const srcStart = ((y0 + row) * w + x0) * 4;
    tightImage.data.set(data.subarray(srcStart, srcStart + tw * 4), row * tw * 4);
  }
  tightCtx.putImageData(tightImage, 0, 0);
  const tightBox = asPixelBox({
    left: px + x0,
    top: py + y0,
    right: px + x1 + 1,
    bottom: py + y1 + 1,
  });
  return {
    box: tightBox,
    drawMask: target => target.drawImage(tightCanvas, tightBox.left, tightBox.top),
  };
}
