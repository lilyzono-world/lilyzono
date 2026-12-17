export const CHAPTER_IMAGE_TYPES = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
} as const;

export type ChapterImageExt = keyof typeof CHAPTER_IMAGE_TYPES;

export const RAW_MAX_PAGES = 120;

export interface RawChapterPageEntry {
  filename: string;
  image: Blob;
}

/** Count real, non-empty local images, not array slots or remote URLs. */
export function chapterImageStats(entries: unknown, total: number): {
  pages: number;
  bytes: number;
  complete: boolean;
} {
  let pages = 0, bytes = 0;
  if (Array.isArray(entries)) {
    for (const entry of entries) {
      if (typeof entry?.filename !== 'string' || !(entry.image instanceof Blob) || !entry.image.size) continue;
      pages++;
      bytes += entry.image.size;
    }
  }
  const complete = total > 0 && total <= RAW_MAX_PAGES && pages === total &&
    Array.isArray(entries) && entries.length === total;
  return { pages, bytes, complete };
}

export interface RawChapterLoader {
  readonly count: number;
  page(index: number, signal?: AbortSignal): Promise<RawChapterPageEntry>;
  all(onProgress: (loaded: number, count: number) => void): Promise<RawChapterPageEntry[]>;
}

export function createLocalChapterLoader(entries: ReadonlyArray<RawChapterPageEntry>): RawChapterLoader {
  if (!Array.isArray(entries) || !entries.length || entries.length > RAW_MAX_PAGES) {
    throw new Error(`Số trang của chương không hợp lệ (tối đa ${RAW_MAX_PAGES} trang).`);
  }
  const normalized: RawChapterPageEntry[] = entries.map((entry, index) => ({
    filename: entry.filename || `${String(index + 1).padStart(3, '0')}.png`,
    image: entry.image,
  }));

  return {
    count: normalized.length,
    async page(index: number, signal?: AbortSignal): Promise<RawChapterPageEntry> {
      signal?.throwIfAborted();
      const item = normalized[index];
      if (!item) throw new Error('Trang không tồn tại trong chương.');
      return item;
    },
    async all(onProgress: (loaded: number, count: number) => void): Promise<RawChapterPageEntry[]> {
      onProgress(normalized.length, normalized.length);
      return [...normalized];
    },
  };
}
