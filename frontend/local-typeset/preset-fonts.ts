import { maybeById } from '../types/dom.js';
import { type DialogueEntry, type FontRole } from '../types/domain.js';
import { tf } from '../i18n.js';
import { setStatus } from '../status.js';
import { PageJsonOp, type EditorCoreExports, type FontDefinition } from '../types/wasm.js';
import { fontNames } from '../types/wasm-rules.js';
import { editorCore, pageJson } from './wasm.js';

const STORE = 'gai-bang';
const MAX_FONT_BYTES = 8 * 1024 * 1024;
export const MANGA_DIALOGUE_FONT = '000 WildWords2 TB';
export const MANGA_DIALOGUE_LEADING = 1.28;
export const VIETNAMESE_HANDWRITING_FONT = 'Shantell Sans';
export const ENGLISH_DIALOGUE_FONT = 'Comic Neue';
export const BUILTIN_VI_FONTS = [
  VIETNAMESE_HANDWRITING_FONT,
  'Patrick Hand',
  'Pangolin',
  'Be Vietnam Pro',
  'Lora',
  'Bangers',
  ENGLISH_DIALOGUE_FONT,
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

interface AvailableFontOption {
  family: string;
  category: 'custom' | 'preset' | 'builtin' | 'system';
}

// The desktop shell supplies family names, never font files. Outside the
// bundled Studio this list is absent and the existing catalog still works.
const nativeFonts = (globalThis as { __lilyzonoSystemFonts?: readonly unknown[] }).__lilyzonoSystemFonts;
const systemFamilies = new Map<string, string>();
if (Array.isArray(nativeFonts)) {
  for (const value of nativeFonts) {
    if (typeof value !== 'string') continue;
    const family = value.trim();
    if (!family || family.startsWith('@') || /["'\\\p{Cc}]/u.test(family)) continue;
    const key = family.toLowerCase();
    if (!systemFamilies.has(key)) systemFamilies.set(key, family);
  }
}

export const hasPresetFont = (family: string): boolean => faces.has(family) || systemFamilies.has(family.toLowerCase());

let wildWords: string | undefined;
/** The WildWords of this computer, under the name it has here. Undefined when there is none. */
export const installedDialogueFont = (): string | undefined =>
  hasPresetFont(MANGA_DIALOGUE_FONT) ? MANGA_DIALOGUE_FONT : wildWords;

function fontDefinitions(core: EditorCoreExports): FontDefinition[] {
  const definitions = pageJson(core, PageJsonOp.FONT_PROFILE_DEFS, { families: [...customFonts, ...systemFamilies.values()] });
  wildWords = definitions.find(({ role }) => role === 'normal')?.installed;
  return definitions;
}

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
  const add = (family: string, category: AvailableFontOption['category']): void => {
    const key = family.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    result.push({ family, category });
  };
  for (const family of Array.from(customFonts).sort((a, b) => a.localeCompare(b, 'vi'))) add(family, 'custom');
  for (const family of presetFamilies) {
    if (hasPresetFont(family)) add(family, 'preset');
  }
  for (const family of BUILTIN_VI_FONTS) add(family, 'builtin');
  for (const family of systemFamilies.values()) add(family, 'system');
  return result;
}

const DISPLAY_FONT = '000 ObelixPro TB';
const DISPLAY_POSTSCRIPT = '000ObelixProTB';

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
  const family = ENGLISH_DIALOGUE_FONT;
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
      const definitions = fontDefinitions(core);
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
      fontDefinitions(core);
      document.dispatchEvent?.(new Event('lilyzono:preset-fonts'));
      return definitions;
    })
    .catch(error => {
      prepared = undefined;
      throw error;
    });
  return prepared;
}

export async function importUserFonts(
  files: ReadonlyArray<File>,
): Promise<{ imported: string[]; definitions: FontDefinition[] }> {
  const [core, definitions] = await Promise.all([editorCore(), preparePresetFonts()]);
  const found = new Map<string, StoredFont & { face: FontFace }>();
  for (const file of files) {
    if (file.size <= 0 || file.size > MAX_FONT_BYTES || !/\.(ttf|otf|woff2)$/i.test(file.name)) continue;
    const bytes = await file.arrayBuffer();
    const { postscript, family: detected } = fontNames(core, bytes, file.name);
    const ps = postscript.toLowerCase();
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
  fontDefinitions(core);
  document.dispatchEvent?.(new Event('lilyzono:preset-fonts'));
  return { imported: Array.from(found.keys()), definitions };
}

export function setupPresetFonts(): void {
  const idle = (globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => void })
    .requestIdleCallback;
  if (typeof idle === 'function') idle(() => ensureExtraFontsLoaded(), { timeout: 2500 });
  else setTimeout(() => ensureExtraFontsLoaded(), 1200);
  const picker = maybeById<HTMLInputElement>('font-file');
  maybeById('add-fonts')?.addEventListener('click', () => picker?.click());
  picker?.addEventListener('change', async () => {
    const selected = Array.from(picker.files ?? []);
    picker.value = '';
    if (!selected.length) return;
    try {
      const { imported } = await importUserFonts(selected);
      setStatus(tf('dyn.fonts.added', 'Đã thêm font: {fonts}. Chọn font trên thanh chỉnh chữ.', { fonts: imported.join(', ') }));
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), true);
    }
  });
}
