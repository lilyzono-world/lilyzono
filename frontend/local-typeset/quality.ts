import { findGlossaryPresetByName, loadGlossaryPresets } from '../editor/glossary-presets.js';
import { editorState } from '../editor/state.js';
import { getWorkbenchSelection, showWorkbenchResults } from '../editor/workbench.js';
import { getUiLanguage, onUiLanguageChange } from '../i18n.js';
import { getActiveSeries } from '../translation/series-memory.js';
import { maybeById } from '../types/dom.js';
import { checkProjectQuality, type QualityIssue, type QualityPage, type QualityReport } from './quality-check.js';
import { loadSeriesStyle, normalizeSeriesStyleName, saveSeriesStyle, SERIES_STYLE_NAME_LIMIT } from './quality-presets.js';
import { getPageEditor, type PageEditorHandle } from './session.js';
import { editorCore, loadedEditorCore } from './wasm.js';

const local = (vi: string, en: string) => getUiLanguage() === 'en' ? en : vi;
const RESULT_IDS = ['local-typeset', 'manual-typeset'] as const;
const ISSUE_WINDOW = 24;
const EXPORT_CONTROL = [
  '#local-typeset-exports [data-format]:not([data-format="lzp"])',
  '#manual-typeset-exports [data-format]:not([data-format="lzp"])',
  '.canvas-results button[data-ga-button="page_export_png"]',
  '.canvas-results button[data-ga-button="page_export_psd"]',
].join(', ');

interface StudioQualityPage extends QualityPage {
  file: File;
  container?: HTMLElement;
  article?: HTMLElement;
  handle?: PageEditorHandle;
}

function studioPages(files: readonly File[], withSnapshot = true): StudioQualityPage[] {
  const pages = files.map((file, pageIndex): StudioQualityPage => ({ pageIndex, file }));
  // Prefer the active result tree, but don't lose edits on other pages in the manual tree.
  const groups = RESULT_IDS.map(id => ({
    container: maybeById(`${id}-results`),
    toolbar: maybeById(`${id}-exports`),
  })).sort((a, b) => Number(isActive(b.toolbar)) - Number(isActive(a.toolbar)));
  for (const { container } of groups) {
    if (!container) continue;
    for (const article of Array.from(container.children) as HTMLElement[]) {
      const handle = getPageEditor(article);
      if (!handle) continue;
      const slot = pages[handle.index];
      if (slot?.file === handle.file && !slot.handle) {
        Object.assign(slot, {
          article,
          container,
          handle,
          ...(withSnapshot ? { editor: handle.getQualitySnapshot() } : {}),
        });
      }
    }
  }
  return pages;
}

function isActive(toolbar: HTMLElement | null): boolean {
  return Boolean(toolbar && !toolbar.hidden && !toolbar.classList?.contains?.('inactive-export'));
}

function activeGlossary(series: string): string {
  const guide = maybeById<HTMLTextAreaElement>(`${editorState.translationMode}-guide`)?.value?.trim();
  if (guide) return guide;
  const selected = maybeById<HTMLSelectElement>('glossary-preset-select')?.value;
  const preset = selected ? loadGlossaryPresets().find(item => item.id === selected) : undefined;
  return preset?.content ?? findGlossaryPresetByName(series)?.content ?? '';
}

