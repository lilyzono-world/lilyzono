import { pictureBlob } from '../core/picture-blob.js';
import { createRawChapterArchive } from './archive.js';
import { require2d } from '../types/dom.js';
import { type NormalizedBox, type PageState } from '../types/domain.js';
import { wasmU8, wasmU8Copy } from '../types/wasm.js';
import { ProjectJsonOp } from '../types/wasm-project.js';
import { readPageMask } from '../editor/mask-editor.js';
import { readPagePaint } from '../editor/page-paint.js';
import { isPdfFile, readPdfImageArchive, type UnreadPdfPages } from './pdf-import.js';
import { deserializeScene, serializeScene } from './scene-project.js';
import { editorCore, pageJson } from '../core/wasm.js';

type StudioFrame = { name: string; bounds: NormalizedBox };
const studioFrames = new WeakMap<File, StudioFrame[]>();
export const studioFramesFor = (file: File): readonly StudioFrame[] => studioFrames.get(file) ?? [];

export async function writeProject(pages: ReadonlyArray<PageState>, glossary = ''): Promise<Blob> {
  const core = await editorCore();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const files: Array<{ filename: string; image: Blob }> = [];
  const metadata = [];
  for (const [index, page] of pages.entries()) {
    const base = `pages/${index}/`;
    const nameBytes = encoder.encode(page.image.name);
    wasmU8(core, core.prepare_project_bytes(nameBytes.length), nameBytes.length).set(nameBytes);
    const extLen = core.project_file_extension(nameBytes.length);
    const ext = decoder.decode(wasmU8Copy(core, core.project_ops_output_ptr(), extLen));
    const raw = base + `raw.${ext}`;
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
      sourceLang: page.sourceLang,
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
      completedStages: page.completedStages,
      manual: page.manual === true,
      script: page.script === true,
      ocr: page.ocr === true,
    });
  }
  const manifest = JSON.stringify(pageJson(core, ProjectJsonOp.BUILD_MANIFEST, { pages: metadata, glossary }));
  files.push({ filename: 'project.json', image: new Blob([manifest], { type: 'application/json' }) });
  const totalBytes = files.reduce((amount, { image }) => amount + image.size, 0);
  if (!core.project_size_within_limit(totalBytes)) {
    throw new Error('Dự án vượt giới hạn 384 MB.');
  }
  return createRawChapterArchive(files);
}

