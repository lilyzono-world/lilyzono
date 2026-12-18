import { requireEditorCore } from '../local-typeset/wasm.js';
import { asPixelBox, type PixelBox } from '../types/domain.js';
import { wasmF64 } from '../types/wasm.js';

// The light detector's views and sound effects. The rules are in
// crates/pipeline (detections); these functions move boxes across the WASM
// boundary.

/** Left, top, right, bottom, score and label: 0 for a balloon, 1 for dialogue, 2 for other text. */
export type DetectionBoxTuple = [number, number, number, number, number, number];
type Boxes = ReadonlyArray<DetectionBoxTuple>;

/** Part of the page given to the detector. */
export interface DetectorView {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Leaves boxes for the core: those already accepted, then each view's, the page first. */
function put(accepted: Boxes, ...views: ReadonlyArray<Boxes>): void {
  const core = requireEditorCore();
  const rows = [accepted, ...views].flatMap((boxes, i) => boxes.map(box => [...box, i - 1]));
  const input = wasmF64(core, core.comic_boxes(rows.length), rows.length * 7);
  rows.forEach((row, i) => input.set(row, i * 7));
}

function rows(count: number, size: number): number[][] {
  const core = requireEditorCore();
  const values = wasmF64(core, core.comic_result(), count * size);
  return Array.from({ length: count }, (_, i) => Array.from(values.subarray(i * size, (i + 1) * size)));
}

const boxes = (count: number): DetectionBoxTuple[] => rows(count, 6) as DetectionBoxTuple[];
const views = (count: number): DetectorView[] =>
  rows(count, 4).map(([left, top, width, height]) => ({ left, top, width, height }));

/** Overlapping crops to search for small effects; none on small pages. */
export const effectViews = (width: number, height: number): DetectorView[] =>
  views(requireEditorCore().comic_effect_views(width, height));

/** The detections a view does not cut off at an edge inside the page. */
export function wholeDetections(found: Boxes, view: DetectorView, width: number, height: number): DetectionBoxTuple[] {
  put([], found);
  return boxes(requireEditorCore().comic_whole(view.left, view.top, view.width, view.height, width, height));
}

/** Effects the page and its crops agree on; `cleanup` also takes the faintest, for cleanup to verify. */
export function supplementalEffects(primary: Boxes, crops: ReadonlyArray<Boxes>, cleanup = false): DetectionBoxTuple[] {
  put([], primary, ...crops);
  return boxes(requireEditorCore().comic_supplemental_effects(cleanup));
}

/**
 * The next faint effect in `primary`, from `start`, that no accepted text covers, and the
 * pixels that show whether its ink is lettering.
 */
export function nextFaintEffect(
  primary: Boxes,
  accepted: Boxes,
  start: number,
  width: number,
  height: number,
): { index: number; crop: PixelBox } | null {
  put(accepted, primary);
  const index = requireEditorCore().comic_next_faint_effect(start, width, height);
  if (index < 0) return null;
  const [[left, top, right, bottom]] = rows(1, 4);
  return { index, crop: asPixelBox({ left, top, right, bottom }) };
}

/** Likely effects to look at again, enlarged. */
export function uncertainEffects(found: ReadonlyArray<Boxes>, accepted: Boxes): DetectionBoxTuple[] {
  put(accepted, ...found);
  return boxes(requireEditorCore().comic_uncertain_effects());
}

export function zoomView(proposal: DetectionBoxTuple, width: number, height: number): DetectorView {
  put([proposal]);
  return views(requireEditorCore().comic_zoom_view(width, height))[0];
}

/** The effect to accept when the enlarged view confirms it. */
export function confirmedZoomEffect(proposal: DetectionBoxTuple, enlarged: Boxes): DetectionBoxTuple | undefined {
  put([proposal], enlarged);
  return boxes(requireEditorCore().comic_confirmed_effect())[0];
}

/** How each region was accepted, and the balloon around it. */
export function regionTraits(
  regions: Boxes,
  balloons: Boxes,
): Array<{ support: 'detected' | 'agreed' | 'small'; balloon?: DetectionBoxTuple }> {
  put([], regions, balloons);
  return rows(requireEditorCore().comic_regions(), 2).map(([support, balloon]) => ({
    support: (['detected', 'agreed', 'small'] as const)[support],
    balloon: balloons[balloon],
  }));
}
