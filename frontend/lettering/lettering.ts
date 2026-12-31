import { localize } from '../i18n.js';
import { fitLayout } from './layout.js';
import {
  alignCode,
  clampSpacing,
  computeArcGlyphPlacements,
  expandSfxRooms,
  layOutVerticalColumns,
  measureGlyphMetrics,
  measureTextWithSpacing,
  paint,
  textFont,
} from './paint.js';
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
import {
  type EditorCoreExports,
  type FontDefinition,
  type LayoutLayerSpec,
  type LayoutPosition,
  type LayoutResult,
  wasmF64,
  wasmU8,
} from '../types/wasm.js';
import { LetteringJsonOp } from '../types/wasm-lettering.js';
import { pixelBox } from '../core/geometry.js';
import { letteringContours } from './lettering-contour.js';
import {
  chosenDialogueFont,
  hasPresetFont,
  installedDialogueFont,
  MANGA_DIALOGUE_FONT,
  prepareBuiltinFont,
  prepareDisplayFont,
  prepareOpenFont,
  preparePresetFonts,
} from './preset-fonts.js';
import { canOpenSfxRoom } from './sfx-room.js';
import { editorCore, pageJson, requireEditorCore } from '../core/wasm.js';
import { blockGeometry } from '../project/image-scene.js';

