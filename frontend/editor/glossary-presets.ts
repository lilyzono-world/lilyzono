const STORAGE_KEY = 'lilyzono.glossary.presets';

interface GlossaryPreset {
  id: string;
  name: string;
  content: string;
  updatedAt: number;
}

/** Glossaries saved by earlier versions. The quality check still reads them by series name. */
function loadGlossaryPresets(): GlossaryPreset[] {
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

/** Finds a saved glossary preset matching the given series name (case-insensitive). */
export function findGlossaryPresetByName(seriesName: string): GlossaryPreset | undefined {
  const normalized = seriesName.trim().toLowerCase();
  if (!normalized) return undefined;
  return loadGlossaryPresets().find(item => item.name.trim().toLowerCase() === normalized);
}
