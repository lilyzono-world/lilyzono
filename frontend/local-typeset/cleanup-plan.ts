import { asPixelBox, type NormalizedBox, type PixelBox, type RawBox } from '../types/domain.js';
import { wasmF64, wasmU8 } from '../types/wasm.js';
import { requireEditorCore } from './wasm.js';

const readBox = (values: Float64Array): PixelBox =>
  asPixelBox({ left: values[0], top: values[1], right: values[2], bottom: values[3] });

export function inkBoundsFits(box: PixelBox): boolean {
  return Boolean(requireEditorCore().plan_ink_bounds_fits(box.left, box.top, box.right, box.bottom));
}

export function separateInkFits(box: PixelBox, rectangular: boolean): boolean {
  return Boolean(
    requireEditorCore().plan_separate_ink_fits(box.left, box.top, box.right, box.bottom, rectangular),
  );
}

export function paperFillMargin(box: PixelBox, enclosed: boolean): number | null {
  const margin = requireEditorCore().plan_paper_fill_margin(
    box.left,
    box.top,
    box.right,
    box.bottom,
    enclosed,
  );
  return margin < 0 ? null : margin;
}

export function screentoneSampleBox(
  box: PixelBox,
  panel: PixelBox | null | undefined,
  pageW: number,
  pageH: number,
): PixelBox | null {
  const core = requireEditorCore();
  if (
    !core.plan_screentone_sample_box(
      box.left,
      box.top,
      box.right,
      box.bottom,
      Boolean(panel),
      panel?.left ?? 0,
      panel?.top ?? 0,
      panel?.right ?? 0,
      panel?.bottom ?? 0,
      pageW,
      pageH,
    )
  ) {
    return null;
  }
  return readBox(wasmF64(core, core.plan_output(), 4));
}

export function marginFillEdges(source: PixelBox, pageW: number, pageH: number): number {
  return requireEditorCore().plan_margin_fill_edges(
    source.left,
    source.top,
    source.right,
    source.bottom,
    pageW,
    pageH,
  );
}

export function redrawPanelCut(
  box: PixelBox,
  panel: PixelBox,
  sx: number,
  sy: number,
): [number, number, number, number, number, number, number, number] {
  const core = requireEditorCore();
  const values = wasmF64(
    core,
    core.plan_redraw_panel_cut(
      box.left,
      box.top,
      box.right,
      box.bottom,
      panel.left,
      panel.top,
      panel.right,
      panel.bottom,
      sx,
      sy,
    ),
    8,
  );
  return [values[0], values[1], values[2], values[3], values[4], values[5], values[6], values[7]];
}

export function outlineRedrawFits(box: PixelBox, pageW: number): boolean {
  return Boolean(
    requireEditorCore().plan_outline_redraw_fits(box.left, box.top, box.right, box.bottom, pageW),
  );
}

export function seamSampleBox(box: PixelBox, pageW: number, pageH: number): PixelBox {
  const core = requireEditorCore();
  return readBox(
    wasmF64(core, core.plan_seam_sample_box(box.left, box.top, box.right, box.bottom, pageW, pageH), 4),
  );
}

export function teleaSampleBox(box: PixelBox, pageW: number, pageH: number): PixelBox | null {
  const core = requireEditorCore();
  if (!core.plan_telea_sample_box(box.left, box.top, box.right, box.bottom, pageW, pageH)) return null;
  return readBox(wasmF64(core, core.plan_output(), 4));
}

export function hasGuardedAlpha(rgba: Uint8Array | Uint8ClampedArray): boolean {
  const core = requireEditorCore();
  const ptr = core.prepare_mask_bytes(rgba.length);
  wasmU8(core, ptr, rgba.length).set(rgba);
  return Boolean(core.plan_has_guarded_alpha(rgba.length >>> 2));
}

export function flatPaperTolerance(keepScreentone: boolean): number {
  return requireEditorCore().plan_flat_paper_tolerance(keepScreentone);
}

export function remainingPaperTolerance(isFreeText: boolean, keepScreentone: boolean): number {
  return requireEditorCore().plan_remaining_paper_tolerance(isFreeText, keepScreentone);
}

