import type { NormalizedBox } from './domain.js';
export const TranslationJsonOp = {
  PAGE_CONTEXT: 20,
  PAGE_REPLY: 21,
  JVR_JA_PRONOUN_CUES: 22,
  JVR_SFX_HINTS: 23,
  JVR_PRONOUN_LOCK: 25,
  JVR_PRONOUN_DRIFT: 26,
  JVR_PAGE_PLAN: 28,
  JVR_PAGE_PROMPT: 29,
  JVR_PAGE_REPLY: 30,
  PRONOUN_PARSE: 32,
  PRONOUN_MERGE_MEMORY: 33,
  PRONOUN_PREV_PAGES: 34,
  PRONOUN_FORMAT_PROMPT: 35,
  PRONOUN_SOM_BADGE: 36,
  API_EXTRACT_JSON: 39,
  API_BUILD_TRANSLATE_PROMPT: 41,
  API_BUILD_VISION_PROMPTS: 42,
  API_NORMALIZE_VISION: 43,
  API_GEMINI_REPLY: 44,
  API_CLAUDE_REPLY: 45,
  SERIES_RECALL: 46,
  SERIES_REMEMBER: 47,
  SERIES_FORGET: 48,
} as const;

export type TranslationJsonOpCode =
  (typeof TranslationJsonOp)[keyof typeof TranslationJsonOp];

/** A line kept for a series. Written and read by crates/translation-core/src/series_memory.rs. */
export interface KeptLine {
  source: string;
  language: string;
  translations: string[];
}

export interface MemoryLine {
  source: string;
  translation: string;
  language: string;
}

export interface WasmPageSummary {
  entries: ReadonlyArray<{ ja?: string; translation?: string }>;
}

export interface WasmPageTurn {
  source: Record<string, string>;
  translations: Record<string, string>;
  /** `source` and `translations` as JSON text. */
  input: string;
  output: string;
}

export interface WasmPageContext {
  source: Record<string, string>;
  sfxKeys: string[];
  panels: string;
  chapterGlossary: string[];
  turns: WasmPageTurn[];
}

export interface WasmPageReply {
  lines: Record<string, string> | null;
  /** Lines that pass only after their loops were removed. */
  repaired: Record<string, string> | null;
  repeatsPrevious: boolean;
  wrongLanguage: boolean;
}

interface WasmJvrRow {
  key: string;
  source: string;
  speaker: string;
  label: string;
}

export interface WasmJvrAttempt {
  systemPrompt: string;
  think: boolean;
  temperature: number;
  maxTokens: number;
  /** Ask for this instead of one reply where several can be written side by side. */
  drafts: { count: number; temperature: number } | null;
}

interface WasmJvrPlan {
  think: boolean;
  scene: boolean;
  /** How to ask for a block, in turn, until a reply is complete. */
  attempts: WasmJvrAttempt[];
  rows: WasmJvrRow[];
  names: Array<[string, string]>;
  directives: string[];
  /** Bubbles of the pages before with their translation, oldest first. */
  earlier: Array<{ source: string; text: string; speaker: string }>;
  batches: Array<{ start: number; end: number }>;
}

export interface TranslationJsonContract {
  20: {
    req: {
      entries: ReadonlyArray<{ ja: string; kind?: string; panel?: NormalizedBox }>;
      pages: ReadonlyArray<WasmPageSummary>;
      sourceLang: string;
    };
    res: WasmPageContext;
  };
  21: {
    req: {
      reply: string;
      source: Record<string, string>;
      sourceLang: string;
      strict: boolean;
      repair: boolean;
      previous?: WasmPageTurn;
    };
    res: WasmPageReply;
  };
  22: {
    req: { source: Array<[string, string]> };
    res: { cues: string[] };
  };
  23: {
    req: { source: Array<[string, string]>; sfxKeys: string[] };
    res: { hints: string[] };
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
  28: {
    req: {
      entries: ReadonlyArray<{ ja: string; kind?: string; panel?: NormalizedBox }>;
      pages: WasmPageSummary[];
      guide: string;
      think: boolean;
      scene: boolean;
      /** Who speaks to whom in lines translated before, by the bubble and its translation. */
      speakers: Record<string, string>;
    };
    res: { ok: true; plan: WasmJvrPlan } | { ok: false; error: string };
  };
  29: {
    req: { plan: WasmJvrPlan; start: number; end: number; done: Record<string, string>; speakers: Record<string, string> };
    res: { ok: true; prompt: string } | { ok: false; error: string };
  };
  30: {
    req: { plan: WasmJvrPlan; start: number; end: number; raws: string[] };
    res: WasmPageReply & { speakers: Record<string, string> };
  };
  32: {
    req: { kind: 'structured_api_lines'; raw: unknown };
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
  39: {
    req: { raw: string };
    res: { value: unknown };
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
      entriesCount: number;
      keys: string[];
      sourceJson: string;
      hasAnnotatedImage: boolean;
      correction: string;
    };
    res: {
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
      pages: ReadonlyArray<WasmPageSummary>;
      chapterMemory?: unknown;
      pageIndex?: number;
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
    req: { response: unknown; probe: boolean };
    res: { value: unknown } | { error: 'empty' | 'invalid' } | { error: 'stopped'; reason: string };
  };
  45: {
    req: { response: unknown };
    res: { value: unknown } | { error: 'stopped'; reason: string };
  };
  46: {
    req: { memory: readonly KeptLine[]; lines: MemoryLine[] };
    /** `translation` was used before for the original of `lines[line]`. */
    res: Array<{ line: number; translation: string }>;
  };
  47: {
    req: { memory: readonly KeptLine[]; lines: MemoryLine[] };
    res: { memory: KeptLine[]; count: number };
  };
  48: {
    req: { memory: readonly KeptLine[]; lines: MemoryLine[] };
    res: KeptLine[];
  };
}
