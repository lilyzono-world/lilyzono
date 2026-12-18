import {
  asPixelBox,
  type DrawMask,
  type PixelBox,
  type RawBox,
  type RedrawPiece,
  type RedrawWindow,
} from '../types/domain.js';
import { type EditorCoreExports, wasmF64 } from '../types/wasm.js';
import { requireEditorCore } from './wasm.js';

// Planning of LaMa windows is done in crates/pipeline (cleanup::windows);
// these functions pass boxes across the WASM boundary and put each piece
// back together with its region's mask and index.

export const MODEL_SIDE = 512;

export interface RedrawRegionInput {
  box: PixelBox;
  panel?: PixelBox | null;
  drawMask: DrawMask;
  index?: number;
}

export function overlaps(a: RawBox, b: RawBox, margin = 0): boolean {
  return (
    a.left < b.right + margin &&
    b.left < a.right + margin &&
    a.top < b.bottom + margin &&
    b.top < a.bottom + margin
  );
}

function prepare(core: EditorCoreExports, boxes: ReadonlyArray<{ box: RawBox; panel?: RawBox | null }>): void {
  const input = wasmF64(core, core.prepare_redraw_regions(boxes.length), boxes.length * 9);
  boxes.forEach(({ box, panel }, i) => {
    input.set([box.left, box.top, box.right, box.bottom, panel ? 1 : 0], i * 9);
    if (panel) input.set([panel.left, panel.top, panel.right, panel.bottom], i * 9 + 5);
  });
}

const boxAt = (values: Float64Array, at: number): PixelBox =>
  asPixelBox({ left: values[at], top: values[at + 1], right: values[at + 2], bottom: values[at + 3] });

function plan(
  regions: ReadonlyArray<RedrawRegionInput>,
  width: number,
  height: number,
  kind: 0 | 1 | 2,
  option: number,
): RedrawWindow[] {
  const core = requireEditorCore();
  prepare(core, regions);
  const length = core.redraw_windows(kind, width, height, option);
  const values = wasmF64(core, core.redraw_output(), length).slice();
  const windows: RedrawWindow[] = [];
  let at = 1;
  for (let w = 0; w < values[0]; w++) {
    const box = boxAt(values, at);
    const count = values[at + 4];
    at += 5;
    const pieces: RedrawPiece[] = [];
    // The window's panel is the panel of its first piece's region.
    let panel: PixelBox | null | undefined;
    for (let p = 0; p < count; p++, at += 5) {
      const region = regions[values[at + 4]];
      if (p === 0) panel = region.panel;
      pieces.push({ box: boxAt(values, at), drawMask: region.drawMask, index: region.index });
    }
    windows.push({ box, panel, regions: pieces });
  }
  return windows;
}

export function redrawInputSize(box: PixelBox, fixed: boolean): { width: number; height: number } {
  const core = requireEditorCore();
  const [width, height] = wasmF64(core, core.redraw_input_size(box.left, box.top, box.right, box.bottom, fixed), 2);
  return { width, height };
}

/** Fixed 512 px windows; `pack` lets distant pieces share a window. */
export function redrawWindows(
  regions: ReadonlyArray<RedrawRegionInput>,
  width: number,
  height: number,
  pack = false,
): RedrawWindow[] {
  return plan(regions, width, height, 0, pack ? 1 : 0);
}

/** Windows sized to their lettering, merged where that saves model input. */
export function compactRedrawWindows(
  regions: ReadonlyArray<RedrawRegionInput>,
  width: number,
  height: number,
): RedrawWindow[] {
  return plan(regions, width, height, 1, 0);
}

/** Windows with `context` px of page around each piece, kept to its panel. */
export function wideContextRedrawWindows(
  regions: ReadonlyArray<RedrawRegionInput>,
  width: number,
  height: number,
  context = 192,
): RedrawWindow[] {
  return plan(regions, width, height, 2, context);
}

function windowBox(
  run: (core: EditorCoreExports) => number,
  { panel, regions }: RedrawWindow,
): PixelBox | null {
  if (!regions.length) throw new TypeError('A redraw window needs at least one piece.');
  const core = requireEditorCore();
  prepare(core, regions.map(piece => ({ box: piece.box, panel })));
  return run(core) ? boxAt(wasmF64(core, core.redraw_output(), 4), 0) : null;
}

/** A 512 px window over the same pieces, or null if that is this window. */
export function fullRedrawWindow(window: RedrawWindow, width: number, height: number): RedrawWindow | null {
  const { box } = window;
  const full = windowBox(core => core.redraw_full_window(width, height, box.left, box.top, box.right, box.bottom), window);
  return full ? { box: full, panel: window.panel, regions: window.regions } : null;
}

/** Give large lettering wider native context, then infer at model resolution.
 * The output selection stays at native resolution; the expanded window is only context.
 */
export function contextualRedrawWindow(window: RedrawWindow, width: number, height: number): RedrawWindow {
  const box = windowBox(core => core.redraw_context_window(width, height), window)!;
  return { box, panel: window.panel, regions: window.regions };
}
