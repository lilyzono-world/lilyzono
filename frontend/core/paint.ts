import { openSfxRooms } from '../local-typeset/sfx-room.js';
import { requireEditorCore } from '../local-typeset/wasm.js';
import type { DialogueEntry, TargetLanguage } from '../types/domain.js';
import {
  type EditorCoreExports,
  type LayoutPosition,
  type LayoutResult,
  wasmF64,
  wasmU32,
} from '../types/wasm.js';
import type { ArcGlyphPlacement } from '../types/wasm-lettering.js';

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

export function alignCode(align?: string): number {
  return align === 'left' ? 1 : align === 'right' ? 2 : 0;
}

export function clampSpacing(px?: number): number {
  return typeof px === 'number' ? requireEditorCore().lettering_clamp_spacing(px) : 0;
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
  return requireEditorCore().lettering_spaced_text_width(width, glyphs.length, px);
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
  let cursor = requireEditorCore().lettering_aligned_text_start_x(x, totalWidth, alignCode(align));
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
  const core = requireEditorCore();
  const lines = text.split(/\r?\n/u).map(splitGraphemes);
  const ptr = core.prepare_lettering_u32(lines.length);
  const lengths = wasmU32(core, ptr, lines.length);
  for (let i = 0; i < lines.length; i++) lengths[i] = lines[i].length;
  const count = core.lettering_vertical_column_spans(lines.length, maxCharsPerCol);
  const out = wasmU32(core, core.lettering_u32_output(), count * 3);
  const columns: string[][] = new Array(count);
  for (let i = 0; i < count; i++) {
    const lineIdx = out[i * 3];
    const start = out[i * 3 + 1];
    const end = out[i * 3 + 2];
    columns[i] = start === end ? [] : lines[lineIdx].slice(start, end);
  }
  return columns;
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
  const core = requireEditorCore();
  const glyphLines = text.split(/\r?\n/u).map(splitGraphemes);
  const lenPtr = core.prepare_lettering_u32(glyphLines.length);
  const f64Ptr = core.prepare_lettering_f64(14);
  const lengths = wasmU32(core, lenPtr, glyphLines.length);
  for (let i = 0; i < glyphLines.length; i++) lengths[i] = glyphLines[i].length;
  const hasFill = Boolean(fill);
  wasmF64(core, f64Ptr, 14).set([
    size,
    x,
    y,
    box ? 1 : 0,
    box?.left ?? 0,
    box?.top ?? 0,
    box?.width ?? 0,
    box?.height ?? 0,
    typeof letterSpacing === 'number' ? letterSpacing : Number.NaN,
    typeof rotate === 'number' ? rotate : Number.NaN,
    hasFill ? 1 : 0,
    hasFill ? fill![0] : 0,
    hasFill ? fill![1] : 0,
    hasFill ? fill![2] : 0,
  ]);
  const glyphCount = core.lettering_vertical_paint_plan(glyphLines.length);
  const headerAndCoords = wasmF64(core, core.lettering_f64_output(), 10 + glyphCount * 2).slice();
  const indices = wasmU32(core, core.lettering_u32_output(), glyphCount * 2).slice();
  const [drawSize, cx, cy, topY, bottomY, darkInk, shadowBlur, shadowOffsetY, rotateDeg, rotateRad] =
    headerAndCoords;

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
      context.shadowColor = darkInk ? 'rgba(255,255,255,0.85)' : 'rgba(15,23,42,0.72)';
      context.shadowBlur = shadowBlur;
      context.shadowOffsetY = shadowOffsetY;
    }
    if (rotateDeg) {
      context.translate(cx, cy);
      context.rotate(rotateRad);
      context.translate(-cx, -cy);
    }
    for (let i = 0; i < glyphCount; i++) {
      const glyph = glyphLines[indices[i * 2]][indices[i * 2 + 1]];
      const gx = headerAndCoords[10 + i * 2];
      const gy = headerAndCoords[10 + i * 2 + 1];
      const rot90 = glyph.length === 1 && Boolean(core.lettering_is_vertical_rotate_char(glyph.charCodeAt(0)));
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

function arcPlacementsWithWidth(
  widths: ReadonlyArray<number>,
  spacing: number,
  curve: number,
): { totalW: number; placements: ArcGlyphPlacement[] } {
  if (!widths.length) return { totalW: 0, placements: [] };
  const core = requireEditorCore();
  const ptr = core.prepare_lettering_f64(widths.length);
  wasmF64(core, ptr, widths.length).set(widths);
  const outLen = core.lettering_arc_glyph_params(widths.length, spacing, curve);
  const out = wasmF64(core, core.lettering_f64_output(), outLen);
  const totalW = out[0];
  const curved = out[1] !== 0;
  const placements: ArcGlyphPlacement[] = new Array(widths.length);
  if (!curved) {
    for (let i = 0; i < widths.length; i++) {
      placements[i] = { dx: out[5 + i * 3], dy: 0, angle: 0 };
    }
    return { totalW, placements };
  }
  const sign = out[2];
  const sweep = out[3];
  const radius = out[4];
  const sagitta = radius * (1 - Math.cos(sweep / 2));
  for (let i = 0; i < widths.length; i++) {
    const theta = out[5 + i * 3];
    const dir = out[5 + i * 3 + 1];
    const angle = out[5 + i * 3 + 2];
    placements[i] = {
      dx: radius * Math.sin(theta) * dir,
      dy: sign * (-sagitta * 0.5 + radius * (1 - Math.cos(theta))),
      angle,
    };
  }
  return { totalW, placements };
}

/** Computes centered `(dx, dy, angle)` placements along a circular arc (`bend > 0` arches up). */
export function computeArcGlyphPlacements(
  widths: ReadonlyArray<number>,
  spacing: number,
  curve: number,
): ArcGlyphPlacement[] {
  return arcPlacementsWithWidth(widths, spacing, curve).placements;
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
  const { totalW, placements } = arcPlacementsWithWidth(widths, spacing, curve);
  const anchorX = requireEditorCore().lettering_curved_line_anchor_x(x, totalW, alignCode(align));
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
  const core = requireEditorCore();
  const hasFill = Boolean(fill);
  wasmF64(core, core.prepare_lettering_f64(9), 9).set([
    size,
    leading,
    y,
    hasFill ? 1 : 0,
    hasFill ? fill![0] : 0,
    hasFill ? fill![1] : 0,
    hasFill ? fill![2] : 0,
    typeof rotate === 'number' ? rotate : Number.NaN,
    typeof curve === 'number' ? curve : Number.NaN,
  ]);
  const [topY, bottomY, darkInk, shadowBlur, shadowOffsetY, rotateDeg, rotateRad, rotateCy, curved] = wasmF64(
    core,
    core.lettering_horizontal_paint_plan(lines.length),
    9,
  ).slice();

  context.save();
  try {
    const resolvedAlign = align || 'center';
    context.textAlign = resolvedAlign;
    context.textBaseline = 'middle';
    context.lineJoin = 'round';
    applyFillStyle(context, fill, fillEnd, x, topY, bottomY);
    context.strokeStyle = strokeFill ? `rgb(${strokeFill.join(',')})` : '#fff';
    context.font = textFont(size, font || family, { bold, italic });
    (context as unknown as { letterSpacing?: string }).letterSpacing = '0px';
    if (stroke) context.lineWidth = stroke;
    if (shadow) {
      context.shadowColor = darkInk ? 'rgba(255,255,255,0.85)' : 'rgba(15,23,42,0.72)';
      context.shadowBlur = shadowBlur;
      context.shadowOffsetY = shadowOffsetY;
    }
    if (rotateDeg) {
      context.translate(x, rotateCy);
      context.rotate(rotateRad);
      context.translate(-x, -rotateCy);
    }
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

/** Measures per-entry 100px Canvas glyph metrics and reduces them in Rust. */
export function measureGlyphMetrics(
  core: EditorCoreExports,
  context: CanvasRenderingContext2D,
  entries: ReadonlyArray<DialogueEntry>,
  family: string,
  trimFont: boolean,
): Array<{ above: number; below: number; side: number }> {
  context.textAlign = 'left';
  context.textBaseline = 'middle';
  return entries.map(entry => {
    const fontName = trimFont ? entry.style?.font?.trim() || family : entry.style?.font || family;
    context.font = textFont(100, fontName, entry.style ?? {});
    const words = [...new Set(entry.translation.split(/\s+/u).filter(Boolean))];
    if (words.length) {
      const ptr = core.prepare_lettering_f64(words.length * 5);
      const buf = wasmF64(core, ptr, words.length * 5);
      for (let i = 0; i < words.length; i++) {
        const metrics = context.measureText(words[i]);
        buf[i * 5] = metrics.width;
        buf[i * 5 + 1] = metrics.actualBoundingBoxAscent ?? Number.NaN;
        buf[i * 5 + 2] = metrics.actualBoundingBoxDescent ?? Number.NaN;
        buf[i * 5 + 3] = metrics.actualBoundingBoxLeft ?? Number.NaN;
        buf[i * 5 + 4] = metrics.actualBoundingBoxRight ?? Number.NaN;
      }
    }
    const [above, below, side] = wasmF64(core, core.lettering_reduce_glyph_metrics(words.length), 3);
    return { above, below, side };
  });
}

/** Shared SFX room probe-and-accept loop backed by Rust selection and sizing logic. */
export function expandSfxRooms(
  core: EditorCoreExports,
  artwork: HTMLCanvasElement,
  cleanup: CanvasImageSource,
  entries: DialogueEntry[],
  original: LayoutResult,
  language: TargetLanguage,
  fit: (regions: DialogueEntry[], sfxSizeLimits?: Array<number | null>) => LayoutResult,
): { result: LayoutResult; accepted: DialogueEntry[] } {
  const sfxScale = core.lettering_sfx_scale(language === 'vi');
  const anchored = openSfxRooms(core, artwork, cleanup, entries, original);
  const nominal = fit(anchored);

  const entryCount = entries.length;
  const nomPos = nominal.positions;
  const nomU32Len = entryCount + nomPos.length * 2;
  const nomU32 = wasmU32(core, core.prepare_lettering_u32(nomU32Len), nomU32Len);
  for (let i = 0; i < entryCount; i++) nomU32[i] = anchored[i] !== entries[i] ? 1 : 0;
  for (let i = 0; i < nomPos.length; i++) {
    nomU32[entryCount + i * 2] = nomPos[i].index;
    nomU32[entryCount + i * 2 + 1] = nomPos[i].lines.length;
  }
  const needBaseRefit = Boolean(core.lettering_sfx_select_nominal(entryCount, nomPos.length));
  const keepNominal = wasmU32(core, core.lettering_u32_output(), entryCount).slice();
  const baseEntries = anchored.map((entry, index) => (keepNominal[index] ? entry : entries[index]));
  const base = needBaseRefit ? fit(baseEntries) : nominal;

  const larger = openSfxRooms(core, artwork, cleanup, entries, base, sfxScale);
  const basePos = base.positions;
  const limU32Len = entryCount + basePos.length * 2;
  const limU32Ptr = core.prepare_lettering_u32(limU32Len);
  const limF64Ptr = core.prepare_lettering_f64(basePos.length);
  const limU32 = wasmU32(core, limU32Ptr, limU32Len);
  const limF64 = wasmF64(core, limF64Ptr, basePos.length);
  for (let i = 0; i < entryCount; i++) limU32[i] = larger[i] !== entries[i] ? 1 : 0;
  for (let i = 0; i < basePos.length; i++) {
    limU32[entryCount + i * 2] = basePos[i].index;
    limU32[entryCount + i * 2 + 1] = basePos[i].lines.length;
    limF64[i] = basePos[i].size;
  }
  const limPtr = core.lettering_sfx_trial_limits(entryCount, basePos.length, sfxScale);
  const rawLimits = wasmF64(core, limPtr, entryCount * 2).slice();
  const limits: Array<number | null> = new Array(entryCount);
  for (let i = 0; i < entryCount; i++) {
    limits[i] = rawLimits[i * 2] ? rawLimits[i * 2 + 1] : null;
  }

  const trialEntries = larger.map((entry, index) => (limits[index] ? entry : baseEntries[index]));
  const trial = fit(trialEntries, limits);

  const trialPos = trial.positions;
  const selU32Len = entryCount + basePos.length + trialPos.length * 2;
  const selF64Len = entryCount + basePos.length + trialPos.length;
  const selU32Ptr = core.prepare_lettering_u32(selU32Len);
  const selF64Ptr = core.prepare_lettering_f64(selF64Len);
  const selU32 = wasmU32(core, selU32Ptr, selU32Len);
  const selF64 = wasmF64(core, selF64Ptr, selF64Len);
  for (let i = 0; i < entryCount; i++) {
    const lim = limits[i];
    selU32[i] = lim !== null ? 1 : 0;
    selF64[i] = lim ?? 0;
  }
  for (let i = 0; i < basePos.length; i++) {
    selU32[entryCount + i] = basePos[i].index;
    selF64[entryCount + i] = basePos[i].size;
  }
  for (let i = 0; i < trialPos.length; i++) {
    selU32[entryCount + basePos.length + i * 2] = trialPos[i].index;
    selU32[entryCount + basePos.length + i * 2 + 1] = trialPos[i].lines.length;
    selF64[entryCount + basePos.length + i] = trialPos[i].size;
  }
  const needTrialRefit = Boolean(core.lettering_sfx_select_trial(entryCount, basePos.length, trialPos.length));
  const fitted = wasmU32(core, core.lettering_u32_output(), entryCount).slice();
  const rawFinalLimits = wasmF64(core, core.lettering_f64_output(), entryCount * 2).slice();
  const accepted = trialEntries.map((entry, index) => (fitted[index] ? entry : baseEntries[index]));
  if (!needTrialRefit) return { result: trial, accepted };
  const finalLimits: Array<number | null> = new Array(entryCount);
  for (let i = 0; i < entryCount; i++) {
    finalLimits[i] = rawFinalLimits[i * 2] ? rawFinalLimits[i * 2 + 1] : null;
  }
  return { result: fit(accepted, finalLimits), accepted };
}
