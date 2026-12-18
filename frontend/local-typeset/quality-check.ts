import type { DialogueEntry } from '../types/domain.js';
import { CleanupJsonOp } from '../types/wasm-cleanup.js';
import { pageJson, requireEditorCore } from './wasm.js';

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

export type QualityIssueKind = 'unopened' | 'missing' | 'unchanged' | 'original' | 'term' | 'number' | 'overflow' | 'uncleaned' | 'unplaced';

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

const serializeEntry = (entry: Readonly<DialogueEntry>) => ({
  id: entry.id,
  kind: entry.kind,
  ja: entry.ja,
  translation: entry.translation,
  source: entry.source,
  visible: entry.visible,
  fontRole: entry.fontRole,
  outlinedEffect: entry.outlinedEffect,
});

/** Read-only, deterministic check of visible text and the renderer's last current fit results. */
export function checkProjectQuality(pages: readonly QualityPage[], glossary = ''): QualityReport {
  const payloadPages: QualityPage[] = pages.map(page => ({
    pageIndex: page.pageIndex,
    editor: page.editor
      ? {
          entries: page.editor.entries.map(serializeEntry) as unknown as ReadonlyArray<Readonly<DialogueEntry>>,
          unplaced: page.editor.unplaced,
          overflow: page.editor.overflow,
          cleanupSkipped: page.editor.cleanupSkipped,
          layoutPending: page.editor.layoutPending,
        }
      : undefined,
  }));
  return pageJson(requireEditorCore(), CleanupJsonOp.CHECK_PROJECT_QUALITY, {
    pages: payloadPages,
    glossary,
  });
}

/** Match fit/cleanup warnings after the renderer clones, adds or reorders scene blocks. */
export function editorIssuePositions(
  entries: ReadonlyArray<Readonly<DialogueEntry>>,
  rendered: ReadonlyArray<Readonly<DialogueEntry>>,
  oneBased: readonly number[] = [],
): number[] {
  if (!oneBased.length) return [];
  return pageJson(requireEditorCore(), CleanupJsonOp.EDITOR_ISSUE_POSITIONS, {
    entries: entries.map(serializeEntry),
    rendered: rendered.map(serializeEntry),
    refMatches: rendered.map(item => entries.indexOf(item)),
    oneBased,
  });
}

export function hasVisibleTranslation(entries: PageQualitySnapshot['entries']): boolean {
  if (!entries.length) return false;
  return pageJson(requireEditorCore(), CleanupJsonOp.HAS_VISIBLE_TRANSLATION, {
    entries: entries.map(entry => ({ visible: entry.visible, translation: entry.translation })),
  });
}
