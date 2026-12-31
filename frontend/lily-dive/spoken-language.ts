import { getUiLanguage, t, tf } from '../i18n.js';
import type { SpeechLanguage } from '../models/native-engine.js';

const KEY = 'lilyzono.dive.spoken';
let picked = '';
try { picked = localStorage.getItem(KEY) ?? ''; } catch { /* Vietnamese and English without storage. */ }

/** The language the user has picked to speak; none for Vietnamese or English, whichever it is. */
export const spokenLanguage = (): string | undefined => picked || undefined;

export function setSpokenLanguage(code: string): void {
  picked = code;
  try { localStorage.setItem(KEY, code); } catch { /* It then holds until the app closes. */ }
}

/** What Studio's language calls this one, `within` a sentence or on its own. */
export function languageName(code: string, within = false): string {
  // The one that WebView2 has no name for.
  if (code === 'ba') return t('voice.bashkir', 'Tiếng Bashkir');
  const name = new Intl.DisplayNames([getUiLanguage()], { type: 'language' }).of(code) ?? code;
  return within && getUiLanguage() === 'vi' ? name.charAt(0).toLowerCase() + name.slice(1) : name;
}

/** Fills the list of languages, in alphabetical order after the two that come with the app. */
export function fillLanguages(list: HTMLSelectElement, languages: readonly SpeechLanguage[]): void {
  const option = (value: string, text: string) => {
    const item = document.createElement('option');
    item.value = value;
    item.textContent = text;
    return item;
  };
  const own = ['vi', 'en'];
  const named = languages.map(language => ({ ...language, name: languageName(language.code) }))
    .sort((a, b) => Number(own.includes(b.code)) - Number(own.includes(a.code)) || a.name.localeCompare(b.name, getUiLanguage()));
  list.replaceChildren(option('', t('voice.either', 'Tiếng Việt hoặc Anh')), ...named.map(({ code, name, ready, bytes }) =>
    option(code, ready ? name : tf('voice.toFetch', '{name} (tải {size} MB)', { name, size: Math.round(bytes / 1e6) }))));
  list.value = picked;
}
