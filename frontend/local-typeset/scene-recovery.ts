import { confirmedSceneJapanese } from '../translation/japanese-evidence.js';
import { readCleanupRegion } from '../translation/manga-ocr.js';
import { readSceneText } from '../translation/scene-ocr.js';
import { requireOffscreen2d } from '../types/dom.js';
import {
  type CleanupRegionInput,
  type DialogueKind,
  type DrawMask,
  type PixelBox,
  type ProgressCallback,
} from '../types/domain.js';
import {
  type GlyphMaskRegion,
  type GlyphSegmentation,
  glyphMaskRegion,
  segmentGlyphCrops,
} from './automatic-mask.js';
import { includeCaptionEllipses, supportedCaptionAlpha } from './caption-mask.js';
import { pixelBox, relativeBox } from './geometry.js';
import { isNonTextLineRegion } from './line-filter.js';
import {
  detectSceneRegions,
  sceneCoverage,
  sceneOverlap,
  type SceneRegionMask,
  sceneRegionMask,
  zoomSceneEffect,
} from './scene-regions.js';
import { completeVerifiedEffect, completeWhiteEffectTail } from './scene-strokes.js';
import { editorCore } from './wasm.js';
import { whiteInkView } from './white-ink.js';

export interface ExistingSceneEntry {
  index: number;
  source: PixelBox;
  kind?: DialogueKind;
  manual?: boolean;
  preserveCaption?: boolean;
}

export type SceneVerifyFn = (
  source: PixelBox,
  support?: number,
  matched?: boolean,
  region?: SceneRegionMask,
  sfx?: boolean,
) => Promise<boolean>;

export interface RecoveredSceneRegion {
  source: PixelBox;
  box: PixelBox;
  drawMask: DrawMask;
  readMask?: DrawMask;
  index?: number;
}

export function overlapsExistingText(
  source: PixelBox,
  existing: ReadonlyArray<ExistingSceneEntry>,
  rejected: Set<number>,
): boolean {
  return existing.some(region => {
    const covered = sceneCoverage(source, region.source);
    const containsEffect =
      region.kind === 'free_text' && covered >= 0.23 && sceneCoverage(region.source, source) >= 0.67;
    // A loose crop can read an existing effect while its mask includes a
    // second object. Let the tight crop handle that effect on its own.
    if (containsEffect && sceneOverlap(region.source, source) < 0.42) return true;
    return !rejected.has(region.index) && (covered >= 0.88 || containsEffect);
  });
}

// Do not punch holes in an unverified caption/sign by cleaning a couple of
// recognizable words inside it. SFX have their own independently verified masks.
export function fragmentOfUnverifiedCaption(
  candidate: { source: PixelBox; sfx?: boolean },
  existing: ReadonlyArray<ExistingSceneEntry>,
  rejected: Set<number>,
): boolean {
  return existing.some(
    region =>
      (!candidate.sfx || region.preserveCaption) &&
      rejected.has(region.index) &&
      region.kind === 'free_text' &&
      sceneCoverage(candidate.source, region.source) >= 0.95 &&
      sceneCoverage(region.source, candidate.source) < 0.60,
  );
}

export function recoveredEntryIndex(
  source: PixelBox,
  nearest?: ExistingSceneEntry,
): number | undefined {
  // Recognizing a fragment does not resolve the rest of a longer caption.
  // Keep the original entry eligible for independent OCR and mask review.
  return nearest && sceneCoverage(nearest.source, source) >= 0.95 ? nearest.index : undefined;
}

function agreesWithGlyphs(
  region: SceneRegionMask,
  glyphs: GlyphSegmentation | null | undefined,
): boolean {
  if (!glyphs) return false;
  const {
    source: { left, right, top, bottom },
    readMask,
  } = region;
  const size = 96;
  const width = right - left, height = bottom - top;
  const mask = requireOffscreen2d(new OffscreenCanvas(size, size), { willReadFrequently: true });
  mask.setTransform(size / width, 0, 0, size / height, (-left * size) / width, (-top * size) / height);
  readMask(mask);
  const first = mask.getImageData(0, 0, size, size).data;
  mask.resetTransform();
  mask.clearRect(0, 0, size, size);
  mask.drawImage(
    glyphs.canvas,
    left * glyphs.sx,
    top * glyphs.sy,
    width * glyphs.sx,
    height * glyphs.sy,
    0,
    0,
    size,
    size,
  );
  const second = mask.getImageData(0, 0, size, size).data;
  let own = 0, other = 0, shared = 0;
  for (let i = 3; i < first.length; i += 4) {
    const a = first[i] >= 128, b = second[i] >= 128;
    if (a) own++;
    if (b) other++;
    if (a && b) shared++;
  }
  return shared >= 22 && shared >= 0.27 * Math.max(own, other);
}

