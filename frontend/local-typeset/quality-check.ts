import type { DialogueEntry } from '../types/domain.js';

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

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const LABEL = /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}\s.'’·-]*$/u;
const normalize = (text: string) => text.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ');
const comparable = (normalized: string) => normalized.replace(/[^\p{L}\p{M}\p{N}]/gu, '');
const excerpt = (text: string) => Array.from(text.trim().replace(/\s+/gu, ' ')).slice(0, 120).join('');

function dialogueNumbers(text: string): string[] {
  // Stick to short integers in prose. Skip separator-linked digits, codes and scaled amounts.
  if (!/\p{L}/u.test(text) || /\d{10}|\d[^\p{L}\d]+\d/u.test(text)) return [];
  if (/[-+−\p{Script=Latin}]\d|\d\p{Script=Latin}/u.test(text)) return [];
  if (/\d\s*[百千万億亿兆백천만억]|\d\s*(?:trăm|nghìn|ngàn|triệu|tỷ|hundred|thousand|million|billion)(?!\p{L})/u.test(text)) return [];
  return (text.match(/\d+/g) ?? []).map(value => value.replace(/^0+(?=\d)/, ''));
}

function changedNumber(source: string, target: string) {
  if (!/\d/.test(source) || !/\d/.test(target)) return;
  const from = dialogueNumbers(source);
  const to = dialogueNumbers(target);
  if (from.length !== to.length || from.length > 8) return;
  // Cancel matches once each, in any order. Only one unmatched pair is actionable.
  let missing: string | undefined;
  for (const value of from) {
    const index = to.indexOf(value);
    if (index >= 0) to.splice(index, 1);
    else if (missing) return;
    else missing = value;
  }
  if (!missing) return;
  // A clock hour may switch between 12- and 24-hour notation.
  if (/\d\s*[時时點点시]|\b[ap]m\b/u.test(source) && Math.abs(Number(missing) - Number(to[0])) === 12) return;
  return { source: missing, target: to[0] };
}

interface Term {
  source: string;
  target: string;
  sourceKey: string;
  hasTarget(text: string): boolean;
}

function termPattern(term: string): string {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // CJK names often touch neighboring glyphs. Latin names should not match inside another word.
  return CJK.test(term) ? escaped : `(?<![\\p{L}\\p{M}\\p{N}])${escaped}(?![\\p{L}\\p{M}\\p{N}])`;
}

function glossaryTerms(text: string): Term[] {
  const bySource = new Map<string, Term | null>();
  for (const row of text.slice(0, 24000).split(/\r?\n/)) {
    const parts = row.trim().replace(/^[-*•]\s+/u, '').split(/\s*(?:→|->|=>|=)\s*/u);
    if (parts.length !== 2) continue;
    const [source, target] = parts.map(part => part.trim());
    // Accept explicit term pairs only. Ignore prose, pronoun relationship rules, and ambiguous aliases.
    if (source.length > 80 || target.length > 80 || !LABEL.test(source) || !LABEL.test(target)) continue;
    const sourceKey = normalize(source);
    const targetKey = normalize(target);
    const targetMatcher = new RegExp(termPattern(targetKey), 'u');
    if (bySource.has(sourceKey)) {
      if (normalize(bySource.get(sourceKey)?.target ?? '') !== targetKey) bySource.set(sourceKey, null);
    } else {
      bySource.set(sourceKey, { source, target, sourceKey, hasTarget: value => value.search(targetMatcher) !== -1 });
    }
  }
  return [...bySource.values()].filter((term): term is Term => term !== null)
    .sort((a, b) => b.sourceKey.length - a.sourceKey.length).slice(0, 150);
}

