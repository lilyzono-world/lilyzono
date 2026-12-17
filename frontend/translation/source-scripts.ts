import { type SourceLanguage } from '../types/domain.js';

export const HANGUL = /[\uac00-\ud7a3\u1100-\u11ff\u3130-\u318f]/u;
export const KANA_SCRIPT = /[\u3041-\u3096\u30a1-\u30fa\u31f0-\u31ff\uff66-\uff9f]/u;
export const CJK_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

export function hasSourceScript(text: string, sourceLang: SourceLanguage = 'ja'): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (sourceLang === 'ko') {
    return HANGUL.test(trimmed) || /[\p{Script=Han}]/u.test(trimmed);
  }
  if (sourceLang === 'zh') {
    return /[\p{Script=Han}]/u.test(trimmed);
  }
  if (sourceLang === 'auto') {
    return CJK_SCRIPT.test(trimmed);
  }
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(trimmed);
}
