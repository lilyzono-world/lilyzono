import type { DialogueEntry, EntryStyle, TargetLanguage } from '../types/domain.js';
import { type EditorCoreExports, type FontDefinition, PageJsonOp } from '../types/wasm.js';
import { pageJson } from '../local-typeset/wasm.js';
import { DISPLAY_FONT, DISPLAY_POSTSCRIPT, isDisplayLettering } from '../local-typeset/display-lettering.js';

const MANGA_DIALOGUE_FONT = '000 WildWords2 TB';
const installed = new Map<string, Promise<boolean>>();
let nextFont = 0;

/** Register a user-selected font in this document only. Remove with document.fonts.delete(face). */
export async function loadLetteringFont(file: Blob): Promise<FontFace> {
  const face = new FontFace(`LilyzonoLocal${++nextFont}`, await file.arrayBuffer());
  await face.load();
  document.fonts.add(face);
  return face;
}

// Only use local sources from the built-in role profile. Browsers may restrict
// installed font access; a file loaded explicitly by the caller still works.
function loadPreset({ family, postscript }: Pick<FontDefinition, 'family' | 'postscript'>): Promise<boolean> {
  const cached = installed.get(family);
  if (cached) return cached;
  const loading = (async () => {
    try {
      const roman = family === MANGA_DIALOGUE_FONT ? `, local("${family} Roman")` : '';
      const source = `local("${postscript}"), local("${family}")${roman}`;
      const face = await new FontFace(`"${family}"`, source).load();
      document.fonts.add(face);
      return true;
    } catch {
      return false;
    }
  })();
  installed.set(family, loading);
  return loading;
}

export async function printableEntries(
  core: EditorCoreExports,
  entries: readonly DialogueEntry[],
  language: TargetLanguage,
  family: string,
  page: Pick<HTMLCanvasElement, 'width' | 'height'>,
  displayFont?: string,
): Promise<DialogueEntry[]> {
  const definitions = pageJson(core, PageJsonOp.FONT_PROFILE_DEFS, {});
  return Promise.all(entries.map(async entry => {
    const role = entry.fontRole ?? (entry.kind === 'dialogue' ? 'normal' : 'sfx');
    const style: EntryStyle = { ...entry.style };
    const automaticVi = language === 'vi' && entry.kind === 'dialogue' && role === 'normal' &&
      !entry.manual && !entry.roomEdited && !entry.shape && !Object.keys(style).length;
    if ((family === 'Arial' || displayFont) && isDisplayLettering(entry, page.width, page.height)) {
      const installed = displayFont || await loadPreset({ family: DISPLAY_FONT, postscript: DISPLAY_POSTSCRIPT });
      style.font = displayFont || (installed ? DISPLAY_FONT : 'Arial');
      style.bold = !installed;
      style.uppercase = true;
      style.displayLettering = true;
      style.strokeFill = [255, 255, 255];
    } else if (automaticVi) {
      style.mangaVi = true;
      style.uppercase = true;
      style.leading = 1.31;
      style.align = 'center';
    }

    const custom = style.font?.trim();
    const useProfile = !style.displayLettering && (custom ? custom === MANGA_DIALOGUE_FONT : family === 'Arial');
    const preset = !style.vertical && useProfile
      ? definitions.find(def => custom ? def.family === custom : def.role === role)
      : undefined;
    if (preset) {
      const manga = preset.family === MANGA_DIALOGUE_FONT;
      if (manga) style.leading ??= 1.28;
      if (role === 'thought') style.italic ??= true;
      if (await loadPreset(preset)) {
        style.font = preset.family;
      } else {
        // No font binaries are bundled. Canvas falls back to Arial / sans-serif
        // if the preferred alternative is not installed either.
        style.font = language === 'en' ? 'Comic Neue' :
          role === 'sfx' ? 'Bangers' : role === 'square' ? 'Be Vietnam Pro' : 'Shantell Sans';
      }
    }
    const text = entry.translation ?? '';
    const translation = style.uppercase ? text.toLocaleUpperCase(language).normalize('NFC') : text;
    return { ...entry, shape: entry.shape || style.shape || undefined, translation, style };
  }));
}
