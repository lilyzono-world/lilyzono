import { t } from '../i18n.js';
import { maybeById } from '../types/dom.js';

const STORAGE_KEY = 'lilyzono.glossary.presets';

export interface GlossaryPreset {
  id: string;
  name: string;
  content: string;
  updatedAt: number;
}

function writePresets(presets: ReadonlyArray<GlossaryPreset>): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(presets));
  } catch {
    // LocalStorage may be unavailable or full in restricted environments.
  }
}

export function loadGlossaryPresets(): GlossaryPreset[] {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is GlossaryPreset =>
          Boolean(item) &&
          typeof item.id === 'string' &&
          typeof item.name === 'string' &&
          typeof item.content === 'string',
      )
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  } catch {
    return [];
  }
}

export function saveGlossaryPreset(name: string, content: string): GlossaryPreset {
  const cleanName = name.trim().slice(0, 60);
  const cleanContent = content.trim();
  if (!cleanName) throw new Error(t('dyn.glossary.needName', 'Nhập tên bộ truyện trước khi lưu.'));
  if (!cleanContent) {
    throw new Error(t('dyn.glossary.needContent', 'Nhập ít nhất một dòng xưng hô / tên riêng trước khi lưu.'));
  }
  const presets = loadGlossaryPresets();
  const normalized = cleanName.toLowerCase();
  const existing = presets.find(item => item.name.trim().toLowerCase() === normalized);
  const entry: GlossaryPreset = existing
    ? { ...existing, name: cleanName, content: cleanContent, updatedAt: Date.now() }
    : {
        id: `glossary-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: cleanName,
        content: cleanContent,
        updatedAt: Date.now(),
      };
  const next = [entry, ...presets.filter(item => item.id !== entry.id)].slice(0, 50);
  writePresets(next);
  return entry;
}

/** Finds a saved glossary preset matching the given series name (case-insensitive). */
export function findGlossaryPresetByName(seriesName: string): GlossaryPreset | undefined {
  const normalized = seriesName.trim().toLowerCase();
  if (!normalized) return undefined;
  return loadGlossaryPresets().find(item => item.name.trim().toLowerCase() === normalized);
}

/** Merges imported glossary presets into localStorage using last-write-wins per series name. */
export function mergeGlossaryPresets(incoming: ReadonlyArray<GlossaryPreset>): number {
  const presets = loadGlossaryPresets();
  const byName = new Map<string, GlossaryPreset>();
  for (const item of presets) {
    byName.set(item.name.trim().toLowerCase(), item);
  }
  let merged = 0;
  for (const raw of incoming) {
    const cleanName = typeof raw?.name === 'string' ? raw.name.trim().slice(0, 60) : '';
    const cleanContent = typeof raw?.content === 'string' ? raw.content.trim() : '';
    if (!cleanName || !cleanContent) continue;
    const key = cleanName.toLowerCase();
    const existing = byName.get(key);
    const updatedAt = typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
      ? raw.updatedAt
      : Date.now();
    if (!existing || updatedAt > (existing.updatedAt || 0)) {
      const id = existing?.id || (typeof raw.id === 'string' && raw.id.trim()) ||
        `glossary-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      byName.set(key, { id, name: cleanName, content: cleanContent, updatedAt });
      merged++;
    }
  }
  if (merged > 0) {
    const next = Array.from(byName.values())
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, 50);
    writePresets(next);
  }
  return merged;
}

/** Writes the glossary into the library's guide field. */
export function applyGlossaryToInputs(content: string): void {
  const input = maybeById<HTMLTextAreaElement>('raw-translation-guide');
  if (input) input.value = content;
}
