import type { DialogueKind, OcrEvidenceRead } from './domain.js';

export interface TranslationCoreExports {}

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
      pages: WasmPageSummary[];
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
}
