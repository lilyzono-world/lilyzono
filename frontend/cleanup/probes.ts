import { asPixelBox, type PixelBox, type RawBox } from '../types/domain.js';
import { type EditorCoreExports, wasmF64 } from '../types/wasm.js';
import { requireEditorCore } from '../core/wasm.js';

// Where to look around a piece of lettering, and the order boxes are read in.
// Both are worked out in lilyzono_pipeline (cleanup::probes, scene and
// reading_order); this moves the boxes.

/** The boxes the core just wrote. */
export function sceneBoxes(core: EditorCoreExports, count: number): PixelBox[] {
  const values = wasmF64(core, core.scene_output(), count * 4);
  return Array.from({ length: count }, (_, i) => {
    const [left, top, right, bottom] = values.subarray(i * 4, i * 4 + 4);
    return asPixelBox({ left, top, right, bottom });
  });
}

/** Hands boxes to the core, four numbers each. */
function loadBoxes(core: EditorCoreExports, boxes: ReadonlyArray<RawBox>): void {
  const input = wasmF64(core, core.prepare_scene_input(boxes.length * 4), boxes.length * 4);
  boxes.forEach((box, i) => input.set([box.left, box.top, box.right, box.bottom], i * 4));
}

/** The window one of the core's probes allows around `boxes` on a page, or null. */
export function probeBox(
  probe: 'text_marks_probe' | 'keylines_probe' | 'background_bands_probe',
  page: { width: number; height: number },
  ...boxes: PixelBox[]
): PixelBox | null {
  const core = requireEditorCore();
  loadBoxes(core, boxes);
  return core[probe](page.width, page.height) ? sceneBoxes(core, 1)[0] : null;
}

/** Windows along a long strip of text, to read it a part at a time; empty for other boxes. */
export function stripChunks({ left, top, right, bottom }: PixelBox): PixelBox[] {
  const core = requireEditorCore();
  return sceneBoxes(core, core.strip_chunks(left, top, right, bottom));
}

/** `entries` as they are, with each added one put where it is read. */
export function insertInReadingOrder<T extends { source: RawBox }>(
  entries: ReadonlyArray<T>,
  added: ReadonlyArray<T>,
  rtl: boolean,
): T[] {
  const all = [...entries, ...added];
  const core = requireEditorCore();
  loadBoxes(core, all.map(entry => entry.source));
  core.reading_order_insert(entries.length, rtl);
  return Array.from(wasmF64(core, core.scene_output(), all.length), index => all[index]);
}

/** What a scan found, and with it the user's own boxes where it found nothing. */
export function keepOwnBoxes<T extends { source: RawBox }>(found: ReadonlyArray<T>, own: ReadonlyArray<T>, rtl: boolean): T[] {
  const core = requireEditorCore();
  loadBoxes(core, [...found, ...own].map(entry => entry.source));
  const count = core.boxes_not_found(found.length);
  const kept = Array.from(wasmF64(core, core.scene_output(), count), index => own[index]);
  return insertInReadingOrder(found, kept, rtl);
}
