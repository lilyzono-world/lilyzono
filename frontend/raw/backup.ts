import { getUiLanguage, t } from '../i18n.js';
import {
  type GlossaryPreset,
  loadGlossaryPresets,
  mergeGlossaryPresets,
} from '../editor/glossary-presets.js';
import {
  type ChapterHistoryRecord,
  readingHistory,
  saveChapterHistory,
} from './history.js';
import {
  type FollowedMangaEntry,
  loadFollowedManga,
  mergeFollowedManga,
} from './official-library.js';
import {
  loadLocalShelves,
  mergeLocalShelves,
  notifyLibraryChanged,
  type LocalShelfEntry,
} from './library-shelves.js';
import { wasmU8, wasmU8Copy } from '../types/wasm.js';
import { ReaderJsonOp } from '../types/wasm-reader.js';
import { readerCore, readerJson, requireReaderCore } from './reader-wasm.js';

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
  const core = await readerCore();
  const records = await readingHistory().catch(() => [] as ChapterHistoryRecord[]);
  // Cache signatures can include private translation settings. No image blobs or signatures are portable.
  const now = Date.now();
  const history = readerJson(core, ReaderJsonOp.BACKUP_BUILD_HISTORY, { records, now }) as ChapterHistoryRecord[];
  const glossaries = loadGlossaryPresets().slice(0, 50);
  const library = loadFollowedManga().slice(0, 120);
  const localShelves = loadLocalShelves();
  return {
    app: 'lilyzono',
    version: 1,
    exportedAt: now,
    history,
    glossaries,
    library,
    ...(localShelves.length ? { localShelves } : {}),
  };
}

/** Validates and sanitizes a JSON backup string before importing. */
export function parseBackupPayload(raw: string): LocalBackupPayload {
  if (typeof raw !== 'string') {
    throw new Error(t('dyn.backup.empty', 'Tệp sao lưu trống hoặc không hợp lệ.'));
  }
  const result = readerJson(requireReaderCore(), ReaderJsonOp.BACKUP_PARSE_PAYLOAD, {
    raw,
    now: Date.now(),
  });
  if (result.kind === 'ok') {
    return result.payload as LocalBackupPayload;
  }
  switch (result.error) {
    case 'empty':
      throw new Error(t('dyn.backup.empty', 'Tệp sao lưu trống hoặc không hợp lệ.'));
    case 'tooLarge':
      throw new Error(t('dyn.backup.tooLarge', 'Tệp sao lưu quá lớn (tối đa 2 MB).'));
    case 'invalidJson':
      throw new Error(t('dyn.backup.invalidJson', 'Tệp không phải định dạng JSON hợp lệ.'));
    case 'invalidHistory':
      throw new Error(t('dyn.backup.invalidHistory', 'Tệp sao lưu có danh sách lịch sử không hợp lệ.'));
    case 'invalidGlossaries':
      throw new Error(t('dyn.backup.invalidGlossaries', 'Tệp sao lưu có danh sách sổ tay không hợp lệ.'));
    case 'invalidLibrary':
      throw new Error(t('dyn.backup.invalidLibrary', 'Tệp sao lưu có danh sách tủ truyện không hợp lệ.'));
    case 'invalidLocalShelves':
      throw new Error(getUiLanguage() === 'en'
        ? 'The backup contains invalid local library shelves.'
        : 'Tệp sao lưu có kệ truyện trên máy không hợp lệ.');
    default:
      throw new Error(t('dyn.backup.incompatible', 'Tệp sao lưu không tương thích với Lilyzono.'));
  }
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

let enc: TextEncoder | undefined;
let dec: TextDecoder | undefined;

function toBase64Url(bytes: Uint8Array): string {
  const core = requireReaderCore();
  wasmU8(core, core.reader_u8_input(bytes.length), bytes.length).set(bytes);
  const len = core.backup_b64url_encode();
  return (dec ??= new TextDecoder()).decode(wasmU8(core, core.reader_u8_output(), len));
}

function fromBase64Url(input: string): Uint8Array {
  const core = requireReaderCore();
  const raw = (enc ??= new TextEncoder()).encode(input);
  wasmU8(core, core.reader_u8_input(raw.length), raw.length).set(raw);
  const status = core.backup_b64url_decode();
  if (!status) throw new Error('Invalid base64url');
  return wasmU8Copy(core, core.reader_u8_output(), status - 1);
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
  await readerCore();
  const json = JSON.stringify(payload);
  const utf8 = (enc ??= new TextEncoder()).encode(json);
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
  await readerCore();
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
      return parseBackupPayload((dec ??= new TextDecoder()).decode(utf8));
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
      return parseBackupPayload((dec ??= new TextDecoder()).decode(utf8));
    } catch {
      throw new Error(t('dyn.sync.invalid', 'Mã đồng bộ không hợp lệ hoặc bị hỏng.'));
    }
  }
  throw new Error(t('dyn.sync.invalid', 'Mã đồng bộ không hợp lệ hoặc bị hỏng.'));
}
