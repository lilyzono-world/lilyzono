import { pageJson, requireEditorCore } from '../local-typeset/wasm.js';
import { type TargetLanguage } from '../types/domain.js';
import { SeriesMemoryJsonOp } from '../types/wasm-rules.js';
import { type StructuredMemoryUpdate } from './pronoun-memory.js';

const STORAGE_PREFIX = 'lilyzono.series-memory.v1:';
const CACHE_LIMIT = 8;
const CACHE_KEY_LIMIT = 32_000;
const CACHE_VALUE_LIMIT = 12_000;

export const SERIES_REGISTERS = ['natural', 'literal', 'historical', 'school', 'xianxia'] as const;
export type SeriesRegister = typeof SERIES_REGISTERS[number];

export interface SeriesMemory extends StructuredMemoryUpdate {
  register: SeriesRegister;
  learnFromApi: boolean;
}

type Slot = {
  memory: SeriesMemory;
  persistent: boolean;
  storageError: boolean;
  cache: Map<string, string>;
};

const slots = new Map<string, Slot | null>();
const listeners = new Set<() => void>();
let activeSeries = '';

export function normalizeSeriesName(name: string): string {
  return pageJson(requireEditorCore(), SeriesMemoryJsonOp.SERIES_NORMALIZE, { name }).name;
}

function notify(): void {
  for (const listener of listeners) {
    try { listener(); } catch { /* UI hooks must not interrupt translation. */ }
  }
}

export function onSeriesMemoryChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Selection is session-only; choosing a title does not enable or save memory. */
export function setActiveSeries(name: string): void {
  const next = normalizeSeriesName(name);
  if (activeSeries === next) return;
  activeSeries = next;
  notify();
}

export function getActiveSeries(): string {
  return activeSeries;
}

function storageKey(name: string, language: TargetLanguage): string {
  return `${STORAGE_PREFIX}${language}:${name}`;
}

export function emptySeriesMemory(): SeriesMemory {
  return { register: 'natural', learnFromApi: true, characters: [], relations: [], terms: [] };
}

function sanitize(raw: Record<string, unknown>): SeriesMemory {
  return pageJson(requireEditorCore(), SeriesMemoryJsonOp.SERIES_SANITIZE, raw);
}

function readSlot(id: string): Slot | null {
  if (slots.has(id)) return slots.get(id) ?? null;
  let raw: string | null | undefined;
  try {
    raw = globalThis.localStorage?.getItem(id);
  } catch {
    // A blocked store does not affect translation or session-only use.
  }
  // Saved notes are checked by the WASM core. Without it, fail instead of reporting that there are none:
  // the next save would replace them.
  if (raw) requireEditorCore();
  try {
    if (raw && raw.length <= 24_000) {
      const data: unknown = JSON.parse(raw);
      if (data && typeof data === 'object' && !Array.isArray(data)) {
        const slot = { memory: sanitize(data as Record<string, unknown>), persistent: true, storageError: false, cache: new Map<string, string>() };
        slots.set(id, slot);
        return slot;
      }
    }
  } catch {
    // A corrupt store does not affect translation or session-only use.
  }
  return null;
}

function writeSlot(id: string, memory: SeriesMemory | null): boolean {
  try {
    const storage = globalThis.localStorage;
    if (!storage) return false;
    if (memory) storage.setItem(id, JSON.stringify(memory));
    else storage.removeItem(id);
    return true;
  } catch {
    return false;
  }
}

export function getSeriesMemory(name: string, language: TargetLanguage): {
  memory: SeriesMemory;
  persistent: boolean;
  storageError: boolean;
} | null {
  const cleanName = normalizeSeriesName(name);
  const slot = cleanName ? readSlot(storageKey(cleanName, language)) : null;
  return slot ? { memory: sanitize({ ...slot.memory }), persistent: slot.persistent, storageError: slot.storageError } : null;
}

export function saveSeriesMemory(name: string, language: TargetLanguage, memory: SeriesMemory, persist = false): boolean {
  const cleanName = normalizeSeriesName(name);
  if (!cleanName) return false;
  const id = storageKey(cleanName, language);
  const previous = readSlot(id);
  const sanitized = sanitize({ ...memory });
  const ok = persist ? writeSlot(id, sanitized) : !(previous?.persistent || previous?.storageError) || writeSlot(id, null);
  previous?.cache.clear();
  slots.set(id, { memory: sanitized, persistent: persist && ok, storageError: !ok, cache: new Map() });
  notify();
  return ok;
}

