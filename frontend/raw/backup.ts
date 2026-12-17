import { getUiLanguage, t } from '../i18n.js';
import {
  type GlossaryPreset,
  loadGlossaryPresets,
  mergeGlossaryPresets,
} from '../editor/glossary-presets.js';
import {
  chapterId,
  type ChapterHistoryRecord,
  readingHistory,
  saveChapterHistory,
} from './history.js';
import {
  type FollowedMangaEntry,
  loadFollowedManga,
  mergeFollowedManga,
  sanitizeFollowedEntry,
} from './official-library.js';
import {
  loadLocalShelves,
  MAX_LOCAL_SHELVES,
  mergeLocalShelves,
  notifyLibraryChanged,
  sanitizeLocalShelfEntry,
  type LocalShelfEntry,
} from './library-shelves.js';

export const BACKUP_MAX_BYTES = 2_000_000;
export const SYNC_CODE_MAX_CHARS = 500_000;

export interface LocalBackupPayload {
  app: 'lilyzono';
  version: 1;
  exportedAt: number;
  history: ChapterHistoryRecord[];
  glossaries: GlossaryPreset[];
  library?: FollowedMangaEntry[];
  localShelves?: LocalShelfEntry[];
}

export interface BackupImportResult {
  historyMerged: number;
  glossariesMerged: number;
  libraryMerged: number;
}

/** Collects local reading metadata (no binary image blobs) and glossary presets into a portable backup payload. */
export async function buildBackupPayload(): Promise<LocalBackupPayload> {
  const records = await readingHistory().catch(() => [] as ChapterHistoryRecord[]);
  // Cache signatures can include private translation settings. No image blobs or signatures are portable.
  const history = records
    .slice()
    .sort((a, b) => (b.time || 0) - (a.time || 0))
    .slice(0, 200)
    .map(item => ({
      id: chapterId(item.manga, item.chapter),
      manga: item.manga,
      chapter: item.chapter,
      title: item.title,
      position: Math.max(0, Math.floor(Number(item.position) || 0)),
      ...(typeof item.total === 'number' && Number.isFinite(item.total) && item.total > 0
        ? { total: Math.min(1000, Math.floor(item.total)) }
        : {}),
      time: Number.isFinite(item.time) ? item.time : Date.now(),
    }));
  const glossaries = loadGlossaryPresets().slice(0, 50);
  const library = loadFollowedManga().slice(0, 120);
  const localShelves = loadLocalShelves();
  return {
    app: 'lilyzono',
    version: 1,
    exportedAt: Date.now(),
    history,
    glossaries,
    library,
    ...(localShelves.length ? { localShelves } : {}),
  };
}

