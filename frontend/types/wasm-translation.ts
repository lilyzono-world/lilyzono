import type { DetectedLayoutEntry, DialogueKind, NormalizedBox, OcrEvidenceRead, PixelBox } from './domain.js';
import type { WasmBool, WasmPtr } from './wasm.js';

export type WasmDetectionTuple = [number, number, number, number, number, number];

export interface TranslationCoreExports {
  ocr_token_log_confidence(best: number): number;
  ocr_rgba_input(len: number): WasmPtr;
  ocr_mask_input(len: number): WasmPtr;
  ocr_dict_input(len: number): WasmPtr;
  ocr_f32_input(len: number): WasmPtr;
  ocr_f32_output_ptr(): WasmPtr;
  ocr_u8_output_ptr(): WasmPtr;
  ocr_i32_output_ptr(): WasmPtr;
  ocr_i32_output_len(): number;
  ocr_cjk_invert_flag(): WasmBool;
  ocr_last_confidence(): number;
  ocr_cjk_split_lines(width: number, height: number, is_zh: boolean | number): number;
  ocr_cjk_build_tensor(width: number, height: number, invert: boolean | number): number;
  ocr_cjk_ctc_decode(time_steps: number, num_classes: number): number;
  ocr_scene_reset(width: number): void;
  ocr_scene_best_token(previous: number, repeated: number, cap: number): number;
  ocr_scene_image_input(has_alpha: boolean | number, inverse: boolean | number): number;
  ocr_manga_invert_light_ink(): void;
  ocr_manga_compose_outlined(width: number, height: number, margin: number): number;
  ocr_manga_compose_masked(width: number, height: number, margin: number, light_ink: boolean | number): number;
  ocr_manga_clear_unmasked(): void;
}

