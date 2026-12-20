import { t } from '../i18n.js';
import { detectLayout } from '../translation/japanese-page.js';
import {
  type CleanupStrategy,
  type DetectedLayoutEntry,
  type DialogueEntry,
  type FontRole,
  type ProgressCallback,
  type ReadingOrder,
  type SourceLanguage,
  type TargetLanguage,
  type TranslationProvider,
} from '../types/domain.js';
import { wasmU8 } from '../types/wasm.js';
import { cleanupLayoutDetector } from './cleanup-version.js';
import { editorCore } from './wasm.js';

interface ParsedScriptPage {
  key: string | number;
  lines: string[];
}

export async function readScript(file: File | null | undefined, pasted: string): Promise<ParsedScriptPage[]> {
  if (!file && !pasted.trim()) return [];
  const extension = file?.name.split('.').at(-1)?.toLowerCase() ?? 'txt';
  const kind = ['txt', 'docx', 'xlsx'].indexOf(extension);
  if (kind < 0) throw new Error('Chọn bản dịch dạng TXT, DOCX hoặc XLSX.');
  if (file && file.size > 2 * 1024 * 1024) throw new Error('File bản dịch tối đa 2 MB.');
  const bytes = file ? new Uint8Array(await file.arrayBuffer()) : new TextEncoder().encode(pasted);
  const core = await editorCore();
  const pointer = core.prepare_json(bytes.length);
  wasmU8(core, pointer, bytes.length).set(bytes);
  const length = core.parse_script(kind);
  const response = JSON.parse(
    new TextDecoder().decode(wasmU8(core, core.json_pointer(), length)),
  ) as { pages?: ParsedScriptPage[]; detail?: string };
  if (response.detail) throw new Error(response.detail);
  return response.pages ?? [];
}

interface LineInfo {
  fontRole?: FontRole;
  text: string;
}

function lineInfo(line: string): LineInfo {
  const tag = /^⟦([\p{L}\p{N}_]*)(?:\|([^⟧]*))?⟧/u.exec(line);
  return {
    fontRole: tag?.[1] as FontRole | undefined,
    text: tag ? line.slice(tag[0].length).trim() : line.trim(),
  };
}

export function scriptProvider(
  pages: ReadonlyArray<ParsedScriptPage>,
  {
    readingOrder,
    pageCount,
    sfxMode = 'remove',
    cleanupStrategy,
    pageOffset = 0,
    slots,
  }: {
    readingOrder: ReadingOrder;
    pageCount: number;
    sfxMode?: 'keep' | 'remove';
    cleanupStrategy?: CleanupStrategy;
    pageOffset?: number;
    slots?: Array<{ index: number; skipped?: ReadonlyArray<DetectedLayoutEntry> }>;
  },
): TranslationProvider {
  const numbered = pages.some(({ key }) => key !== 0);
  const pageRows = new Map<string | number, LineInfo[]>(
    pages.map(({ key, lines }) => [
      typeof key === 'string' ? key.toLowerCase() : key,
      lines.map(lineInfo).filter(row => row.text),
    ]),
  );
  let queued = pageRows.get(0) || [];
  let pageIndex = 0;
  const detector = cleanupLayoutDetector(cleanupStrategy);
  return async (image, progress, detected) => {
    const regions: DetectedLayoutEntry[] =
      detected ?? await detectLayout(image, readingOrder !== 'ltr', false, progress, undefined, sfxMode, 'ja', { detector });
    // A skipped page still owns its numbered slot or its share of a flat script.
    while (slots?.[pageIndex]?.skipped) {
      const entries = slots[pageIndex].skipped!;
      const count = entries.filter(entry => entry.kind === 'dialogue').length || entries.length;
      if (!numbered) queued = queued.slice(count);
      pageIndex++;
    }
    const stem = image.name.replace(/\.[^.]+$/, '');
    const number = Number(stem.match(/\d+(?!.*\d)/)?.[0] ?? (slots?.[pageIndex]?.index ?? pageOffset + pageIndex) + 1);
    const lines = numbered ? pageRows.get(image.name.toLowerCase()) ?? pageRows.get(number) ?? [] : queued;
    const dialogue = regions.flatMap((entry, index) => (entry.kind === 'dialogue' ? [index] : []));
    const ordered = dialogue.length ? dialogue : regions.map((_, index) => index);
    const translations = new Map<number, LineInfo>();
    const remaining: LineInfo[] = [];
    ordered.slice(0, lines.length).forEach((region, index) => translations.set(region, lines[index]));
    remaining.push(...lines.slice(translations.size));
    const entries: DialogueEntry[] = regions.map((region, index) => {
      const row = translations.get(index);
      return { ...region, translation: row?.text || '', fontRole: row?.fontRole };
    });
    if (!numbered) queued = remaining;
    pageIndex++;
    return {
      entries,
      unplaced: numbered || pageIndex === pageCount ? remaining.map(row => row.text) : [],
      script: true,
    };
  };
}

function glossary(guide: string): Array<[string, string]> {
  return guide
    .split(/\r?\n/)
    .flatMap((line): Array<[string, string]> => {
      const [source, target] = line.split(/\s*(?:→|->|=)\s*/, 2).map(part => part.trim());
      return source && target ? [[source, target]] : [];
    })
    .sort((a, b) => b[0].length - a[0].length);
}

const GOOGLE_RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);
const GOOGLE_MAX_RETRY_AFTER_MS = 5_000;

function parseGoogleRetryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return Math.min(GOOGLE_MAX_RETRY_AFTER_MS, Math.max(0, Math.round(Number(trimmed) * 1000)));
  }
  return null;
}

export async function translateGoogleText(
  source: string,
  target: TargetLanguage,
  guide = '',
  maxRetries = 2,
  sourceLang: SourceLanguage = 'ja',
): Promise<string> {
  const terms = glossary(guide);
  const replacements: Array<[string, string]> = [];
  let query = source;
  for (const [value, translated] of terms) {
    if (!query.includes(value)) continue;
    const key = `LZTERM${replacements.length}QZ`;
    query = query.replaceAll(value, key);
    replacements.push([key, translated]);
  }
  const sl = sourceLang === 'auto' ? 'auto' : sourceLang === 'zh' ? 'zh-CN' : sourceLang === 'ko' ? 'ko' : 'ja';
  const url = new URL('https://translate.googleapis.com/translate_a/single');
  url.search = new URLSearchParams({ client: 'gtx', sl, tl: target, dt: 't', q: query }).toString();
  let response: Response | undefined;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(20_000), credentials: 'omit' });
      if (response.ok) break;
      if (GOOGLE_RETRY_STATUSES.has(response.status) && attempt < maxRetries) {
        response.body?.cancel?.().catch(() => {});
        const delay = parseGoogleRetryAfterMs(response.headers?.get?.('Retry-After') ?? null) ?? 600 * (attempt + 1);
        if (delay > 0) await new Promise<void>(resolve => setTimeout(resolve, delay));
        continue;
      }
      throw new Error(`Google Dịch trả lỗi HTTP ${response.status}. Bấm Dịch tiếp để thử lại.`);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('Google Dịch trả lỗi HTTP ')) throw error;
      if (attempt >= maxRetries) {
        // Google's refusal of too many requests has no CORS headers, so it looks like a lost connection.
        if (!(error instanceof TypeError)) throw error;
        throw new Error(t('google.unreachable', 'Không gọi được Google Dịch: máy mất mạng, hoặc Google đang tạm chặn vì nhận quá nhiều yêu cầu. Chờ ít phút rồi thử lại, hoặc chọn cách dịch khác.'));
      }
      const delay = 600 * (attempt + 1);
      await new Promise<void>(resolve => setTimeout(resolve, delay));
    }
  }
  if (!response?.ok) {
    throw new Error(`Google Dịch trả lỗi HTTP ${response?.status ?? 0}. Bấm Dịch tiếp để thử lại.`);
  }
  const rows = ((await response.json()) as unknown)?.[0 as never] as Array<Array<string | undefined>> | undefined;
  if (!Array.isArray(rows)) throw new Error('Google Dịch chưa trả được lời thoại.');
  let translation = rows.map(row => row?.[0] || '').join('').trim();
  if (!translation) throw new Error('Google Dịch chưa trả được lời thoại.');
  for (const [key, value] of replacements) translation = translation.replace(new RegExp(key, 'gi'), () => value);
  return translation;
}

/** Translates every region on its own, four at a time. A retry with the same `translations` asks only for the rest. */
export async function translateWithGoogle(
  regions: readonly DetectedLayoutEntry[],
  { target, guide, sourceLang = 'ja', progress, translations = new Map(), signal }: {
    target: TargetLanguage;
    guide?: string;
    sourceLang?: SourceLanguage;
    progress: ProgressCallback;
    translations?: Map<number, string>;
    signal?: AbortSignal;
  },
): Promise<DialogueEntry[]> {
  const entries: DialogueEntry[] = new Array(regions.length);
  let nextIndex = 0;
  let finished = 0;
  if (regions.length) progress(`Google Dịch vùng 0/${regions.length}…`);
  await Promise.all(
    Array.from({ length: Math.min(4, regions.length) }, async () => {
      while (nextIndex < regions.length) {
        signal?.throwIfAborted();
        const idx = nextIndex++;
        const region = regions[idx];
        const translation = translations.get(idx)
          ?? (region.ja.trim() ? await translateGoogleText(region.ja, target, guide, 2, sourceLang) : '');
        translations.set(idx, translation);
        entries[idx] = { ...region, translation };
        finished++;
        progress(`Google Dịch vùng ${finished}/${regions.length}…`);
      }
    }),
  );
  return entries;
}

export function googleProvider({
  target,
  guide,
  readingOrder,
  sfxMode = 'remove',
  sourceLang = 'ja',
  cleanupStrategy,
}: {
  target: TargetLanguage;
  guide?: string;
  readingOrder: ReadingOrder;
  sfxMode?: 'keep' | 'remove';
  sourceLang?: SourceLanguage;
  cleanupStrategy?: CleanupStrategy;
}): TranslationProvider {
  const detector = cleanupLayoutDetector(cleanupStrategy);
  const partialCache = new WeakMap<File, { regions: DetectedLayoutEntry[]; translations: Map<number, string> }>();
  return async (image, progress, detected) => {
    let cached = partialCache.get(image);
    if (!cached) {
      const regions =
        detected ??
        await detectLayout(image, readingOrder !== 'ltr', true, progress, undefined, sfxMode, sourceLang, { detector });
      cached = { regions, translations: new Map() };
      partialCache.set(image, cached);
    }
    const { regions, translations } = cached;
    const entries = await translateWithGoogle(regions, { target, guide, sourceLang, progress, translations });
    partialCache.delete(image);
    return { entries, unplaced: [], ocr: true };
  };
}
