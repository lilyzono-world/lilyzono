import { isScannedChapter, type ChapterHistoryRecord } from './history.js';
import { isReadingStatus, type ReadingStatus } from './library-shelves.js';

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

export function validId(id: unknown): id is string {
  return typeof id === 'string' && id.length <= 2048 && Boolean(id.trim()) &&
    !/[\x00-\x1f\x7f]/.test(id) && !['__proto__', 'constructor', 'prototype'].includes(id);
}

export function cleanLabel(input: unknown): string | undefined {
  if (typeof input !== 'string' || input.length > LABEL_LENGTH || /[\x00-\x1f\x7f]/.test(input)) return;
  return input.trim().normalize('NFC') || undefined;
}

export function chapterNumber(input: unknown): string | undefined {
  const text = typeof input === 'string' ? input.trim().replace(',', '.') : '';
  return /^\d{1,8}(?:\.\d{1,3})?$/.test(text) ? text : undefined;
}

export function loadLabels(): Map<string, PersonalLabel> {
  const labels = new Map<string, PersonalLabel>();
  try {
    const data = JSON.parse(globalThis.localStorage?.getItem(PERSONAL_KEY) ?? '{}');
    if (!data || typeof data !== 'object' || Array.isArray(data)) return labels;
    for (const [id, item] of Object.entries(data)) {
      if (!validId(id) || !item || typeof item !== 'object' || Array.isArray(item)) continue;
      const raw = item as Record<string, unknown>;
      const label: PersonalLabel = {};
      const series = cleanLabel(raw.series), name = cleanLabel(raw.name), number = chapterNumber(raw.number);
      if (series) label.series = series;
      if (name) label.name = name;
      if (number) label.number = number;
      if (typeof raw.read === 'boolean') label.read = raw.read;
      if (raw.favorite === true) label.favorite = true;
      if (isReadingStatus(raw.status)) label.status = raw.status;
      if (Object.keys(label).length) labels.set(id, label);
    }
  } catch { /* Private browsing or corrupt JSON: history remains usable. */ }
  return labels;
}

export const seriesKey = (title: string): string => title.trim().normalize('NFC').replace(/\s+/g, ' ').toLowerCase();
export const searchKey = (text: string): string => seriesKey(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');

// Don't interpret the immutable date of a scan (or a page count) as its chapter number.
function inferredNumber(text: string): number | undefined {
  const match = /(?:^|[\s._\-–—])(?:#|ch(?:ap(?:ter)?)?|chương|tập|vol(?:ume)?|ep(?:isode)?)[\s._-]*(\d+(?:[.,]\d+)?)(?:\D|$)/iu.exec(text)
    ?? /(?:^|[\s._\-–—])(\d+(?:[.,]\d+)?)$/u.exec(text);
  const n = chapterNumber(match?.[1]);
  return n ? Number(n) : undefined;
}

function compareChapters(a: PersonalChapter, b: PersonalChapter): number {
  if (a.order !== b.order) return (a.order ?? Infinity) - (b.order ?? Infinity);
  // Stable tie breaker even if the user reads a chapter again or changes the display sort.
  return natural.compare(a.name, b.name) || (a.record.id < b.record.id ? -1 : a.record.id > b.record.id ? 1 : 0);
}

export function collectPersonal(
  records: readonly ChapterHistoryRecord[], labels: ReadonlyMap<string, PersonalLabel>,
): PersonalGroup[] {
  const groups = new Map<string, PersonalGroup>();
  const seen = new Set<string>();
  for (const record of records) {
    if (!record || !validId(record.id) || seen.has(record.id) || typeof record.manga !== 'string' ||
        typeof record.chapter !== 'string' || typeof record.title !== 'string' || !Number.isFinite(record.time)) continue;
    const scanned = isScannedChapter(record);
    if (!scanned && !record.manga.startsWith('local:')) continue;
    seen.add(record.id);
    const label = labels.get(record.id) ?? {};
    const name = label.name || (scanned ? record.title : record.chapter) || record.title || record.chapter;
    // Unassigned scans are independent even when the user gives them identical names.
    const series = label.series || (!scanned ? record.manga.slice(6).trim() || record.title.trim() : undefined);
    const key = series ? `series:${seriesKey(series)}` : `scan:${record.id}`;
    let group = groups.get(key);
    if (!group) {
      group = { series, title: series || name, chapters: [], latest: record.time, status: 'reading', read: 0 };
      groups.set(key, group);
    }
    const total = typeof record.total === 'number' && Number.isSafeInteger(record.total) && record.total > 0 ? record.total : undefined;
    const page = Math.min(total ?? Infinity, Number.isSafeInteger(record.position) ? Math.max(1, record.position + 1) : 1);
    const read = label.read ?? (page === total);
    const original = scanned ? record.title : record.chapter;
    const order = label.number ? Number(label.number) : scanned && original === record.chapter
      ? inferredNumber(label.name ?? '') : inferredNumber(name) ?? inferredNumber(original);
    group.chapters.push({ record, label, scanned, name, order, page, total, read });
    group.latest = Math.max(group.latest, record.time);
    if (read) group.read++;
  }
  for (const group of groups.values()) {
    group.chapters.sort(compareChapters);
    group.status = group.chapters.find(c => c.label.status)?.label.status ??
      (group.read === group.chapters.length ? 'finished' : 'reading');
  }
  return [...groups.values()];
}

export function nextNumber(group?: PersonalGroup): string {
  let highest = 0;
  for (const chapter of group?.chapters ?? []) highest = Math.max(highest, chapter.order ?? 0);
  return chapterNumber(String(Math.floor(highest) + 1)) ?? '';
}
