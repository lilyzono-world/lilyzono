import {
  asPixelBox,
  type DrawMask,
  type PixelBox,
  type RawBox,
  type RedrawPiece,
  type RedrawWindow,
} from '../types/domain.js';

export const MODEL_SIDE = 512;
const CORE_SIDE = MODEL_SIDE - 128;
const GROUP_DISTANCE = MODEL_SIDE / 4;

export function redrawInputSize(box: PixelBox, fixed: boolean): { width: number; height: number } {
  if (fixed) return { width: MODEL_SIDE, height: MODEL_SIDE };
  const width = box.right - box.left, height = box.bottom - box.top;
  const scale = Math.min(1, MODEL_SIDE / Math.max(width, height));
  return { width: Math.ceil(width * scale / 32) * 32, height: Math.ceil(height * scale / 32) * 32 };
}

export interface RedrawRegionInput {
  box: PixelBox;
  panel?: PixelBox | null;
  drawMask: DrawMask;
  index?: number;
}

function merged(a: PixelBox, b: PixelBox): PixelBox {
  return asPixelBox({
    left: Math.min(a.left, b.left),
    top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom),
  });
}

export function overlaps(a: RawBox, b: RawBox, margin = 0): boolean {
  return (
    a.left < b.right + margin &&
    b.left < a.right + margin &&
    a.top < b.bottom + margin &&
    b.top < a.bottom + margin
  );
}

function samePanel(a: PixelBox | null | undefined, b: PixelBox | null | undefined): boolean {
  return (
    a === b ||
    !!(a && b && a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom)
  );
}

function windowStart(
  low: number,
  high: number,
  length: number,
  page: number,
  panelLow?: number,
  panelHigh?: number,
): number {
  const start = Math.floor((low + high - length) / 2);
  if (panelLow === undefined || panelHigh === undefined) return Math.max(0, Math.min(page - length, start));
  // The model input remains aligned even if a narrow panel needs padding.
  return Math.max(panelLow, Math.min(panelHigh - length, start));
}

export function redrawWindows(
  regions: ReadonlyArray<RedrawRegionInput>,
  width: number,
  height: number,
  pack = false,
): RedrawWindow[] {
  const groups: RedrawWindow[] = [];
  for (const region of regions) {
    const { box, panel } = region;
    for (let top = box.top; top < box.bottom; top += CORE_SIDE) {
      for (let left = box.left; left < box.right; left += CORE_SIDE) {
        const piece = asPixelBox({
          left,
          top,
          right: Math.min(box.right, left + CORE_SIDE),
          bottom: Math.min(box.bottom, top + CORE_SIDE),
        });
        const own: RedrawPiece = { box: piece, drawMask: region.drawMask, index: region.index };
        const group = groups.find(candidate => {
          if (!samePanel(panel, candidate.panel)) return false;
          if (!pack && !overlaps(candidate.box, piece, GROUP_DISTANCE)) return false;
          const area = merged(candidate.box, piece);
          return area.right - area.left <= CORE_SIDE && area.bottom - area.top <= CORE_SIDE;
        });
        if (group) {
          group.box = merged(group.box, piece);
          group.regions.push(own);
        } else {
          groups.push({ box: piece, panel, regions: [own] });
        }
      }
    }
  }
  return groups.map(({ box, panel, regions: groupRegions }) => {
    const left = windowStart(box.left, box.right, MODEL_SIDE, width, panel?.left, panel?.right);
    const top = windowStart(box.top, box.bottom, MODEL_SIDE, height, panel?.top, panel?.bottom);
    return {
      box: asPixelBox({ left, top, right: left + MODEL_SIDE, bottom: top + MODEL_SIDE }),
      panel,
      regions: groupRegions,
    };
  });
}

const CONTEXT = 64;
const MIN_WINDOW = 160;

function windowSide(span: number, available?: number, margin = span <= 96 ? 48 : CONTEXT): number {
  const desired = Math.ceil((span + 2 * margin) / 32) * 32;
  const ceiling =
    available === undefined ? MODEL_SIDE : Math.min(MODEL_SIDE, Math.ceil(available / 32) * 32);
  return Math.max(MIN_WINDOW, Math.min(ceiling, desired));
}

