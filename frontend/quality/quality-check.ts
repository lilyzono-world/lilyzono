import type { DialogueEntry, PageState } from '../types/domain.js';
import { QualityJsonOp, type WasmPositionEntry } from '../types/wasm-quality.js';
import { pageJson, requireEditorCore } from '../core/wasm.js';

export interface PageQualitySnapshot {
  readonly entries: ReadonlyArray<Readonly<DialogueEntry>>;
  readonly unplaced: readonly string[];
  /** Zero-based positions in the editor, not the renderer's one-based positions. */
  readonly overflow: readonly number[];
  readonly cleanupSkipped: readonly number[];
  readonly layoutPending: boolean;
}

export interface QualityPage {
  readonly pageIndex: number;
  /** Undefined for a page still showing only the uploaded image. */
  readonly editor?: PageQualitySnapshot;
}

type QualityIssueKind = 'unopened' | 'missing' | 'unchanged' | 'original' | 'term' | 'number' | 'overflow' | 'uncleaned' | 'unplaced';

export type QualityIssue = {
  pageIndex: number;
  lineIndex?: number;
  unplacedIndex?: number;
  excerpt?: string;
} & (
  | { kind: Exclude<QualityIssueKind, 'term' | 'number'> }
  | { kind: 'term'; term: { source: string; target: string } }
  | { kind: 'number'; number: { source: string; target: string } }
);

export interface QualityReport {
  pageCount: number;
  checkedLines: number;
  pendingLayouts: number;
  issues: QualityIssue[];
}

function serializePositionEntry(entry: Readonly<DialogueEntry>): WasmPositionEntry {
  return {
    id: entry.id,
    kind: entry.kind,
    ja: entry.ja,
    translation: entry.translation,
    source: entry.source
      ? [entry.source.left, entry.source.top, entry.source.right, entry.source.bottom]
      : null,
  };
}

/** Read-only, deterministic check of visible text and the renderer's last current fit results. */
export function checkProjectQuality(pages: readonly QualityPage[], glossary = ''): QualityReport {
  return pageJson(requireEditorCore(), QualityJsonOp.CHECK_PROJECT, {
    pages: pages.map(({ pageIndex, editor }) => ({
      pageIndex,
      ...(editor
        ? {
            editor: {
              entries: editor.entries.map(entry => ({
                kind: entry.kind,
                ja: entry.ja,
                translation: entry.translation,
                visible: entry.visible !== false,
                fontRole: entry.fontRole,
                outlinedEffect: Boolean(entry.outlinedEffect),
              })),
              unplaced: [...editor.unplaced],
              overflow: [...editor.overflow],
              cleanupSkipped: [...editor.cleanupSkipped],
              layoutPending: Boolean(editor.layoutPending),
            },
          }
        : {}),
    })),
    glossary,
  });
}

/** Match fit/cleanup warnings after the renderer clones, adds or reorders scene blocks. */
export function editorIssuePositions(
  entries: ReadonlyArray<Readonly<DialogueEntry>>,
  rendered: ReadonlyArray<Readonly<DialogueEntry>>,
  oneBased: readonly number[] = [],
): number[] {
  return pageJson(requireEditorCore(), QualityJsonOp.EDITOR_ISSUE_POSITIONS, {
    entries: entries.map(serializePositionEntry),
    rendered: rendered.map(item => (item ? serializePositionEntry(item) : null)),
    refMatches: rendered.map(item => {
      if (!item) return null;
      const index = entries.indexOf(item);
      return index >= 0 ? index : null;
    }),
    oneBased: [...oneBased],
  });
}

export function freeTextOcrFlags(entries: PageQualitySnapshot['entries']): boolean[] {
  return pageJson(requireEditorCore(), QualityJsonOp.REVIEW_FREE_TEXT_OCR, {
    entries: entries.map(({ kind, ja, manual }) => ({ kind, ja, manual })),
  });
}

export function hasVisibleTranslation(entries: PageQualitySnapshot['entries']): boolean {
  return pageJson(requireEditorCore(), QualityJsonOp.HAS_VISIBLE_TRANSLATION, {
    entries: entries.map(entry => ({
      visible: entry.visible !== false,
      translation: entry.translation,
    })),
  });
}

export type LayoutSettings = Pick<PageState, 'readingOrder' | 'sfxMode' | 'sourceLang'>;

export function matchesLayoutSettings(page: LayoutSettings, current: LayoutSettings): boolean {
  return (page.readingOrder ?? 'rtl') === (current.readingOrder ?? 'rtl') &&
    (page.sfxMode ?? 'remove') === (current.sfxMode ?? 'remove') &&
    (page.sourceLang ?? 'ja') === (current.sourceLang ?? 'ja');
}

export function completedStages(page: PageState, current: LayoutSettings): NonNullable<PageState['completedStages']> {
  // Hand-lettered pages have no automatic layout settings to invalidate.
  if (!page.manual && !matchesLayoutSettings(page, current)) return [];
  return pageJson(requireEditorCore(), QualityJsonOp.COMPLETED_STAGES, {
    stages: page.completedStages ?? [], mode: page.cleanupMode, ocr: page.ocr, script: page.script,
    entries: page.entries.map(({ translation }) => ({ translation })),
  });
}
