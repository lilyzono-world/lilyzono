import { getUiLanguage } from '../i18n.js';
import {
  checkProjectQuality, editorIssuePositions, hasVisibleTranslation, type QualityIssue, type QualityReport,
} from '../local-typeset/quality-check.js';
import type { PageState } from '../types/domain.js';

/** Exported reader states use sparse chapter indices, and renderer warnings are one-based. */
export function checkReaderPages(pages: readonly PageState[], guide: string): QualityReport {
  return checkProjectQuality(pages.map((page, i) => {
    const { entries, unplaced = [], cleanupSkipped, overflow } = page;
    return {
      pageIndex: page.index ?? i,
      editor: {
        entries, unplaced,
        overflow: editorIssuePositions(entries, entries, overflow),
        cleanupSkipped: editorIssuePositions(entries, entries, cleanupSkipped),
        layoutPending: overflow === undefined && hasVisibleTranslation(entries),
      },
    };
  }), guide);
}

export function describeReaderIssue(issue: QualityIssue): string {
  const en = getUiLanguage() === 'en';
  switch (issue.kind) {
    case 'missing': return en ? 'Missing translation' : 'Chưa có bản dịch';
    case 'unchanged': return en ? 'Translation matches the source' : 'Bản dịch trùng nguyên văn';
    case 'original': return en ? 'Source characters remain' : 'Còn ký tự gốc';
    case 'term': return en ? `Check glossary: ${issue.term.source} → ${issue.term.target}` : `Kiểm tra sổ tay: ${issue.term.source} → ${issue.term.target}`;
    case 'number': return en ? `Check number: ${issue.number.source} → ${issue.number.target}` : `Kiểm tra số: ${issue.number.source} → ${issue.number.target}`;
    case 'overflow': return en ? 'Text does not fit the box' : 'Chữ tràn khung';
    case 'uncleaned': return en ? 'Original lettering not cleared' : 'Chưa xóa được chữ gốc';
    case 'unplaced': return en ? 'Line has no box' : 'Câu chưa gán vào khung';
    case 'unopened': return en ? 'Original only' : 'Chỉ có bản gốc';
  }
}