export function sceneVerifier(
  image: OffscreenCanvas,
  progress: ProgressCallback,
  japanesePage: boolean,
): SceneVerifyFn {
  let failed = false;
  let white: OffscreenCanvas | undefined;
  return async (source, support = 0, matched = false, region, sfx = false) => {
    const shortSide = Math.min(source.right - source.left, source.bottom - source.top);
    if (failed || shortSide < 9) return false;
    const options = { japanesePage, support, matched, sfx };
    try {
      const reads = [
        await readSceneText(image, source, progress),
        await readSceneText(image, source, progress, 7),
      ];
      if (confirmedSceneJapanese(reads, options)) return true;
      white ??= whiteInkView(image);
      const negative = [
        await readSceneText(white, source, progress),
        await readSceneText(white, source, progress, 7),
      ];
      if (sfx && matched && support >= 0.75 && confirmedSceneJapanese([...reads, ...negative], options)) {
        return true;
      }
      if (confirmedSceneJapanese(negative, options)) {
        if (matched || support > 0) return true;
        const manga = await readCleanupRegion(white, relativeBox(source, image.width, image.height), progress, 0);
        const chars = new Set(negative.flatMap(read => read.text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu) ?? []));
        const shared = [...chars].some(ch => manga.text.includes(ch));
        if (
          (manga.confidence >= 0.50 && confirmedSceneJapanese([...negative, manga], { ...options, support: 0.35 })) ||
          (manga.confidence >= 0.65 && shared)
        ) {
          return true;
        }
      }
      if (
        reads.every(
          ({ text, confidence }) =>
            confidence >= 0.70 &&
            /^[\p{Script=Latin}\p{N}\p{P}\s]+$/u.test(text) &&
            /[\p{Script=Latin}\p{N}]/u.test(text),
        )
      ) {
        return false;
      }
      const padding = Math.max(3, Math.round(shortSide * 0.06));
      const wider = {
        left: Math.max(0, source.left - padding),
        top: Math.max(0, source.top - padding),
        right: Math.min(image.width, source.right + padding),
        bottom: Math.min(image.height, source.bottom + padding),
      };
      reads.push(await readSceneText(image, wider, progress));
      if (confirmedSceneJapanese(reads, options)) return true;
      if (!region || !(matched || support >= 0.5)) return false;
      const isolated = await readSceneText(image, source, progress, 0, region.readMask);
      if (confirmedSceneJapanese([...reads, isolated], options)) return true;
      const inverse = await readSceneText(image, source, progress, 0, region.readMask, true);
      if (confirmedSceneJapanese([...reads, isolated, inverse], options)) return true;
      if (sfx && matched && confirmedSceneJapanese([isolated, inverse], { ...options, isolatedEffect: true })) {
        return true;
      }
      if (!sfx || !matched || shortSide < 60) return false;
      const padded = await readSceneText(image, source, progress, 5, region.readMask, true);
      return confirmedSceneJapanese([inverse, padded], { ...options, isolatedEffect: true });
    } catch (error) {
      failed = true;
      console.warn('Lilyzono scene OCR:', error);
      return false;
    }
  };
}

// A scene detector can return the envelope of a caption, including the
// illustration between letters. Keep only ink supported by the glyph model.
export async function captionInk<T extends { source: PixelBox; box: PixelBox; drawMask: DrawMask; readMask?: DrawMask }>(
  image: OffscreenCanvas,
  region: T,
  glyphs: GlyphSegmentation | null | undefined,
  progress: ProgressCallback,
): Promise<T> {
  const { width, height } = image;
  if (!glyphs) return region;
  await editorCore();
  let precise: { drawMask: DrawMask } | GlyphMaskRegion | null = glyphMaskRegion(glyphs, region.source, width, height, 4);
  const crop = {
    left: Math.max(0, region.box.left - 16),
    top: Math.max(0, region.box.top - 16),
    right: Math.min(width, region.box.right + 16),
    bottom: Math.min(height, region.box.bottom + 16),
  };
  if (Math.max(width, height) > 1024 && crop.right - crop.left <= 512 && crop.bottom - crop.top <= 512) {
    try {
      progress('Đang tách nét chữ cảnh ở độ phân giải gốc…');
      const [make] = await segmentGlyphCrops(image, [crop as PixelBox], progress);
      const drawMask = make('free_text');
      if (drawMask) precise = { drawMask };
    } catch (error) {
      console.warn('Lilyzono native caption mask:', error);
    }
  }
  if (!precise) return region;
  const { left, top, right, bottom } = region.box;
  const widthInPixels = right - left, heightInPixels = bottom - top;
  const canvas = new OffscreenCanvas(widthInPixels, heightInPixels);
  const context = requireOffscreen2d(canvas, { willReadFrequently: true });
  context.translate(-left, -top);
  region.drawMask(context);
  const before = context.getImageData(0, 0, widthInPixels, heightInPixels).data;
  context.clearRect(left, top, widthInPixels, heightInPixels);
  precise.drawMask(context);
  const after = context.getImageData(0, 0, widthInPixels, heightInPixels).data;
  const selected = supportedCaptionAlpha(before, after);
  if (!selected) return region;
  const pixels = requireOffscreen2d(image, { willReadFrequently: true }).getImageData(
    left,
    top,
    widthInPixels,
    heightInPixels,
  ).data;
  includeCaptionEllipses(selected, pixels, widthInPixels, heightInPixels, {
    left: Math.max(0, region.source.left - left),
    top: Math.max(0, region.source.top - top),
    right: Math.min(widthInPixels, region.source.right - left),
    bottom: Math.min(heightInPixels, region.source.bottom - top),
  });
  context.putImageData(new ImageData(selected, widthInPixels, heightInPixels), 0, 0);
  const drawMask: DrawMask = target => target.drawImage(canvas, left, top);
  return { ...region, drawMask, readMask: drawMask };
}