export {
  computeArcGlyphPlacements,
  layOutVerticalColumns,
  measureTextWithSpacing,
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
  const len = width * height * 4;
  wasmU8(core, core.prepare_rgba(width * height), len).set(rgba.subarray(0, len));
  const packed = core.studio_region_contrast(width, height, box.left, box.top, box.right, box.bottom);
  return { dark: Boolean(packed & 0x100), luma: packed & 0xff };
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

function planLayerBounds(
  core: EditorCoreExports,
  context: CanvasRenderingContext2D,
  position: LayoutPosition,
  layer: LayoutLayerSpec,
  family: string,
  pageWidth: number,
  pageHeight: number,
): { left: number; top: number; right: number; bottom: number; width: number; height: number; hasTextSpec: boolean } {
  const {
    lines,
    size,
    leading,
    x,
    y,
    box,
    font,
    align,
    bold,
    italic,
    letterSpacing,
    vertical,
    curve,
    stroke,
    shadow,
    fillEnd,
  } = position;
  const useVerticalBox = Boolean(vertical && box?.width && box?.height);
  const lineCount = useVerticalBox ? 0 : lines.length;
  const measured = new Float64Array(lineCount * 6);
  if (!useVerticalBox) {
    context.save();
    try {
      context.font = textFont(size, font || family, { bold, italic });
      (context as unknown as { letterSpacing?: string }).letterSpacing = '0px';
      context.textAlign = align || 'center';
      context.textBaseline = 'middle';
      const spacing = clampSpacing(letterSpacing);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const metrics = context.measureText(line);
        const spacedW = spacing ? measureTextWithSpacing(context, line, spacing) : metrics.width;
        measured[i * 6] = metrics.width;
        measured[i * 6 + 1] = spacedW;
        measured[i * 6 + 2] = metrics.actualBoundingBoxLeft ?? Number.NaN;
        measured[i * 6 + 3] = metrics.actualBoundingBoxRight ?? Number.NaN;
        measured[i * 6 + 4] = metrics.actualBoundingBoxAscent ?? Number.NaN;
        measured[i * 6 + 5] = metrics.actualBoundingBoxDescent ?? Number.NaN;
      }
    } finally {
      context.restore();
    }
  }
  const ptr = core.prepare_lettering_f64(22 + measured.length);
  const buf = wasmF64(core, ptr, 22 + measured.length);
  buf.set([
    vertical ? 1 : 0,
    size,
    leading,
    x,
    y,
    box ? 1 : 0,
    box?.left ?? 0,
    box?.top ?? 0,
    box?.width ?? 0,
    box?.height ?? 0,
    alignCode(align),
    typeof curve === 'number' ? curve : Number.NaN,
    typeof stroke === 'number' ? stroke : Number.NaN,
    typeof letterSpacing === 'number' ? letterSpacing : Number.NaN,
    shadow ? 1 : 0,
    fillEnd ? 1 : 0,
    layer.left,
    layer.top,
    layer.right,
    layer.bottom,
    pageWidth,
    pageHeight,
  ]);
  if (measured.length) buf.set(measured, 22);
  const [left, top, right, bottom, width, height, hasTextSpec] = wasmF64(
    core,
    core.lettering_layer_canvas_bounds(lineCount),
    7,
  );
  return { left, top, right, bottom, width, height, hasTextSpec: hasTextSpec !== 0 };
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
  core: EditorCoreExports,
  context: CanvasRenderingContext2D,
  entries: DialogueEntry[],
  clean: Blob | null | undefined,
  family: string,
  uniform: boolean | undefined,
  layered: boolean,
  language: TargetLanguage,
  image: Blob,
  printed: ReadonlyArray<number | null>,
): Promise<LayoutResult & { expandedRooms?: Map<DialogueEntry, NormalizedBox> }> {
  if (!entries.length) return { positions: [], layers: [], overflow: [] };
  const { width, height } = context.canvas;
  const balloonContours = letteringContours(core, context, image, entries);
  const glyphMetrics = measureGlyphMetrics(core, context, entries, family, false);
  const fit = (regions: DialogueEntry[], sfxSizeLimits?: Array<number | null>): LayoutResult =>
    fitLayout(
      core,
      {
        entries: regions.map((region, index) => (printed[index] ? { ...region, printed: printed[index] } : region)),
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
  const original = fit(entries);
  const expandedRooms = new Map<DialogueEntry, NormalizedBox>(
    (original.dialogueRooms ?? []).flatMap((room, index) => (room ? [[entries[index], room]] : [])),
  );
  if (!clean || !entries.some(canOpenSfxRoom)) return { ...original, expandedRooms };

  const overlay = await createImageBitmap(clean);
  try {
    const { result, accepted } = expandSfxRooms(core, context.canvas, overlay, entries, original, language, fit);
    accepted.forEach((entry, index) => {
      if (entry !== entries[index]) expandedRooms.set(entries[index], entry.room);
    });
    return { ...result, expandedRooms };
  } finally {
    overlay.close();
  }
}

/** Size of the characters printed on the page where nobody has read them yet, in pixels. */
function printedSize(core: EditorCoreExports, page: CanvasRenderingContext2D, entry: DialogueEntry): number | null {
  if (entry.kind !== 'dialogue' || entry.balloon || entry.manual || entry.ja?.trim()) return null;
  const { width, height } = page.canvas;
  const box = pixelBox(entry.layoutSource ?? entry.source, width, height);
  const around = pixelBox(entry.layoutSource ?? entry.source, width, height, 4);
  const { data } = page.getImageData(around.left, around.top, around.right - around.left, around.bottom - around.top);
  wasmU8(core, core.prepare_rgba(data.length / 4), data.length).set(data);
  return core.studio_printed_cell(box.right - box.left, box.bottom - box.top, box.left - around.left, box.top - around.top,
    around.right - box.right, around.bottom - box.bottom) || null;
}

async function drawnPage(image: Blob, settings?: CanvasRenderingContext2DSettings): Promise<HTMLCanvasElement> {
  const raw = await createImageBitmap(image);
  const page = canvas(raw.width, raw.height);
  const context = require2d(page, settings);
  try {
    context.fillStyle = '#fff';
    context.fillRect(0, 0, page.width, page.height);
    context.drawImage(raw, 0, 0);
  } finally {
    raw.close();
  }
  return page;
}

/**
 * What `renderPage` can do before the words are known, for a caller that wants its pixels and shows no canvas:
 * nothing goes to the graphics card and back.
 */
export async function pageForPixels(image: Blob, entries: ReadonlyArray<DialogueEntry>): Promise<HTMLCanvasElement> {
  const page = await drawnPage(image, { willReadFrequently: true });
  letteringContours(await editorCore(), require2d(page), image, entries);
  return page;
}

/** The lines with the fonts they are drawn with. These are for this picture only and must not be saved. */
async function withFonts(
  core: EditorCoreExports, entries: DialogueEntry[], pageFont: string, presets: FontDefinition[], language: TargetLanguage,
): Promise<DialogueEntry[]> {
  const unavailable: string[] = [];
  for (;;) {
    const found = pageJson(core, LetteringJsonOp.ENTRY_FONTS, {
      entries: entries.map(({ kind, fontRole, style = {} }) => {
        const { font, vertical, leading, italic, uppercase } = style;
        return { kind, fontRole, style: { font, vertical, leading, italic, uppercase } };
      }),
      roles: presets.map(({ role, family }) => ({ role, family, ready: hasPresetFont(family) })),
      pageFont,
      defaultFont: DEFAULT_FONT,
      language,
      installedDialogue: installedDialogueFont(),
      chosenDialogue: chosenDialogueFont(),
      unavailable,
    });
    const fonts = [...new Set(found.map(({ style }) => style.font))]
      .filter((font): font is string => font !== undefined && !unavailable.includes(font));
    const ready = await Promise.all(fonts.map(prepareOpenFont));
    if (ready.every(Boolean)) {
      return entries.map((entry, index) => {
        const { style, ...role } = found[index];
        return Object.keys(style).length ? { ...entry, ...role, style: { ...entry.style, ...style } } : entry;
      });
    }
    unavailable.push(...fonts.filter((_, index) => !ready[index]));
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
    lift,
    page,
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
    /** Draw this entry's text on a canvas of its own, so it can be moved over the rest of the page. */
    lift?: number;
    /** The image as `pageForPixels` drew it, to be drawn over. */
    page?: HTMLCanvasElement;
  },
  font?: string,
  layered = false,
): Promise<{
  preview: HTMLCanvasElement;
  lifted?: HTMLCanvasElement;
  children?: PsdExportLayer[];
  overflow: number[];
  expandedRooms?: Map<DialogueEntry, NormalizedBox>;
  /** The font each entry is drawn with, after fallbacks. */
  fonts: string[];
}> {
  const family = font || DEFAULT_FONT;
  const needsProfile = entries.some(entry => entry.fontRole || entry.style?.font === MANGA_DIALOGUE_FONT ||
    (family === DEFAULT_FONT && !entry.style?.font?.trim() && !entry.style?.vertical));
  const presets = needsProfile ? await preparePresetFonts() : [];
  const core = await editorCore();
  const preview = page ?? await drawnPage(image);
  const context = require2d(preview);

  const printed = entries.map(entry => printedSize(core, context, entry));
  // Classify original entries before applying render-only dialogue and role defaults.
  const classification = pageJson(core, LetteringJsonOp.CLASSIFY_RENDER_ENTRIES, {
    entries: entries.map((entry, index) => ({
      kind: entry.kind,
      manual: Boolean(entry.manual),
      roomEdited: Boolean(entry.roomEdited),
      hasBalloon: Boolean(entry.balloon),
      hasShape: Boolean(entry.shape),
      hasStyleKeys: Boolean(entry.style && Object.keys(entry.style).length),
      fontRole: entry.fontRole ?? null,
      label: typeof entry.label === 'number' ? entry.label : null,
      outlinedEffect: entry.outlinedEffect === true,
      ja: entry.ja ?? '',
      printed: printed[index],
      sourceBox: entry.layoutSource ?? entry.source ?? null,
    })),
    width: preview.width,
    height: preview.height,
    family,
    defaultFont: DEFAULT_FONT,
    language,
    cleanupStrategy,
  });
  const displayFont = classification.needsDisplayFont ? await prepareDisplayFont() : null;
  const styled = entries.map((entry, index) => {
    const styleKind = classification.kinds[index];
    if (styleKind === 1) return { ...entry, style: {
      displayLettering: true, font: displayFont || DEFAULT_FONT, bold: !displayFont, uppercase: true,
    } };
    if (styleKind === 2) return { ...entry, style: {
      mangaVi: true,
      uppercase: true,
      align: 'center' as const,
    } };
    return entry;
  });
  let printable = needsProfile ? await withFonts(core, styled, family, presets, language) : styled;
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
  const fonts = printable.map(entry => entry.style?.font?.trim() || family);
  await Promise.all(printable.map((entry, index) =>
    entry.translation ? prepareBuiltinFont(fonts[index], entry.style, entry.translation) : undefined));
  const { positions, layers, overflow, expandedRooms } = await layOutPage(
    core,
    context,
    printable,
    clean,
    family,
    uniform ?? keepScreentone,
    layered,
    language,
    image,
    printed,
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
  let lifted: HTMLCanvasElement | undefined;
  for (const position of positions) {
    if (position.visible === false) continue;
    if (position.index !== lift) paint(context, position, family);
    else {
      lifted = canvas(preview.width, preview.height);
      paint(require2d(lifted), position, family);
    }
  }
  if (!layered) return { preview, lifted, overflow, expandedRooms, fonts };

  const background = canvas(preview.width, preview.height);
  await draw(require2d(background), image);
  const children: PsdExportLayer[] = [
    { name: localize('Ảnh gốc'), canvas: background },
  ];
  if (scene) {
    const patches: PsdExportLayer[] = [];
    if (scene.base) {
      const base = canvas(preview.width, preview.height);
      await draw(require2d(base), scene.base);
      patches.push({ name: localize('Nền nhập / chỉnh tay'), canvas: base });
    }
    for (const block of scene.blocks) {
      const index = entries.findIndex(entry => entry.id === block.id && blockGeometry(entry) === block.geometry);
      if (index < 0 || !block.cleanup) continue;
      const { box, blob } = block.cleanup;
      const patch = canvas(box.right - box.left, box.bottom - box.top);
      await draw(require2d(patch), blob);
      patches.push({ name: localize(`Nền vùng ${index + 1}`), canvas: patch, offsetX: box.left, offsetY: box.top });
    }
    children.push({ name: localize('Xóa chữ theo khối'), children: patches });
    if (scene.retouch) {
      const retouch = canvas(preview.width, preview.height);
      await draw(require2d(retouch), scene.retouch);
      children.push({ name: localize('Sửa nền bằng cọ'), canvas: retouch });
    }
  } else children.push({ name: localize('Xóa chữ'), canvas: cleanup });
  if (layers.length) {
    for (const [index, layer] of (layers as LayoutLayerSpec[]).entries()) {
      const position = positions[index];
      const planned = planLayerBounds(core, context, position, layer, family, preview.width, preview.height);
      layer.name = localize(layer.name);
      layer.canvas = canvas(planned.width, planned.height);
      layer.offsetX = planned.left;
      layer.offsetY = planned.top;
      if (planned.hasTextSpec) {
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
      ink.translate(-planned.left, -planned.top);
      paint(ink, position, family);
    }
    children.push({ name: localize('Thoại Lilyzono'), children: layers });
  }
  if (paintLayer) {
    const ink = canvas(preview.width, preview.height);
    await draw(require2d(ink), paintLayer);
    context.drawImage(ink, 0, 0);
    children.push({ name: localize('Nét vẽ'), canvas: ink });
  }
  return { preview, children, overflow, fonts };
}
