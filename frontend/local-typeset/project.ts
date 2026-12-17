import { createRawChapterArchive } from '../raw/archive.js';
import { require2d } from '../types/dom.js';
import {
  asNormalizedBox,
  type BoxBoundsTuple,
  type CleanupMode,
  type DialogueEntry,
  type NormalizedBox,
  type PageHistory,
  type PageState,
} from '../types/domain.js';
import { wasmU8, wasmU8Copy } from '../types/wasm.js';
import { maskBounds } from './cleanup-mask.js';
import { readPageMask } from './mask-editor.js';
import { readPagePaint } from './page-paint.js';
import { isPdfFile, readPdfImageArchive } from './pdf-import.js';
import { editorCore } from './wasm.js';
import { serializeScene, deserializeScene } from './scene-project.js';

const MAX_PROJECT_BYTES = 384 * 1024 * 1024;

export type StudioFrame = { name: string; bounds: NormalizedBox };
const studioFrames = new WeakMap<File, StudioFrame[]>();
export const studioFramesFor = (file: File): readonly StudioFrame[] => studioFrames.get(file) ?? [];

function restoreStudioFrames(file: File, value: unknown): void {
  if (!Array.isArray(value)) return;
  const frames = value.slice(0, 100).flatMap((item: unknown): StudioFrame[] => {
    if (!item || typeof item !== 'object') return [];
    const { name, bounds } = item as Partial<StudioFrame>;
    return typeof name === 'string' && name.trim() && bounds && validBox(bounds)
      ? [{ name: name.slice(0, 100), bounds }] : [];
  });
  if (frames.length) studioFrames.set(file, frames);
}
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
  const manifest = JSON.stringify({ app: 'Lilyzono', version: 3, pages: metadata }, (key, value) =>
    key === 'layoutMask' || key === 'layoutSource' ? undefined : value);
  files.push({ filename: 'project.json', image: new Blob([manifest], { type: 'application/json' }) });
  if (files.reduce((amount, { image }) => amount + image.size, 0) > MAX_PROJECT_BYTES) {
    throw new Error('Dự án vượt giới hạn 384 MB.');
  }
  return createRawChapterArchive(files);
}

function validBox(bounds: unknown): bounds is NormalizedBox {
  const keys = ['left', 'top', 'right', 'bottom'] as const;
  if (!bounds || typeof bounds !== 'object') return false;
  const box = bounds as Record<string, unknown>;
  if (!keys.every(key => typeof box[key] === 'number' && Number.isFinite(box[key]) && box[key] >= 0 && box[key] <= 1)) {
    return false;
  }
  return (box.right as number) > (box.left as number) && (box.bottom as number) > (box.top as number);
}

function validatedEntries(value: unknown): DialogueEntry[] {
  if (
    !Array.isArray(value) ||
    value.length > 1000 ||
    value.some(
      entry =>
        !entry ||
        !validBox(entry.room) ||
        !validBox(entry.source) ||
        typeof entry.ja !== 'string' ||
        typeof entry.translation !== 'string' ||
        (entry.polygon !== undefined && !maskBounds(entry.polygon)),
    )
  ) {
    throw new Error('Dự án có vùng chữ sai định dạng.');
  }
  return value.map(({ reviewStamp: _ignored, balloon, ...entry }) =>
    validBox(balloon) ? { ...entry, balloon } : entry,
  );
}

function validatedHistory(value: unknown): PageHistory | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as { current?: unknown; past?: unknown[]; future?: unknown[] };
  if (typeof record.current !== 'string') return undefined;
  try {
    const snapshots = (list: unknown[] = []) =>
      list.slice(-50).map(item => {
        const { state, index, label } = item as {
          state: { font: string; entries: unknown; unplaced: unknown[] };
          index: number;
          label: string;
        };
        if (typeof state.font !== 'string' || typeof label !== 'string' || !Number.isInteger(index)) {
          throw new Error();
        }
        const entries = validatedEntries(state.entries);
        if (index < -1 || index >= entries.length) throw new Error();
        return {
          index,
          label: label.slice(0, 160),
          state: {
            entries,
            font: state.font.slice(0, 150),
            unplaced: state.unplaced.filter((text): text is string => typeof text === 'string'),
          },
        };
      });
    return {
      current: record.current.slice(0, 160),
      past: snapshots(record.past),
      future: snapshots(record.future),
    };
  } catch {
    return undefined;
  }
}

