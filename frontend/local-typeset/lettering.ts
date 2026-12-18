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
import { type LayoutLayerSpec, type LayoutPosition, type LayoutResult, PageJsonOp, wasmU8 } from '../types/wasm.js';
import { type CanvasLineMetric, LetteringJsonOp } from '../types/wasm-lettering.js';
import {
  clampSpacing,
  computeArcGlyphPlacements,
  drawTextWithSpacing,
  layOutVerticalColumns,
  measureTextWithSpacing,
  paint,
  splitGraphemes,
  textFont,
} from '../core/paint.js';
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
import { editorCore, pageJson, requireEditorCore } from './wasm.js';
import { blockGeometry } from './image-scene.js';

export {
  computeArcGlyphPlacements,
  drawTextWithSpacing,
  layOutVerticalColumns,
  measureTextWithSpacing,
  splitGraphemes,
};

const DEFAULT_FONT = 'Arial';

function canvas(width: number, height: number): HTMLCanvasElement {
  const result = document.createElement('canvas');
  result.width = width;
  result.height = height;
  return result;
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
  const core = requireEditorCore();
  const ptr = core.prepare_rgba(width * height);
  wasmU8(core, ptr, width * height * 4).set(rgba.subarray(0, width * height * 4));
  return pageJson(core, LetteringJsonOp.REGION_CONTRAST, { width, height, box });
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

function measureLayerMetrics(
  context: CanvasRenderingContext2D,
  position: LayoutPosition,
  family: string,
): CanvasLineMetric[] {
  const { lines, size, font, bold, italic, letterSpacing } = position;
  context.save();
  try {
    context.font = textFont(size, font || family, { bold, italic });
    (context as unknown as { letterSpacing?: string }).letterSpacing = '0px';
    context.textAlign = position.align || 'center';
    context.textBaseline = 'middle';
    const spacing = clampSpacing(letterSpacing);
    return lines.map(line => {
      const m = context.measureText(line);
      const spacedWidth = spacing ? measureTextWithSpacing(context, line, spacing) : m.width;
      return {
        width: m.width,
        spacedWidth,
        actualBoundingBoxLeft: m.actualBoundingBoxLeft,
        actualBoundingBoxRight: m.actualBoundingBoxRight,
        actualBoundingBoxAscent: m.actualBoundingBoxAscent,
        actualBoundingBoxDescent: m.actualBoundingBoxDescent,
      };
    });
  } finally {
    context.restore();
  }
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
  const core = await editorCore();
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
  const automaticVi = language === 'vi' && cleanupStrategy === 'koharu' && family === DEFAULT_FONT;
  const { display, needsDisplayFont, automaticViFlags } = pageJson(
    core,
    LetteringJsonOp.PREPARE_STYLED_ENTRIES,
    { entries, width: preview.width, height: preview.height, family, defaultFont: DEFAULT_FONT, automaticVi },
  );
  const displayFont = needsDisplayFont ? await prepareDisplayFont() : null;
  const styled = entries.map((entry, index) => {
    if (display[index]) return { ...entry, style: {
      displayLettering: true, font: displayFont || DEFAULT_FONT, bold: !displayFont, uppercase: true,
    } };
    if (!automaticViFlags[index]) return entry;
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
  if (cleanupSkipped.length || printable.some(entry => entry.style?.uppercase && entry.translation)) {
    printable = pageJson(core, LetteringJsonOp.FINALIZE_PRINTABLE_ENTRIES, {
      entries: printable,
      cleanupSkipped,
      language,
    });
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
      const lineMetrics = measureLayerMetrics(context, position, family);
      const planned = pageJson(core, LetteringJsonOp.PLAN_LAYER_BOUNDS, {
        position,
        layer,
        pageWidth: preview.width,
        pageHeight: preview.height,
        lineMetrics,
      });
      layer.canvas = canvas(planned.width, planned.height);
      layer.offsetX = planned.left;
      layer.offsetY = planned.top;
      if (planned.textSpec) layer.textSpec = planned.textSpec;
      const ink = require2d(layer.canvas);
      ink.translate(-planned.left, -planned.top);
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
