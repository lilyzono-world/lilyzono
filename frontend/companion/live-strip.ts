import type { DetectedLayoutEntry } from '../types/domain.js';
import { shiftedFrame } from './live-pixels.js';

// Keep only the vertical extent of each replacement, not the OCR masks or the whole layout.
type Band = { top: number; bottom: number };
export type LiveResult = { pixels: ImageData | null; bands: Band[] };
export type PreviousFrame = { frame: ImageData; result: LiveResult };

type Strip = {
  previous: LiveResult;
  shift: number;
  columns: number;
  top: number;
  height: number;
};

/** Rows at the top and bottom that the browser may draw over, EDGE of window_frames/live.rs. */
const EDGE = 4;

/** Leave room to read balloons that were clipped at the old viewport edge. */
export async function freshStrip(previous: PreviousFrame | undefined, frame: ImageData): Promise<Strip | undefined> {
  if (!previous || previous.frame.width !== frame.width || previous.frame.height !== frame.height) return;
  const { rows: shift, columns } = await shiftedFrame(previous.frame, frame).catch(() => null) ?? { rows: 0, columns: 0 };
  // A zero shift with a different digest might be a changed subtitle or panel.
  if (!shift || !Number.isInteger(shift)) return;
  const padding = Math.max(96, Math.min(320, Math.ceil(frame.height / 4)));
  const height = Math.abs(shift) + padding;
  if (height >= frame.height) return;
  return { previous: previous.result, shift, columns, top: shift > 0 ? frame.height - height : 0, height };
}

function band(entry: DetectedLayoutEntry, height: number, offset: number): Band {
  const boxes = [entry.source, entry.room ?? entry.source, entry.balloon ?? entry.source];
  return {
    top: offset + Math.floor(Math.min(...boxes.map(box => box.top)) * height),
    bottom: offset + Math.ceil(Math.max(...boxes.map(box => box.bottom)) * height),
  };
}

export type Join = { strip: Strip; seam: number; retained: Band[]; source: DetectedLayoutEntry[] };

/** Choose one cut in the padding, clear of old and new lettering. If there is no safe
 * cut, read the full frame instead, before sending anything for translation. */
export function joinStrip(strip: Strip, height: number, source: DetectedLayoutEntry[]): Join | undefined {
  const { shift, top, previous } = strip;
  const below = shift > 0;
  const old = previous.bands.map(b => ({ top: b.top - shift, bottom: b.bottom - shift }))
    .filter(b => b.bottom > 0 && b.top < height);
  const fresh = source.map(entry => band(entry, strip.height, top));
  const bands = [...old, ...fresh];
  if (bands.some(b => !Number.isFinite(b.top) || !Number.isFinite(b.bottom) || b.bottom <= b.top)) return;
  const margin = 8;
  let seam = below ? height - shift : -shift;
  for (;;) {
    const crossing = bands.find(b => b.top - margin < seam && b.bottom + margin > seam);
    if (!crossing) break;
    seam = below ? crossing.top - margin : crossing.bottom + margin;
    if (below ? seam <= top + margin : seam >= strip.height - margin) return;
  }
  const keep = (b: Band): boolean => below ? b.bottom <= seam : b.top >= seam;
  // Don't discard a previous translation if the crop missed its balloon entirely.
  if (old.some(b => !keep(b) && !fresh.some(f => f.bottom > b.top && f.top < b.bottom))) return;
  return { strip, seam, retained: old.filter(keep), source: source.filter((_, index) => !keep(fresh[index])) };
}

export function composeFrame(
  frame: ImageData, pixels: ImageData | null, visible: DetectedLayoutEntry[], join?: Join,
): LiveResult {
  if (!join) return { pixels, bands: visible.map(entry => band(entry, frame.height, 0)) };
  const { strip, seam, retained } = join;
  const { shift, columns, previous, top, height } = strip;
  const added = visible.map(entry => band(entry, height, top));
  const bands = shift > 0 ? [...retained, ...added] : [...added, ...retained];
  if (!bands.length) return { pixels: null, bands };

  const canvas = new OffscreenCanvas(frame.width, frame.height);
  const context = canvas.getContext('2d')!;
  try {
    // The old viewport moves by -shift. A blank strip must still reveal the new original.
    context.putImageData(frame, 0, 0);
    if (retained.length && previous.pixels) context.putImageData(previous.pixels, 0, -shift, 0, EDGE, columns, frame.height - 2 * EDGE);
    const start = shift > 0 ? seam : 0;
    const rows = shift > 0 ? frame.height - seam : seam;
    const offset = pixels ? top : 0;
    context.putImageData(pixels ?? frame, 0, offset, 0, start - offset, frame.width, rows);
    return { pixels: context.getImageData(0, 0, frame.width, frame.height), bands };
  } finally {
    canvas.width = canvas.height = 0;
  }
}