export async function recoverSceneRegions(
  image: OffscreenCanvas,
  entries: ReadonlyArray<CleanupRegionInput & { preserveCaption?: boolean }>,
  rejected: Set<number>,
  glyphs: GlyphSegmentation | null | undefined,
  verify: SceneVerifyFn,
  progress: ProgressCallback,
): Promise<RecoveredSceneRegion[]> {
  await editorCore();
  let candidates;
  try {
    candidates = await detectSceneRegions(image, progress);
  } catch (error) {
    console.warn('Lilyzono scene masks:', error);
    return [];
  }
  const existing: ExistingSceneEntry[] = entries.map((entry, index) => ({
    index,
    source: pixelBox(entry.source, image.width, image.height),
    kind: entry.kind,
    manual: Boolean(entry.polygon),
    preserveCaption: entry.preserveCaption,
  }));
  const recovered: RecoveredSceneRegion[] = [];
  const accept = async (
    region: SceneRegionMask,
    index: number | undefined,
    sfx: boolean,
    inverse = false,
  ): Promise<void> => {
    const finalized = sfx
      ? inverse
        ? completeWhiteEffectTail(requireOffscreen2d(image, { willReadFrequently: true }), region)
        : completeVerifiedEffect(requireOffscreen2d(image, { willReadFrequently: true }), region)
      : await captionInk(image, region, glyphs, progress);
    recovered.push({ ...finalized, index });
  };
  for (const [i, candidate] of candidates.entries()) {
    const { source, score, corroborated, sfx, inverse } = candidate;
    if (inverse && score < 0.40) continue;
    if (overlapsExistingText(source, existing, rejected) || fragmentOfUnverifiedCaption(candidate, existing, rejected)) {
      continue;
    }
    const nearest = existing
      .map(region => ({ ...region, overlap: sceneOverlap(region.source, source) }))
      .filter(region => region.overlap >= 0.42)
      .sort((a, b) => b.overlap - a.overlap)[0];
    if (nearest?.manual || (nearest && !rejected.has(nearest.index))) continue;
    if (recovered.some(region => sceneOverlap(region.source, source) >= 0.30)) continue;
    if (await isNonTextLineRegion(image, source)) continue;
    progress(`Đang đọc lại chữ cảnh và SFX ${i + 1}/${candidates.length}…`);
    const region = sceneRegionMask(candidate, image.width, image.height);
    if (!region) continue;
    const matched = Boolean(nearest || (!inverse && corroborated) || agreesWithGlyphs(region, glyphs));
    const w = source.right - source.left, h = source.bottom - source.top;
    if (!inverse && sfx && score < 0.55 && Math.min(w, h) >= 65 && Math.max(w / image.width, h / image.height) >= 0.15) {
      try {
        const zoom = await zoomSceneEffect(image, source);
        const closer = zoom && sceneRegionMask(zoom, image.width, image.height);
        if (
          closer &&
          !overlapsExistingText(closer.source, existing, rejected) &&
          !(await isNonTextLineRegion(image, closer.source)) &&
          (await verify(closer.source, zoom.score, true, closer, true))
        ) {
          await accept(closer, recoveredEntryIndex(closer.source, nearest), true, false);
          continue;
        }
      } catch (error) {
        console.warn('Lilyzono scene zoom:', error);
      }
    }
    if (await verify(source, score, matched, region, sfx)) {
      await accept(region, recoveredEntryIndex(source, nearest), sfx, Boolean(inverse));
    }
  }
  return recovered;
}
