import type { ChapterHistoryRecord } from './history.js';
import type { ReadingStatus } from './library-shelves.js';
import { ReaderJsonOp } from '../types/wasm-reader.js';
import { readerJson, requireReaderCore } from './reader-wasm.js';

export const PERSONAL_KEY = 'lilyzono.personal.labels.v1';
export const LABEL_LENGTH = 120;
export const natural = new Intl.Collator('vi', { numeric: true, sensitivity: 'base' });

/** Only user edits belong here. No source data, cache signatures or copies of history. */
export interface PersonalLabel {
  series?: string;
  number?: string;
  name?: string;
  read?: boolean;
  favorite?: boolean;
  status?: ReadingStatus;
}

export interface PersonalChapter {
  record: ChapterHistoryRecord;
  label: PersonalLabel;
  scanned: boolean;
  name: string;
  order?: number;
  read: boolean;
  page: number;
  total?: number;
}

export interface PersonalGroup {
  series?: string;
  title: string;
  chapters: PersonalChapter[];
  latest: number;
  status: ReadingStatus;
  read: number;
}

export const validId = (id: unknown): id is string =>
  typeof id === 'string' && readerJson(requireReaderCore(), ReaderJsonOp.PERSONAL_VALID_ID, id);

export function cleanLabel(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined;
  return readerJson(requireReaderCore(), ReaderJsonOp.PERSONAL_CLEAN_LABEL, input) ?? undefined;
}

export function chapterNumber(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined;
  return readerJson(requireReaderCore(), ReaderJsonOp.PERSONAL_CHAPTER_NUMBER, input) ?? undefined;
}

export function loadLabels(): Map<string, PersonalLabel> {
  const labels = new Map<string, PersonalLabel>();
  try {
    const raw = globalThis.localStorage?.getItem(PERSONAL_KEY) ?? null;
    if (!raw) return labels;
    const parsed = readerJson(requireReaderCore(), ReaderJsonOp.PERSONAL_PARSE_LABELS, raw) as Record<string, PersonalLabel>;
    for (const [id, label] of Object.entries(parsed)) {
      labels.set(id, label);
    }
  } catch { /* Private browsing or corrupt JSON: history remains usable. */ }
  return labels;
}

export const seriesKey = (title: string): string =>
  readerJson(requireReaderCore(), ReaderJsonOp.PERSONAL_SERIES_KEY, title.normalize('NFC'));

export const searchKey = (text: string): string =>
  readerJson(requireReaderCore(), ReaderJsonOp.PERSONAL_SEARCH_KEY, text);

function compareChapters(a: PersonalChapter, b: PersonalChapter): number {
  if (a.order !== b.order) return (a.order ?? Infinity) - (b.order ?? Infinity);
  // Stable tie breaker even if the user reads a chapter again or changes the display sort.
  return natural.compare(a.name, b.name) || (a.record.id < b.record.id ? -1 : a.record.id > b.record.id ? 1 : 0);
}

export function collectPersonal(
  records: readonly ChapterHistoryRecord[],
  labels: ReadonlyMap<string, PersonalLabel>,
): PersonalGroup[] {
  const groups = readerJson(requireReaderCore(), ReaderJsonOp.PERSONAL_COLLECT, {
    records,
    labels: Object.fromEntries(labels.entries()),
  }) as PersonalGroup[];
  for (const group of groups) {
    group.chapters.sort(compareChapters);
    group.status = group.chapters.find(c => c.label.status)?.label.status ??
      (group.read === group.chapters.length ? 'finished' : 'reading');
  }
  return groups;
}

export function nextNumber(group?: PersonalGroup): string {
  const orders = (group?.chapters ?? []).map(ch => ch.order ?? null);
  return readerJson(requireReaderCore(), ReaderJsonOp.PERSONAL_NEXT_NUMBER, orders);
}
