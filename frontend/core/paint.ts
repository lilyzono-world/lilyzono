import { pageJson, requireEditorCore } from '../local-typeset/wasm.js';
import type { LayoutPosition } from '../types/wasm.js';
import { type ArcGlyphPlacement, LetteringJsonOp } from '../types/wasm-lettering.js';

export function textFont(size: number, family: string, { bold, italic }: { bold?: boolean; italic?: boolean } = {}): string {
  const safe = family.replace(/["\\\r\n]/g, '');
  return `${italic ? 'italic ' : ''}${bold ? 'bold ' : ''}${size}px "${safe}", Arial, sans-serif`;
}

const GRAPHEME_SEGMENTER =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : undefined;

export function splitGraphemes(text: string): string[] {
  if (!text) return [];
  if (GRAPHEME_SEGMENTER) {
    return Array.from(GRAPHEME_SEGMENTER.segment(text), seg => seg.segment);
  }
  return Array.from(text);
}

export function clampSpacing(px?: number): number {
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
  return pageJson(requireEditorCore(), LetteringJsonOp.VERTICAL_COLUMNS, { text, maxCharsPerCol });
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
  const plan = pageJson(requireEditorCore(), LetteringJsonOp.VERTICAL_PAINT_PLAN, position);
  if (!plan) return;
  const { stroke, font, fill, fillEnd, strokeFill, bold, italic, shadow } = position;
  const { drawSize, cx, cy, topY, bottomY, rotateDeg, shadowBlur, shadowOffsetY, glyphs } = plan;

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
      context.shadowBlur = shadowBlur;
      context.shadowOffsetY = shadowOffsetY;
    }
    if (rotateDeg) {
      context.translate(cx, cy);
      context.rotate((rotateDeg * Math.PI) / 180);
      context.translate(-cx, -cy);
    }
    for (const { glyph, x: gx, y: gy, rot90 } of glyphs) {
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
    }
  } finally {
    context.restore();
  }
}

/** Computes centered `(dx, dy, angle)` placements along a circular arc (`bend > 0` arches up). */
export function computeArcGlyphPlacements(
  widths: ReadonlyArray<number>,
  spacing: number,
  curve: number,
): ArcGlyphPlacement[] {
  return pageJson(requireEditorCore(), LetteringJsonOp.ARC_GLYPH_PLACEMENTS, { widths, spacing, curve });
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

export function paint(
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