function relative(bounds: BoxBoundsTuple, width: number, height: number): NormalizedBox {
  const edge = (value: number, size: number): number => Math.max(0, Math.min(1, Number(value) / size));
  const [x, y, right, bottom] = bounds;
  return asNormalizedBox({
    left: edge(x, width),
    top: edge(y, height),
    right: edge(right, width),
    bottom: edge(bottom, height),
  });
}

interface LegacyLayer {
  blob: Blob;
  blend?: string;
  opacity: number;
}

interface LegacyRegion {
  box?: BoxBoundsTuple;
  manual_rect?: BoxBoundsTuple;
  fitted_lobe?: BoxBoundsTuple;
  text?: string;
  kind?: string;
  style?: { family?: string };
}

interface LegacyPage {
  image: File;
  layers: LegacyLayer[];
  regions: LegacyRegion[];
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
    const entries: DialogueEntry[] = page.regions.flatMap(region => {
      if (!Array.isArray(region.box) || typeof region.text !== 'string') return [];
      const source = relative(region.box, canvas.width, canvas.height);
      const room = relative(
        region.manual_rect ?? region.fitted_lobe ?? region.box,
        canvas.width,
        canvas.height,
      );
      return validBox(source) && validBox(room)
        ? [
            {
              ja: '',
              translation: region.text.replace(/\u0003/g, '\n'),
              source,
              room,
              kind: region.kind === 'sfx' ? 'free_text' : 'dialogue',
              manual: false,
            },
          ]
        : [];
    });
    const cleanKey = entries.flatMap((entry, i) => (entry.translation.trim() ? [i] : [])).join(',');
    return {
      image: page.image,
      clean,
      entries,
      cleanKey,
      cleanupSkipped: [],
      language: 'vi',
      font: page.regions.find(region => region.style?.family)?.style?.family || 'Arial',
      keepScreentone: true,
    };
  } finally {
    background.close();
  }
}