export const TranslationJsonOp = {
  JVR_LINE: 10,
  JVR_PAGE_REPETITION: 11,
  JVR_JA_PRONOUN_CUES: 12,
  JVR_SFX_HINTS: 13,
  JVR_PRONOUN_REGISTERS: 14,
  JVR_PRONOUN_LOCK: 15,
  JVR_PRONOUN_DRIFT: 16,
  JVR_SYSTEM_PROMPT: 17,
  JAPANESE_EVIDENCE: 18,
  JVR9_PLAN: 19,
  JVR9_BUILD_PROMPT: 20,
  JVR9_PARSE_NUMBERED: 21,
  GLOSSARY_EXTRACT: 22,
  SFX_DETECTIONS: 23,
  COMIC_LAYOUT: 24,
  OCR_HELPERS: 25,
  PRONOUN_PARSE: 26,
  PRONOUN_MERGE_MEMORY: 27,
  PRONOUN_PREV_PAGES: 28,
  PRONOUN_FORMAT_PROMPT: 29,
  PRONOUN_SOM_BADGE: 30,
  PRONOUN_APPEND_GUIDE: 31,
  SERIES_MEMORY_FIELDS: 32,
  API_EXTRACT_JSON: 33,
  API_EVIDENCED_METADATA: 34,
  API_BUILD_TRANSLATE_PROMPT: 35,
  API_BUILD_VISION_PROMPTS: 36,
  API_NORMALIZE_VISION: 37,
  API_CHAPTER_PRONOUN_ANALYSIS: 38,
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
  10: {
    req:
      | { op: 'clean'; text: string }
      | { op: 'repair'; text: string; ja_source?: string }
      | { op: 'repetition'; text: string; ja_source?: string }
      | { op: 'english'; text: string }
      | { op: 'romaji_dialogue'; text: string }
      | { op: 'romaji_sfx'; text: string };
    res: { text?: string; matched?: boolean };
  };
  11: {
    req: { translations: Array<[string, string]>; source: Array<[string, string]> };
    res: { defect: boolean };
  };
  12: {
    req: { source: Array<[string, string]> };
    res: { cues: string[] };
  };
  13: {
    req: { source: Array<[string, string]>; sfxKeys: string[] };
    res: { hints: string[] };
  };
  14: {
    req: { lines: string[] };
    res: { registers: string[] };
  };
  15: {
    req: { pages: WasmPageSummary[] };
    res: { pairs: string[] };
  };
  16: {
    req: {
      pages: ReadonlyArray<WasmPageSummary>;
      translations: Array<[string, string]>;
      source: Array<[string, string]>;
      guide?: string;
    };
    res: { drift: string | null };
  };
  17: {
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
  18: {
    req:
      | { kind: 'phrase'; reads: ReadonlyArray<OcrEvidenceRead> }
      | { kind: 'block'; reads: ReadonlyArray<OcrEvidenceRead>; score: number }
      | {
          kind: 'scene';
          reads: ReadonlyArray<OcrEvidenceRead>;
          japanesePage?: boolean;
          support?: number;
          matched?: boolean;
          isolatedEffect?: boolean;
          sfx?: boolean;
        }
      | {
          kind: 'confirmed';
          reads: ReadonlyArray<OcrEvidenceRead>;
          dialogueKind: DialogueKind;
          separated?: boolean;
          japanesePage?: boolean;
          detected?: boolean;
          inBalloon?: boolean;
        }
      | {
          kind: 'outlined';
          reads: ReadonlyArray<OcrEvidenceRead>;
          isolated: OcrEvidenceRead;
          contrast: OcrEvidenceRead;
        }
      | { kind: 'white'; reads: ReadonlyArray<OcrEvidenceRead> }
      | { kind: 'numeric'; reads: ReadonlyArray<OcrEvidenceRead> };
    res: { confirmed: boolean };
  };
  19: {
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
  20: {
    req: {
      rows: Array<{ source: string; label: string }>;
      terms: Array<[string, string]>;
      directives: string[];
    };
    res: { ok: true; prompt: string } | { ok: false; error: string };
  };
  21: {
    req: { raw: string; keys: string[] };
    res: { lines: Record<string, string> | null };
  };
  22: {
    req: {
      entries: ReadonlyArray<{ ja?: string; translation?: string }>;
      existingGlossary: string;
      limit: number;
    };
    res: { suggestions: Array<{ source: string; target: string; count: number }> };
  };
  23: {
    req:
      | { kind: 'uncertain'; views: ReadonlyArray<ReadonlyArray<WasmDetectionTuple>>; accepted: ReadonlyArray<WasmDetectionTuple> }
      | { kind: 'confirmed_zoom'; proposal: WasmDetectionTuple; enlarged: ReadonlyArray<WasmDetectionTuple> }
      | { kind: 'supplemental'; primary: ReadonlyArray<WasmDetectionTuple>; tiles: ReadonlyArray<ReadonlyArray<WasmDetectionTuple>>; cleanup?: boolean };
    res: { boxes?: WasmDetectionTuple[]; box?: WasmDetectionTuple | null };
  };
  24: {
    req:
      | { kind: 'offsets'; length: number; tileSize: number }
      | { kind: 'filter_slice'; boxes: ReadonlyArray<WasmDetectionTuple>; sliceLeft: number; sliceWidth: number; imageWidth: number }
      | { kind: 'filter_tile'; boxes: ReadonlyArray<WasmDetectionTuple>; x: number; y: number; width: number; height: number; imageWidth: number; imageHeight: number }
      | { kind: 'weak_crops'; primary: ReadonlyArray<WasmDetectionTuple>; all: ReadonlyArray<WasmDetectionTuple>; imageWidth: number; imageHeight: number }
      | { kind: 'zoom_box'; proposal: WasmDetectionTuple; imageWidth: number; imageHeight: number }
      | {
          kind: 'build_entries';
          regions: ReadonlyArray<WasmDetectionTuple>;
          balloons: ReadonlyArray<WasmDetectionTuple>;
          rooms: ReadonlyArray<NormalizedBox>;
          panels: ReadonlyArray<PixelBox | null>;
          imageWidth: number;
          imageHeight: number;
        };
    res: {
      offsets?: number[];
      boxes?: WasmDetectionTuple[];
      crops?: Array<{ proposal: WasmDetectionTuple; crop: PixelBox }>;
      x?: number;
      y?: number;
      width?: number;
      height?: number;
      entries?: DetectedLayoutEntry[];
    };
  };
  25: {
    req:
      | { kind: 'parse_dict'; raw: string }
      | { kind: 'cjk_auto_sample'; regions: Array<{ dialogue: boolean; area: number }> }
      | { kind: 'manga_finish'; text: string; logConfidence: number; tokenCount: number }
      | { kind: 'manga_crop_layout'; w: number; h: number; scale: number; padding: number }
      | { kind: 'manga_margins'; w: number; h: number }
      | {
          kind: 'japanese_page_simple';
          detector: string | null;
          cpuOnly: boolean;
          liveTab: boolean;
          sourceLang: string;
          rtl: boolean;
          recognize: boolean;
          reviewStartedAt: number | null;
          sfxMode: string;
        }
      | { kind: 'japanese_page_merge'; texts: string[]; isFreeText: boolean[]; extra: string[] };
    res: {
      dict?: string[];
      indices?: number[];
      text?: string;
      confidence?: number;
      layout?: [number, number, number, number] | null;
      maskedMargin?: number;
      regionPadding?: number;
      simple?: boolean;
      merged?: string[];
    };
  };
  26: {
    req:
      | { kind: 'character'; raw: unknown }
      | { kind: 'relation'; raw: unknown }
      | { kind: 'term'; raw: unknown }
      | { kind: 'structured_memory'; raw: unknown }
      | { kind: 'structured_api_lines'; raw: unknown };
    res: { result: unknown };
  };
  27: {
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
  28: {
    req: { indices: Array<number | null>; pageIndex?: number };
    res: { order: number[] | null };
  };
  29: {
    req: { memory?: unknown; language?: string; pageIndex?: number };
    res: { prompt: string };
  };
  30: {
    req: { box: NormalizedBox; width: number; height: number; badgeW: number; badgeH: number };
    res: { x: number; y: number };
  };
  31: {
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
  32: {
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
  33: {
    req: { raw: string };
    res: { value: unknown };
  };
  34: {
    req: { metadata: unknown; lines: Array<{ src: string; tr: string }> };
    res: { metadata: unknown };
  };
  35: {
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
  36: {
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
  37: {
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
  38: {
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
