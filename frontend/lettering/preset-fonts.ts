import { maybeById } from '../types/dom.js';
import { type DialogueEntry, type EntryStyle } from '../types/domain.js';
import { tf } from '../i18n.js';
import { setStatus } from '../status.js';
import { PageJsonOp, type EditorCoreExports, type FontDefinition } from '../types/wasm.js';
import { fontNames } from '../types/wasm-rules.js';
import { editorCore, pageJson } from '../core/wasm.js';
import { textFont } from './paint.js';

const STORE = 'gai-bang';
const MAX_FONT_BYTES = 8 * 1024 * 1024;
export const MANGA_DIALOGUE_FONT = '000 WildWords2 TB';
export const VIETNAMESE_HANDWRITING_FONT = 'Shantell Sans';
export const ENGLISH_DIALOGUE_FONT = 'Comic Neue';
const DISPLAY_FONT = '000 ObelixPro TB';
/** Stands in for the fonts of text outside balloons that this computer does not have. */
const COMIC_CAPITALS_FONT = 'Bangers';
export const BUILTIN_VI_FONTS = [
  VIETNAMESE_HANDWRITING_FONT,
  'Patrick Hand',
  'Pangolin',
  'Be Vietnam Pro',
  'Lora',
  COMIC_CAPITALS_FONT,
  ENGLISH_DIALOGUE_FONT,
  'Arial',
] as const;

let database: Promise<IDBDatabase> | undefined;
let prepared: Promise<FontDefinition[]> | undefined;
let extraFonts: Promise<void> | undefined;
const EXTRA_FONTS_URL =
  'https://fonts.googleapis.com/css2?family=Bangers&family=JetBrains+Mono:wght@500&family=Lora:ital,wght@0,400;0,700;1,400;1,700&family=Pangolin&family=Patrick+Hand&display=swap';

/** Settles when the style sheet of the extra fonts is in the page, or cannot be. */
export function ensureExtraFontsLoaded(): Promise<void> {
  if (typeof document === 'undefined' || !document.head || typeof document.createElement !== 'function') return Promise.resolve();
  extraFonts ??= new Promise(resolve => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = EXTRA_FONTS_URL;
    link.onload = link.onerror = () => resolve();
    document.head.appendChild(link);
  });
  return extraFonts;
}
let englishDialogueFont: Promise<string | null> | undefined;
let vietnameseHandwriting: Promise<string | null> | undefined;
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
let obelix: string | undefined;
/** The WildWords of this computer, under the name it has here. Undefined when there is none. */
export const installedDialogueFont = (): string | undefined =>
  hasPresetFont(MANGA_DIALOGUE_FONT) ? MANGA_DIALOGUE_FONT : wildWords;

function fontDefinitions(core: EditorCoreExports): FontDefinition[] {
  const definitions = pageJson(core, PageJsonOp.FONT_PROFILE_DEFS, { families: [...customFonts, ...systemFamilies.values()] });
  wildWords = definitions.find(({ role }) => role === 'normal')?.installed;
  obelix = definitions.find(({ role }) => role === 'display')?.installed;
  return definitions;
}

const DIALOGUE_FONT_KEY = 'lilyzono.lettering.font';

function savedDialogueFont(): string {
  try { return globalThis.localStorage?.getItem(DIALOGUE_FONT_KEY)?.trim() ?? ''; } catch { return ''; }
}

/** The font the user wants for plain dialogue in place of WildWords, while Studio has it. */
export function chosenDialogueFont(): string | undefined {
  const saved = savedDialogueFont();
  return saved && listAvailableFonts().find(({ family }) => family.toLowerCase() === saved.toLowerCase())?.family || undefined;
}

/** The same, for a page that may come before the fonts the user added are read. */
export async function readyDialogueFont(): Promise<string | undefined> {
  if (savedDialogueFont()) await preparePresetFonts();
  return chosenDialogueFont();
}

/** Tells open pages to change lines from one font to the other. */
export interface DialogueFontChange { from: string; to: string }

