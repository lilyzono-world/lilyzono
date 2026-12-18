import { require2d } from '../types/dom.js';
import type { DialogueEntry, TargetLanguage } from '../types/domain.js';
import type { BalloonContour, EditorCoreExports, LayoutPosition, LayoutResult } from '../types/wasm.js';
import { fitLayout } from './layout.js';
import { letteringContours } from '../local-typeset/lettering-contour.js';
import { printableEntries } from './fonts.js';
import { expandSfxRooms, measureGlyphMetrics, measureTextWithSpacing, paint, textFont } from './paint.js';
import { canOpenSfxRoom } from '../local-typeset/sfx-room.js';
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
  const glyphMetrics = measureGlyphMetrics(core, context, entries, family, true);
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
  return expandSfxRooms(core, context.canvas, context.canvas, entries, original, language, fit).result;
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
