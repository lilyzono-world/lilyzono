import { ReaderJsonOp } from '../types/wasm-reader.js';
import { readerJson, requireReaderCore } from './reader-wasm.js';

export interface MangaAliasEntry {
  canonical: string;
  display: string;
  native?: string;
  aliases: readonly string[];
}

export interface TitleSuggestion {
  query: string;
  label: string;
  subtitle?: string;
  coverUrl?: string;
  reason: 'alias' | 'typo' | 'prefix' | 'live';
  score: number;
}

/** Strips Vietnamese diacritics, đ/Đ, punctuation, and extra whitespace for robust matching. */
export function normalizeSearchText(input: string): string {
  if (typeof input !== 'string' || !input) return '';
  return readerJson(requireReaderCore(), ReaderJsonOp.SEARCH_NORMALIZE, input);
}

/** Optimal string alignment (restricted Damerau-Levenshtein) supporting adjacent transpositions. */
export function damerauLevenshtein(a: string, b: string): number {
  return readerJson(requireReaderCore(), ReaderJsonOp.SEARCH_DAMERAU, { a, b });
}

/** Resolves Vietnamese/English local title suggestions, acronyms, and typos before hitting network APIs. */
export function resolveLocalTitleSuggestions(rawQuery: string, limit = 6): {
  exactAlias?: TitleSuggestion;
  hasPrefixMatch: boolean;
  suggestions: TitleSuggestion[];
} {
  if (typeof rawQuery !== 'string' || rawQuery.trim().length < 2) {
    return { exactAlias: undefined, hasPrefixMatch: false, suggestions: [] };
  }
  const result = readerJson(requireReaderCore(), ReaderJsonOp.SEARCH_SUGGESTIONS, {
    query: rawQuery,
    limit,
  }) as {
    exactAlias?: TitleSuggestion;
    hasPrefixMatch: boolean;
    suggestions: TitleSuggestion[];
  };
  return {
    exactAlias: result.exactAlias,
    hasPrefixMatch: result.hasPrefixMatch,
    suggestions: result.suggestions,
  };
}

/** Returns a high-confidence canonical query correction for aliases or obvious typos. */
export function suggestCorrectedQuery(rawQuery: string): TitleSuggestion | null {
  if (typeof rawQuery !== 'string' || rawQuery.trim().length < 2) return null;
  return (readerJson(requireReaderCore(), ReaderJsonOp.SEARCH_CORRECT_QUERY, rawQuery) as TitleSuggestion | null) ?? null;
}

/** Produces relaxed prefix/token fallback queries when strict AniList search yields 0 results. */
export function buildRelaxedSearchTerms(rawQuery: string): string[] {
  if (typeof rawQuery !== 'string' || !rawQuery.trim()) return [];
  return readerJson(requireReaderCore(), ReaderJsonOp.SEARCH_RELAXED_TERMS, rawQuery);
}
