import { createRawChapterArchive } from '../raw/archive.js';
import { require2d } from '../types/dom.js';
import {
  type CleanupMode,
  type CleanupStrategy,
  type DialogueEntry,
  type NormalizedBox,
  type PageHistory,
  type PageState,
} from '../types/domain.js';
import { wasmU8, wasmU8Copy } from '../types/wasm.js';
import { LetteringJsonOp } from '../types/wasm-lettering.js';
import { readPageMask } from './mask-editor.js';
import { readPagePaint } from './page-paint.js';
import { isPdfFile, readPdfImageArchive } from './pdf-import.js';
import { editorCore, pageJson } from './wasm.js';
import { serializeScene, deserializeScene } from './scene-project.js';

const MAX_PROJECT_BYTES = 384 * 1024 * 1024;

export type StudioFrame = { name: string; bounds: NormalizedBox };
const studioFrames = new WeakMap<File, StudioFrame[]>();
export const studioFramesFor = (file: File): readonly StudioFrame[] => studioFrames.get(file) ?? [];

const storedTypes: Record<string, string> = {
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  bmp: 'image/bmp',
};

function extension(name: string): string {
  const value = name.split('.').at(-1)!.toLowerCase();
  return /^[a-z0-9]{1,8}$/.test(value) ? value : 'png';
}

export async function writeProject(pages: ReadonlyArray<PageState>): Promise<Blob> {
  const core = await editorCore();
  const files: Array<{ filename: string; image: Blob }> = [];
  const metadata = [];
  for (const [index, page] of pages.entries()) {
    const base = `pages/${index}/`;
    const raw = base + `raw.${extension(page.image.name)}`;
    files.push({ filename: raw, image: page.image });
    const clean = page.clean ? base + 'cleanup.png' : null;
    if (clean && page.clean) files.push({ filename: clean, image: page.clean });
    const baseClean = page.baseClean
      ? page.baseClean === page.clean
        ? clean
        : base + 'base-clean.png'
      : null;
    if (baseClean && baseClean !== clean && page.baseClean) {
      files.push({ filename: baseClean, image: page.baseClean });
    }
    const layer = await readPagePaint(page.image);
    const paint = layer ? base + 'paint.png' : null;
    if (paint && layer) files.push({ filename: paint, image: layer });
    const maskBlob = (await readPageMask(page.image)) ?? page.mask ?? null;
    const mask = maskBlob ? base + 'mask.png' : null;
    if (mask && maskBlob) files.push({ filename: mask, image: maskBlob });
    metadata.push({
      scene: serializeScene(page.scene, base, files),
      raw,
      clean,
      baseClean,
      paint,
      mask,
      name: page.image.name,
      studioFrames: studioFrames.get(page.image),
      language: page.language,
      readingOrder: page.readingOrder,
      sfxMode: page.sfxMode,
      font: page.font,
      entries: page.entries,
      unplaced: page.unplaced ?? [],
      keepScreentone: page.keepScreentone,
      cleanKey: page.cleanKey,
      cleanupSkipped: page.cleanupSkipped,
      history: page.history,
      cleanupMode: page.cleanupMode,
      cleanupStrategy: page.cleanupStrategy,
      baseSkipped: page.baseSkipped,
      manual: page.manual === true,
      script: page.script === true,
      ocr: page.ocr === true,
    });
  }
  const manifest = JSON.stringify(pageJson(core, LetteringJsonOp.BUILD_PROJECT_MANIFEST, { pages: metadata }));
  files.push({ filename: 'project.json', image: new Blob([manifest], { type: 'application/json' }) });
  if (files.reduce((amount, { image }) => amount + image.size, 0) > MAX_PROJECT_BYTES) {
    throw new Error('Dự án vượt giới hạn 384 MB.');
  }
  return createRawChapterArchive(files);
}

interface LegacyLayer {
  blob: Blob;
  blend?: string;
  opacity: number;
}

interface LegacyPage {
  image: File;
  layers: LegacyLayer[];
  regions: unknown[];
}

