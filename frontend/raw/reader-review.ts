import { getUiLanguage, onUiLanguageChange } from '../i18n.js';
import type { QualityReport } from '../local-typeset/quality-check.js';
import { editorCore } from '../local-typeset/wasm.js';
import { readJapaneseLayout } from '../translation/japanese-page.js';
import type { PageState, SfxMode, TargetLanguage } from '../types/domain.js';
import { checkReaderPages, describeReaderIssue } from './reader-review-quality.js';
import type { TrialInput, TrialModel } from './reader-review-trial.js';

// Hy-MT3 writes its intermediate English lines to shared chapter history.
const trialModels: TrialModel[] = ['google', 'api', 'index-translate-9b', 'jvr-9-quality', 'jvr-lite', 'jvr'];

interface ReviewPage { image: Blob; filename: string; index: number; series: string; guide: string }
interface ReaderReviewOptions {
  current: () => ReviewPage | undefined;
  busy: () => boolean;
  translated: () => Promise<PageState[]>;
  jump: (index: number) => void;
}
interface Trial extends TrialInput {
  page: ReviewPage;
  models: TrialModel[];
  rtl: boolean;
  sfx: SfxMode;
  tools: typeof import('./reader-review-trial.js');
  controller: AbortController;
  stage: 'ocr' | 'preview' | 'run' | 'done';
  results: Array<{ lines?: string[]; seconds: string }>;
}

const ui = (vi: string, en: string): string => getUiLanguage() === 'en' ? en : vi;
const changed = () => ui('Trang hoặc cài đặt đã đổi. Hãy thử lại.', 'The page or settings changed. Please try again.');
const busy = () => ui('Hãy đợi chương xử lý xong.', 'Wait for chapter processing to finish.');
const noPage = () => ui('Hãy mở một trang đã tải xong.', 'Open a fully loaded page first.');
const samePage = (page: ReviewPage, now?: ReviewPage): boolean => page.image === now?.image && page.index === now.index &&
  page.filename === now.filename && page.series === now.series && page.guide === now.guide;
const modelName = (model: TrialModel, api?: string): string => ({
  google: ui('Google Dịch', 'Google Translate'), api: api || ui('API đã chọn', 'Configured API'),
  'index-translate-9b': ui('Cục bộ · Index-Translate 9B', 'Local · Index-Translate 9B'),
  jvr: ui('Cục bộ · JVR 7 (~15,8 GB, JA → VI)', 'Local · JVR 7 (~15.8 GB, JA → VI)'),
  'jvr-9-quality': ui('Cục bộ · JVR 9 Quality (~6,7 GB, JA → VI)', 'Local · JVR 9 Quality (~6.7 GB, JA → VI)'),
  'jvr-lite': ui('Cục bộ · JVR 7 Lite (~4,2 GB, JA → VI)', 'Local · JVR 7 Lite (~4.2 GB, JA → VI)'),
})[model];

function consentText(job: Trial): string {
  const parts = [ui('Không gửi ảnh hoặc lịch sử chương.', 'No image or chapter history is sent.')];
  if (job.models.includes('google')) parts.push(ui('Gửi từng dòng OCR đến Google Dịch.', 'Send each OCR line to Google Translate.'));
  if (job.apiLabel) parts.push(ui(
    `Gửi chữ OCR và hướng dẫn dịch đến ${job.apiLabel}. Một yêu cầu API có thể tính phí.`,
    `Send OCR text and the translation guide to ${job.apiLabel}. One API request may incur charges.`,
  ));
  if (job.models.some(model => model === 'jvr' || model === 'jvr-lite' || model === 'jvr-9-quality' || model === 'index-translate-9b')) parts.push(ui(
    'Dịch cục bộ có thể cần tải model nhiều GB.', 'On-device translation may download several GB of model data.',
  ));
  return parts.join(' ');
}

