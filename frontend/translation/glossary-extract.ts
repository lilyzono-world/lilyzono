import { pageJson, requireEditorCore } from '../local-typeset/wasm.js';
import { TranslationJsonOp } from '../types/wasm-translation.js';

export interface GlossarySuggestion {
  source: string;
  target: string;
  count: number;
}

/**
 * Extracts recurring character names and honorific terms from translated page entries
 * so users can save them into their series glossary with one click.
 */
export function extractGlossarySuggestions(
  entries: ReadonlyArray<{ ja?: string; translation?: string }>,
  existingGlossary = '',
  limit = 12,
): GlossarySuggestion[] {
  return pageJson(requireEditorCore(), TranslationJsonOp.GLOSSARY_EXTRACT, {
    entries: entries.map(entry => ({
      ...(entry.ja !== undefined ? { ja: entry.ja } : {}),
      ...(entry.translation !== undefined ? { translation: entry.translation } : {}),
    })),
    existingGlossary,
    limit,
  }).suggestions;
}