export function windowInferenceMargin(
  winBoxes: ReadonlyArray<PixelBox>,
  artworkRegions: ReadonlyArray<PixelBox> | undefined,
): number {
  if (!artworkRegions?.length || !winBoxes.length) return 0;
  const core = requireEditorCore();
  const total = (winBoxes.length + artworkRegions.length) * 4;
  const input = wasmF64(core, core.prepare_plan_input(total), total);
  let at = 0;
  for (const b of winBoxes) {
    input[at++] = b.left;
    input[at++] = b.top;
    input[at++] = b.right;
    input[at++] = b.bottom;
  }
  for (const b of artworkRegions) {
    input[at++] = b.left;
    input[at++] = b.top;
    input[at++] = b.right;
    input[at++] = b.bottom;
  }
  return core.plan_window_inference_margin(winBoxes.length, artworkRegions.length);
}

export function lineworkRecoveryFits(box: PixelBox): boolean {
  return Boolean(requireEditorCore().plan_linework_recovery_fits(box.left, box.top, box.right, box.bottom));
}

export function unclippedExtraIndices(
  extras: ReadonlyArray<PixelBox>,
  existingNorm: ReadonlyArray<RawBox>,
  pageW: number,
  pageH: number,
): number[] {
  if (!extras.length) return [];
  const core = requireEditorCore();
  const total = (extras.length + existingNorm.length) * 4;
  const input = wasmF64(core, core.prepare_plan_input(total), total);
  let at = 0;
  for (const b of extras) {
    input[at++] = b.left;
    input[at++] = b.top;
    input[at++] = b.right;
    input[at++] = b.bottom;
  }
  for (const b of existingNorm) {
    input[at++] = b.left;
    input[at++] = b.top;
    input[at++] = b.right;
    input[at++] = b.bottom;
  }
  const len = core.plan_unclipped_extras(extras.length, existingNorm.length, pageW, pageH);
  return len ? Array.from(wasmF64(core, core.plan_output(), len)) : [];
}

export function matchRecoveredScene(
  regionSource: PixelBox,
  candidates: ReadonlyArray<{ index: number; box: PixelBox }>,
): number | undefined {
  if (!candidates.length) return undefined;
  const core = requireEditorCore();
  const input = wasmF64(core, core.prepare_plan_input(candidates.length * 5), candidates.length * 5);
  let at = 0;
  for (const { index, box } of candidates) {
    input[at++] = index;
    input[at++] = box.left;
    input[at++] = box.top;
    input[at++] = box.right;
    input[at++] = box.bottom;
  }
  const matched = core.plan_match_recovered_scene(
    regionSource.left,
    regionSource.top,
    regionSource.right,
    regionSource.bottom,
    candidates.length,
  );
  return matched < 0 ? undefined : matched;
}

export function whiteSearchBox(source: PixelBox, pageW: number, pageH: number): PixelBox {
  const core = requireEditorCore();
  return readBox(
    wasmF64(core, core.plan_white_search_box(source.left, source.top, source.right, source.bottom, pageW, pageH), 4),
  );
}

export function whiteReadingBox(whiteBounds: PixelBox, pageW: number, pageH: number): PixelBox {
  const core = requireEditorCore();
  return readBox(
    wasmF64(
      core,
      core.plan_white_reading_box(whiteBounds.left, whiteBounds.top, whiteBounds.right, whiteBounds.bottom, pageW, pageH),
      4,
    ),
  );
}

export function whiteCompleteBox(source: PixelBox, wider: PixelBox, pageW: number, pageH: number): PixelBox {
  const core = requireEditorCore();
  return readBox(
    wasmF64(
      core,
      core.plan_white_complete_box(
        source.left,
        source.top,
        source.right,
        source.bottom,
        wider.left,
        wider.top,
        wider.right,
        wider.bottom,
        pageW,
        pageH,
      ),
      4,
    ),
  );
}

