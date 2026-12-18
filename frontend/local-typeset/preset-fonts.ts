import { trackFeatureUse } from '../analytics.js';
import { maybeById } from '../types/dom.js';
import { type DialogueEntry, type FontRole } from '../types/domain.js';
import { getUiLanguage, onUiLanguageChange } from '../i18n.js';
import { PageJsonOp, type FontDefinition } from '../types/wasm.js';
import { DISPLAY_FONT, DISPLAY_POSTSCRIPT } from './display-lettering.js';
import { editorCore, pageJson } from './wasm.js';

const STORE = 'gai-bang';
const MAX_FONT_BYTES = 8 * 1024 * 1024;
export const MANGA_DIALOGUE_FONT = '000 WildWords2 TB';
export const MANGA_DIALOGUE_LEADING = 1.28;
export const VIETNAMESE_HANDWRITING_FONT = 'Shantell Sans';
export const BUILTIN_VI_FONTS = [
  VIETNAMESE_HANDWRITING_FONT,
  'Patrick Hand',
  'Pangolin',
  'Be Vietnam Pro',
  'Lora',
  'Bangers',
  'Comic Neue',
  'Arial',
] as const;

let database: Promise<IDBDatabase> | undefined;
let prepared: Promise<FontDefinition[]> | undefined;
let extraFontsRequested = false;
const EXTRA_FONTS_URL =
  'https://fonts.googleapis.com/css2?family=Bangers&family=JetBrains+Mono:wght@500&family=Lora:ital,wght@0,400;0,700;1,400;1,700&family=Pangolin&family=Patrick+Hand&display=swap';

export function ensureExtraFontsLoaded(): void {
  if (extraFontsRequested || typeof document === 'undefined' || !document.head) return;
  extraFontsRequested = true;
  if (typeof document.createElement !== 'function') return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = EXTRA_FONTS_URL;
  document.head.appendChild(link);
}
let localDisplayFace: Promise<FontFace> | undefined;
let englishDialogueFont: Promise<string | null> | undefined;
let vietnameseHandwriting: Promise<string | null> | undefined;
let vietnameseRoleFonts: Promise<Set<string>> | undefined;
const faces = new Map<string, FontFace>();
const customFonts = new Set<string>();
const presetFamilies = new Set<string>();

interface StoredFont {
  family: string;
  bytes: ArrayBuffer;
  custom?: boolean;
}

export interface AvailableFontOption {
  family: string;
  category: 'custom' | 'preset' | 'builtin';
}

export const hasPresetFont = (family: string): boolean => faces.has(family);

// Resolve unstyled entries (including older saved chapters) from the same
// profile as the inspector. Temporary rendering fallbacks must not be saved.
export function withRoleFonts(entries: DialogueEntry[], pageFont: string, definitions: FontDefinition[]): DialogueEntry[] {
  const families = new Map(definitions.map(({ role, family }) => [role, family]));
  return entries.map(entry => {
    const custom = entry.style?.font?.trim();
    if (entry.style?.vertical || (custom && custom !== MANGA_DIALOGUE_FONT)) return entry;
    if (!custom && pageFont !== 'Arial') return entry;
    const role = entry.fontRole ?? (entry.kind === 'dialogue' ? 'normal' : 'sfx');
    const font = custom || families.get(role);
    if (!font) return entry;
    return { ...entry, fontRole: role, style: {
      ...entry.style, font,
      ...(font === MANGA_DIALOGUE_FONT ? { leading: entry.style?.leading ?? MANGA_DIALOGUE_LEADING } : {}),
      ...(role === 'thought' ? { italic: entry.style?.italic ?? true } : {}),
    } };
  });
}

export function vietnameseFallbackFont(role?: FontRole): string {
  if (role === 'sfx') return 'Bangers';
  if (role === 'square') return 'Be Vietnam Pro';
  return VIETNAMESE_HANDWRITING_FONT;
}

export function listAvailableFonts(): AvailableFontOption[] {
  const result: AvailableFontOption[] = [];
  const seen = new Set<string>();
  for (const family of Array.from(customFonts).sort((a, b) => a.localeCompare(b, 'vi'))) {
    if (seen.has(family)) continue;
    seen.add(family);
    result.push({ family, category: 'custom' });
  }
  for (const family of presetFamilies) {
    if (!faces.has(family) || seen.has(family)) continue;
    seen.add(family);
    result.push({ family, category: 'preset' });
  }
  for (const family of BUILTIN_VI_FONTS) {
    if (seen.has(family)) continue;
    seen.add(family);
    result.push({ family, category: 'builtin' });
  }
  return result;
}

