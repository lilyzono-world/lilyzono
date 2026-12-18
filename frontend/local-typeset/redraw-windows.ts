import {
  asPixelBox,
  type DrawMask,
  type PixelBox,
  type RawBox,
  type RedrawPiece,
  type RedrawWindow,
} from '../types/domain.js';
import { CleanupJsonOp } from '../types/wasm-cleanup.js';
import { pageJson, requireEditorCore } from './wasm.js';

export const MODEL_SIDE = 512;

export function redrawInputSize(box: PixelBox, fixed: boolean): { width: number; height: number } {
  return pageJson(requireEditorCore(), CleanupJsonOp.REDRAW_INPUT_SIZE, { box, fixed });
}

export interface RedrawRegionInput {
  box: PixelBox;
  panel?: PixelBox | null;
  drawMask: DrawMask;
  index?: number;
}

export function overlaps(a: RawBox, b: RawBox, margin = 0): boolean {
  return Boolean(
    requireEditorCore().cleanup_boxes_overlap(
      a.left,
      a.top,
      a.right,
      a.bottom,
      b.left,
      b.top,
      b.right,
      b.bottom,
      margin,
    ),
  );
}

function hydrateWindows(
  regions: ReadonlyArray<RedrawRegionInput>,
  plans: Array<{
    box: RawBox;
    panelIndex: number | null;
    regions: Array<{ regionIndex: number; box: RawBox }>;
  }>,
): RedrawWindow[] {
  return plans.map(plan => ({
    box: asPixelBox(plan.box),
    panel: plan.panelIndex !== null ? regions[plan.panelIndex].panel : undefined,
    regions: plan.regions.map(
      (piece): RedrawPiece => ({
        box: asPixelBox(piece.box),
        drawMask: regions[piece.regionIndex].drawMask,
        index: regions[piece.regionIndex].index,
      }),
    ),
  }));
}

export function redrawWindows(
  regions: ReadonlyArray<RedrawRegionInput>,
  width: number,
  height: number,
  pack = false,
): RedrawWindow[] {
  const plans = pageJson(requireEditorCore(), CleanupJsonOp.REDRAW_WINDOWS, {
    regions: regions.map(r => ({ box: r.box, panel: r.panel })),
    width,
    height,
    pack,
  });
  return hydrateWindows(regions, plans);
}

export function widerRedrawWindow(
  window: RedrawWindow,
  width: number,
  height: number,
): RedrawWindow | null {
  const { panel, regions, box } = window;
  const next = pageJson(requireEditorCore(), CleanupJsonOp.WIDER_REDRAW_WINDOW, {
    box,
    panel,
    regions: regions.map(r => r.box),
    width,
    height,
  });
  return next ? { box: asPixelBox(next), panel, regions } : null;
}

export function fullRedrawWindow(
  { box, panel, regions }: RedrawWindow,
  width: number,
  height: number,
): RedrawWindow | null {
  const next = pageJson(requireEditorCore(), CleanupJsonOp.FULL_REDRAW_WINDOW, {
    box,
    panel,
    regions: regions.map(r => r.box),
    width,
    height,
  });
  return next ? { box: asPixelBox(next), panel, regions } : null;
}

export function compactRedrawWindows(
  regions: ReadonlyArray<RedrawRegionInput>,
  width: number,
  height: number,
): RedrawWindow[] {
  const plans = pageJson(requireEditorCore(), CleanupJsonOp.COMPACT_REDRAW_WINDOWS, {
    regions: regions.map(r => ({ box: r.box, panel: r.panel })),
    width,
    height,
  });
  return hydrateWindows(regions, plans);
}

/**
 * Plans Koharu-style wide-context inference windows (default 192px context around each tight
 * mask, snapped to 32px multiples up to 512x512, clamped to each owning panel) and merges
 * overlapping same-panel windows whenever their combined span fits in one pass.
 */
export function wideContextRedrawWindows(
  regions: ReadonlyArray<RedrawRegionInput>,
  width: number,
  height: number,
  context = 192,
): RedrawWindow[] {
  const plans = pageJson(requireEditorCore(), CleanupJsonOp.WIDE_CONTEXT_REDRAW_WINDOWS, {
    regions: regions.map(r => ({ box: r.box, panel: r.panel })),
    width,
    height,
    context,
  });
  return hydrateWindows(regions, plans);
}

/** Give large lettering wider native context, then infer at model resolution.
 * The output selection stays at native resolution; the expanded window is only context.
 */
export function contextualRedrawWindow(window: RedrawWindow, width: number, height: number): RedrawWindow {
  const { panel, regions, box } = window;
  const next = pageJson(requireEditorCore(), CleanupJsonOp.CONTEXTUAL_REDRAW_WINDOW, {
    box,
    panel,
    regions: regions.map(r => r.box),
    width,
    height,
  });
  return { box: asPixelBox(next), panel, regions };
}
