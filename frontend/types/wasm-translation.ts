import type { NormalizedBox } from './domain.js';
export const TranslationJsonOp = {
  JVR_LINE: 20,
  JVR_PAGE_REPETITION: 21,
  JVR_JA_PRONOUN_CUES: 22,
  JVR_SFX_HINTS: 23,
  JVR_PRONOUN_REGISTERS: 24,
  JVR_PRONOUN_LOCK: 25,
  JVR_PRONOUN_DRIFT: 26,
  JVR_SYSTEM_PROMPT: 27,
  JVR9_PLAN: 28,
  JVR9_BUILD_PROMPT: 29,
  JVR9_PARSE_NUMBERED: 30,
  GLOSSARY_EXTRACT: 31,
  PRONOUN_PARSE: 32,
  PRONOUN_MERGE_MEMORY: 33,
  PRONOUN_PREV_PAGES: 34,
  PRONOUN_FORMAT_PROMPT: 35,
  PRONOUN_SOM_BADGE: 36,
  PRONOUN_APPEND_GUIDE: 37,
  SERIES_MEMORY_FIELDS: 38,
  API_EXTRACT_JSON: 39,
  API_EVIDENCED_METADATA: 40,
  API_BUILD_TRANSLATE_PROMPT: 41,
  API_BUILD_VISION_PROMPTS: 42,
  API_NORMALIZE_VISION: 43,
  API_CHAPTER_PRONOUN_ANALYSIS: 44,
} as const;

export type TranslationJsonOpCode =
  (typeof TranslationJsonOp)[keyof typeof TranslationJsonOp];

export interface WasmPageSummary {
  entries: ReadonlyArray<{ ja?: string; translation?: string }>;
}

export interface WasmJvr9Row {
  key: string;
  source: string;
  speaker: string;
  label: string;
}

export interface WasmJvr9Batch {
  start: number;
  end: number;
  keys: string[];
  prompt: string;
}