/** Validates and sanitizes a JSON backup string before importing. */
export function parseBackupPayload(raw: string): LocalBackupPayload {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error(t('dyn.backup.empty', 'Tệp sao lưu trống hoặc không hợp lệ.'));
  }
  if (raw.length > BACKUP_MAX_BYTES) {
    throw new Error(t('dyn.backup.tooLarge', 'Tệp sao lưu quá lớn (tối đa 2 MB).'));
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(t('dyn.backup.invalidJson', 'Tệp không phải định dạng JSON hợp lệ.'));
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(t('dyn.backup.incompatible', 'Tệp sao lưu không tương thích với Lilyzono.'));
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.app !== 'lilyzono' || obj.version !== 1) {
    throw new Error(t('dyn.backup.incompatible', 'Tệp sao lưu không tương thích với Lilyzono.'));
  }
  if (obj.history !== undefined && !Array.isArray(obj.history)) {
    throw new Error(t('dyn.backup.invalidHistory', 'Tệp sao lưu có danh sách lịch sử không hợp lệ.'));
  }
  if (obj.glossaries !== undefined && !Array.isArray(obj.glossaries)) {
    throw new Error(t('dyn.backup.invalidGlossaries', 'Tệp sao lưu có danh sách sổ tay không hợp lệ.'));
  }
  if (obj.library !== undefined && !Array.isArray(obj.library)) {
    throw new Error(t('dyn.backup.invalidLibrary', 'Tệp sao lưu có danh sách tủ truyện không hợp lệ.'));
  }

  if (obj.localShelves !== undefined && !Array.isArray(obj.localShelves)) {
    throw new Error(getUiLanguage() === 'en'
      ? 'The backup contains invalid local library shelves.'
      : 'Tệp sao lưu có kệ truyện trên máy không hợp lệ.');
  }

  const history: ChapterHistoryRecord[] = [];
  for (const item of (obj.history as unknown[] | undefined) ?? []) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const manga = typeof rec.manga === 'string' && rec.manga.length <= 512 && rec.manga.trim() ? rec.manga : '';
    const chapter = typeof rec.chapter === 'string' && rec.chapter.length <= 512 && rec.chapter.trim() ? rec.chapter : '';
    const title = typeof rec.title === 'string' ? rec.title.trim().slice(0, 200) : '';
    const position = typeof rec.position === 'number' && Number.isFinite(rec.position) && rec.position >= 0
      ? Math.floor(rec.position)
      : -1;
    const time = typeof rec.time === 'number' && Number.isFinite(rec.time) ? rec.time : -1;
    if (!manga || !chapter || !title || position < 0 || time < 0) continue;
    const total = typeof rec.total === 'number' && Number.isFinite(rec.total) && rec.total > 0
      ? Math.min(1000, Math.floor(rec.total))
      : undefined;
    history.push({
      id: chapterId(manga, chapter),
      manga,
      chapter,
      title,
      position,
      ...(total ? { total } : {}),
      time,
    });
    if (history.length >= 200) break;
  }

  const glossaries: GlossaryPreset[] = [];
  for (const item of (obj.glossaries as unknown[] | undefined) ?? []) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const name = typeof rec.name === 'string' ? rec.name.trim().slice(0, 60) : '';
    const content = typeof rec.content === 'string' ? rec.content.trim().slice(0, 4000) : '';
    if (!name || !content) continue;
    const updatedAt = typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt)
      ? rec.updatedAt
      : Date.now();
    const id = typeof rec.id === 'string' && rec.id.trim()
      ? rec.id.trim().slice(0, 80)
      : `glossary-${updatedAt}`;
    glossaries.push({ id, name, content, updatedAt });
    if (glossaries.length >= 50) break;
  }

  const library: FollowedMangaEntry[] = [];
  for (const item of (obj.library as unknown[] | undefined) ?? []) {
    const valid = sanitizeFollowedEntry(item);
    if (!valid) continue;
    library.push(valid);
    if (library.length >= 120) break;
  }

  const localShelves: LocalShelfEntry[] = [];
  for (const item of (obj.localShelves as unknown[] | undefined) ?? []) {
    const valid = sanitizeLocalShelfEntry(item);
    if (!valid) continue;
    localShelves.push(valid);
    if (localShelves.length >= MAX_LOCAL_SHELVES) break;
  }

  return {
    app: 'lilyzono',
    version: 1,
    exportedAt: typeof obj.exportedAt === 'number' && Number.isFinite(obj.exportedAt)
      ? obj.exportedAt
      : Date.now(),
    history,
    glossaries,
    ...(obj.library !== undefined ? { library } : {}),
    ...(obj.localShelves !== undefined ? { localShelves } : {}),
  };
}