export function setupReaderReview(opts: ReaderReviewOptions): void {
  if (typeof document === 'undefined' || !document.createElement) return;
  const get = (id: string) => document.getElementById?.(id);
  const host = get('chapter-reader-extras') ?? get('chapter-reader-controls');
  if (!host?.append || get('reader-review')) return;
  function make<K extends keyof HTMLElementTagNameMap>(tag: K, id = '', text = ''): HTMLElementTagNameMap[K] {
    const el = document.createElement(tag);
    if (id) el.id = `reader-review-${id}`;
    if (text) el.textContent = text;
    return el;
  }
  function button(id: string, label = ''): HTMLButtonElement {
    const el = make('button', id, label);
    el.type = 'button';
    el.className = 'btn btn-ghost btn-sm';
    el.dataset.gaButton = `review_${id}`;
    return el;
  }
  const root = make('details');
  if (!root?.append || !root.addEventListener || !root.dataset || !root.replaceChildren || !root.setAttribute) return;
  root.id = 'reader-review';
  const title = make('summary');
  title.dataset.gaButton = 'review_open';
  const panel = make('div', 'panel');
  const hint = make('p', 'hint');
  const controls = make('div', 'controls');
  const slots = ['a', 'b'].map((side, i) => {
    const label = make('label');
    const name = make('span');
    const select = make('select', side);
    select.dataset.gaButton = `review_model_${side}`;
    const choices = trialModels.map(value => {
      const option = make('option');
      option.value = value;
      select.append(option);
      return option;
    });
    select.value = trialModels[i];
    label.append(name, select);
    controls.append(label);
    return { name, select, choices };
  });
  const read = button('ocr');
  read.setAttribute('aria-describedby', hint.id);
  const clear = button('clear');
  controls.append(read, clear);
  const status = make('p', 'status');
  status.setAttribute('role', 'status');
  const copy = make('div', 'copy');
  const consent = make('p', 'consent');
  const confirm = button('confirm');
  confirm.className = 'btn btn-primary btn-sm';
  confirm.setAttribute('aria-describedby', `${status.id} ${consent.id}`);
  const scan = button('quality');
  const quality = make('div', 'diagnostics');
  const summary = make('p', 'summary');
  summary.setAttribute('role', 'status');
  const issues = make('ol', 'issues');
  const pager = make('div', 'pager');
  const previous = button('prev');
  const next = button('next');
  const range = make('span');
  range.setAttribute('aria-live', 'polite');
  pager.append(previous, range, next);
  quality.append(scan, summary, issues, pager);
  panel.append(hint, controls, status, copy, consent, confirm, quality);
  root.append(title, panel);
  host.append(root);

  let trial: Trial | undefined;
  let generation = 0;
  let notice: (() => string) | undefined;
  let review: { page: ReviewPage; report?: QualityReport; offset: number } | undefined;
  let qualityNotice: (() => string) | undefined;
  const windowSize = 12;
  const hidden = () => Boolean(get('chapter-reader')?.hidden || get('reader-view')?.hidden);
  const value = (id: string) => (get(id) as HTMLSelectElement | null)?.value;
  const target = (): TargetLanguage => value('raw-target') === 'en' ? 'en' : 'vi';
  const rtl = () => value('reading-order') !== 'ltr';

  function renderTrial(): void {
    const job = trial;
    const preview = job?.stage === 'preview';
    const running = job?.stage === 'ocr' || job?.stage === 'run';
    read.disabled = running;
    clear.hidden = !job;
    clear.textContent = running ? ui('Dừng', 'Stop') : ui('Xóa kết quả thử', 'Clear trial');
    confirm.hidden = consent.hidden = !preview;
    confirm.disabled = !preview;
    copy.replaceChildren();
    consent.textContent = '';
    status.textContent = notice?.() ?? '';
    if (!job) return;
    const page = `${ui('Trang', 'Page')} ${job.page.index + 1} · ${job.sourceLang.toUpperCase()} → ${job.target.toUpperCase()}`;
    if (job.stage === 'ocr') {
      status.textContent = `${page} · ${ui('Đang đọc trên thiết bị…', 'Reading on device…')}`;
      return;
    }
    const { entries, results, models } = job;
    const names = models.map(model => modelName(model, job.apiLabel));
    const rows = make('ol');
    rows.tabIndex = 0;
    rows.setAttribute('aria-labelledby', status.id);
    for (const [i, entry] of entries.entries()) {
      const row = make('li');
      const original = make('span', '', `${i + 1}. ${entry.ja}`);
      original.dir = 'auto';
      row.append(original);
      for (const [n, result] of results.entries()) {
        const cell = make('div');
        const line = result.lines?.[i];
        const output = make('span', '', line || (result.lines ? ui('Thiếu bản dịch', 'Missing translation') : ui('Không dịch được', 'Failed')));
        output.lang = line ? job.target : getUiLanguage();
        cell.append(make('strong', '', n ? 'B' : 'A'), output);
        row.append(cell);
      }
      rows.append(row);
    }
    copy.append(rows);
    if (preview) {
      status.textContent = `${page} · ${entries.length} ${ui('dòng OCR. Kiểm tra trước khi dịch.', 'OCR lines. Review before translating.')}`;
      if (job.apiLabel && job.guide) {
        const details = make('details');
        details.append(make('summary', '', ui('Hướng dẫn sẽ gửi', 'Guide to be sent')), make('p', '', job.guide));
        copy.append(details);
      }
      consent.textContent = consentText(job);
      confirm.textContent = job.apiLabel || models.includes('google')
        ? ui('Xác nhận gửi chữ và so sánh', 'Confirm sending text & compare')
        : ui('So sánh trên thiết bị', 'Compare on device');
    } else {
      const progress = names.map((name, i) => {
        const result = results[i];
        const label = result ? result.lines ? `${result.lines.filter(Boolean).length}/${entries.length} · ${result.seconds} s` : ui('Lỗi', 'Failed')
          : i === results.length ? ui('Đang dịch…', 'Translating…') : ui('Chờ', 'Waiting');
        return `${i ? 'B' : 'A'}: ${name} (${label})`;
      });
      status.textContent = [page, ...progress].join(' · ');
    }
  }

  function discard(message?: () => string): void {
    generation++;
    trial?.controller.abort();
    trial = undefined;
    notice = message;
    renderTrial();
  }
  function current(job: Trial): boolean {
    return trial === job && !hidden() && !opts.busy() && samePage(job.page, opts.current()) &&
      job.target === target() && job.sourceLang === job.tools.readSourceLangFromDom() && job.rtl === rtl() && job.sfx === job.tools.readSfxModeFromDom() &&
      slots.every(({ select }, i) => select.value === job.models[i]);
  }
  async function readPage(): Promise<void> {
    if (trial?.stage === 'ocr' || trial?.stage === 'run') return;
    discard();
    if (opts.busy()) return discard(busy);
    const page = opts.current();
    if (hidden() || !page?.image) return discard(noPage);
    const models = slots.map(({ select }) => select.value as TrialModel);
    if (models[0] === models[1] || models.some(model => !trialModels.includes(model))) {
      return discard(() => ui('Chọn hai bộ dịch khác nhau.', 'Choose two different translators.'));
    }
    // Keep the settings / provider runtime out of an idle or headless review.
    const token = generation;
    const tools = await import('./reader-review-trial.js').catch(() => undefined);
    if (generation !== token) return;
    if (!tools) return discard(() => ui('Không mở được bộ dịch.', 'Could not load the translator.'));
    if (hidden() || opts.busy() || !samePage(page, opts.current())) return discard(changed);
    const sourceLang = tools.readSourceLangFromDom();
    if ((models.includes('jvr') || models.includes('jvr-lite') || models.includes('jvr-9-quality')) && (sourceLang !== 'ja' || target() !== 'vi')) {
      return discard(() => ui('JVR chỉ dịch tiếng Nhật sang tiếng Việt.', 'JVR only supports Japanese to Vietnamese.'));
    }
    let apiLabel: string | undefined;
    try {
      if (models.includes('api')) apiLabel = tools.trialApiLabel();
    } catch {
      return discard(() => ui('Kiểm tra API Key và model đã chọn trong cài đặt.', 'Check the API key and model in settings.'));
    }
    const job: Trial = {
      page: { ...page }, models, sourceLang, target: target(), guide: page.guide, apiLabel, sfx: tools.readSfxModeFromDom(), rtl: rtl(), tools,
      controller: new AbortController(), stage: 'ocr', entries: [], results: [],
    };
    trial = job;
    renderTrial();
    try {
      const regions = await readJapaneseLayout(page.image, () => {}, job.rtl, undefined, job.sfx, sourceLang, false, job.controller.signal);
      if (trial !== job) return;
      if (!current(job)) return discard(changed);
      // Drop OCR masks and any embedded rasters before preparing text-only candidates.
      job.entries = regions.filter(e => e.visible !== false && e.ja?.trim()).map(({ ja, kind, source, room, panel }) => ({ ja, kind, source, room, panel }));
      if (!job.entries.length) return discard(() => ui('Không tìm thấy chữ. Kiểm tra ngôn ngữ nguồn.', 'No text found. Check the source language.'));
      job.stage = 'preview';
      renderTrial();
    } catch {
      if (trial === job) discard(() => ui('Không thể đọc trang trên thiết bị.', 'On-device OCR could not read the page.'));
    }
  }

  async function run(): Promise<void> {
    const job = trial;
    if (!job || job.stage !== 'preview') return;
    if (!current(job)) return discard(changed);
    try {
      if (job.apiLabel && job.tools.trialApiLabel() !== job.apiLabel) return discard(changed);
    } catch { return discard(changed); }
    job.stage = 'run';
    renderTrial();
    const check = () => { if (!current(job)) throw new Error(); };
    const input: TrialInput = { sourceLang: job.sourceLang, target: job.target, guide: job.guide, entries: job.entries, apiLabel: job.apiLabel };
    for (const model of job.models) {
      const start = Date.now();
      let lines: string[] | undefined;
      try {
        lines = await job.tools.translateTrial(model, input, job.controller.signal, check);
      } catch { /* Provider errors can contain keys, prompts or URLs. Only show a generic failure. */ }
      if (trial !== job) return;
      if (!current(job)) return discard(changed);
      job.results.push({ lines, seconds: ((Date.now() - start) / 1000).toFixed(1) });
      if (job.results.length === job.models.length) job.stage = 'done';
      renderTrial();
    }
  }

  function renderQuality(): void {
    const active = review;
    const report = active?.report;
    scan.disabled = Boolean(active && !report);
    issues.replaceChildren();
    pager.hidden = true;
    summary.textContent = qualityNotice?.() ?? (active ? ui('Đang kiểm tra…', 'Checking…') : '');
    if (!active || !report) return;
    const { pageCount, checkedLines, pendingLayouts, issues: list } = report;
    summary.textContent = pageCount ? ui(
      `${pageCount} trang · ${checkedLines} dòng đã dịch · ${list.length} cảnh báo`,
      `${pageCount} pages · ${checkedLines} translated lines · ${list.length} warnings`,
    ) : ui('Chưa có trang đã dịch để kiểm tra.', 'No translated pages to check yet.');
    if (pendingLayouts) summary.textContent += ui(` · ${pendingLayouts} trang chưa kiểm tra tràn chữ`, ` · Fit unavailable for ${pendingLayouts} pages`);
    const { offset } = active;
    for (const [i, issue] of list.slice(offset, offset + windowSize).entries()) {
      const row = make('li');
      row.dataset.qualityIssue = issue.kind;
      row.dataset.qualityPage = String(issue.pageIndex + 1);
      const jump = button(`jump_${offset + i}`);
      const line = issue.lineIndex ?? issue.unplacedIndex;
      if (line !== undefined) row.dataset.qualityLine = String(line + 1);
      const at = `${ui('Trang', 'Page')} ${issue.pageIndex + 1}` + (line !== undefined ? ` · ${ui('Dòng', 'Line')} ${line + 1}` : '');
      jump.append(make('strong', '', at), make('span', '', describeReaderIssue(issue)));
      if (issue.excerpt) jump.append(make('small', '', issue.excerpt));
      jump.addEventListener('click', () => {
        if (review !== active) return;
        if (opts.busy()) return resetQuality(busy);
        if (hidden() || !samePage(active.page, opts.current())) return resetQuality(changed);
        discard();
        opts.jump(issue.pageIndex);
        const now = opts.current();
        if (now?.index === issue.pageIndex && now.series === active.page.series) active.page = { ...now };
      });
      row.append(jump);
      issues.append(row);
    }
    previous.disabled = !offset;
    next.disabled = offset + windowSize >= list.length;
    range.textContent = `${offset + 1}–${Math.min(offset + windowSize, list.length)} / ${list.length}`;
    pager.hidden = list.length <= windowSize;
  }
  function resetQuality(message?: () => string): void {
    review = undefined;
    qualityNotice = message;
    renderQuality();
  }
  async function inspect(): Promise<void> {
    if (opts.busy()) return resetQuality(busy);
    const page = opts.current();
    if (hidden() || !page) return resetQuality(noPage);
    const active = { page: { ...page }, offset: 0 };
    review = active;
    qualityNotice = undefined;
    renderQuality();
    try {
      const [pages] = await Promise.all([opts.translated(), editorCore()]);
      if (review !== active) return;
      if (hidden() || opts.busy() || !samePage(active.page, opts.current())) return resetQuality(changed);
      review.report = checkReaderPages(pages, active.page.guide);
      renderQuality();
    } catch {
      if (review === active) resetQuality(() => ui('Chưa đọc được bản dịch.', 'Could not read existing translations.'));
    }
  }

  function localize(): void {
    title.textContent = ui('Thử model và kiểm tra bản dịch', 'Compare models & check translations');
    hint.textContent = ui(
      'Chỉ thử trang hiện tại. OCR chạy trên máy, có thể cần tải model. Không thay đổi chương. Bước tiếp theo cho phép xem chữ trước khi dịch.',
      'Try only the current page without changing the chapter. On-device OCR may download a model. Review the text before translating.',
    );
    for (const [i, slot] of slots.entries()) {
      slot.name.textContent = `${ui('Bộ dịch', 'Translator')} ${i ? 'B' : 'A'}`;
      slot.choices.forEach((option, n) => { option.textContent = modelName(trialModels[n]); });
    }
    read.textContent = ui('Đọc trang này (OCR)', 'Read this page (OCR)');
    scan.textContent = ui('Kiểm tra các trang đã dịch', 'Check translated pages');
    previous.textContent = ui('Trước', 'Previous');
    next.textContent = ui('Sau', 'Next');
    renderTrial();
    renderQuality();
  }
  read.addEventListener('click', readPage);
  confirm.addEventListener('click', run);
  clear.addEventListener('click', () => { discard(); read.focus?.(); });
  for (const { select } of slots) select.addEventListener('change', () => discard());
  scan.addEventListener('click', inspect);
  previous.addEventListener('click', () => { if (review && !previous.disabled) review.offset -= windowSize; renderQuality(); });
  next.addEventListener('click', () => { if (review && !next.disabled) review.offset += windowSize; renderQuality(); });
  const reset = () => { discard(); resetQuality(); };
  root.addEventListener('toggle', () => { if (!root.open) reset(); });
  for (const id of ['raw-target', 'source-lang', 'raw-source-lang', 'reading-order', 'sfx-mode', 'raw-sfx-mode', 'raw-translation-guide',
    'api-key', 'api-model', 'api-model-custom', 'api-provider', 'api-base-url', 'reader-api-key', 'reader-api-model', 'reader-api-provider']) {
    const invalidate = () => { if (trial) discard(changed); };
    get(id)?.addEventListener?.('change', invalidate);
    get(id)?.addEventListener?.('input', invalidate);
  }
  if (typeof MutationObserver === 'function') {
    const observer = new MutationObserver(reset);
    const pages = get('chapter-reader-pages');
    if (pages) observer.observe(pages, { childList: true });
    for (const el of [get('chapter-reader'), get('reader-view')]) {
      if (el) observer.observe(el, { attributes: true, attributeFilter: ['hidden'] });
    }
    const pageAction = get('chapter-reader-translate-page');
    if (pageAction) new MutationObserver(() => {
      if (trial && !current(trial)) discard(changed);
      if (review && opts.busy()) resetQuality(changed);
    }).observe(pageAction, { attributes: true, attributeFilter: ['aria-label', 'disabled'] });
  }
  onUiLanguageChange?.(localize);
  localize();
}
