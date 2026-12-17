import type { LayoutPosition } from '../types/wasm.js';

export function textFont(size: number, family: string, { bold, italic }: { bold?: boolean; italic?: boolean } = {}): string {
  const safe = family.replace(/["\\\r\n]/g, '');
  return `${italic ? 'italic ' : ''}${bold ? 'bold ' : ''}${size}px "${safe}", Arial, sans-serif`;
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