async function renderLegacy(page: LegacyPage): Promise<PageState> {
  const background = await createImageBitmap(page.image);
  const canvas = document.createElement('canvas');
  canvas.width = background.width;
  canvas.height = background.height;
  const context = require2d(canvas);
  try {
    context.drawImage(background, 0, 0);
    const raw = context.getImageData(0, 0, canvas.width, canvas.height);
    for (const layer of page.layers) {
      const pixels = await createImageBitmap(layer.blob);
      try {
        if (pixels.width !== canvas.width || pixels.height !== canvas.height) continue;
        context.globalCompositeOperation = ['multiply', 'screen', 'darken', 'lighten'].includes(
          layer.blend ?? '',
        )
          ? (layer.blend as GlobalCompositeOperation)
          : 'source-over';
        context.globalAlpha = Math.max(0, Math.min(1, layer.opacity));
        context.drawImage(pixels, 0, 0);
      } finally {
        pixels.close();
      }
    }
    const after = context.getImageData(0, 0, canvas.width, canvas.height);
    const core = await editorCore();
    const ptr = core.prepare_rgba(canvas.width * canvas.height * 2);
    const buffer = wasmU8(core, ptr, raw.data.length * 2);
    buffer.set(raw.data);
    buffer.set(after.data, raw.data.length);
    const diff = core.project_cleanup(canvas.width * canvas.height);
    after.data.set(wasmU8(core, diff, raw.data.length));
    context.putImageData(after, 0, 0);
    const clean = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
    const { entries, cleanKey, font } = pageJson(core, LetteringJsonOp.LEGACY_REGIONS_TO_ENTRIES, {
      regions: page.regions,
      width: canvas.width,
      height: canvas.height,
    });
    return {
      image: page.image,
      clean,
      entries,
      cleanKey,
      cleanupSkipped: [],
      language: 'vi',
      font,
      keepScreentone: true,
    };
  } finally {
    background.close();
  }
}

/** Unpack chapter images from a ZIP/CBZ archive or image-based PDF sorted in reading order. */
export async function readImageArchive(file: File, maxPages = 50): Promise<File[]> {
  if (isPdfFile(file)) return readPdfImageArchive(file, maxPages);
  if (file.size > MAX_PROJECT_BYTES) throw new Error('Tệp nén vượt giới hạn 384 MB.');
  if (maxPages <= 0) throw new Error('Bộ ảnh đã đạt giới hạn tối đa.');
  const input = new Uint8Array(await file.arrayBuffer());
  const core = await editorCore();
  const send = (bytes: Uint8Array): void => {
    const ptr = core.project_input(bytes.length);
    wasmU8(core, ptr, bytes.length).set(bytes);
  };
  core.project_reset();
  try {
    send(input);
    if (!core.project_open()) {
      throw new Error(`Không đọc được tệp nén ${file.name}.`);
    }
    const listLength = core.project_list();
    const rawNames = listLength
      ? new TextDecoder().decode(wasmU8Copy(core, core.project_output(), listLength)).split('\n')
      : [];
    const sorted = pageJson(core, LetteringJsonOp.FILTER_SORT_IMAGE_ARCHIVE, {
      names: rawNames,
      fileName: file.name,
      maxPages,
    });
    if (!sorted.ok) throw new Error(sorted.error);

    const encoder = new TextEncoder();
    const files: File[] = [];
    for (const { entryName, uniqueName, mimeType } of sorted.entries) {
      send(encoder.encode(entryName));
      const length = core.project_entry();
      if (!length) continue;
      const bytes = wasmU8Copy(core, core.project_output(), length);
      files.push(new File([bytes], uniqueName, { type: mimeType }));
    }
    if (!files.length) {
      throw new Error(`Không giải nén được ảnh từ ${file.name}.`);
    }
    return files;
  } finally {
    core.project_reset();
  }
}

