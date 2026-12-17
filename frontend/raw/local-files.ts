import { readImageArchive } from '../local-typeset/project.js';
import { CHAPTER_IMAGE_TYPES, RAW_MAX_PAGES, type RawChapterPageEntry } from './images.js';

export interface LocalChapterBundle {
  manga: string;
  seriesTitle: string;
  chapter: string;
  entries: RawChapterPageEntry[];
}

export const naturalNames = new Intl.Collator('vi', { numeric: true, sensitivity: 'base' });
const ARCHIVE_PATTERN = /\.(?:cbz|zip|pdf)$/i;

export function imageExtensionForFile(file: File): keyof typeof CHAPTER_IMAGE_TYPES | null {
  const ext = file.name.split('.').at(-1)?.toLowerCase() ?? '';
  if (Object.hasOwn(CHAPTER_IMAGE_TYPES, ext)) {
    return ext as keyof typeof CHAPTER_IMAGE_TYPES;
  }
  const type = file.type.toLowerCase();
  if (type === 'image/png') return 'png';
  if (type === 'image/jpeg' || type === 'image/jpg') return 'jpg';
  if (type === 'image/webp') return 'webp';
  if (type === 'image/gif') return 'gif';
  if (type === 'image/avif') return 'avif';
  return null;
}

export function stripExt(name: string): string {
  const clean = name.trim();
  const dot = clean.lastIndexOf('.');
  return (dot > 0 ? clean.slice(0, dot) : clean).slice(0, 120) || 'Chương 1';
}

export function entryKey(manga: string, chapter: string): string {
  return `${manga}\0${chapter}`;
}