/** Read-only, deterministic check of visible text and the renderer's last current fit results. */
export function checkProjectQuality(pages: readonly QualityPage[], glossary = ''): QualityReport {
  const terms = glossaryTerms(glossary);
  const termsBySource = new Map(terms.map(term => [term.sourceKey, term]));
  // The longest alternatives come first, so 凪 does not also match inside 凪子.
  const sourceMatcher = terms.length ? new RegExp(terms.map(term => termPattern(term.sourceKey)).join('|'), 'gu') : undefined;
  const report: QualityReport = { pageCount: pages.length, checkedLines: 0, pendingLayouts: 0, issues: [] };
  for (const { pageIndex, editor } of pages) {
    if (!editor) {
      report.issues.push({ kind: 'unopened', pageIndex });
      continue;
    }
    if (editor.layoutPending) report.pendingLayouts++;
    const overflow = new Set(editor.overflow);
    const uncleaned = new Set(editor.cleanupSkipped);
    for (const [lineIndex, entry] of editor.entries.entries()) {
      if (entry.visible === false) continue;
      const source = entry.ja?.trim() ?? '';
      const target = entry.translation?.trim() ?? '';
      const at = { pageIndex, lineIndex };
      if (!target) {
        if (entry.kind === 'dialogue') report.issues.push({ ...at, kind: 'missing', excerpt: excerpt(source) });
        continue;
      }
      report.checkedLines++;
      const text = excerpt(target);
      const sourceText = normalize(source);
      const targetText = normalize(target);
      // Ignore punctuation, numbers and single Latin terms (often correctly retained names).
      const unchanged = (CJK.test(source) || /\p{L}\s+\p{L}/u.test(source)) && comparable(sourceText) === comparable(targetText);
      const original = unchanged || CJK.test(target);
      if (original) {
        report.issues.push({ ...at, kind: unchanged ? 'unchanged' : 'original', excerpt: text });
      } else if (source && sourceMatcher) {
        const mentioned = new Set(Array.from(sourceText.matchAll(sourceMatcher), match => match[0]));
        for (const key of mentioned) {
          const term = termsBySource.get(key);
          if (term && !term.hasTarget(targetText)) {
            report.issues.push({ ...at, kind: 'term', term: { source: term.source, target: term.target }, excerpt: text });
          }
        }
      }
      if (!original && entry.kind === 'dialogue' && entry.fontRole !== 'sfx' && !entry.outlinedEffect) {
        const number = changedNumber(sourceText, targetText);
        if (number) report.issues.push({ ...at, kind: 'number', number, excerpt: text });
      }
      if (overflow.has(lineIndex) && !editor.layoutPending) report.issues.push({ ...at, kind: 'overflow', excerpt: text });
      if (uncleaned.has(lineIndex) && !editor.layoutPending) report.issues.push({ ...at, kind: 'uncleaned', excerpt: text });
    }
    for (const [unplacedIndex, text] of editor.unplaced.entries()) {
      if (text.trim()) report.issues.push({ kind: 'unplaced', pageIndex, unplacedIndex, excerpt: excerpt(text) });
    }
  }
  return report;
}

function sameEntryContent(a: Readonly<DialogueEntry>, b: Readonly<DialogueEntry>): boolean {
  return a.kind === b.kind && a.ja === b.ja && a.translation === b.translation &&
    (['left', 'top', 'right', 'bottom'] as const).every(key => a.source[key] === b.source[key]);
}

/** Match fit/cleanup warnings after the renderer clones, adds or reorders scene blocks. */
export function editorIssuePositions(
  entries: ReadonlyArray<Readonly<DialogueEntry>>,
  rendered: ReadonlyArray<Readonly<DialogueEntry>>,
  oneBased: readonly number[] = [],
): number[] {
  const positions = new Set<number>();
  for (const position of oneBased) {
    const item = rendered[position - 1];
    if (!item) continue;
    let index = entries.indexOf(item);
    if (index < 0 && item.id) index = entries.findIndex(entry => entry.id === item.id);
    if (index < 0) {
      const matches = entries.flatMap((entry, i) => sameEntryContent(entry, item) ? [i] : []);
      if (matches.length === 1) index = matches[0];
    }
    if (index >= 0) positions.add(index);
  }
  return [...positions];
}

export function hasVisibleTranslation(entries: PageQualitySnapshot['entries']): boolean {
  return entries.some(entry => entry.visible !== false && Boolean(entry.translation?.trim()));
}