// preparePresetFonts has already restored custom faces. Probe local names only
// when a page needs display lettering, without adding a fifth profile role.
export async function prepareDisplayFont(): Promise<string | null> {
  if (faces.has(DISPLAY_FONT)) return DISPLAY_FONT;
  if (faces.has(DISPLAY_POSTSCRIPT)) return DISPLAY_POSTSCRIPT;
  try {
    localDisplayFace ??= new FontFace(DISPLAY_FONT, `local("${DISPLAY_POSTSCRIPT}"), local("${DISPLAY_FONT}")`).load();
    const face = await localDisplayFace;
    if (!faces.has(DISPLAY_FONT)) attach(DISPLAY_FONT, face);
    return DISPLAY_FONT;
  } catch {
    return null;
  }
}

export function prepareEnglishDialogueFont(): Promise<string | null> {
  const family = 'Comic Neue';
  englishDialogueFont ??= new FontFace(family, 'url(/assets/ComicNeue-Bold.ttf)')
    .load()
    .then(face => {
      document.fonts.add(face);
      return family;
    })
    .catch(() => {
      englishDialogueFont = undefined;
      return null;
    });
  return englishDialogueFont;
}

export function prepareVietnameseHandwriting(): Promise<string | null> {
  if (typeof FontFace === 'undefined' || typeof document === 'undefined' || !document.fonts?.add) {
    return Promise.resolve(null);
  }
  const family = VIETNAMESE_HANDWRITING_FONT;
  vietnameseHandwriting ??= new FontFace(family, 'url(/assets/ShantellSans-SemiBold.ttf)')
    .load()
    .then(face => {
      document.fonts.add(face);
      return family;
    })
    .catch(() => {
      vietnameseHandwriting = undefined;
      return null;
    });
  return vietnameseHandwriting;
}

export function prepareVietnameseRoleFonts(): Promise<Set<string>> {
  if (typeof document === 'undefined' || !document.fonts?.load) {
    return Promise.resolve(new Set());
  }
  vietnameseRoleFonts ??= (async () => {
    const ready = new Set<string>();
    const targets = [VIETNAMESE_HANDWRITING_FONT, 'Pangolin', 'Be Vietnam Pro', 'Lora', 'Bangers'] as const;
    await Promise.all(
      targets.map(async family => {
        if (family === VIETNAMESE_HANDWRITING_FONT) {
          if (await prepareVietnameseHandwriting()) ready.add(family);
          return;
        }
        try {
          const loaded = await Promise.race([
            document.fonts.load(`16px "${family}"`, 'ÁáẢảÃãẠạĂăĐđ'),
            new Promise<FontFace[]>(resolve => setTimeout(() => resolve([]), 2500)),
          ]);
          if (loaded.length || document.fonts.check?.(`16px "${family}"`, 'Á')) {
            ready.add(family);
          }
        } catch {}
      }),
    );
    return ready;
  })();
  return vietnameseRoleFonts;
}

function openFonts(): Promise<IDBDatabase> {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('lilyzono-fonts', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return database;
}

async function savedFonts(): Promise<StoredFont[]> {
  if (typeof indexedDB === 'undefined') return [];
  const db = await openFonts();
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE).objectStore(STORE).getAll();
    request.onsuccess = () => resolve(request.result as StoredFont[]);
    request.onerror = () => reject(request.error);
  });
}

function attach(family: string, face: FontFace): void {
  const previous = faces.get(family);
  if (previous) document.fonts?.delete?.(previous);
  document.fonts?.add?.(face);
  faces.set(family, face);
}