export function dataUrlToImageFile(dataUrl: string, filename: string): File | null {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([a-z0-9+/=]+)$/i.exec(dataUrl.trim());
  if (!match || typeof atob !== 'function') return null;
  try {
    const binary = atob(match[2]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const cleanName = filename.trim().slice(0, 120) || `page-${Date.now()}.jpg`;
    return new File([bytes], cleanName, { type: match[1] });
  } catch {
    return null;
  }
}

/** Strips chapter/volume numbering suffixes to infer a shared series title across dropped chapters. */
export function inferSharedSeriesTitle(filenames: ReadonlyArray<string>): string | null {
  if (filenames.length < 2) return null;
  const bases = filenames.map(name => {
    const stem = stripExt(name.split(/[\\/]/).at(-1) || name);
    const stripped = stem
      .replace(
        /(?:[\s._\-–—]+(?:#|ch(?:ap(?:ter)?)?|vol(?:ume)?|ep(?:isode)?|t[aậ]p|ch[uươ]ng|c)?[\s._\-–—]*\d+(?:\.\d+)?(?:\s*[-–—]\s*\d+(?:\.\d+)?)?|(?:#|ch(?:ap(?:ter)?)?|t[aậ]p|ch[uươ]ng)\s*\d+.*)$/iu,
        '',
      )
      .replace(/[\s._\-–—]+$/u, '')
      .trim();
    return stripped || stem;
  });
  const first = bases[0];
  if (first.length < 2) return null;
  const normalizedFirst = first.toLocaleLowerCase('vi');
  const allMatch = bases.every(b => b.toLocaleLowerCase('vi') === normalizedFirst);
  if (allMatch) return first;

  // Fallback longest common word-boundary prefix across all names.
  let prefix = bases[0];
  for (let i = 1; i < bases.length; i++) {
    const cur = bases[i];
    let k = 0;
    while (
      k < prefix.length &&
      k < cur.length &&
      prefix[k].toLocaleLowerCase('vi') === cur[k].toLocaleLowerCase('vi')
    ) {
      k++;
    }
    prefix = prefix.slice(0, k).replace(/[\s._\-–—#(［【\[]+$/u, '').trim();
  }
  return prefix.length >= 2 ? prefix : null;
}

/** Resolves the grouped series title for each archive index so multi-CBZ drops stay together. */
export function groupArchiveSeriesName(
  archives: ReadonlyArray<{ name: string; relPath?: string }>,
): Map<number, string> {
  const result = new Map<number, string>();
  const shared = archives.length >= 2 ? inferSharedSeriesTitle(archives.map(a => a.name)) : null;
  archives.forEach((item, index) => {
    const relParts = (item.relPath || '').split('/').filter(Boolean);
    if (relParts.length >= 2) {
      result.set(index, relParts[relParts.length - 2]);
      return;
    }
    if (archives.length >= 2) {
      result.set(index, shared || 'Bộ truyện cục bộ');
      return;
    }
    result.set(index, stripExt(item.name));
  });
  return result;
}

interface DropEntryLike {
  isFile?: boolean;
  isDirectory?: boolean;
  name?: string;
  fullPath?: string;
  file?: (cb: (file: File) => void, err?: () => void) => void;
  createReader?: () => {
    readEntries: (cb: (entries: DropEntryLike[]) => void, err?: () => void) => void;
  };
}

async function readDirectoryEntry(
  entry: DropEntryLike,
  prefix: string,
  files: File[],
  paths: WeakMap<File, string>,
): Promise<void> {
  if (entry.isFile && entry.file) {
    const file = await new Promise<File | null>(resolve => {
      entry.file!(f => resolve(f), () => resolve(null));
    });
    if (file) {
      files.push(file);
      paths.set(file, prefix ? `${prefix}/${file.name}` : file.name);
    }
    return;
  }
  if (entry.isDirectory && entry.createReader) {
    const readerObj = entry.createReader();
    const children: DropEntryLike[] = [];
    for (;;) {
      const batch = await new Promise<DropEntryLike[]>(resolve => {
        readerObj.readEntries(entries => resolve(entries), () => resolve([]));
      });
      if (!batch.length) break;
      children.push(...batch);
    }
    const nextPrefix = prefix ? `${prefix}/${entry.name || ''}` : entry.name || '';
    for (const child of children) {
      await readDirectoryEntry(child, nextPrefix, files, paths);
    }
  }
}

export async function collectDroppedFiles(
  dataTransfer: DataTransfer | null | undefined,
): Promise<{ files: File[]; paths: WeakMap<File, string> }> {
  const paths = new WeakMap<File, string>();
  const items = Array.from(dataTransfer?.items ?? []);
  const entries = items
    .map(
      item =>
        (item as unknown as { webkitGetAsEntry?: () => DropEntryLike | null }).webkitGetAsEntry?.() ??
        null,
    )
    .filter((entry): entry is DropEntryLike => Boolean(entry));
  if (entries.some(entry => entry.isDirectory)) {
    const files: File[] = [];
    for (const entry of entries) {
      await readDirectoryEntry(entry, '', files, paths);
    }
    if (files.length) return { files, paths };
  }
  return { files: Array.from(dataTransfer?.files ?? []), paths };
}

/** Unpacks local image files, folders, and CBZ/ZIP archives into sorted chapter bundles. */
export async function unpackLocalFileBundles(
  rawFiles: ReadonlyArray<File>,
  relPathFor: (file: File) => string,
): Promise<{
  bundles: LocalChapterBundle[];
  seriesTitles: Map<string, string>;
  totalPages: number;
}> {
  const archives = rawFiles
    .filter(file => ARCHIVE_PATTERN.test(file.name))
    .sort((a, b) => naturalNames.compare(relPathFor(a) || a.name, relPathFor(b) || b.name));
  const images = rawFiles
    .filter(file => !ARCHIVE_PATTERN.test(file.name) && imageExtensionForFile(file) !== null)
    .sort((a, b) => naturalNames.compare(relPathFor(a) || a.name, relPathFor(b) || b.name));

  const bundles: LocalChapterBundle[] = [];
  const archiveSeriesNames = groupArchiveSeriesName(
    archives.map(archive => ({ name: archive.name, relPath: relPathFor(archive) })),
  );

  for (const [archiveIdx, archive] of archives.entries()) {
    const unpacked = await readImageArchive(archive, RAW_MAX_PAGES);
    const chapterName = stripExt(archive.name);
    const titleName = archiveSeriesNames.get(archiveIdx) || chapterName;
    bundles.push({
      manga: `local:${titleName}`,
      seriesTitle: titleName,
      chapter: chapterName,
      entries: unpacked.map(item => ({ filename: item.name, image: item })),
    });
  }

  if (images.length) {
    const grouped = new Map<string, { title: string; chapter: string; files: File[] }>();
    const looseTitle = stripExt(images[0].name);
    const looseChapter = images.length === 1 ? looseTitle : `${looseTitle} (${images.length} trang)`;
    for (const file of images) {
      const rel = relPathFor(file);
      const parts = rel.split('/').filter(Boolean);
      let titleName = looseTitle;
      let chapterName = looseChapter;
      if (parts.length >= 4) {
        titleName = parts[parts.length - 3];
        chapterName = parts[parts.length - 2];
      } else if (parts.length === 3) {
        titleName = parts[0];
        chapterName = parts[1];
      } else if (parts.length === 2) {
        titleName = parts[0];
        chapterName = parts[0];
      }
      const groupKey = `${titleName}\0${chapterName}`;
      const existing = grouped.get(groupKey);
      if (existing) existing.files.push(file);
      else grouped.set(groupKey, { title: titleName, chapter: chapterName, files: [file] });
    }
    for (const group of grouped.values()) {
      if (group.files.length > RAW_MAX_PAGES) {
        throw new Error(
          `Chương "${group.chapter}" có ${group.files.length} trang, vượt quá giới hạn ${RAW_MAX_PAGES} trang.`,
        );
      }
      bundles.push({
        manga: `local:${group.title}`,
        seriesTitle: group.title,
        chapter: group.chapter,
        entries: group.files.map(file => ({ filename: file.name, image: file })),
      });
    }
  }

  bundles.sort(
    (a, b) =>
      naturalNames.compare(a.seriesTitle, b.seriesTitle) ||
      naturalNames.compare(a.chapter, b.chapter),
  );

  const seriesTitles = new Map<string, string>();
  let totalPages = 0;
  for (const bundle of bundles) {
    totalPages += bundle.entries.length;
    if (!seriesTitles.has(bundle.manga)) seriesTitles.set(bundle.manga, bundle.seriesTitle);
  }
  return { bundles, seriesTitles, totalPages };
}

/** Merges new local chapters into an existing shelf without dropping previous series/chapters. */
export function mergeLocalChapterBundles(
  existing: ReadonlyArray<LocalChapterBundle>,
  incoming: ReadonlyArray<LocalChapterBundle>,
): {
  bundles: LocalChapterBundle[];
  seriesTitles: Map<string, string>;
  totalPages: number;
} {
  const byKey = new Map<string, LocalChapterBundle>();
  for (const bundle of existing) {
    byKey.set(entryKey(bundle.manga, bundle.chapter), bundle);
  }
  for (const bundle of incoming) {
    byKey.set(entryKey(bundle.manga, bundle.chapter), bundle);
  }
  const bundles = Array.from(byKey.values()).sort(
    (a, b) =>
      naturalNames.compare(a.seriesTitle, b.seriesTitle) ||
      naturalNames.compare(a.chapter, b.chapter),
  );
  const seriesTitles = new Map<string, string>();
  let totalPages = 0;
  for (const bundle of bundles) {
    totalPages += bundle.entries.length;
    if (!seriesTitles.has(bundle.manga)) seriesTitles.set(bundle.manga, bundle.seriesTitle);
  }
  return { bundles, seriesTitles, totalPages };
}