function issueTip(issue: QualityIssue): string {
  switch (issue.kind) {
    case 'unopened': return local('Trang chỉ có ảnh gốc. Kiểm tra và quét hoặc dịch thoại nếu cần.', 'Only the original image is open. Check the page and detect or translate dialogue if needed.');
    case 'missing': return local('Chưa có bản dịch. Nhập lời thoại hoặc ẩn khung nếu cố ý để trống.', 'No translation. Enter text or hide the box if it is intentionally blank.');
    case 'unchanged': return local('Bản dịch có vẻ trùng với bản gốc. Hãy kiểm tra lại câu này.', 'This line looks unchanged from the source. Review the translation.');
    case 'original': return local('Còn ký tự Nhật, Hàn hoặc Hán. Kiểm tra xem có cần dịch không.', 'Japanese, Korean, or Han characters remain. Check whether they should be translated.');
    case 'term': return local(`Sổ tay dùng “${issue.term.target}” cho “${issue.term.source}”. Kiểm tra cách gọi.`, `The glossary uses “${issue.term.target}” for “${issue.term.source}”. Check this wording.`);
    case 'number': return local(`Kiểm tra số: bản gốc ghi ${issue.number.source}, bản dịch ghi ${issue.number.target}.`, `Check the number: ${issue.number.source} in the source, ${issue.number.target} in the translation.`);
    case 'overflow': return local('Chữ không vừa khung. Thử cỡ chữ Auto, mở rộng khung hoặc rút ngắn câu.', 'Text does not fit. Try Auto size, widen the box, or shorten the line.');
    case 'uncleaned': return local('Bản xem trước còn giữ chữ gốc ở vùng này. Kiểm tra mặt nạ hoặc lớp nền sạch.', 'The preview kept the original text here. Check the cleanup mask or the clean layer.');
    case 'unplaced': return local('Câu chưa được gán vào khung. Mở danh sách câu chưa gán để đặt câu vào trang.', 'This script line has no box. Open the unassigned lines list to place it.');
  }
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  return el;
}

function button(analytics: string, className = 'btn btn-ghost btn-sm'): HTMLButtonElement {
  const el = element('button', className);
  el.type = 'button';
  el.dataset.gaButton = analytics;
  return el;
}

let exportAdvisory: (() => void) | undefined;

/** Optional hook for custom artwork export flows. Never cancels or delays the export. */
export function warnStudioQualityBeforeExport(): void {
  exportAdvisory?.();
}

