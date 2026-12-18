import { require2d } from '../types/dom.js';
import {
  type CleanupMode,
  type CleanupStrategy,
  type DialogueEntry,
  type NormalizedBox,
  type PsdExportLayer,
  type TargetLanguage,
  type ImageScene,
} from '../types/domain.js';
import { type LayoutLayerSpec, type LayoutPosition, type LayoutResult, PageJsonOp } from '../types/wasm.js';
import { isDisplayLettering } from './display-lettering.js';
import { balanceMangaVi } from './manga-vi.js';
import { withCompoundGaps } from './vi-compounds.js';
import { pixelBox } from './geometry.js';
import { letteringContours } from './lettering-contour.js';
import {
  hasPresetFont,
  MANGA_DIALOGUE_FONT,
  withRoleFonts,
  prepareDisplayFont,
  prepareEnglishDialogueFont,
  preparePresetFonts,
  prepareVietnameseHandwriting,
  prepareVietnameseRoleFonts,
  VIETNAMESE_HANDWRITING_FONT,
  vietnameseFallbackFont,
} from './preset-fonts.js';
import { canOpenSfxRoom, openSfxRooms } from './sfx-room.js';
import { editorCore, pageJson } from './wasm.js';
import { blockGeometry } from './image-scene.js';

const DEFAULT_FONT = 'Arial';

function canvas(width: number, height: number): HTMLCanvasElement {
  const result = document.createElement('canvas');
  result.width = width;
  result.height = height;
  return result;
}