export async function readProject(file: File): Promise<PageState[]> {
  if (file.size > MAX_PROJECT_BYTES) throw new Error('Dự án vượt giới hạn 384 MB.');
  const input = new Uint8Array(await file.arrayBuffer());
  const core = await editorCore();
  const send = (bytes: Uint8Array): void => {
    const ptr = core.project_input(bytes.length);
    wasmU8(core, ptr, bytes.length).set(bytes);
  };
  function extract(filename: string): Uint8Array<ArrayBuffer>;
  function extract(filename: string, optional: true): Uint8Array<ArrayBuffer> | undefined;
  function extract(filename: string, optional = false): Uint8Array<ArrayBuffer> | undefined {
    const encoder = new TextEncoder();
    send(encoder.encode(filename));
    const length = core.project_entry();
    if (!length) {
      if (optional) return undefined;
      throw new Error(`Thiếu dữ liệu trong dự án: ${filename}.`);
    }
    return wasmU8Copy(core, core.project_output(), length);
  }
  let v2Pages: PageState[] | undefined;
  let legacyPages: LegacyPage[] | undefined;
  let version = 0;
  core.project_reset();
  try {
    send(input);
    if (!core.project_open()) throw new Error('Không đọc được tệp dự án LZP.');
    const metadata = JSON.parse(new TextDecoder().decode(extract('project.json'))) as unknown;
    const validated = pageJson(core, LetteringJsonOp.VALIDATE_PROJECT_MANIFEST, { manifest: metadata });
    if (!validated.ok) throw new Error(validated.error);
    version = validated.project.version;
    if (version >= 2) {
      v2Pages = validated.project.pages.map((page, index): PageState => {
        const base = `pages/${index}/`;
        const image = new File([extract(page.raw as string)], page.name as string, {
          type: (page.rawMime as string) || storedTypes[extension(page.raw as string)] || 'image/png',
        });
        const frames = page.studioFrames as StudioFrame[];
        if (frames.length) studioFrames.set(image, frames);
        const clean = page.clean
          ? new Blob([extract(page.clean as string)], { type: 'image/png' })
          : null;
        const baseClean = !page.baseClean
          ? null
          : page.baseCleanSameAsClean
            ? clean
            : new Blob([extract(page.baseClean as string)], { type: 'image/png' });
        const paint = page.paint
          ? new Blob([extract(page.paint as string)], { type: 'image/png' })
          : null;
        const mask = page.mask
          ? new Blob([extract(page.mask as string)], { type: 'image/png' })
          : null;
        return {
          image,
          scene: page.scene ? deserializeScene(page.scene, base, path => new Blob([extract(path)], { type: 'image/png' })) : undefined,
          clean,
          paint,
          mask,
          entries: page.entries as DialogueEntry[],
          font: page.font as string,
          cleanupSkipped: page.cleanupSkipped as number[],
          history: (page.history as PageHistory | null) ?? undefined,
          baseClean,
          cleanupMode: (page.cleanupMode as CleanupMode | null) ?? undefined,
          cleanupStrategy: page.cleanupStrategy as CleanupStrategy,
          baseSkipped: page.baseSkipped as number[],
          language: page.language as 'en' | 'vi',
          readingOrder: page.readingOrder as 'ltr' | 'rtl',
          sfxMode: page.sfxMode as 'keep' | 'remove',
          keepScreentone: Boolean(page.keepScreentone),
          cleanKey: (page.cleanKey as string | null) ?? undefined,
          unplaced: page.unplaced as string[],
          manual: page.manual === true,
          script: page.script === true,
          ocr: page.ocr === true,
        };
      });
    } else {
      legacyPages = validated.project.pages.map((page): LegacyPage => {
        const image = new File([extract(page.raw as string)], page.name as string, {
          type: (page.rawMime as string) || storedTypes[extension(page.raw as string)] || 'image/png',
        });
        const layers: LegacyLayer[] = [];
        for (const layer of page.layers as Array<{ path: string; blend?: string; opacity: number }>) {
          const body = extract(layer.path, true);
          if (body) {
            layers.push({
              blob: new Blob([body], { type: 'image/png' }),
              blend: layer.blend,
              opacity: layer.opacity,
            });
          }
        }
        return { image, layers, regions: page.regions as unknown[] };
      });
    }
  } finally {
    core.project_reset();
  }
  if (version === 1 && legacyPages) {
    const converted: PageState[] = [];
    for (const page of legacyPages) converted.push(await renderLegacy(page));
    return converted;
  }
  return v2Pages ?? [];
}