interface LegacyLayer {
  blob: Blob;
  blend: GlobalCompositeOperation;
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
        context.globalCompositeOperation = layer.blend;
        context.globalAlpha = layer.opacity;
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
    const clean = await pictureBlob(canvas);
    const { entries, cleanKey, font } = pageJson(core, ProjectJsonOp.LEGACY_REGIONS, {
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
export async function readImageArchive(
  file: File, maxPages: number, onUnread?: (unread: UnreadPdfPages) => void,
): Promise<File[]> {
  if (isPdfFile(file)) return readPdfImageArchive(file, maxPages, onUnread);
  const core = await editorCore();
  if (!core.project_size_within_limit(file.size)) throw new Error('Tệp nén vượt giới hạn 384 MB.');
  if (!core.project_max_pages_valid(maxPages)) throw new Error('Bộ ảnh đã đạt giới hạn tối đa.');
  const input = new Uint8Array(await file.arrayBuffer());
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
    const filtered = pageJson(core, ProjectJsonOp.FILTER_IMAGE_ARCHIVE, {
      names: rawNames,
      fileName: file.name,
      maxPages: Number.isFinite(maxPages) ? maxPages : null,
      infiniteMax: maxPages === Infinity,
    });
    if (!filtered.ok) throw new Error(filtered.error);
    // Keep browser ICU/CLDR Vietnamese natural collation in TypeScript (matches personal-collection.ts).
    const collator = new Intl.Collator('vi', { numeric: true, sensitivity: 'base' });
    const entries = filtered.entries.sort((a, b) => collator.compare(a, b) || a.localeCompare(b, 'vi'));

    const encoder = new TextEncoder();
    const extracted: Array<{ entryName: string; bytes: Uint8Array<ArrayBuffer> }> = [];
    for (const entryName of entries) {
      send(encoder.encode(entryName));
      const length = core.project_entry();
      if (!length) continue;
      extracted.push({ entryName, bytes: wasmU8Copy(core, core.project_output(), length) });
    }
    if (!extracted.length) {
      throw new Error(`Không giải nén được ảnh từ ${file.name}.`);
    }
    const named = pageJson(core, ProjectJsonOp.NAME_IMAGE_ARCHIVE, {
      entries: extracted.map(item => item.entryName),
    });
    return extracted.map(
      (item, index) => new File([item.bytes], named[index].uniqueName, { type: named[index].mimeType }),
    );
  } finally {
    core.project_reset();
  }
}

interface OpenedProject {
  pages: PageState[];
  /** Names and terms, one `name = translation` per line. */
  glossary: string;
}

type ProjectManifest = { pages?: Array<Record<string, unknown>> };

/** Opens an LZP project. `edit` may change its manifest before the manifest is checked. */
export async function readProject(file: File, edit = (manifest: ProjectManifest) => manifest): Promise<OpenedProject> {
  const core = await editorCore();
  if (!core.project_size_within_limit(file.size)) throw new Error('Dự án vượt giới hạn 384 MB.');
  const input = new Uint8Array(await file.arrayBuffer());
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
  let glossary = '';
  let version = 0;
  core.project_reset();
  try {
    send(input);
    if (!core.project_open()) throw new Error('Không đọc được tệp dự án LZP.');
    const metadata = edit(JSON.parse(new TextDecoder().decode(extract('project.json'))) as ProjectManifest);
    const validated = pageJson(core, ProjectJsonOp.VALIDATE_MANIFEST, metadata);
    if (!validated.ok) throw new Error(validated.error);
    version = validated.version;
    if (validated.version !== 1) {
      glossary = validated.glossary;
      v2Pages = validated.pages.map((plan, index): PageState => {
        const image = new File([extract(plan.raw)], plan.name, { type: plan.rawMime });
        if (plan.studioFrames.length) studioFrames.set(image, plan.studioFrames);
        const clean = plan.clean ? new Blob([extract(plan.clean)], { type: 'image/png' }) : null;
        const baseClean = plan.baseCleanSameAsClean
          ? clean
          : plan.baseClean
            ? new Blob([extract(plan.baseClean)], { type: 'image/png' })
            : null;
        const paint = plan.paint ? new Blob([extract(plan.paint)], { type: 'image/png' }) : null;
        const mask = plan.mask ? new Blob([extract(plan.mask)], { type: 'image/png' }) : null;
        return {
          image,
          scene: deserializeScene(
            metadata.pages?.[index]?.scene,
            plan.base,
            path => new Blob([extract(path)], { type: 'image/png' }),
          ),
          clean,
          paint,
          mask,
          entries: plan.entries,
          font: plan.font,
          cleanupSkipped: plan.cleanupSkipped,
          history: plan.history ?? undefined,
          baseClean,
          cleanupMode: plan.cleanupMode ?? undefined,
          cleanupStrategy: plan.cleanupStrategy,
          baseSkipped: plan.baseSkipped,
          completedStages: plan.completedStages ?? undefined,
          language: plan.language,
          readingOrder: plan.readingOrder,
          sfxMode: plan.sfxMode,
          ...(plan.sourceLang !== 'ja' ? { sourceLang: plan.sourceLang } : {}),
          keepScreentone: plan.keepScreentone,
          cleanKey: plan.cleanKey ?? undefined,
          unplaced: plan.unplaced,
          manual: plan.manual,
          script: plan.script,
          ocr: plan.ocr,
        };
      });
    } else {
      legacyPages = validated.pages.map((plan): LegacyPage => {
        const image = new File([extract(plan.raw)], plan.name, { type: plan.rawMime });
        const layers: LegacyLayer[] = [];
        for (const layer of plan.layers) {
          const body = extract(layer.path, true);
          if (body) {
            layers.push({
              blob: new Blob([body], { type: 'image/png' }),
              blend: layer.blend,
              opacity: layer.opacity,
            });
          }
        }
        return { image, layers, regions: plan.regions };
      });
    }
  } finally {
    core.project_reset();
  }
  if (version === 1 && legacyPages) {
    const converted: PageState[] = [];
    for (const page of legacyPages) converted.push(await renderLegacy(page));
    return { pages: converted, glossary };
  }
  return { pages: v2Pages ?? [], glossary };
}