function positionedWindow(
  box: PixelBox,
  panel: PixelBox | null | undefined,
  regions: RedrawPiece[],
  width: number,
  height: number,
  margin?: number,
): RedrawWindow {
  const w = windowSide(box.right - box.left, panel ? panel.right - panel.left : undefined, margin);
  const h = windowSide(box.bottom - box.top, panel ? panel.bottom - panel.top : undefined, margin);
  const left = windowStart(box.left, box.right, w, width, panel?.left, panel?.right);
  const top = windowStart(box.top, box.bottom, h, height, panel?.top, panel?.bottom);
  return {
    box: asPixelBox({ left, top, right: left + w, bottom: top + h }),
    panel,
    regions,
  };
}

const BOX_EDGES = ['left', 'top', 'right', 'bottom'] as const;

export function widerRedrawWindow(
  window: RedrawWindow,
  width: number,
  height: number,
): RedrawWindow | null {
  const { panel, regions, box } = window;
  const lettering = regions.map(region => region.box).reduce(merged);
  const wider = positionedWindow(lettering, panel, regions, width, height, 112);
  if (BOX_EDGES.every(edge => box[edge] === wider.box[edge])) return null;
  return wider;
}

export function fullRedrawWindow(
  { box, panel, regions }: RedrawWindow,
  width: number,
  height: number,
): RedrawWindow | null {
  const lettering = regions.map(region => region.box).reduce(merged);
  const left = windowStart(lettering.left, lettering.right, MODEL_SIDE, width, panel?.left, panel?.right);
  const top = windowStart(lettering.top, lettering.bottom, MODEL_SIDE, height, panel?.top, panel?.bottom);
  const full = asPixelBox({ left, top, right: left + MODEL_SIDE, bottom: top + MODEL_SIDE });
  return BOX_EDGES.every(edge => box[edge] === full[edge]) ? null : { box: full, panel, regions };
}

function windowCost(box: PixelBox): number {
  return windowSide(box.right - box.left) * windowSide(box.bottom - box.top);
}

export function compactRedrawWindows(
  regions: ReadonlyArray<RedrawRegionInput>,
  width: number,
  height: number,
): RedrawWindow[] {
  const groups: RedrawWindow[] = [];
  for (const { box, drawMask, panel, index } of regions) {
    for (let top = box.top; top < box.bottom; top += CORE_SIDE) {
      for (let left = box.left; left < box.right; left += CORE_SIDE) {
        const piece = asPixelBox({
          left,
          top,
          right: Math.min(box.right, left + CORE_SIDE),
          bottom: Math.min(box.bottom, top + CORE_SIDE),
        });
        groups.push({ box: piece, panel, regions: [{ box: piece, drawMask, index }] });
      }
    }
  }
  // Coalesce the pairs with the greatest reduction in inference pixels.
  while (groups.length > 1) {
    let saving = 0;
    let selected: { a: number; b: number; box: PixelBox } | undefined;
    for (let a = 0; a < groups.length; a++) {
      for (let b = a + 1; b < groups.length; b++) {
        const first = groups[a].box, second = groups[b].box;
        if (!samePanel(groups[a].panel, groups[b].panel)) continue;
        const box = merged(first, second);
        if (box.right - box.left > CORE_SIDE || box.bottom - box.top > CORE_SIDE) continue;
        const reduction = windowCost(first) + windowCost(second) - windowCost(box);
        if (reduction > saving) {
          saving = reduction;
          selected = { a, b, box };
        }
      }
    }
    if (!selected) break;
    const { a, b, box } = selected;
    groups[a].box = box;
    groups[a].regions.push(...groups[b].regions);
    groups.splice(b, 1);
  }
  return groups.map(({ box, panel, regions: groupRegions }) =>
    positionedWindow(box, panel, groupRegions, width, height),
  );
}

const WIDE_MIN_WINDOW = 288;

