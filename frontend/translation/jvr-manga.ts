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

/** Scan current page Japanese lines for relationship/register cues to anchor Vietnamese pronouns. */
export function detectJvrJaPronounCues(source: Record<string, string>): string[] {
  return pageJson(requireEditorCore(), TranslationJsonOp.JVR_JA_PRONOUN_CUES, {
    source: Object.entries(source),
  }).cues;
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