const IMAGE_ARCHIVE_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
};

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
    const collator = new Intl.Collator('vi', { numeric: true, sensitivity: 'base' });
    const entries = rawNames
      .filter(name => {
        if (!name || name.endsWith('/') || /(?:^|\/)__MACOSX\//.test(name)) return false;
        const base = name.split('/').at(-1) ?? '';
        if (!base || base.startsWith('.')) return false;
        const ext = base.split('.').at(-1)?.toLowerCase() ?? '';
        return Object.hasOwn(IMAGE_ARCHIVE_TYPES, ext);
      })
      .sort((a, b) => collator.compare(a, b) || a.localeCompare(b, 'vi'));

    if (!entries.length) {
      throw new Error(`Không tìm thấy ảnh PNG, JPG hoặc WEBP trong ${file.name}.`);
    }
    if (entries.length > maxPages) {
      throw new Error(`Tệp nén có ${entries.length} ảnh, vượt quá giới hạn còn lại (${maxPages} trang).`);
    }

    const encoder = new TextEncoder();
    const usedNames = new Set<string>();
    const files: File[] = [];
    for (const entryName of entries) {
      send(encoder.encode(entryName));
      const length = core.project_entry();
      if (!length) continue;
      const bytes = wasmU8Copy(core, core.project_output(), length);
      const base = entryName.split('/').at(-1) ?? entryName;
      const uniqueName = usedNames.has(base) ? entryName.replaceAll('/', '_') : base;
      usedNames.add(uniqueName);
      const ext = base.split('.').at(-1)?.toLowerCase() ?? '';
      files.push(new File([bytes], uniqueName, { type: IMAGE_ARCHIVE_TYPES[ext] ?? 'image/png' }));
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
  let version: number;
  core.project_reset();
  try {
    send(input);
    if (!core.project_open()) throw new Error('Không đọc được tệp dự án LZP.');
    const metadata = JSON.parse(new TextDecoder().decode(extract('project.json'))) as {
      app?: string;
      version?: number;
      pages?: Array<Record<string, unknown>>;
    };
    version = metadata.version ?? 0;
    if (
      metadata.app !== 'Lilyzono' ||
      ![1, 2, 3].includes(version) ||
      !Array.isArray(metadata.pages) ||
      !metadata.pages.length ||
      metadata.pages.length > 120
    ) {
      throw new Error('Phiên bản hoặc số trang của dự án LZP không hợp lệ.');
    }
    if (version >= 2) {
      v2Pages = metadata.pages.map((page, index): PageState => {
        const base = `pages/${index}/`;
        if (typeof page.raw !== 'string' || !page.raw.startsWith(base) || typeof page.name !== 'string') {
          throw new Error('Tên ảnh trong dự án LZP không hợp lệ.');
        }
        const image = new File([extract(page.raw)], page.name, {
          type: storedTypes[extension(page.raw)] || 'image/png',
        });
        restoreStudioFrames(image, page.studioFrames);
        const clean =
          typeof page.clean === 'string' && page.clean
            ? new Blob([extract(page.clean)], { type: 'image/png' })
            : null;
        if (page.baseClean && page.baseClean !== page.clean && page.baseClean !== base + 'base-clean.png') {
          throw new Error('Tên lớp redraw nền trong dự án LZP không hợp lệ.');
        }
        const baseClean = !page.baseClean
          ? null
          : page.baseClean === page.clean
            ? clean
            : new Blob([extract(page.baseClean as string)], { type: 'image/png' });
        if (page.paint && page.paint !== base + 'paint.png') {
          throw new Error('Tên lớp vẽ trong dự án LZP không hợp lệ.');
        }
        const paint =
          typeof page.paint === 'string' && page.paint
            ? new Blob([extract(page.paint)], { type: 'image/png' })
            : null;
        if (page.mask && page.mask !== base + 'mask.png') {
          throw new Error('Tên lớp mask trong dự án LZP không hợp lệ.');
        }
        const mask =
          typeof page.mask === 'string' && page.mask
            ? new Blob([extract(page.mask)], { type: 'image/png' })
            : null;
        const font = typeof page.font === 'string' && page.font ? page.font.slice(0, 150) : 'Arial';
        const entries = validatedEntries(page.entries);
        const cleanupSkipped = Array.isArray(page.cleanupSkipped)
          ? page.cleanupSkipped.filter(
              (idx): idx is number => Number.isInteger(idx) && idx > 0 && idx <= entries.length,
            )
          : [];
        const cleanupMode = ['all', 'typeset'].includes(page.cleanupMode as string)
          ? (page.cleanupMode as CleanupMode)
          : undefined;
        return {
          image,
          scene: deserializeScene(page.scene, base, path => new Blob([extract(path)], { type: 'image/png' })),
          clean,
          paint,
          mask,
          entries,
          font,
          cleanupSkipped,
          history: validatedHistory(page.history),
          baseClean,
          cleanupMode,
          cleanupStrategy: page.cleanupStrategy === 'safe' || page.cleanupStrategy === 'medium' ? page.cleanupStrategy : 'koharu',
          baseSkipped: Array.isArray(page.baseSkipped)
            ? page.baseSkipped.filter(
                (idx): idx is number => Number.isInteger(idx) && idx > 0 && idx <= entries.length,
              )
            : [],
          language: page.language === 'en' ? 'en' : 'vi',
          readingOrder: page.readingOrder === 'ltr' ? 'ltr' : 'rtl',
          sfxMode: page.sfxMode === 'keep' ? 'keep' : 'remove',
          keepScreentone: page.keepScreentone !== false,
          cleanKey: typeof page.cleanKey === 'string' ? page.cleanKey : undefined,
          unplaced: Array.isArray(page.unplaced)
            ? page.unplaced.filter((text): text is string => typeof text === 'string')
            : [],
          manual: page.manual === true,
          script: page.script === true || page.review === true,
          ocr: page.ocr === true,
        };
      });
    } else {
      legacyPages = metadata.pages.map((page, index): LegacyPage => {
        const base = `pages/${index}/`;
        if (typeof page.raw !== 'string' || !page.raw.startsWith(base) || typeof page.name !== 'string') {
          throw new Error('Tên ảnh trong dự án LZP không hợp lệ.');
        }
        const image = new File([extract(page.raw)], page.name, {
          type: storedTypes[extension(page.raw)] || 'image/png',
        });
        const layers: LegacyLayer[] = [];
        const saved = Array.isArray(page.layers) ? page.layers : [];
        for (const layer of saved) {
          if (layer.visible === false || !['redraw', 'pixel'].includes(layer.kind)) continue;
          const body = extract(layer.kind === 'redraw' ? base + 'working.png' : layer.png, true);
          if (body) {
            layers.push({
              blob: new Blob([body], { type: 'image/png' }),
              blend: layer.blend,
              opacity: typeof layer.opacity === 'number' ? layer.opacity : 1,
            });
          }
        }
        return { image, layers, regions: Array.isArray(page.regions) ? (page.regions as LegacyRegion[]) : [] };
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