export function preparePresetFonts(): Promise<FontDefinition[]> {
  ensureExtraFontsLoaded();
  prepared ??= editorCore()
    .then(async core => {
      const definitions = pageJson(core, PageJsonOp.FONT_PROFILE_DEFS, {});
      const saved = await savedFonts().catch(() => [] as StoredFont[]);
      const presetSet = new Set(definitions.map(item => item.family));
      presetFamilies.clear();
      await Promise.all(
        definitions.map(async ({ family, postscript }) => {
          presetFamilies.add(family);
          const imported = saved.find(font => font.family === family);
          if (imported) {
            try {
              attach(family, await new FontFace(family, imported.bytes).load());
              return;
            } catch {}
          }
          try {
            const roman = family === MANGA_DIALOGUE_FONT ? `, local("${family} Roman")` : '';
            attach(family, await new FontFace(family, `local("${postscript}"), local("${family}")${roman}`).load());
          } catch {}
        }),
      );
      await Promise.all(
        saved
          .filter(font => font.custom || !presetSet.has(font.family))
          .map(async font => {
            try {
              attach(font.family, await new FontFace(font.family, font.bytes).load());
              customFonts.add(font.family);
            } catch {}
          }),
      );
      document.dispatchEvent?.(new Event('lilyzono:preset-fonts'));
      return definitions;
    })
    .catch(error => {
      prepared = undefined;
      throw error;
    });
  return prepared;
}

function nameTableEntry(bytes: ArrayBuffer, targetNameId: number): string {
  const view = new DataView(bytes);
  try {
    if (view.byteLength < 12) return '';
    const tableCount = view.getUint16(4);
    for (let i = 0; i < tableCount; i++) {
      const record = 12 + 16 * i;
      if (record + 16 > view.byteLength) break;
      if (view.getUint32(record) !== 0x6e616d65) continue;
      const table = view.getUint32(record + 8);
      const tableEnd = table + view.getUint32(record + 12);
      if (table + 6 > view.byteLength || tableEnd > view.byteLength) break;
      const count = view.getUint16(table + 2);
      const dataStart = table + view.getUint16(table + 4);
      for (let j = 0; j < count; j++) {
        const row = table + 6 + 12 * j;
        if (row + 12 > dataStart) break;
        const platform = view.getUint16(row);
        if (view.getUint16(row + 6) !== targetNameId || ![0, 1, 3].includes(platform)) continue;
        const size = view.getUint16(row + 8);
        const offset = dataStart + view.getUint16(row + 10);
        if (size <= 0 || size > 128 || offset + size > tableEnd) continue;
        const name = new TextDecoder(platform === 1 ? 'latin1' : 'utf-16be')
          .decode(new Uint8Array(bytes, offset, size))
          .replace(/[\0\r\n]/g, '')
          .trim();
        if (name) return name;
      }
      break;
    }
  } catch {}
  return '';
}

function postscriptName(bytes: ArrayBuffer): string {
  return nameTableEntry(bytes, 6);
}

function familyNameFromFont(bytes: ArrayBuffer, filename: string): string {
  const raw = nameTableEntry(bytes, 16) || nameTableEntry(bytes, 1);
  if (raw) return raw.slice(0, 80);
  const stem = filename
    .replace(/\.(?:ttf|otf|woff2?)$/i, '')
    .replace(/[_-]+/g, ' ')
    .trim();
  return stem.slice(0, 80) || 'Custom Font';
}

export async function importUserFonts(
  files: ReadonlyArray<File>,
): Promise<{ imported: string[]; definitions: FontDefinition[] }> {
  const definitions = await preparePresetFonts();
  const found = new Map<string, StoredFont & { face: FontFace }>();
  for (const file of files) {
    if (file.size <= 0 || file.size > MAX_FONT_BYTES || !/\.(ttf|otf|woff2)$/i.test(file.name)) continue;
    const bytes = await file.arrayBuffer();
    const ps = postscriptName(bytes).toLowerCase();
    const detected = familyNameFromFont(bytes, file.name);
    const spec = definitions.find(({ postscript }) => postscript.toLowerCase() === ps)
      ?? (!ps ? definitions.find(({ family }) => family.toLowerCase() === detected.toLowerCase()) : undefined);
    const family = spec?.family ?? detected;
    const custom = !spec;
    try {
      const face = await new FontFace(family, bytes).load();
      found.set(family, { family, bytes, custom, face });
    } catch {}
  }
  if (!found.size) {
    throw new Error('Không đọc được tệp font TTF, OTF hoặc WOFF2 hợp lệ.');
  }
  if (typeof indexedDB !== 'undefined') {
    const db = await openFonts();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE, 'readwrite');
      const store = transaction.objectStore(STORE);
      for (const [family, { bytes, custom }] of found) {
        store.put({ family, bytes, custom }, family);
      }
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      transaction.onerror = () => reject(transaction.error);
    });
  }
  for (const [family, { face, custom }] of found) {
    attach(family, face);
    if (custom) customFonts.add(family);
  }
  document.dispatchEvent?.(new Event('lilyzono:preset-fonts'));
  return { imported: Array.from(found.keys()), definitions };
}