function textFont(size: number, family: string, { bold, italic }: { bold?: boolean; italic?: boolean } = {}): string {
  const safe = family.replace(/["\\\r\n]/g, '');
  return `${italic ? 'italic ' : ''}${bold ? 'bold ' : ''}${size}px "${safe}", Arial, sans-serif`;
}

/** Samples BT.601 luminance inside `box` to distinguish dark backgrounds from light paper. */
export function computeRegionContrast(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  box: NormalizedBox,
): { dark: boolean; luma: number } {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    return { dark: false, luma: 255 };
  }
  const left = Math.max(0, Math.min(width - 1, Math.floor(box.left * width)));
  const top = Math.max(0, Math.min(height - 1, Math.floor(box.top * height)));
  const right = Math.max(left + 1, Math.min(width, Math.ceil(box.right * width)));
  const bottom = Math.max(top + 1, Math.min(height, Math.ceil(box.bottom * height)));
  const bw = right - left;
  const bh = bottom - top;
  const step = Math.max(1, Math.floor(Math.sqrt((bw * bh) / 400)));
  let totalLuma = 0;
  let count = 0;
  for (let y = top; y < bottom; y += step) {
    const rowOff = y * width;
    for (let x = left; x < right; x += step) {
      const idx = (rowOff + x) * 4;
      if (rgba[idx + 3] < 16) continue;
      totalLuma += rgba[idx] * 0.299 + rgba[idx + 1] * 0.587 + rgba[idx + 2] * 0.114;
      count++;
    }
  }
  if (!count) return { dark: false, luma: 255 };
  const luma = totalLuma / count;
  return { dark: luma < 120, luma: Math.round(luma) };
}

async function draw(context: CanvasRenderingContext2D, blob?: Blob | null): Promise<void> {
  if (!blob) return;
  const image = await createImageBitmap(blob);
  try {
    context.drawImage(image, 0, 0);
  } finally {
    image.close();
  }
}

const GRAPHEME_SEGMENTER =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : undefined;

const VERTICAL_ROTATE_RE = /^[\u2014\u2013\u2026()[\]{}「」『』（）【】〈〉《》\-~〜]$/;

export function splitGraphemes(text: string): string[] {
  if (!text) return [];
  if (GRAPHEME_SEGMENTER) {
    return Array.from(GRAPHEME_SEGMENTER.segment(text), seg => seg.segment);
  }
  return Array.from(text);
}

function clampSpacing(px?: number): number {
  return typeof px === 'number' && Number.isFinite(px) ? Math.max(-4, Math.min(20, px)) : 0;
}

/** Measures horizontal text width with cross-browser grapheme letter spacing (works even on Safari). */
export function measureTextWithSpacing(
  context: CanvasRenderingContext2D,
  text: string,
  letterSpacing?: number,
): number {
  (context as unknown as { letterSpacing?: string }).letterSpacing = '0px';
  const px = clampSpacing(letterSpacing);
  if (!px || !text) return context.measureText(text).width;
  const glyphs = splitGraphemes(text);
  if (glyphs.length <= 1) return context.measureText(text).width;
  let width = 0;
  for (const glyph of glyphs) width += context.measureText(glyph).width;
  return Math.max(0, width + (glyphs.length - 1) * px);
}

/** Draws horizontal text honoring per-grapheme tracking identically across Chromium, Firefox, and Safari. */
export function drawTextWithSpacing(
  context: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  letterSpacing: number | undefined,
  mode: 'fill' | 'stroke',
  align: CanvasTextAlign,
): void {
  const px = clampSpacing(letterSpacing);
  if (!px || !text) {
    if (mode === 'stroke') context.strokeText(text, x, y);
    else context.fillText(text, x, y);
    return;
  }
  const glyphs = splitGraphemes(text);
  if (glyphs.length <= 1) {
    if (mode === 'stroke') context.strokeText(text, x, y);
    else context.fillText(text, x, y);
    return;
  }
  const totalWidth = measureTextWithSpacing(context, text, px);
  let cursor = align === 'left' ? x : align === 'right' ? x - totalWidth : x - totalWidth / 2;
  const prevAlign = context.textAlign;
  context.textAlign = 'left';
  try {
    for (const glyph of glyphs) {
      if (mode === 'stroke') context.strokeText(glyph, cursor, y);
      else context.fillText(glyph, cursor, y);
      cursor += context.measureText(glyph).width + px;
    }
  } finally {
    context.textAlign = prevAlign;
  }
}

/** Splits lines into vertical top-to-bottom grapheme columns ordered right-to-left. */
export function layOutVerticalColumns(text: string, maxCharsPerCol: number): string[][] {
  const cap = Math.max(1, Math.round(maxCharsPerCol));
  const columns: string[][] = [];
  for (const line of text.split(/\r?\n/u)) {
    const glyphs = splitGraphemes(line);
    if (!glyphs.length) {
      columns.push([]);
      continue;
    }
    for (let i = 0; i < glyphs.length; i += cap) {
      columns.push(glyphs.slice(i, i + cap));
    }
  }
  return columns.length ? columns : [[]];
}

function applyFillStyle(
  context: CanvasRenderingContext2D,
  fill: [number, number, number] | undefined,
  fillEnd: [number, number, number] | undefined,
  x: number,
  topY: number,
  bottomY: number,
): void {
  const start = fill ? `rgb(${fill.join(',')})` : '#000';
  if (
    Array.isArray(fillEnd) &&
    fillEnd.length >= 3 &&
    typeof context.createLinearGradient === 'function' &&
    bottomY > topY
  ) {
    const gradient = context.createLinearGradient(x, topY, x, bottomY);
    gradient.addColorStop(0, start);
    gradient.addColorStop(1, `rgb(${fillEnd.slice(0, 3).join(',')})`);
    context.fillStyle = gradient;
    return;
  }
  context.fillStyle = start;
}

function paintVertical(
  context: CanvasRenderingContext2D,
  position: LayoutPosition,
  family: string,
): void {
  const { lines, size, x, y, box, stroke, font, fill, fillEnd, strokeFill, bold, italic, rotate, shadow, letterSpacing } =
    position;
  const text = lines.join('\n').trim();
  if (!text) return;
  const spacing = clampSpacing(letterSpacing);
  const availW = box?.width && box.width > 12 ? box.width * 0.92 : Math.max(size * 2, 48);
  const availH = box?.height && box.height > 12 ? box.height * 0.9 : Math.max(size * 3, 72);
  let drawSize = Math.max(6, size);
  let stepY = Math.max(8, drawSize * 1.05 + spacing);
  let cols = layOutVerticalColumns(text, Math.floor(availH / stepY));
  let colPitch = drawSize * 1.24;
  if (cols.length * colPitch > availW && cols.length > 0) {
    const shrink = Math.max(0.45, availW / (cols.length * colPitch));
    drawSize = Math.max(6, drawSize * shrink);
    stepY = Math.max(7, drawSize * 1.05 + spacing);
    cols = layOutVerticalColumns(text, Math.floor(availH / stepY));
    colPitch = drawSize * 1.24;
  }
  const cx = box?.width ? box.left + box.width / 2 : x;
  const cy = box?.height ? box.top + box.height / 2 : y;
  const maxColLen = Math.max(1, ...cols.map(col => col.length));
  const totalH = (maxColLen - 1) * stepY;
  const topY = cy - totalH / 2 - drawSize * 0.5;
  const bottomY = cy + totalH / 2 + drawSize * 0.5;

  context.save();
  try {
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.lineJoin = 'round';
    applyFillStyle(context, fill, fillEnd, cx, topY, bottomY);
    context.strokeStyle = strokeFill ? `rgb(${strokeFill.join(',')})` : '#fff';
    context.font = textFont(drawSize, font || family, { bold, italic });
    (context as unknown as { letterSpacing?: string }).letterSpacing = '0px';
    if (stroke) context.lineWidth = stroke;
    if (shadow) {
      const darkInk = !fill || fill[0] * 0.299 + fill[1] * 0.587 + fill[2] * 0.114 < 140;
      context.shadowColor = darkInk ? 'rgba(255,255,255,0.85)' : 'rgba(15,23,42,0.72)';
      context.shadowBlur = Math.max(2, Math.round(drawSize * 0.14));
      context.shadowOffsetY = Math.max(1, Math.round(drawSize * 0.06));
    }
    const deg = typeof rotate === 'number' && Number.isFinite(rotate) ? Math.max(-45, Math.min(45, rotate)) : 0;
    if (deg) {
      context.translate(cx, cy);
      context.rotate((deg * Math.PI) / 180);
      context.translate(-cx, -cy);
    }
    const startColX = cx + ((cols.length - 1) * colPitch) / 2;
    cols.forEach((col, colIdx) => {
      const gx = startColX - colIdx * colPitch;
      const colStartY = cy - ((Math.max(1, col.length) - 1) * stepY) / 2;
      col.forEach((glyph, rowIdx) => {
        const gy = colStartY + rowIdx * stepY;
        const rot90 = VERTICAL_ROTATE_RE.test(glyph);
        if (rot90) {
          context.save();
          context.translate(gx, gy);
          context.rotate(Math.PI / 2);
          if (stroke) context.strokeText(glyph, 0, 0);
          context.fillText(glyph, 0, 0);
          context.restore();
        } else {
          if (stroke) context.strokeText(glyph, gx, gy);
          context.fillText(glyph, gx, gy);
        }
      });
    });
  } finally {
    context.restore();
  }
}

/** Computes centered `(dx, dy, angle)` placements along a circular arc (`bend > 0` arches up). */
export function computeArcGlyphPlacements(
  widths: ReadonlyArray<number>,
  spacing: number,
  curve: number,
): Array<{ dx: number; dy: number; angle: number }> {
  if (!widths.length) return [];
  const totalWidths = widths.reduce((sum, w) => sum + w, 0);
  const totalW = Math.max(0, totalWidths + Math.max(0, widths.length - 1) * spacing);
  const bend = Number.isFinite(curve) ? Math.max(-100, Math.min(100, curve)) : 0;
  const placements: Array<{ dx: number; dy: number; angle: number }> = [];
  let cursor = -totalW / 2;
  if (Math.abs(bend) < 2 || totalW <= 0) {
    for (const w of widths) {
      placements.push({ dx: cursor + w / 2, dy: 0, angle: 0 });
      cursor += w + spacing;
    }
    return placements;
  }
  const sign = bend > 0 ? 1 : -1;
  const sweep = (Math.abs(bend) / 100) * Math.PI * 0.85;
  const radius = totalW / sweep;
  const sagitta = radius * (1 - Math.cos(sweep / 2));
  for (const w of widths) {
    const s = cursor + w / 2;
    const theta = Math.abs(s) / radius;
    const dx = radius * Math.sin(theta) * (s < 0 ? -1 : s > 0 ? 1 : 0);
    const dy = sign * (-sagitta * 0.5 + radius * (1 - Math.cos(theta)));
    const angle = (s / radius) * sign;
    placements.push({ dx, dy, angle });
    cursor += w + spacing;
  }
  return placements;
}

function drawCurvedLine(
  context: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  letterSpacing: number | undefined,
  curve: number,
  align: CanvasTextAlign,
  stroke: number | null,
): void {
  const glyphs = splitGraphemes(text);
  if (!glyphs.length) return;
  const spacing = clampSpacing(letterSpacing);
  const widths = glyphs.map(g => context.measureText(g).width);
  const totalW = Math.max(0, widths.reduce((sum, w) => sum + w, 0) + Math.max(0, glyphs.length - 1) * spacing);
  const anchorX = align === 'left' ? x + totalW / 2 : align === 'right' ? x - totalW / 2 : x;
  const placements = computeArcGlyphPlacements(widths, spacing, curve);
  const prevAlign = context.textAlign;
  context.textAlign = 'center';
  try {
    glyphs.forEach((glyph, idx) => {
      const { dx, dy, angle } = placements[idx];
      context.save();
      context.translate(anchorX + dx, y + dy);
      if (angle) context.rotate(angle);
      if (stroke) context.strokeText(glyph, 0, 0);
      context.fillText(glyph, 0, 0);
      context.restore();
    });
  } finally {
    context.textAlign = prevAlign;
  }
}

function paint(
  context: CanvasRenderingContext2D,
  position: LayoutPosition,
  family: string,
): void {
  if (position.vertical) {
    paintVertical(context, position, family);
    return;
  }
  const {
    lines,
    size,
    leading,
    x,
    y,
    stroke,
    font,
    align,
    fill,
    fillEnd,
    strokeFill,
    bold,
    italic,
    rotate,
    shadow,
    letterSpacing,
    curve,
  } = position;
  context.save();
  try {
    const resolvedAlign = align || 'center';
    context.textAlign = resolvedAlign;
    context.textBaseline = 'middle';
    context.lineJoin = 'round';
    const topY = y - leading * 0.5;
    const bottomY = y + Math.max(0, lines.length - 1) * leading + leading * 0.5;
    applyFillStyle(context, fill, fillEnd, x, topY, bottomY);
    context.strokeStyle = strokeFill ? `rgb(${strokeFill.join(',')})` : '#fff';
    context.font = textFont(size, font || family, { bold, italic });
    (context as unknown as { letterSpacing?: string }).letterSpacing = '0px';
    if (stroke) context.lineWidth = stroke;
    if (shadow) {
      const darkInk = !fill || fill[0] * 0.299 + fill[1] * 0.587 + fill[2] * 0.114 < 140;
      context.shadowColor = darkInk ? 'rgba(255,255,255,0.85)' : 'rgba(15,23,42,0.72)';
      context.shadowBlur = Math.max(2, Math.round(size * 0.14));
      context.shadowOffsetY = Math.max(1, Math.round(size * 0.06));
    }
    const deg = typeof rotate === 'number' && Number.isFinite(rotate) ? Math.max(-45, Math.min(45, rotate)) : 0;
    if (deg) {
      const cy = y + ((lines.length - 1) * leading) / 2;
      context.translate(x, cy);
      context.rotate((deg * Math.PI) / 180);
      context.translate(-x, -cy);
    }
    const curved = typeof curve === 'number' && Number.isFinite(curve) && Math.abs(curve) >= 2;
    lines.forEach((line, index) => {
      const baseline = y + index * leading;
      if (curved) {
        drawCurvedLine(context, line, x, baseline, letterSpacing, curve!, resolvedAlign, stroke);
      } else {
        if (stroke) drawTextWithSpacing(context, line, x, baseline, letterSpacing, 'stroke', resolvedAlign);
        drawTextWithSpacing(context, line, x, baseline, letterSpacing, 'fill', resolvedAlign);
      }
    });
  } finally {
    context.restore();
  }
}

function textInkBounds(context: CanvasRenderingContext2D, position: LayoutPosition, family: string) {
  const { lines, size, leading, x, y, box, font, align, bold, italic, letterSpacing, vertical, curve } = position;
  if (vertical && box?.width && box?.height) {
    return {
      left: box.left,
      top: box.top,
      right: box.left + box.width,
      bottom: box.top + box.height,
    };
  }
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  context.save();
  context.font = textFont(size, font || family, { bold, italic });
  (context as unknown as { letterSpacing?: string }).letterSpacing = '0px';
  const resolvedAlign = align || 'center';
  context.textAlign = resolvedAlign;
  context.textBaseline = 'middle';
  const spacing = clampSpacing(letterSpacing);
  const archExtra =
    !vertical && typeof curve === 'number' && Number.isFinite(curve) && Math.abs(curve) >= 2
      ? Math.round(size * (Math.abs(curve) / 45) + size * 0.35)
      : 0;
  lines.forEach((line, index) => {
    const metrics = context.measureText(line);
    const spacedW = spacing ? measureTextWithSpacing(context, line, spacing) : metrics.width;
    const baseline = y + index * leading;
    const extraW = Math.max(0, spacedW - metrics.width);
    if (resolvedAlign === 'left') {
      left = Math.min(left, x - metrics.actualBoundingBoxLeft);
      right = Math.max(right, x + metrics.actualBoundingBoxRight + extraW);
    } else if (resolvedAlign === 'right') {
      left = Math.min(left, x - metrics.actualBoundingBoxLeft - extraW);
      right = Math.max(right, x + metrics.actualBoundingBoxRight);
    } else {
      left = Math.min(left, x - metrics.actualBoundingBoxLeft - extraW / 2);
      right = Math.max(right, x + metrics.actualBoundingBoxRight + extraW / 2);
    }
    top = Math.min(top, baseline - metrics.actualBoundingBoxAscent - archExtra);
    bottom = Math.max(bottom, baseline + metrics.actualBoundingBoxDescent + archExtra);
  });
  context.restore();
  return { left, top, right, bottom };
}

export async function addPagePaint(base: Blob, paintLayer?: Blob | null): Promise<HTMLCanvasElement> {
  const image = await createImageBitmap(base);
  const result = canvas(image.width, image.height);
  const context = require2d(result);
  try {
    context.drawImage(image, 0, 0);
  } finally {
    image.close();
  }
  await draw(context, paintLayer);
  return result;
}

async function layOutPage(
  context: CanvasRenderingContext2D,
  entries: DialogueEntry[],
  clean: Blob | null | undefined,
  family: string,
  uniform: boolean | undefined,
  layered: boolean,
  language: TargetLanguage,
  image: Blob,
): Promise<LayoutResult & { expandedRooms?: Map<DialogueEntry, NormalizedBox> }> {
  if (!entries.length) return { positions: [], layers: [], overflow: [] };
  const core = await editorCore();
  const { width, height } = context.canvas;
  const balloonContours = letteringContours(core, context, image, entries);
  context.textAlign = 'left';
  context.textBaseline = 'middle';
  const glyphMetrics = entries.map(entry => {
    context.font = textFont(100, entry.style?.font || family, entry.style ?? {});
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
  const fit = (regions: DialogueEntry[], sfxSizeLimits?: Array<number | null>): LayoutResult => {
    const res = pageJson(
      core,
      PageJsonOp.LAYOUT,
      {
        entries: language === 'vi' ? withCompoundGaps(regions, core) : regions,
        width,
        height,
        uniform,
        language,
        font: family,
        psdFont: layered ? family : null,
        sfxSizeLimits,
        balloonContours,
        glyphMetrics,
      },
      (text, size, index) => {
        const style = regions[index].style;
        const regionFont = typeof style?.font === 'string' && style.font.trim() ? style.font.trim() : family;
        context.font = textFont(size, regionFont, style ?? {});
        return measureTextWithSpacing(context, text, style?.letterSpacing);
      },
    );
    for (const [layerIndex, pos] of res.positions.entries()) {
      const region = regions[pos.index];
      const st = region?.style;
      // Curved bubbles need the exact band limits from the fitter. Older cached
      // WASM builds may not provide them: never use the rectangle in that case.
      const rectangular = !balloonContours[pos.index] && !region.balloon && !region.polygon;
      if (st?.mangaVi && !st.vertical && !st.curve && !st.rotate && pos.align === 'center' &&
          (pos.rowWidths || rectangular) && (!region.shape || region.shape === 'block') && pos.lines.length > 1) {
        context.font = textFont(pos.size, pos.font || family, st);
        const measure = (line: string) => measureTextWithSpacing(context, line, st.letterSpacing);
        pos.lines = balanceMangaVi(region.translation, pos.lines, measure, pos.box.width, pos.rowWidths);
        const layer = res.layers[layerIndex];
        if (layer) layer.text.text = pos.lines.join('\n');
      }
      if (st?.rotate) pos.rotate = st.rotate;
      if (st?.shadow) pos.shadow = true;
      if (st?.vertical) pos.vertical = true;
      if (Array.isArray(st?.fillEnd) && st.fillEnd.length >= 3) pos.fillEnd = st.fillEnd;
      if (typeof st?.curve === 'number' && Number.isFinite(st.curve) && Math.abs(st.curve) >= 2) {
        pos.curve = st.curve;
      }
      if (typeof st?.letterSpacing === 'number' && Number.isFinite(st.letterSpacing) && st.letterSpacing !== 0) {
        pos.letterSpacing = st.letterSpacing;
      }
    }
    return res;
  };
  const original = fit(entries);
  const expandedRooms = new Map<DialogueEntry, NormalizedBox>(
    (original.dialogueRooms ?? []).flatMap((room, index) => (room ? [[entries[index], room]] : [])),
  );
  if (!clean || !entries.some(canOpenSfxRoom)) return { ...original, expandedRooms };

  const overlay = await createImageBitmap(clean);
  try {
    const sfxScale = language === 'vi' ? 1.2 : 1.5;
    const anchored = openSfxRooms(core, context.canvas, overlay, entries, original);
    const nominal = fit(anchored);
    const nominalIndices = new Set(
      nominal.positions
        .filter(({ index, lines }) => anchored[index] !== entries[index] && lines.length === 1)
        .map(({ index }) => index),
    );
    const baseEntries = anchored.map((entry, index) => (nominalIndices.has(index) ? entry : entries[index]));
    const base = baseEntries.every((entry, index) => entry === anchored[index]) ? nominal : fit(baseEntries);
    const larger = openSfxRooms(core, context.canvas, overlay, entries, base, sfxScale);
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
    const result = accepted.every((entry, index) => entry === trialEntries[index])
      ? trial
      : fit(
          accepted,
          limits.map((limit, index) => (fitted.has(index) ? limit : null)),
        );
    accepted.forEach((entry, index) => {
      if (entry !== entries[index]) expandedRooms.set(entries[index], entry.room);
    });
    return { ...result, expandedRooms };
  } finally {
    overlay.close();
  }
}

export async function renderPage(
  {
    image,
    clean,
    entries,
    language,
    uniform,
    keepScreentone,
    paintLayer,
    cleanupSkipped = [],
    cleanupMode,
    cleanupStrategy,
    scene,
  }: {
    image: Blob;
    clean?: Blob | null;
    entries: DialogueEntry[];
    language: TargetLanguage;
    uniform?: boolean;
    keepScreentone?: boolean;
    paintLayer?: Blob | null;
    cleanupSkipped?: number[];
    cleanupMode?: CleanupMode;
    cleanupStrategy?: CleanupStrategy;
    scene?: ImageScene;
  },
  font?: string,
  layered = false,
): Promise<{
  preview: HTMLCanvasElement;
  children?: PsdExportLayer[];
  overflow: number[];
  expandedRooms?: Map<DialogueEntry, NormalizedBox>;
}> {
  const family = font || DEFAULT_FONT;
  const needsProfile = entries.some(entry => entry.fontRole || entry.style?.font === MANGA_DIALOGUE_FONT ||
    (family === DEFAULT_FONT && !entry.style?.font?.trim() && !entry.style?.vertical));
  const presets = needsProfile ? await preparePresetFonts() : [];
  const raw = await createImageBitmap(image);
  const preview = canvas(raw.width, raw.height);
  const context = require2d(preview);
  try {
    context.fillStyle = '#fff';
    context.fillRect(0, 0, preview.width, preview.height);
    context.drawImage(raw, 0, 0);
  } finally {
    raw.close();
  }

  // Classify original entries before applying render-only dialogue and role defaults.
  const display = family === DEFAULT_FONT
    ? entries.map(entry => isDisplayLettering(entry, preview.width, preview.height)) : [];
  const displayFont = display.includes(true) ? await prepareDisplayFont() : null;
  const automaticVi = language === 'vi' && cleanupStrategy === 'koharu' && family === DEFAULT_FONT;
  const styled = entries.map((entry, index) => {
    if (display[index]) return { ...entry, style: {
      displayLettering: true, font: displayFont || DEFAULT_FONT, bold: !displayFont, uppercase: true,
    } };
    if (!automaticVi || entry.kind !== 'dialogue' || entry.manual || entry.roomEdited || entry.shape ||
        (entry.fontRole && entry.fontRole !== 'normal') || (entry.style && Object.keys(entry.style).length)) return entry;
    return { ...entry, style: { mangaVi: true, font: MANGA_DIALOGUE_FONT, uppercase: true, leading: 1.31, align: 'center' as const } };
  });
  let printable = needsProfile ? withRoleFonts(styled, family, presets) : styled;
  if (family === VIETNAMESE_HANDWRITING_FONT || printable.some(entry => entry.style?.font === VIETNAMESE_HANDWRITING_FONT)) {
    await prepareVietnameseHandwriting();
  }
  if (presets.length) {
    if (language === 'en') {
      const fallbackFor = new Set(
        presets
          .filter(({ role, family: presetFamily }) => (role === 'normal' || role === 'thought') && !hasPresetFont(presetFamily))
          .map(({ family: presetFamily }) => presetFamily),
      );
      const usesFallback = (entry: DialogueEntry): boolean =>
        entry.kind === 'dialogue' && Boolean(entry.style?.font && fallbackFor.has(entry.style.font));
      if (printable.some(usesFallback)) {
        const fallback = await prepareEnglishDialogueFont();
        if (fallback) {
          printable = printable.map(entry =>
            usesFallback(entry) ? { ...entry, style: { ...entry.style, font: fallback } } : entry,
          );
        }
      }
    } else if (language === 'vi') {
      const missingRoles = new Map(
        presets
          .filter(({ family: presetFamily }) => !hasPresetFont(presetFamily))
          .map(({ family: presetFamily, role }) => [presetFamily, role] as const),
      );
      const missingManga = missingRoles.has(MANGA_DIALOGUE_FONT)
        && printable.some(entry => entry.style?.font === MANGA_DIALOGUE_FONT);
      const missingOther = printable.some(entry => entry.fontRole && entry.style?.font
        && entry.style.font !== MANGA_DIALOGUE_FONT && missingRoles.has(entry.style.font));
      const [handwriting, loaded] = await Promise.all([
        missingManga ? prepareVietnameseHandwriting() : null,
        missingOther ? prepareVietnameseRoleFonts() : null,
      ]);
      printable = printable.map(entry => {
        const currentFont = entry.style?.font;
        if (!currentFont || !missingRoles.has(currentFont)) return entry;
        if (currentFont === MANGA_DIALOGUE_FONT) {
          // WildWords2 already draws lower-case input as comic capitals.
          return { ...entry, style: {
            ...entry.style,
            font: handwriting || DEFAULT_FONT,
            uppercase: entry.style?.uppercase ?? true,
          } };
        }
        if (!entry.fontRole || !loaded) return entry;
        const preferred = vietnameseFallbackFont(entry.fontRole);
        const replacement = loaded.has(preferred) ? preferred : loaded.has('Be Vietnam Pro') ? 'Be Vietnam Pro' : undefined;
        return replacement ? { ...entry, style: { ...entry.style, font: replacement } } : entry;
      });
    }
  }
  if (cleanupSkipped.length) {
    printable = printable.map((entry, index) =>
      cleanupSkipped.includes(index + 1) ? { ...entry, translation: '' } : entry,
    );
  }
  if (printable.some(entry => entry.style?.uppercase && entry.translation)) {
    printable = printable.map(entry =>
      entry.style?.uppercase && entry.translation
        ? { ...entry, translation: entry.translation.toLocaleUpperCase(language).normalize('NFC') }
        : entry,
    );
  }
  const { positions, layers, overflow, expandedRooms } = await layOutPage(
    context,
    printable,
    clean,
    family,
    uniform ?? keepScreentone,
    layered,
    language,
    image,
  );
  if (expandedRooms && printable !== entries) {
    printable.forEach((entry, index) => {
      if (entry !== entries[index] && expandedRooms.has(entry)) {
        expandedRooms.set(entries[index], expandedRooms.get(entry)!);
        expandedRooms.delete(entry);
      }
    });
  }
  let cleanup: HTMLCanvasElement | undefined;
  if (layered || overflow.length) {
    cleanup = canvas(preview.width, preview.height);
    const mask = require2d(cleanup);
    await draw(mask, clean);
    for (const index of cleanupMode || scene ? [] : overflow) {
      if (entries[index - 1].manual || entries[index - 1].polygon) continue;
      const { left, top, right, bottom } = pixelBox(entries[index - 1].source, preview.width, preview.height, 6);
      mask.clearRect(left, top, right - left, bottom - top);
    }
    context.drawImage(cleanup, 0, 0);
  } else {
    await draw(context, clean);
  }
  for (const position of positions) if (position.visible !== false) paint(context, position, family);
  if (!layered) return { preview, overflow, expandedRooms };

  const background = canvas(preview.width, preview.height);
  await draw(require2d(background), image);
  const children: PsdExportLayer[] = [
    { name: 'Ảnh gốc', canvas: background },
  ];
  if (scene) {
    const patches: PsdExportLayer[] = [];
    if (scene.base) {
      const base = canvas(preview.width, preview.height);
      await draw(require2d(base), scene.base);
      patches.push({ name: 'Nền nhập / chỉnh tay', canvas: base });
    }
    for (const block of scene.blocks) {
      const index = entries.findIndex(entry => entry.id === block.id && blockGeometry(entry) === block.geometry);
      if (index < 0 || !block.cleanup) continue;
      const { box, blob } = block.cleanup;
      const patch = canvas(box.right - box.left, box.bottom - box.top);
      await draw(require2d(patch), blob);
      patches.push({ name: `Nền vùng ${index + 1}`, canvas: patch, offsetX: box.left, offsetY: box.top });
    }
    children.push({ name: 'Xóa chữ theo khối', children: patches });
    if (scene.retouch) {
      const retouch = canvas(preview.width, preview.height);
      await draw(require2d(retouch), scene.retouch);
      children.push({ name: 'Sửa nền bằng cọ', canvas: retouch });
    }
  } else children.push({ name: 'Xóa chữ', canvas: cleanup });
  if (layers.length) {
    for (const [index, layer] of (layers as LayoutLayerSpec[]).entries()) {
      const position = positions[index];
      const pad = Math.ceil(position.stroke || 0) + 2;
      const bounds = textInkBounds(context, position, family);
      const left = Math.max(0, Math.floor(Math.min(layer.left, bounds.left) - pad));
      const top = Math.max(0, Math.floor(Math.min(layer.top, bounds.top) - pad));
      const right = Math.min(preview.width, Math.ceil(Math.max(layer.right, bounds.right) + pad));
      const bottom = Math.min(preview.height, Math.ceil(Math.max(layer.bottom, bounds.bottom) + pad));
      layer.canvas = canvas(right - left, bottom - top);
      layer.offsetX = left;
      layer.offsetY = top;
      if (position.letterSpacing || position.vertical || position.shadow || position.fillEnd || position.curve) {
        const { text: tData, effects } = layer;
        layer.textSpec = {
          text: tData.text,
          font: tData.style.font.name,
          size: tData.style.fontSize,
          leading: tData.style.leading,
          bounds: [tData.transform[4], tData.transform[5], tData.boxBounds[3], tData.boxBounds[2]],
          fill: [tData.style.fillColor.r, tData.style.fillColor.g, tData.style.fillColor.b],
          align: tData.paragraphStyle.justification,
          italic: tData.style.fauxItalic === true,
          bold: tData.style.fauxBold === true,
          stroke: effects?.stroke?.[0] && {
            width: effects.stroke[0].size.value,
            color: [effects.stroke[0].color.r, effects.stroke[0].color.g, effects.stroke[0].color.b],
          },
          ...(position.letterSpacing ? { letterSpacing: position.letterSpacing } : {}),
          ...(position.vertical ? { vertical: true } : {}),
          ...(position.shadow ? { shadow: true } : {}),
          ...(position.fillEnd ? { fillEnd: position.fillEnd } : {}),
          ...(position.curve ? { curve: position.curve } : {}),
        };
      }
      const ink = require2d(layer.canvas);
      ink.translate(-left, -top);
      paint(ink, position, family);
    }
    children.push({ name: 'Thoại Lilyzono', children: layers });
  }
  if (paintLayer) {
    const ink = canvas(preview.width, preview.height);
    await draw(require2d(ink), paintLayer);
    context.drawImage(ink, 0, 0);
    children.push({ name: 'Nét vẽ', canvas: ink });
  }
  return { preview, children, overflow };
}