export interface TranslationJsonContract {
  20: {
    req:
      | { op: 'clean'; text: string }
      | { op: 'repair'; text: string; ja_source?: string }
      | { op: 'repetition'; text: string; ja_source?: string }
      | { op: 'english'; text: string }
      | { op: 'romaji_dialogue'; text: string }
      | { op: 'romaji_sfx'; text: string };
    res: { text?: string; matched?: boolean };
  };
  21: {
    req: { translations: Array<[string, string]>; source: Array<[string, string]> };
    res: { defect: boolean };
  };
  22: {
    req: { source: Array<[string, string]> };
    res: { cues: string[] };
  };
  23: {
    req: { source: Array<[string, string]>; sfxKeys: string[] };
    res: { hints: string[] };
  };
  24: {
    req: { lines: string[] };
    res: { registers: string[] };
  };
  25: {
    req: { pages: WasmPageSummary[] };
    res: { pairs: string[] };
  };
  26: {
    req: {
      pages: ReadonlyArray<WasmPageSummary>;
      translations: Array<[string, string]>;
      source: Array<[string, string]>;
      guide?: string;
    };
    res: { drift: string | null };
  };
  27: {
    req: {
      panels: string;
      sfxKeys: string[];
      sfxHints: string[];
      pronounLock: string[];
      jaCues?: string[];
      chapterGlossary: string[];
      guide?: string;
      correction?: string;
    };
    res: { prompt: string };
  };
  28: {
    req: { src: Array<[string, string]>; sfx: string[]; guide: string };
    res:
      | {
          ok: true;
          systemPrompt: string;
          fastSystemPrompt: string;
          rows: WasmJvr9Row[];
          terms: Array<[string, string]>;
          directives: string[];
          batches: WasmJvr9Batch[];
        }
      | { ok: false; error: string };
  };
  29: {
    req: {
      rows: Array<{ source: string; label: string }>;
      terms: Array<[string, string]>;
      directives: string[];
    };
    res: { ok: true; prompt: string } | { ok: false; error: string };
  };
  30: {
    req: { raw: string; keys: string[] };
    res: { lines: Record<string, string> | null };
  };
  31: {
    req: {
      entries: ReadonlyArray<{ ja?: string; translation?: string }>;
      existingGlossary: string;
      limit: number;
    };
    res: { suggestions: Array<{ source: string; target: string; count: number }> };
  };
  32: {
    req:
      | { kind: 'character'; raw: unknown }
      | { kind: 'relation'; raw: unknown }
      | { kind: 'term'; raw: unknown }
      | { kind: 'structured_memory'; raw: unknown }
      | { kind: 'structured_api_lines'; raw: unknown };
    res: { result: unknown };
  };
  33: {
    req: {
      memory: unknown;
      characters?: unknown[];
      relations?: unknown[];
      lines?: unknown[];
      pageIndex: number;
    };
    res: {
      genre?: string;
      characters: unknown[];
      relations: unknown[];
      recentTurns: unknown[];
    };
  };
  34: {
    req: { indices: Array<number | null>; pageIndex?: number };
    res: { order: number[] | null };
  };
  35: {
    req: { memory?: unknown; language?: string; pageIndex?: number };
    res: { prompt: string };
  };
  36: {
    req: { box: NormalizedBox; width: number; height: number; badgeW: number; badgeH: number };
    res: { x: number; y: number };
  };
  37: {
    req: {
      guide: string;
      charA: string;
      charB: string;
      selfPronoun: string;
      otherPronoun: string;
      twoWay: boolean;
    };
    res: { guide: string };
  };
  38: {
    req:
      | {
          kind: 'parse';
          register: string;
          learnFromApi: boolean;
          charactersText: string;
          relationsText: string;
          termsText: string;
        }
      | {
          kind: 'format';
          characters: unknown[];
          relations: unknown[];
          terms: unknown[];
        };
    res: {
      valid?: boolean;
      fields?: {
        register: string;
        learnFromApi: boolean;
        characters: unknown[];
        relations: unknown[];
        terms: unknown[];
      };
      charactersText?: string;
      relationsText?: string;
      termsText?: string;
    };
  };
  39: {
    req: { raw: string };
    res: { value: unknown };
  };
  40: {
    req: { metadata: unknown; lines: Array<{ src: string; tr: string }> };
    res: { metadata: unknown };
  };
  41: {
    req: {
      sourceLang: string;
      language: string;
      panels: string;
      sfxKeys: string[];
      sfxHints: string[];
      pronounLock: string[];
      jaCues: string[];
      chapterGlossary: string[];
      guide: string;
      memoryPrompt: string;
      learnFromApi: boolean;
      entriesCount: number;
      keys: string[];
      sourceJson: string;
      hasAnnotatedImage: boolean;
      correction: string;
    };
    res: {
      baseSystemWithMetadata: string;
      system: string;
      userPayload: string;
    };
  };
  42: {
    req: {
      language: string;
      sourceLang: string;
      sfxMode?: string;
      guide: string;
      learnFromApi: boolean;
      contextEnabled: boolean;
      pages: ReadonlyArray<WasmPageSummary>;
      chapterMemory?: unknown;
      pageIndex?: number;
      chapterGlossary: string[];
      detectedRegions: ReadonlyArray<{ ja?: string; kind?: string; source: NormalizedBox }>;
    };
    res: {
      system: string;
      userPrompt: string;
    };
  };
  43: {
    req:
      | {
          kind: 'regions';
          obj: Record<string, unknown>;
          detectedRegions: ReadonlyArray<{ ja?: string; kind?: string; source: NormalizedBox }>;
          language: string;
          sourceLang: string;
          sfxKeep: boolean;
          guide?: string;
          pages: ReadonlyArray<WasmPageSummary>;
        }
      | {
          kind: 'discovery';
          obj: Record<string, unknown>;
          language: string;
          sourceLang: string;
        };
    res: {
      entries: Array<Record<string, unknown>>;
      extras?: Array<Record<string, unknown>>;
      flatSrc?: Record<string, string>;
      flatTr?: Record<string, string>;
      speakers?: Record<string, { sp?: string; to?: string }>;
      drift?: string | null;
      metadata?: unknown;
    };
  };
  44: {
    req: {
      pagesOcr: ReadonlyArray<{ page: number; lines: ReadonlyArray<string> }>;
      sourceLang: string;
      language: string;
      guide: string;
    };
    res: {
      system: string;
      userText: string;
    };
  };
}