export async function removeCustomFont(family: string): Promise<void> {
  if (typeof indexedDB !== 'undefined') {
    const db = await openFonts();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE, 'readwrite');
      transaction.objectStore(STORE).delete(family);
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      transaction.onerror = () => reject(transaction.error);
    });
  }
  const previous = faces.get(family);
  if (previous) document.fonts?.delete?.(previous);
  faces.delete(family);
  customFonts.delete(family);
  document.dispatchEvent?.(new Event('lilyzono:preset-fonts'));
}

export function setupPresetFonts(): void {
  const idle = (globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => void })
    .requestIdleCallback;
  if (typeof idle === 'function') idle(() => ensureExtraFontsLoaded(), { timeout: 2500 });
  else setTimeout(() => ensureExtraFontsLoaded(), 1200);
  const studio = maybeById<HTMLDetailsElement>('gai-bang-fonts');
  const reader = maybeById<HTMLDetailsElement>('reader-preset-fonts');
  if (studio) setupFontPicker(studio, false);
  if (reader) setupFontPicker(reader, true);
}

function setupFontPicker(section: HTMLDetailsElement, reader: boolean): void {
  const picker = section.querySelector('input');
  const status = section.querySelector<HTMLElement>('[role="status"]');
  const list = reader ? null : maybeById<HTMLUListElement>('custom-font-list');
  if (!picker || !status) return;

  function renderCustomList(definitions: FontDefinition[]): void {
    if (!list) return;
    const savedCustom = Array.from(customFonts).sort((a, b) => a.localeCompare(b, 'vi'));
    list.hidden = !savedCustom.length;
    list.replaceChildren(
      ...savedCustom.map(family => {
        const row = document.createElement('li');
        const label = document.createElement('span');
        label.textContent = family;
        label.style.fontFamily = `"${family}", sans-serif`;
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'custom-font-remove';
        del.textContent = '×';
        del.setAttribute('aria-label', `Xóa font ${family}`);
        del.addEventListener('click', () => {
          void removeCustomFont(family)
            .then(() => report(definitions))
            .catch(error => {
              status!.textContent = error instanceof Error ? error.message : String(error);
            });
        });
        row.append(label, del);
        return row;
      }),
    );
  }

  function report(definitions: FontDefinition[]): void {
    if (reader) {
      const en = getUiLanguage() === 'en';
      const roles = en ? { normal: 'Dialogue', thought: 'Thought', square: 'Caption', sfx: 'SFX' }
        : { normal: 'Thoại thường', thought: 'Suy nghĩ', square: 'Ô vuông', sfx: 'SFX' };
      status!.textContent = definitions.map(({ role, family }) => {
        const state = faces.has(family) ? '✓' : en ? 'fallback' : 'dự phòng';
        return `${roles[role]}: ${family} · ${state}`;
      }).join('\n');
      return;
    }
    renderCustomList(definitions);
    const missing = definitions.filter(({ family }) => !faces.has(family));
    const parts: string[] = [];
    if (customFonts.size) parts.push(`Đã nạp ${customFonts.size} font tự chọn.`);
    parts.push(
      missing.length
        ? `Gái Băng: thiếu ${missing.map(({ family }) => family).join(', ')} (đã có font Việt dự phòng).`
        : 'Gái Băng: sẵn sàng cả 4 font.',
    );
    status!.textContent = parts.join(' ');
  }

  const refresh = () => {
    if (section.open && prepared) void prepared.then(report).catch(() => {});
  };
  document.addEventListener('lilyzono:preset-fonts', refresh);
  if (reader) onUiLanguageChange(refresh);
  section.addEventListener('toggle', () => {
    if (section.open) {
      preparePresetFonts()
        .then(report)
        .catch(error => {
          status.textContent = error instanceof Error ? error.message : String(error);
        });
    }
  });
  picker.addEventListener('change', async () => {
    const selected = Array.from(picker.files ?? []);
    if (!selected.length) return;
    picker.disabled = true;
    try {
      const { imported, definitions } = await importUserFonts(selected);
      report(definitions);
      if (!reader) status.textContent = `Đã nạp ${imported.join(', ')}.`;
      trackFeatureUse('import_fonts');
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      picker.value = '';
      picker.disabled = false;
    }
  });
}