export function resetSeriesMemory(name: string, language: TargetLanguage): boolean {
  const cleanName = normalizeSeriesName(name);
  if (!cleanName) return false;
  const id = storageKey(cleanName, language);
  const previous = readSlot(id);
  const ok = writeSlot(id, null) || !(previous?.persistent || previous?.storageError);
  previous?.cache.clear();
  // Ignore a stale on-disk copy in this tab if the browser refused to delete it.
  slots.set(id, null);
  notify();
  return ok;
}

export function listSeriesNames(): string[] {
  const names = new Set<string>();
  const addName = (id: string): void => {
    const match = /^(vi|en):(.+)$/u.exec(id.slice(STORAGE_PREFIX.length));
    if (match && normalizeSeriesName(match[2])) names.add(match[2]);
  };
  for (const [id, slot] of slots) {
    if (slot) addName(id);
  }
  try {
    const storage = globalThis.localStorage;
    for (let i = 0; storage && i < storage.length; i++) {
      const id = storage.key(i);
      if (id?.startsWith(STORAGE_PREFIX) && slots.get(id) !== null) addName(id);
    }
  } catch {}
  return [...names].sort();
}

function unpackGuide(guide: string): { base: string; series?: string } {
  return pageJson(requireEditorCore(), SeriesMemoryJsonOp.SERIES_UNPACK_GUIDE, { guide });
}

function renderGuide(base: string, memory: SeriesMemory, language: TargetLanguage, name?: string): string {
  return pageJson(requireEditorCore(), SeriesMemoryJsonOp.SERIES_RENDER_GUIDE, {
    base,
    memory,
    language,
    ...(name !== undefined ? { name } : {}),
  }).guide;
}

/** Keep the caller's guide byte-for-byte when the selected series/target has no memory. */
export function seriesGuide(guide: string, series?: string, language: TargetLanguage = 'vi'): string {
  const { base, series: carriedSeries } = unpackGuide(guide);
  const name = normalizeSeriesName(series ?? carriedSeries ?? activeSeries);
  const slot = name ? readSlot(storageKey(name, language)) : null;
  return slot ? renderGuide(base, slot.memory, language, name) : base;
}

function containsSecret(text: string, secret: string): boolean {
  return pageJson(requireEditorCore(), SeriesMemoryJsonOp.SERIES_CONTAINS_SECRET, { text, secret }).matched;
}

/** Snapshot a named request. Never infer a queued job's series from the current UI selection. */
export function beginSeriesTranslation(guide: string, language: TargetLanguage, series?: string) {
  const { base, series: carriedSeries } = unpackGuide(guide);
  const name = normalizeSeriesName(series ?? carriedSeries ?? '');
  const id = storageKey(name, language);
  const slot = name ? readSlot(id) : null;
  const snapshot = slot?.memory;
  const isCurrent = (): boolean => Boolean(slot && slots.get(id) === slot);
  return {
    baseGuide: base,
    guide: snapshot ? renderGuide(base, snapshot, language) : base,
    enabled: Boolean(slot),
    learnFromApi: Boolean(slot?.memory.learnFromApi),
    remember(update: StructuredMemoryUpdate, secret = ''): void {
      if (!slot?.memory.learnFromApi || !isCurrent()) return;
      const previous = slot.memory;
      const { memory } = pageJson(requireEditorCore(), SeriesMemoryJsonOp.SERIES_REMEMBER, {
        previous,
        update,
        secret,
      });
      if (!memory) return;
      slot.memory = memory;
      slot.cache.clear();
      if (slot.persistent) slot.storageError = !writeSlot(id, memory);
      notify();
    },
    cache<T>(identity: readonly string[], secret = ''): { read(): T | undefined; write(value: T): void } | null {
      if (!slot || !isCurrent() || slot.memory !== snapshot || identity.some(value => containsSecret(value, secret))) return null;
      const key = JSON.stringify([language, ...identity]);
      if (key.length > CACHE_KEY_LIMIT) return null;
      return {
        read() {
          if (!isCurrent() || slot.memory !== snapshot) return undefined;
          const value = slot.cache.get(key);
          if (value === undefined) return undefined;
          slot.cache.delete(key);
          slot.cache.set(key, value);
          return JSON.parse(value) as T;
        },
        write(value) {
          if (!isCurrent() || slot.memory !== snapshot) return;
          const data = JSON.stringify(value);
          if (data === undefined || data.length > CACHE_VALUE_LIMIT || containsSecret(data, secret)) return;
          slot.cache.delete(key);
          slot.cache.set(key, data);
          if (slot.cache.size > CACHE_LIMIT) {
            const oldest = slot.cache.keys().next().value;
            if (oldest !== undefined) slot.cache.delete(oldest);
          }
        },
      };
    },
  };
}