function widePositionedWindow(
  box: PixelBox,
  panel: PixelBox | null | undefined,
  regions: RedrawPiece[],
  width: number,
  height: number,
  margin: number,
): RedrawWindow {
  const fit = (span: number, available?: number): number => {
    const desired = Math.ceil((span + 2 * margin) / 32) * 32;
    const panelCap =
      available === undefined
        ? MODEL_SIDE
        : available >= MIN_WINDOW
          ? Math.floor(available / 32) * 32
          : Math.ceil(available / 32) * 32;
    const ceiling = Math.min(MODEL_SIDE, panelCap);
    const floor = Math.min(ceiling, WIDE_MIN_WINDOW);
    return Math.max(floor, Math.min(ceiling, desired));
  };
  const w = fit(box.right - box.left, panel ? panel.right - panel.left : undefined);
  const h = fit(box.bottom - box.top, panel ? panel.bottom - panel.top : undefined);
  const left = windowStart(box.left, box.right, w, width, panel?.left, panel?.right);
  const top = windowStart(box.top, box.bottom, h, height, panel?.top, panel?.bottom);
  return {
    box: asPixelBox({ left, top, right: left + w, bottom: top + h }),
    panel,
    regions,
  };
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
  const pieces: Array<{ span: PixelBox; window: RedrawWindow }> = [];
  for (const { box, drawMask, panel, index } of regions) {
    for (let top = box.top; top < box.bottom; top += CORE_SIDE) {
      for (let left = box.left; left < box.right; left += CORE_SIDE) {
        const piece = asPixelBox({
          left,
          top,
          right: Math.min(box.right, left + CORE_SIDE),
          bottom: Math.min(box.bottom, top + CORE_SIDE),
        });
        const entry: RedrawPiece = { box: piece, drawMask, index };
        pieces.push({
          span: piece,
          window: widePositionedWindow(piece, panel, [entry], width, height, context),
        });
      }
    }
  }
  const contains = (outer: PixelBox, inner: PixelBox): boolean =>
    outer.left <= inner.left && outer.top <= inner.top && outer.right >= inner.right && outer.bottom >= inner.bottom;

  while (pieces.length > 1) {
    let bestSaving = -Infinity;
    let best: { a: number; b: number; span: PixelBox; window: RedrawWindow } | undefined;
    for (let a = 0; a < pieces.length; a++) {
      for (let b = a + 1; b < pieces.length; b++) {
        const first = pieces[a], second = pieces[b];
        if (!samePanel(first.window.panel, second.window.panel)) continue;
        if (!overlaps(first.window.box, second.window.box)) continue;
        const span = merged(first.span, second.span);
        if (span.right - span.left > MODEL_SIDE || span.bottom - span.top > MODEL_SIDE) continue;
        const combinedRegions = [...first.window.regions, ...second.window.regions];
        const candidate = widePositionedWindow(span, first.window.panel, combinedRegions, width, height, context);
        if (!combinedRegions.every(piece => contains(candidate.box, piece.box))) continue;
        const areaOf = (box: PixelBox): number => (box.right - box.left) * (box.bottom - box.top);
        const saving = areaOf(first.window.box) + areaOf(second.window.box) - areaOf(candidate.box);
        if (saving > bestSaving && areaOf(candidate.box) <= MODEL_SIDE * MODEL_SIDE) {
          bestSaving = saving;
          best = { a, b, span, window: candidate };
        }
      }
    }
    if (!best) break;
    pieces[best.a] = { span: best.span, window: best.window };
    pieces.splice(best.b, 1);
  }
  return pieces.map(item => item.window);
}

/** Give large lettering wider native context, then infer at model resolution.
 * The output selection stays at native resolution; the expanded window is only context.
 */
export function contextualRedrawWindow(window: RedrawWindow, width: number, height: number): RedrawWindow {
  const { panel, regions } = window;
  const ink = regions.map(region => region.box).reduce(merged);
  const side = Math.min(1024, Math.max(768,
    Math.ceil(Math.max(ink.right - ink.left, ink.bottom - ink.top) * 2 / 32) * 32));
  const w = Math.min(side, panel ? panel.right - panel.left : width);
  const h = Math.min(side, panel ? panel.bottom - panel.top : height);
  const left = windowStart(ink.left, ink.right, w, width, panel?.left, panel?.right);
  const top = windowStart(ink.top, ink.bottom, h, height, panel?.top, panel?.bottom);
  return { box: asPixelBox({ left, top, right: left + w, bottom: top + h }), panel, regions };
}