export function setupQualityTools(): void {
  const body = maybeById('dock-layers-panel')?.parentElement;
  const dock = body?.parentElement;
  if (!body || !dock || maybeById('studio-quality-tools')) return;

  // Outside the Layers tree: Workbench replaces that tree when choosing pages or tabs.
  const tools = element('section', 'studio-quality-tools');
  tools.id = 'studio-quality-tools';
  const bar = element('div', 'studio-quality-bar');
  const toggle = button('studio_quality_open');
  toggle.id = 'studio-quality-open';
  toggle.setAttribute('aria-controls', 'studio-quality-panel');
  toggle.setAttribute('aria-expanded', 'false');
  tools.setAttribute('aria-labelledby', toggle.id);
  const summary = element('p', 'studio-quality-summary');
  summary.id = 'studio-quality-status';
  summary.setAttribute('role', 'status');
  summary.setAttribute('aria-live', 'polite');
  bar.append(toggle, summary);
  const panel = element('div', 'studio-quality-panel');
  panel.id = 'studio-quality-panel';
  panel.hidden = true;

  const presetTools = element('details', 'studio-quality-presets');
  presetTools.id = 'studio-series-style';
  const presetTitle = element('summary');
  presetTitle.dataset.gaButton = 'studio_style_toggle';
  const styleHelp = element('p', 'studio-quality-hint');
  const seriesLabel = element('label', 'studio-quality-series');
  const seriesText = element('span');
  const series = element('input');
  series.type = 'text';
  series.autocomplete = 'off';
  series.maxLength = SERIES_STYLE_NAME_LIMIT;
  series.id = 'studio-style-series';
  seriesLabel.append(seriesText, series);
  const styleActions = element('div', 'studio-quality-actions');
  const save = button('studio_style_capture');
  save.id = 'studio-style-capture';
  const apply = button('studio_style_apply');
  apply.id = 'studio-style-apply';
  styleActions.append(save, apply);
  const presetStatus = element('p', 'studio-quality-summary');
  presetStatus.setAttribute('role', 'status');
  presetTools.append(presetTitle, styleHelp, seriesLabel, styleActions, presetStatus);

  const actions = element('div', 'studio-quality-actions');
  const scan = button('studio_quality_scan');
  scan.id = 'studio-quality-scan';
  actions.append(scan);
  const hint = element('p', 'studio-quality-hint');
  const issueList = element('ol', 'studio-quality-list');
  issueList.id = 'studio-quality-issues';
  const pager = element('div', 'studio-quality-actions');
  const previous = button('studio_quality_prev');
  const next = button('studio_quality_next');
  const range = element('span');
  range.setAttribute('aria-live', 'polite');
  pager.append(previous, range, next);
  panel.append(actions, presetTools, hint, issueList, pager);
  tools.append(bar, panel);
  dock.insertBefore(tools, body);

  let last: { pages: StudioQualityPage[]; report: QualityReport } | undefined;
  let offset = 0;
  let scanGeneration = 0;
  let notice: (() => string) | undefined;
  let styleNotice: (() => string) | undefined;
  const getSeries = () => normalizeSeriesStyleName(series.value ?? '') || normalizeSeriesStyleName(getActiveSeries());

  function updateSeriesHint(): void {
    series.placeholder = getActiveSeries() || local('Nhập tên bộ truyện', 'Type a series name');
  }

  function selectIssue(page: StudioQualityPage, issue: QualityIssue): void {
    if (editorState.processing) {
      notice = () => local('Đợi Studio xử lý xong rồi mở vùng này.', 'Wait for Studio to finish processing before opening this item.');
      renderSummary();
      return;
    }
    const stale = () => {
      notice = () => local('Mục này đã thay đổi. Hãy kiểm tra lại dự án.', 'This item has changed. Recheck the project.');
      renderSummary();
    };
    const selection = getWorkbenchSelection();
    if (!selection) return stale();
    const { files } = selection;
    const index = files[page.pageIndex] === page.file ? page.pageIndex : files.indexOf(page.file);
    const thumbnail = maybeById('file-list')?.querySelectorAll?.<HTMLButtonElement>('.page-select')?.[index];
    if (index < 0 || (!thumbnail && selection.index !== index)) return stale();
    let line = -1;
    if (page.handle) {
      if (!page.article || page.article.parentElement !== page.container) return stale();
      if (issue.lineIndex !== undefined) {
        const prior = page.editor?.entries[issue.lineIndex];
        if (!prior) return stale();
        line = page.handle.dialogueEntries.findIndex(entry => entry === prior || (prior.id && entry.id === prior.id));
        if (line < 0) return stale();
      }
      if (issue.unplacedIndex !== undefined && page.handle.getQualitySnapshot().unplaced[issue.unplacedIndex] !== page.editor?.unplaced[issue.unplacedIndex]) return stale();
      if (page.container) showWorkbenchResults(page.container, files);
    }
    thumbnail?.click();
    if (!page.handle) {
      thumbnail?.focus?.();
      return;
    }
    const editTab = maybeById('dock-edit');
    if (editTab && !editTab.hidden) editTab.click();
    if (line >= 0) page.handle.selectDialogue(line);
    if (issue.unplacedIndex !== undefined) page.handle.selectUnplacedLine(issue.unplacedIndex);
  }

  function scanProject(): void {
    const generation = ++scanGeneration;
    if (!loadedEditorCore()) {
      notice = () => local('Đang tải lõi xử lý…', 'Loading processing core…');
      renderSummary();
      void editorCore().then(
        () => {
          if (scanGeneration === generation) scanProject();
        },
        () => {
          if (scanGeneration === generation) {
            notice = () => local('Chưa kiểm tra được dự án. Bạn vẫn có thể xuất.', 'Quality check unavailable. Export can still continue.');
            renderSummary();
          }
        },
      );
      return;
    }
    const files = getWorkbenchSelection()?.files ?? [];
    const pages = studioPages(files);
    last = { pages, report: checkProjectQuality(pages, activeGlossary(getSeries())) };
    notice = undefined;
    offset = 0;
    renderSummary();
    if (!panel.hidden) renderIssues();
  }

  function renderSummary(): void {
    const report = last?.report;
    const warnings = report?.issues.length ?? 0;
    summary.dataset.tone = warnings || report?.pendingLayouts || notice ? 'warning' : '';
    summary.textContent = notice?.() ?? (!report ? '' : !report.pageCount ? local('Chưa có trang.', 'No pages yet.') :
      warnings ? local(`${warnings} mục cần xem`, `${warnings} item(s) to review`) :
      report.pendingLayouts ? local('Đang chờ bản xem trước', 'Preview still updating') :
      local('Không thấy cảnh báo', 'No warnings found'));
  }

  function renderIssues(): void {
    const current = last;
    const report = current?.report;
    const issues = report?.issues ?? [];
    const checked = report?.pageCount ? local(`Đã kiểm tra ${report.pageCount} trang · ${report.checkedLines} dòng có bản dịch.`, `Checked ${report.pageCount} page(s) · ${report.checkedLines} translated line(s).`) :
      local('Thêm trang vào Studio để kiểm tra trước khi xuất.', 'Add pages to Studio to check them before export.');
    const pending = report?.pendingLayouts ? local(' Còn bản xem trước chưa cập nhật; kiểm tra lại sau để xác nhận chữ vừa khung.', ' Some previews are not current; recheck when they update to verify text fit.') : '';
    hint.textContent = checked + pending + (report?.pageCount ? local(' Sau khi chỉnh sửa, hãy kiểm tra lại.', ' Recheck after making edits.') : '');
    issueList.replaceChildren(...issues.slice(offset, offset + ISSUE_WINDOW).map((issue, i) => {
      const row = element('li');
      row.dataset.qualityIssue = issue.kind;
      row.dataset.qualityPage = String(issue.pageIndex + 1);
      if (issue.lineIndex !== undefined) row.dataset.qualityLine = String(issue.lineIndex + 1);
      const pick = button(`studio_qa_jump_${(offset + i).toString(36)}`, 'studio-quality-issue');
      const label = element('strong');
      label.textContent = local(`Trang ${issue.pageIndex + 1}`, `Page ${issue.pageIndex + 1}`);
      if (issue.lineIndex !== undefined) label.textContent += local(` · Dòng ${issue.lineIndex + 1}`, ` · Line ${issue.lineIndex + 1}`);
      if (issue.unplacedIndex !== undefined) label.textContent += local(` · Câu chưa gán ${issue.unplacedIndex + 1}`, ` · Unassigned ${issue.unplacedIndex + 1}`);
      const tip = element('span');
      tip.textContent = issueTip(issue);
      pick.append(label, tip);
      if (issue.excerpt) {
        const snippet = element('small');
        snippet.textContent = issue.excerpt;
        pick.append(snippet);
      }
      pick.addEventListener('click', () => {
        const page = current?.pages[issue.pageIndex];
        if (page) selectIssue(page, issue);
      });
      row.append(pick);
      return row;
    }));
    pager.hidden = issues.length <= ISSUE_WINDOW;
    previous.disabled = offset === 0;
    next.disabled = offset + ISSUE_WINDOW >= issues.length;
    range.textContent = `${offset + 1}–${Math.min(offset + ISSUE_WINDOW, issues.length)} / ${issues.length}`;
  }

  function renderLanguage(): void {
    toggle.textContent = local('Kiểm tra bản dịch', 'Project quality');
    scan.textContent = local('Kiểm tra lại', 'Recheck project');
    presetTitle.textContent = local('Kiểu chữ theo bộ truyện', 'Series lettering preset');
    styleHelp.textContent = local('Lưu font trang và kiểu của vùng đang chọn trên thiết bị này. Áp dụng cho trang hiện tại; giữ cỡ và khung riêng của từng vùng.', 'Save the page font and selected box styling on this device. Applies to the current page and keeps each box’s size and geometry.');
    seriesText.textContent = local('Bộ truyện (có thể đổi tên)', 'Series (optional override)');
    save.textContent = local('Lưu kiểu hiện tại', 'Save current style');
    apply.textContent = local('Áp dụng cho trang', 'Apply to this page');
    previous.textContent = local('Trước', 'Previous');
    next.textContent = local('Sau', 'Next');
    updateSeriesHint();
    presetStatus.textContent = styleNotice?.() ?? '';
    renderSummary();
    if (!panel.hidden) renderIssues();
  }

  function usePreset(action: 'save' | 'apply'): void {
    const name = getSeries();
    const selection = getWorkbenchSelection();
    const current = selection && studioPages(selection.files, false)[selection.index];
    const handle = current && !current.article?.hidden ? current.handle : undefined;
    if (!name) styleNotice = () => local('Mở một bộ truyện hoặc nhập tên để lưu kiểu riêng.', 'Open a series or enter a name to use a series preset.');
    else if (!handle || editorState.processing) styleNotice = () => local('Mở trang trong bảng Lời thoại và đợi Studio xử lý xong.', 'Open the page in the Dialogue tab and wait until Studio is idle.');
    else if (action === 'save') {
      styleNotice = saveSeriesStyle(name, handle.captureSeriesStyle()) ?
        () => local(`Đã lưu kiểu chữ cho “${name}” trên thiết bị này.`, `Saved the style for “${name}” on this device.`) :
        () => local('Trình duyệt không lưu được kiểu chữ.', 'The browser could not save the preset.');
    } else {
      const preset = loadSeriesStyle(name);
      if (preset) {
        handle.applySeriesStyle(preset);
        styleNotice = () => local(`Đã áp dụng kiểu chữ của “${name}” cho trang này.`, `Applied the “${name}” style to this page.`);
      } else styleNotice = () => local(`Chưa có kiểu chữ đã lưu cho “${name}”.`, `No style saved for “${name}” yet.`);
    }
    presetStatus.textContent = styleNotice();
  }

  toggle.addEventListener('click', () => {
    panel.hidden = !panel.hidden;
    toggle.setAttribute('aria-expanded', String(!panel.hidden));
    if (!panel.hidden) {
      updateSeriesHint();
      scanProject();
    }
  });
  scan.addEventListener('click', scanProject);
  series.addEventListener('focus', updateSeriesHint);
  save.addEventListener('click', () => usePreset('save'));
  apply.addEventListener('click', () => usePreset('apply'));
  previous.addEventListener('click', () => { offset -= ISSUE_WINDOW; renderIssues(); if (previous.disabled) next.focus?.(); });
  next.addEventListener('click', () => { offset += ISSUE_WINDOW; renderIssues(); if (next.disabled) previous.focus?.(); });
  exportAdvisory = () => {
    // Do not flush/render, steal focus, or stop the export click.
    try { scanProject(); } catch {
      notice = () => local('Chưa kiểm tra được dự án. Bạn vẫn có thể xuất.', 'Quality check unavailable. Export can still continue.');
      renderSummary();
    }
  };
  document.addEventListener('click', event => {
    const control = (event.target as HTMLElement | null)?.closest?.<HTMLButtonElement>(EXPORT_CONTROL);
    if (control && !control.disabled && !editorState.processing) warnStudioQualityBeforeExport();
  }, true);
  const fileList = maybeById('file-list');
  if (fileList && typeof MutationObserver !== 'undefined') {
    new MutationObserver(() => {
      if (!last) return;
      const files = getWorkbenchSelection()?.files ?? [];
      if (last.pages.length === files.length && last.pages.every((page, i) => page.file === files[i])) return;
      // Release prior article/file references instead of retaining closed projects.
      scanGeneration++;
      last = undefined;
      offset = 0;
      notice = files.length ? () => local('Dự án đã thay đổi. Hãy kiểm tra lại.', 'Project changed. Recheck it.') : undefined;
      renderSummary();
      if (!panel.hidden) renderIssues();
      else issueList.replaceChildren();
    }).observe(fileList, { childList: true });
  }
  onUiLanguageChange(renderLanguage);
  renderLanguage();
}