export function isolatedDialogueRegion(source: PixelBox, balloon: PixelBox): PixelBox | null {
  const core = requireEditorCore();
  if (
    !core.plan_isolated_dialogue_region(
      source.left,
      source.top,
      source.right,
      source.bottom,
      balloon.left,
      balloon.top,
      balloon.right,
      balloon.bottom,
    )
  ) {
    return null;
  }
  return readBox(wasmF64(core, core.plan_output(), 4));
}

export function koharuSourcePad(sourceNorm: NormalizedBox, pageW: number, pageH: number): number {
  return requireEditorCore().plan_koharu_source_pad(
    sourceNorm.left,
    sourceNorm.top,
    sourceNorm.right,
    sourceNorm.bottom,
    pageW,
    pageH,
  );
}

export function fitsLiveBalloon(box: PixelBox, balloon: PixelBox): boolean {
  return Boolean(
    requireEditorCore().plan_fits_live_balloon(
      box.left,
      box.top,
      box.right,
      box.bottom,
      balloon.left,
      balloon.top,
      balloon.right,
      balloon.bottom,
    ),
  );
}

export function printedPadding(isDialogue: boolean, automatic: boolean): number {
  return requireEditorCore().plan_printed_padding(isDialogue, automatic);
}

export function remainingGlyphParams(
  tight: PixelBox,
  sx: number,
  sy: number,
  discover: boolean,
  isFreeText: boolean,
  isPolygon: boolean,
  hasSegmentation: boolean,
): { padding: number; rim: number } {
  const core = requireEditorCore();
  const [padding, rim] = wasmF64(
    core,
    core.plan_remaining_glyph_params(
      tight.left,
      tight.top,
      tight.right,
      tight.bottom,
      sx,
      sy,
      discover,
      isFreeText,
      isPolygon,
      hasSegmentation,
    ),
    2,
  );
  return { padding, rim };
}

export function needsContextualWindow(
  items: ReadonlyArray<{ outlined?: boolean; box: PixelBox }>,
): boolean {
  if (!items.length) return false;
  const core = requireEditorCore();
  const input = wasmF64(core, core.prepare_plan_input(items.length * 5), items.length * 5);
  let at = 0;
  for (const { outlined, box } of items) {
    input[at++] = outlined ? 1 : 0;
    input[at++] = box.left;
    input[at++] = box.top;
    input[at++] = box.right;
    input[at++] = box.bottom;
  }
  return Boolean(core.plan_needs_contextual_window(items.length));
}

export function seamReviewWindowFits(winBox: PixelBox): boolean {
  return Boolean(
    requireEditorCore().plan_seam_review_window_fits(winBox.left, winBox.top, winBox.right, winBox.bottom),
  );
}

export function seamReviewCandidate(score: number): boolean {
  return Boolean(requireEditorCore().plan_seam_review_candidate(score));
}

export function selectSeamReviews(scores: ReadonlyArray<number>): number[] {
  if (!scores.length) return [];
  const core = requireEditorCore();
  const input = wasmF64(core, core.prepare_plan_input(scores.length), scores.length);
  for (let i = 0; i < scores.length; i++) input[i] = scores[i];
  const len = core.plan_select_seam_reviews(scores.length);
  return len ? Array.from(wasmF64(core, core.plan_output(), len)) : [];
}

export function seamReviewImproved(altScore: number, score: number): boolean {
  return Boolean(requireEditorCore().plan_seam_review_improved(altScore, score));
}

export function residualSeamOk(afterSeam: number, beforeSeam: number): boolean {
  return Boolean(requireEditorCore().plan_residual_seam_ok(afterSeam, beforeSeam));
}

export function sortedUniqueSkipped(indices: ReadonlyArray<number>): number[] {
  if (!indices.length) return [];
  const core = requireEditorCore();
  const input = wasmF64(core, core.prepare_plan_input(indices.length), indices.length);
  for (let i = 0; i < indices.length; i++) input[i] = indices[i];
  const len = core.plan_sorted_unique_skipped(indices.length);
  return len ? Array.from(wasmF64(core, core.plan_output(), len)) : [];
}
