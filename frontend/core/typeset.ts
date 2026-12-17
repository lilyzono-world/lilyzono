import { require2d } from '../types/dom.js';
import type { DialogueEntry, TargetLanguage } from '../types/domain.js';
import type { BalloonContour, EditorCoreExports, LayoutPosition, LayoutResult } from '../types/wasm.js';
import { fitLayout } from './layout.js';
import { letteringContours } from '../local-typeset/lettering-contour.js';
import { printableEntries } from './fonts.js';
import { measureTextWithSpacing, paint, textFont } from './paint.js';
import { canOpenSfxRoom, openSfxRooms } from '../local-typeset/sfx-room.js';
import { editorCore } from '../local-typeset/wasm.js';

export interface TypesetOptions {
  /** Entire restored page, not a mask or a transparent patch. Defaults to the original. */
  background?: Blob;
  language?: TargetLanguage;
  /** A font already available in this document. Per-entry styles take precedence. */
  font?: string;
  /** Optional local typeface for automatic large display text only. */
  displayFont?: string;
  uniform?: boolean;
}

export interface TypesetResult {
  png: Blob;
  positions: LayoutPosition[];
  /** One-based region numbers that could not be fitted and were not drawn. */
  overflow: number[];
}

function layOutPage(
  core: EditorCoreExports,
  context: CanvasRenderingContext2D,
  entries: DialogueEntry[],
  balloonContours: Array<BalloonContour | null>,
  family: string,
  language: TargetLanguage,
  { background, uniform }: TypesetOptions,
): LayoutResult {
  if (!entries.length) return { positions: [], layers: [], overflow: [] };
  const { width, height } = context.canvas;
  context.textAlign = 'left';
  context.textBaseline = 'middle';
  const glyphMetrics = entries.map(entry => {
    context.font = textFont(100, entry.style?.font?.trim() || family, entry.style);
    const words = [...new Set(entry.translation.split(/\s+/u).filter(Boolean))];
    let above = 0.5, below = 0.5, side = 0;
    for (const word of words) {
      const metrics = context.measureText(word);
      above = Math.max(above, (metrics.actualBoundingBoxAscent || 0) / 100);
      below = Math.max(below, (metrics.actualBoundingBoxDescent || 0) / 100);
      side = Math.max(side, (metrics.actualBoundingBoxLeft || 0) / 100,
        ((metrics.actualBoundingBoxRight || 0) - metrics.width) / 100);
    }
    return { above, below, side };
  });
  const fit = (regions: DialogueEntry[], sfxSizeLimits?: Array<number | null>): LayoutResult =>
    fitLayout(core, {
      entries: regions, width, height, uniform, language, font: family,
      sfxSizeLimits, balloonContours, glyphMetrics,
    }, (text, size, index) => {
      const style = regions[index].style;
      context.font = textFont(size, style?.font?.trim() || family, style);
      return measureTextWithSpacing(context, text, style?.letterSpacing);
    });
  const original = fit(entries);
  if (!background || !entries.some(canOpenSfxRoom)) return original;

  // Probe the restored page, keeping only larger single-line effects that still fit.
  const sfxScale = language === 'vi' ? 1.2 : 1.5;
  const anchored = openSfxRooms(core, context.canvas, context.canvas, entries, original);
  const nominal = fit(anchored);
  const nominalIndices = new Set(
    nominal.positions
      .filter(({ index, lines }) => anchored[index] !== entries[index] && lines.length === 1)
      .map(({ index }) => index),
  );
  const baseEntries = anchored.map((entry, index) => (nominalIndices.has(index) ? entry : entries[index]));
  const base = baseEntries.every((entry, index) => entry === anchored[index]) ? nominal : fit(baseEntries);
  const larger = openSfxRooms(core, context.canvas, context.canvas, entries, base, sfxScale);
  const before = new Map(base.positions.map(position => [position.index, position]));
  const limits = entries.map((entry, index) => {
    const position = before.get(index);
    return larger[index] !== entry && position?.lines.length === 1
      ? Math.round(position.size * sfxScale)
      : null;
  });
  const trialEntries = larger.map((entry, index) => (limits[index] ? entry : baseEntries[index]));
  const trial = fit(trialEntries, limits);
  const fitted = new Set(
    trial.positions
      .filter(({ index, size, lines }) => {
        const prev = before.get(index);
        return Boolean(limits[index] && lines.length === 1 && prev && size > prev.size);
      })
      .map(({ index }) => index),
  );
  const accepted = trialEntries.map((entry, index) => (fitted.has(index) ? entry : baseEntries[index]));
  return accepted.every((entry, index) => entry === trialEntries[index])
    ? trial
    : fit(
        accepted,
        limits.map((limit, index) => (fitted.has(index) ? limit : null)),
      );
}

function encodePng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) resolve(blob);
      else reject(new Error('The browser could not encode the lettered PNG.'));
    }, 'image/png');
  });
}

/** Fit and paint translations at native resolution. Does not run detection or restoration. */
export async function typeset(
  image: Blob,
  entries: readonly DialogueEntry[],
  options: TypesetOptions = {},
): Promise<TypesetResult> {
  const { language = 'vi', background } = options;
  const family = options.font?.trim() || 'Arial';
  const core = await editorCore();
  const canvas = document.createElement('canvas');
  try {
    const raw = await createImageBitmap(image);
    let context: CanvasRenderingContext2D;
    try {
      canvas.width = raw.width;
      canvas.height = raw.height;
      context = require2d(canvas, { willReadFrequently: true });
      context.drawImage(raw, 0, 0);
    } finally { raw.close(); }

    const printable = await printableEntries(core, entries, language, family, canvas, options.displayFont?.trim());
    // Read the outlines before replacing the page. A restored background can
    // contain transparent pixels, so drawing it over the original is not enough.
    const contours = letteringContours(core, context, image, printable);
    if (background && background !== image) {
      const clean = await createImageBitmap(background);
      try {
        if (clean.width !== canvas.width || clean.height !== canvas.height) {
          throw new RangeError('The background must match the original image dimensions.');
        }
        context.clearRect(0, 0, canvas.width, canvas.height);
        context.drawImage(clean, 0, 0);
      } finally { clean.close(); }
    }
    const { positions, overflow } = layOutPage(core, context, printable, contours, family, language, options);
    for (const position of positions) if (position.visible !== false) paint(context, position, family);
    return { png: await encodePng(canvas), positions, overflow };
  } finally {
    canvas.width = canvas.height = 0;
  }
}