/** An empty name goes back to the automatic font. */
export function setDialogueFont(family: string): void {
  const from = savedDialogueFont() || MANGA_DIALOGUE_FONT;
  if (from === (family || MANGA_DIALOGUE_FONT)) return;
  try {
    if (family) globalThis.localStorage?.setItem(DIALOGUE_FONT_KEY, family);
    else globalThis.localStorage?.removeItem(DIALOGUE_FONT_KEY);
  } catch {}
  document.dispatchEvent(new CustomEvent<DialogueFontChange>('lilyzono:dialogue-font', { detail: { from, to: family || MANGA_DIALOGUE_FONT } }));
}

/** `style` with the font `to`. WildWords draws small letters as capitals, so what takes its place is set in capitals. */
export const inDialogueFont = (style: EntryStyle, to = chosenDialogueFont() ?? MANGA_DIALOGUE_FONT): EntryStyle =>
  to === MANGA_DIALOGUE_FONT ? { ...style, font: to } : { ...style, font: to, uppercase: style.uppercase ?? true };

/** The lines with those in the font `from` changed to `to`; `undefined` when there are none. */
export function withDialogueFont(entries: ReadonlyArray<DialogueEntry>, from: string, to: string): DialogueEntry[] | undefined {
  // The same family can also be the preset for captions, thoughts or effects.
  const uses = ({ kind, fontRole, style }: DialogueEntry): boolean =>
    (fontRole ? fontRole === 'normal' : kind === 'dialogue') && style?.font?.trim() === from;
  return entries.some(uses) ? entries.map(entry => uses(entry) ? { ...entry, style: inDialogueFont(entry.style!, to) } : entry) : undefined;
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

/**
 * Loads a font of Studio's style sheets, in the weight and slant of `style` and for the letters of `text`.
 * False when it cannot be had, as in a browser without a connection.
 */
async function loadWebFont(family: string, style?: EntryStyle, text = 'ÁáẢảÃãẠạĂăĐđ'): Promise<boolean> {
  const installed = systemFamilies.has(family.toLowerCase());
  if (typeof document === 'undefined' || !document.fonts?.load) return installed;
  // Before the style sheet is there, load() finds no such font and check() still says it is ready.
  const load = ensureExtraFontsLoaded().then(() => document.fonts.load(textFont(16, family, style), text));
  const late = new Promise<FontFace[]>(resolve => setTimeout(() => resolve([]), 2500));
  // A family of the style sheet hides the installed font of the same name, so that one does not spare the wait.
  return Promise.race([load, late]).then(found => found.length > 0 || installed, () => installed);
}

/** The open font for text outside balloons whose own font is not on this computer. */
const prepareComicCapitals = async (): Promise<string | null> =>
  await loadWebFont(COMIC_CAPITALS_FONT) ? COMIC_CAPITALS_FONT : null;

/** The font for large text outside balloons: the ObelixPro of this computer under any name, or the open one. */
export async function prepareDisplayFont(): Promise<string | null> {
  await preparePresetFonts();
  return hasPresetFont(DISPLAY_FONT) ? DISPLAY_FONT : obelix ?? prepareComicCapitals();
}

function prepareEnglishDialogueFont(): Promise<string | null> {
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

function prepareVietnameseHandwriting(): Promise<string | null> {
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

/** Loads an open font that may stand in for one this computer does not have. False when it cannot be had. */
export async function prepareOpenFont(family: string): Promise<boolean> {
  if (faces.has(family)) return true;
  if (family === ENGLISH_DIALOGUE_FONT) return await prepareEnglishDialogueFont() !== null;
  if (family === VIETNAMESE_HANDWRITING_FONT) return await prepareVietnameseHandwriting() !== null;
  return (family !== 'Be Vietnam Pro' && family !== COMIC_CAPITALS_FONT) || loadWebFont(family);
}

/**
 * Loads a font of the list in the weight, slant and letters that a page is about to be drawn with.
 * A canvas does not wait for a font: until it is there, the letters are measured and drawn in Arial.
 */
export async function prepareBuiltinFont(family: string, style: EntryStyle | undefined, text: string): Promise<void> {
  const name = BUILTIN_VI_FONTS.find(font => font.toLowerCase() === family.toLowerCase());
  // A file the user added under the same name is the one to draw with.
  if (!name || name === 'Arial' || faces.has(name)) return;
  if (name === ENGLISH_DIALOGUE_FONT) await prepareEnglishDialogueFont();
  else if (name === VIETNAMESE_HANDWRITING_FONT) await prepareVietnameseHandwriting();
  else await loadWebFont(name, style, text);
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
