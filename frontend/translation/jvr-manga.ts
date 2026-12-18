import { pageJson, requireEditorCore } from '../local-typeset/wasm.js';
import { type PageState } from '../types/domain.js';
import { TranslationJsonOp, type WasmPageSummary } from '../types/wasm-translation.js';

function summarizePages(pages: readonly PageState[]): WasmPageSummary[] {
  return pages.map(page => ({
    entries: page.entries.map(entry => ({
      ja: entry.ja ?? '',
      translation: entry.translation ?? '',
    })),
  }));
}

/** Clean minor formatting/punctuation noise produced by local models. */
export function cleanJvrTranslationText(text: string): string {
  return pageJson(requireEditorCore(), TranslationJsonOp.JVR_LINE, { op: 'clean', text }).text ?? '';
}

/** Detect degenerate word, phrase, or syllable repetition loops in a Vietnamese line. */
export function hasJvrRepetitionDefect(viText: string, jaSource = ''): boolean {
  return Boolean(
    pageJson(requireEditorCore(), TranslationJsonOp.JVR_LINE, {
      op: 'repetition',
      text: viText,
      ja_source: jaSource,
    }).matched,
  );
}

/** Detect English sentences or untranslated ASCII clauses inside Vietnamese output. */
export function hasJvrEnglishLeak(viText: string): boolean {
  return Boolean(
    pageJson(requireEditorCore(), TranslationJsonOp.JVR_LINE, {
      op: 'english',
      text: viText,
    }).matched,
  );
}

/** Detect untranslated Japanese romaji interjections inside Vietnamese dialogue. */
export function hasJvrRomajiDialogueLeak(viText: string): boolean {
  return Boolean(
    pageJson(requireEditorCore(), TranslationJsonOp.JVR_LINE, {
      op: 'romaji_dialogue',
      text: viText,
    }).matched,
  );
}

/** Collapse accidental decoder word, syllable, or clause loops while keeping valid manga phrasing intact. */
export function repairJvrTranslationText(viText: string, jaSource = ''): string {
  return (
    pageJson(requireEditorCore(), TranslationJsonOp.JVR_LINE, {
      op: 'repair',
      text: viText,
      ja_source: jaSource,
    }).text ?? ''
  );
}

/** Check single-line and cross-bubble copy-paste repetition defects across a page. */
export function hasJvrPageRepetitionDefect(
  translations: Record<string, string>,
  source: Record<string, string>,
): boolean {
  return pageJson(requireEditorCore(), TranslationJsonOp.JVR_PAGE_REPETITION, {
    translations: Object.entries(translations),
    source: Object.entries(source),
  }).defect;
}

/** Scan current page Japanese lines for relationship/register cues to anchor Vietnamese pronouns. */
export function detectJvrJaPronounCues(source: Record<string, string>): string[] {
  return pageJson(requireEditorCore(), TranslationJsonOp.JVR_JA_PRONOUN_CUES, {
    source: Object.entries(source),
  }).cues;
}

export function isJvrRomajiSfxLeak(text: string): boolean {
  return Boolean(
    pageJson(requireEditorCore(), TranslationJsonOp.JVR_LINE, {
      op: 'romaji_sfx',
      text,
    }).matched,
  );
}

export function lookupJvrSfxHints(
  source: Record<string, string>,
  sfxKeys: readonly string[],
): string[] {
  return pageJson(requireEditorCore(), TranslationJsonOp.JVR_SFX_HINTS, {
    source: Object.entries(source),
    sfxKeys: [...sfxKeys],
  }).hints;
}

export function classifyJvrPronounRegisters(lines: readonly string[]): string[] {
  return pageJson(requireEditorCore(), TranslationJsonOp.JVR_PRONOUN_REGISTERS, {
    lines: [...lines],
  }).registers;
}

export function summarizeJvrPronounLock(pages: readonly PageState[]): string[] {
  return pageJson(requireEditorCore(), TranslationJsonOp.JVR_PRONOUN_LOCK, {
    pages: summarizePages(pages.slice(-6)),
  }).pairs;
}

/** Detect pronoun drift or robotic literal wording compared against established chapter registers. */
export function detectJvrPronounDrift(
  pages: readonly PageState[],
  translations: Record<string, string>,
  source: Record<string, string>,
  guide?: string,
): string | null {
  return pageJson(requireEditorCore(), TranslationJsonOp.JVR_PRONOUN_DRIFT, {
    pages: summarizePages(pages),
    translations: Object.entries(translations),
    source: Object.entries(source),
    ...(guide !== undefined ? { guide } : {}),
  }).drift;
}

export function buildJvrSystemPrompt(opts: {
  panels: string;
  sfxKeys: readonly string[];
  sfxHints: readonly string[];
  pronounLock: readonly string[];
  jaCues?: readonly string[];
  chapterGlossary: readonly string[];
  guide?: string;
  correction?: string;
}): string {
  return pageJson(requireEditorCore(), TranslationJsonOp.JVR_SYSTEM_PROMPT, {
    panels: opts.panels,
    sfxKeys: [...opts.sfxKeys],
    sfxHints: [...opts.sfxHints],
    pronounLock: [...opts.pronounLock],
    ...(opts.jaCues ? { jaCues: [...opts.jaCues] } : {}),
    chapterGlossary: [...opts.chapterGlossary],
    ...(opts.guide !== undefined ? { guide: opts.guide } : {}),
    ...(opts.correction !== undefined ? { correction: opts.correction } : {}),
  }).prompt;
}