/** Merges validated backup data into local storage using last-write-wins semantics. */
export async function importBackupPayload(payload: LocalBackupPayload): Promise<BackupImportResult> {
  const existing = await readingHistory().catch(() => null);
  const byRecordId = new Map(existing?.map(item => [item.id, item]));
  let historyMerged = 0;
  for (const record of existing ? payload.history : []) {
    const current = byRecordId.get(record.id);
    if (!current || record.time > current.time) {
      // Imported progress has no page blobs. Preserve this device's cache key, if any.
      const { variant: _remoteVariant, ...progress } = record;
      const next = { ...progress, ...(current?.variant ? { variant: current.variant } : {}) };
      try {
        await saveChapterHistory(next);
      } catch {
        break; // A restricted or full IndexedDB must not block restoring localStorage preferences.
      }
      byRecordId.set(record.id, next);
      historyMerged++;
    }
  }
  const glossariesMerged = mergeGlossaryPresets(payload.glossaries);
  if (historyMerged) notifyLibraryChanged('history');
  const libraryMerged = mergeFollowedManga(payload.library ?? []) + mergeLocalShelves(payload.localShelves ?? []);
  return { historyMerged, glossariesMerged, libraryMerged };
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 8192;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

type StreamCtor = new (format: string) => {
  writable: WritableStream<Uint8Array>;
  readable: ReadableStream<Uint8Array>;
};

async function transformGzip(bytes: Uint8Array, compress: boolean): Promise<Uint8Array> {
  const host = globalThis as unknown as {
    CompressionStream?: StreamCtor;
    DecompressionStream?: StreamCtor;
  };
  const Ctor = compress ? host.CompressionStream : host.DecompressionStream;
  if (typeof Ctor !== 'function') {
    throw new Error(t('dyn.sync.noGzip', 'Trình duyệt không hỗ trợ giải nén mã LZSYNC1.'));
  }
  const stream = new Ctor('gzip');
  const writer = stream.writable.getWriter();
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const writeDone = (async () => {
    try {
      await writer.write(copy);
      await writer.close();
    } catch {
      // Ignore writer errors when corrupt compressed input aborts DecompressionStream.
    }
  })();
  try {
    const out = new Uint8Array(await new Response(stream.readable).arrayBuffer());
    return out;
  } finally {
    await writeDone;
  }
}

/** Encodes local metadata into a portable compressed cross-device sync code (`LZSYNC1:` or `LZSYNC0:`). */
export async function encodeSyncCode(payload: LocalBackupPayload): Promise<string> {
  const json = JSON.stringify(payload);
  const utf8 = new TextEncoder().encode(json);
  const host = globalThis as unknown as { CompressionStream?: StreamCtor };
  if (typeof host.CompressionStream === 'function') {
    try {
      const compressed = await transformGzip(utf8, true);
      return `LZSYNC1:${toBase64Url(compressed)}`;
    } catch {
      // Fall back to plain base64url envelope if stream compression fails.
    }
  }
  return `LZSYNC0:${toBase64Url(utf8)}`;
}

/** Decodes a cross-device sync code (`LZSYNC1:`, `LZSYNC0:`, or pasted raw JSON) into a validated payload. */
export async function decodeSyncCode(raw: string): Promise<LocalBackupPayload> {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) {
    throw new Error(t('dyn.sync.empty', 'Hãy dán mã đồng bộ hoặc JSON vào ô trước khi nhập.'));
  }
  if (trimmed.length > SYNC_CODE_MAX_CHARS) {
    throw new Error(t('dyn.sync.tooLarge', 'Mã đồng bộ vượt quá giới hạn cho phép.'));
  }
  if (trimmed.startsWith('{')) {
    return parseBackupPayload(trimmed);
  }
  if (trimmed.startsWith('LZSYNC1:')) {
    const body = trimmed.slice('LZSYNC1:'.length).trim();
    if (!body) throw new Error(t('dyn.sync.invalid', 'Mã đồng bộ không hợp lệ hoặc bị hỏng.'));
    try {
      const compressed = fromBase64Url(body);
      const utf8 = await transformGzip(compressed, false);
      return parseBackupPayload(new TextDecoder().decode(utf8));
    } catch (error) {
      if (error instanceof Error && error.message === t('dyn.sync.noGzip', 'Trình duyệt không hỗ trợ giải nén mã LZSYNC1.')) {
        throw error;
      }
      throw new Error(t('dyn.sync.invalid', 'Mã đồng bộ không hợp lệ hoặc bị hỏng.'));
    }
  }
  if (trimmed.startsWith('LZSYNC0:')) {
    const body = trimmed.slice('LZSYNC0:'.length).trim();
    if (!body) throw new Error(t('dyn.sync.invalid', 'Mã đồng bộ không hợp lệ hoặc bị hỏng.'));
    try {
      const utf8 = fromBase64Url(body);
      return parseBackupPayload(new TextDecoder().decode(utf8));
    } catch {
      throw new Error(t('dyn.sync.invalid', 'Mã đồng bộ không hợp lệ hoặc bị hỏng.'));
    }
  }
  throw new Error(t('dyn.sync.invalid', 'Mã đồng bộ không hợp lệ hoặc bị hỏng.'));
}
