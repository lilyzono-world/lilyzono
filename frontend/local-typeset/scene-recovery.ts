import { confirmedSceneJapanese } from '../translation/japanese-evidence.js';
import { readCleanupRegion } from '../translation/manga-ocr.js';
import { readSceneText } from '../translation/scene-ocr.js';
import { requireOffscreen2d } from '../types/dom.js';
import {
  asPixelBox,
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
  type SceneRegionMask,
  sceneRegionMask,
  zoomSceneEffect,
} from './scene-regions.js';
import { completeVerifiedEffect, completeWhiteEffectTail } from './scene-strokes.js';
import { editorCore, requireEditorCore } from './wasm.js';
import { type EditorCoreExports, wasmF64, wasmU8 } from '../types/wasm.js';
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

// The rules for which scene boxes to read are in lilyzono_pipeline::scene;
// this file runs OCR and draws masks.

const edges = ({ left, top, right, bottom }: PixelBox): number[] => [left, top, right, bottom];

const boxOut = (core: EditorCoreExports): PixelBox => {
  const [left, top, right, bottom] = wasmF64(core, core.scene_output(), 4);
  return asPixelBox({ left, top, right, bottom });
};

function useEntries(
  core: EditorCoreExports,
  existing: ReadonlyArray<ExistingSceneEntry>,
  rejected: ReadonlySet<number>,
): void {
  const values = existing.flatMap(region => [
    ...edges(region.source),
    region.index,
    region.kind === 'free_text' ? 1 : 0,
    region.manual ? 1 : 0,
    region.preserveCaption ? 1 : 0,
    rejected.has(region.index) ? 1 : 0,
  ]);
  wasmF64(core, core.prepare_scene_input(values.length), values.length).set(values);
}

/** Whether an existing entry already covers `source`. */
export function overlapsExistingText(
  source: PixelBox,
  existing: ReadonlyArray<ExistingSceneEntry>,
  rejected: Set<number>,
): boolean {
  const core = requireEditorCore();
  useEntries(core, existing, rejected);
  return Boolean(core.scene_covered_by_existing(source.left, source.top, source.right, source.bottom));
}

/** Whether `candidate` is only a few words of a rejected caption. */
export function fragmentOfUnverifiedCaption(
  candidate: { source: PixelBox; sfx?: boolean },
  existing: ReadonlyArray<ExistingSceneEntry>,
  rejected: Set<number>,
): boolean {
  const { left, top, right, bottom } = candidate.source;
  const core = requireEditorCore();
  useEntries(core, existing, rejected);
  return Boolean(core.scene_fragment_of_rejected(left, top, right, bottom, Boolean(candidate.sfx)));
}

/** The entry a recovered box stands for, when it covers nearly all of it. */
export function recoveredEntryIndex(
  source: PixelBox,
  nearest?: ExistingSceneEntry,
): number | undefined {
  if (!nearest) return undefined;
  const core = requireEditorCore();
  useEntries(core, [nearest], new Set());
  const index = core.scene_recovered_entry(source.left, source.top, source.right, source.bottom, 0);
  return index < 0 ? undefined : index;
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
  const core = requireEditorCore();
  const both = wasmU8(core, core.prepare_scene_masks(first.length), first.length * 2);
  both.set(first);
  both.set(second, first.length);
  return Boolean(core.scene_masks_agree(first.length));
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
      const core = requireEditorCore();
      core.scene_widened(source.left, source.top, source.right, source.bottom, image.width, image.height);
      const wider = boxOut(core);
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
  const core = requireEditorCore();
  if (core.scene_caption_crop(region.box.left, region.box.top, region.box.right, region.box.bottom, width, height)) {
    const crop = boxOut(core);
    try {
      progress('Đang tách nét chữ cảnh ở độ phân giải gốc…');
      const [make] = await segmentGlyphCrops(image, [crop], progress);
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
  const { source } = region;
  core.scene_within(source.left, source.top, source.right, source.bottom, left, top, right, bottom);
  includeCaptionEllipses(selected, pixels, widthInPixels, heightInPixels, boxOut(core));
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
  const core = requireEditorCore();
  for (const [i, candidate] of candidates.entries()) {
    const { source, score, corroborated, sfx, inverse } = candidate;
    if (!core.scene_worth_reading(score, Boolean(inverse))) continue;
    if (overlapsExistingText(source, existing, rejected) || fragmentOfUnverifiedCaption(candidate, existing, rejected)) {
      continue;
    }
    useEntries(core, existing, rejected);
    const nearest = existing[core.scene_nearest_existing(source.left, source.top, source.right, source.bottom)];
    if (nearest?.manual || (nearest && !rejected.has(nearest.index))) continue;
    const kept = recovered.flatMap(region => edges(region.source));
    wasmF64(core, core.prepare_scene_input(kept.length), kept.length).set(kept);
    if (core.scene_any_overlap(source.left, source.top, source.right, source.bottom, 0.30)) continue;
    if (await isNonTextLineRegion(image, source)) continue;
    progress(`Đang đọc lại chữ cảnh và SFX ${i + 1}/${candidates.length}…`);
    const region = sceneRegionMask(candidate, image.width, image.height);
    if (!region) continue;
    const matched = Boolean(nearest || (!inverse && corroborated) || agreesWithGlyphs(region, glyphs));
    if (core.scene_wants_closer_look(source.left, source.top, source.right, source.bottom, score, sfx, Boolean(inverse), image.width, image.height)) {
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
