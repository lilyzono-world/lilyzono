import type { EntryStyle } from '../types/domain.js';

export const SERIES_STYLE_STORAGE_KEY = 'lilyzono.studio.series-style.v1';
const LIMIT = 50;
export const SERIES_STYLE_NAME_LIMIT = 80;

export interface SeriesStylePreset {
  font: string;
  style: EntryStyle;
}

type StyleStorage = Pick<Storage, 'getItem' | 'setItem'>;
interface StoredPreset extends SeriesStylePreset { series: string }

export function normalizeSeriesStyleName(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/gu, ' ').slice(0, SERIES_STYLE_NAME_LIMIT);
}

function color(value: unknown): [number, number, number] | undefined {
  if (!Array.isArray(value) || value.length !== 3 || !value.every(channel => Number.isFinite(channel) && channel >= 0 && channel <= 255)) return;
  return [value[0], value[1], value[2]];
}

function fontName(value: unknown): string {
  return typeof value === 'string' ? value.replace(/[\r\n\u0000-\u001F]/g, '').trim().slice(0, 150) : '';
}

/** Same portable attributes as the inspector's Apply to page action. Size/shape and geometry stay per box. */
export function captureSeriesStyle(font: string, value: EntryStyle | undefined): SeriesStylePreset {
  const style: EntryStyle = {};
  const source = value ?? {};
  const family = fontName(source.font);
  if (family) style.font = family;
  for (const key of ['fill', 'strokeFill', 'fillEnd'] as const) {
    const rgb = color(source[key]);
    if (rgb) style[key] = rgb;
  }
  if (source.align === 'left' || source.align === 'center' || source.align === 'right') style.align = source.align;
  for (const key of ['bold', 'italic', 'uppercase', 'vertical', 'shadow'] as const) {
    if (typeof source[key] === 'boolean') style[key] = source[key];
  }
  if (source.mangaVi) {
    style.mangaVi = true;
    style.leading = source.leading && source.leading >= 1 && source.leading <= 2.5 ? source.leading : 1.26;
  }
  const ranges = { stroke: [0, 24], letterSpacing: [-4, 20], rotate: [-45, 45], curve: [-100, 100] } as const;
  for (const key of Object.keys(ranges) as Array<keyof typeof ranges>) {
    const n = source[key];
    const [min, max] = ranges[key];
    if (typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max) style[key] = n;
  }
  return { font: fontName(font) || 'Arial', style };
}

function read(storage?: StyleStorage): StoredPreset[] {
  try {
    const raw: unknown = JSON.parse((storage ?? globalThis.localStorage)?.getItem(SERIES_STYLE_STORAGE_KEY) ?? 'null');
    if (!Array.isArray(raw)) return [];
    return raw.slice(0, LIMIT).flatMap((item): StoredPreset[] => {
      if (!item || typeof item.series !== 'string' || typeof item.font !== 'string' || !item.style || typeof item.style !== 'object' || Array.isArray(item.style)) return [];
      const series = normalizeSeriesStyleName(item.series);
      return series ? [{ series, ...captureSeriesStyle(item.font, item.style as EntryStyle) }] : [];
    });
  } catch {
    return [];
  }
}

export function loadSeriesStyle(series: string, storage?: StyleStorage): SeriesStylePreset | undefined {
  const key = normalizeSeriesStyleName(series).toLowerCase();
  if (!key) return undefined;
  const found = read(storage).find(item => item.series.toLowerCase() === key);
  return found && { font: found.font, style: found.style };
}

export function saveSeriesStyle(series: string, preset: SeriesStylePreset, storage?: StyleStorage): boolean {
  const name = normalizeSeriesStyleName(series);
  if (!name) return false;
  try {
    const local = storage ?? globalThis.localStorage;
    if (!local) return false;
    const entries = read(local).filter(item => item.series.toLowerCase() !== name.toLowerCase());
    entries.unshift({ series: name, ...captureSeriesStyle(preset.font, preset.style) });
    local.setItem(SERIES_STYLE_STORAGE_KEY, JSON.stringify(entries.slice(0, LIMIT)));
    return true;
  } catch {
    return false;
  }
}
