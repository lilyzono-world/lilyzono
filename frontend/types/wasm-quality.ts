import type { PageState } from './domain.js';
import type { QualityReport } from '../local-typeset/quality-check.js';

export const QualityJsonOp = {
  CHECK_PROJECT: 60,
  EDITOR_ISSUE_POSITIONS: 61,
  HAS_VISIBLE_TRANSLATION: 62,
  REVIEW_FREE_TEXT_OCR: 63,
  COMPLETED_STAGES: 64,
  READ_GLOSSARY: 75,
  FIND_TEXT: 76,
  REPLACE_TEXT: 77,
} as const;

export type QualityJsonOpCode = (typeof QualityJsonOp)[keyof typeof QualityJsonOp];

interface WasmQualityEntry {
  kind?: string;
  ja?: string;
  translation?: string;
  visible?: boolean;
  fontRole?: string;
  outlinedEffect?: boolean;
}

interface WasmQualitySnapshot {
  entries: WasmQualityEntry[];
  unplaced: string[];
  overflow: number[];
  cleanupSkipped: number[];
  layoutPending: boolean;
}

interface WasmQualityPage {
  pageIndex: number;
  editor?: WasmQualitySnapshot;
}

export interface WasmPositionEntry {
  id?: string;
  kind?: string;
  ja?: string;
  translation?: string;
  source?: [number, number, number, number] | null;
}

interface WasmVisibleEntry {
  visible?: boolean;
  translation?: string;
}

export interface TextSearch {
  text: string;
  matchCase: boolean;
  wholeWord: boolean;
}

/** One match in `lines[line]`. Positions count UTF-16 units, like a textarea's selection. */
export interface TextMatch {
  line: number;
  start: number;
  end: number;
  before: string;
  text: string;
  after: string;
}

export interface QualityJsonContract {
  60: {
    req: {
      pages: WasmQualityPage[];
      glossary: string;
    };
    res: QualityReport;
  };
  61: {
    req: {
      entries: WasmPositionEntry[];
      rendered: Array<WasmPositionEntry | null>;
      refMatches: Array<number | null>;
      oneBased: number[];
    };
    res: number[];
  };
  62: {
    req: {
      entries: WasmVisibleEntry[];
    };
    res: boolean;
  };
  63: {
    req: { entries: Array<{ kind: string; ja: string; manual?: boolean }> };
    res: boolean[];
  };
  64: {
    req: {
      stages: NonNullable<PageState['completedStages']>;
      mode?: PageState['cleanupMode'];
      ocr?: boolean;
      script?: boolean;
      entries: Array<{ translation: string }>;
    };
    res: NonNullable<PageState['completedStages']>;
  };
  75: {
    req: { text: string };
    res: { terms: Array<[string, string]>; ignored: number[] };
  };
  76: {
    req: { search: TextSearch; lines: string[] };
    res: TextMatch[];
  };
  77: {
    /** `start` replaces only the match at that position of a line. */
    req: { search: TextSearch; lines: string[]; replacement: string; start?: number };
    res: Array<{ line: number; text: string; count: number }>;
  };
}
