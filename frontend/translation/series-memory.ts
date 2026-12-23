import {
  deleteSeriesLines, loadSeriesLines, saveSeriesLines, savedSeriesNames, SERIES_LIMIT, TooManySeriesError,
} from './series-memory-store.js';
import { editorState } from '../editor/state.js';
import { getWorkbenchSelection } from '../editor/workbench.js';
import { getUiLanguage, onUiLanguageChange } from '../i18n.js';
import { maybeById } from '../types/dom.js';
import { TranslationJsonOp, type KeptLine, type MemoryLine } from '../types/wasm-translation.js';
import { normalizeSeriesStyleName, SERIES_STYLE_NAME_LIMIT } from '../quality/quality-presets.js';
import { groupMessage } from '../editor/session.js';
import {
  editStudioLines, lineName, onStudioLinesChange, pageCount, sameLine, studioPageOpener, studioPages, type StudioLine,
} from '../editor/studio-pages.js';
import { addStudioPanel, button, element, labelled, resultList, textInput } from '../editor/studio-panel.js';
import { editorCore, pageJson } from '../core/wasm.js';

const local = (vi: string, en: string) => getUiLanguage() === 'en' ? en : vi;
const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
const HISTORY_LABEL = 'Dùng bản dịch cũ';

/** A line with its original, as the memory reads it. */
interface SourceLine extends StudioLine {
  source: string;
}

interface Offer {
  line: SourceLine;
  translation: string;
}

/** The lines that are lettered on the open pages. */
function projectLines(): SourceLine[] {
  return studioPages(getWorkbenchSelection()?.files ?? []).flatMap(({ handle, ...page }) =>
    (handle?.dialogueEntries ?? []).flatMap((entry, index) => entry.visible === false ? [] : [{
      page: { ...page, handle: handle! }, field: 'translation' as const, index, text: entry.translation, source: entry.ja,
    }]));
}

const memoryLine = ({ page, source }: SourceLine, translation: string): MemoryLine =>
  ({ source, translation, language: page.handle.language });

/** Adds "Past lines": translations kept for a series, offered where the same original comes up again. */
export function setupSeriesMemory(): void {
  const added = addStudioPanel('memory', () => void open());
  if (!added) return;
  const { toggle, panel } = added;
  const help = element('p', 'studio-quality-hint');
  const { label: seriesLabel, title: seriesTitle, control: series } =
    labelled(textInput(SERIES_STYLE_NAME_LIMIT), 'studio-memory-series');
  const names = element('datalist');
  names.id = 'studio-memory-saved';
  series.setAttribute('list', names.id);
  const keep = button('studio-memory-keep', 'btn btn-secondary btn-sm');
  const remove = button('studio-memory-delete');
  const kept = element('p', 'studio-quality-summary');
  kept.id = 'studio-memory-kept';
  kept.setAttribute('role', 'status');
  const keeping = element('div', 'studio-quality-actions studio-find-actions');
  keeping.append(keep, remove);
  const status = element('p', 'studio-quality-summary');
  status.id = 'studio-memory-status';
  status.setAttribute('role', 'status');
  const undo = button('studio-memory-undo');
  const useAll = button('studio-memory-use-all', 'btn btn-secondary btn-sm');
  const using = element('div', 'studio-quality-actions studio-find-actions');
  using.append(status, undo, useAll);
  const results = resultList('studio-memory-offers', offerRow);
  panel.append(help, seriesLabel, names, keeping, kept, using, results.list, results.pager);

  /** What is kept for the series typed in the field, or nothing yet. */
  let memory: KeptLine[] | undefined;
  let lines: SourceLine[] = [];
  let offers: Offer[] = [];
  let reading = 0;
  let keptNotice: (() => string) | undefined;
  let notice: (() => string) | undefined;
  /** The last use of all offers, while it can be taken back here. */
  let used: string | undefined;

  const seriesName = (): string => normalizeSeriesStyleName(series.value);

  function forgetUse(): void {
    notice = undefined;
    used = undefined;
  }

  /** Compares the lines as they are now with the memory. */
  async function refresh(): Promise<void> {
    const core = await editorCore();
    const before = lines;
    lines = projectLines();
    if (lines.length !== before.length || !lines.every((line, i) => sameLine(line, before[i]))) forgetUse();
    try {
      offers = memory?.length ? pageJson(core, TranslationJsonOp.SERIES_RECALL, {
        memory, lines: lines.map(line => memoryLine(line, line.text)),
      }).map(({ line, translation }) => ({ line: lines[line], translation })) : [];
    } catch {
      offers = [];
      keptNotice = () => local(`Không đọc được câu đã giữ của “${seriesName()}”. Hãy xóa rồi giữ lại.`,
        `The lines kept for “${seriesName()}” cannot be read. Delete them and keep them again.`);
    }
    render();
  }

  async function load(): Promise<void> {
    const turn = ++reading;
    keptNotice = undefined;
    forgetUse();
    let found: KeptLine[] | undefined;
    try {
      found = await loadSeriesLines(series.value);
    } catch {
      keptNotice = () => local('Không đọc được các câu đã giữ trên máy này.', 'The lines kept on this computer cannot be read.');
    }
    if (turn !== reading) return;
    memory = found;
    await refresh();
  }

  async function listNames(): Promise<void> {
    const saved = await savedSeriesNames().catch(() => []);
    names.replaceChildren(...saved.map(name => {
      const option = element('option');
      option.value = name;
      return option;
    }));
  }

  async function open(): Promise<void> {
    // The name is often typed already, for the names and terms or the lettering style of the series.
    series.value ||= ['studio-names-series', 'studio-style-series']
      .map(id => (maybeById(id) as HTMLInputElement | null)?.value ?? '').find(Boolean) ?? '';
    series.focus?.();
    await listNames();
    await load();
  }

  function busy(): boolean {
    if (editorState.processing) {
      status.textContent = local('Đợi Studio xử lý xong rồi thử lại.', 'Wait for Studio to finish processing, then try again.');
    }
    return editorState.processing;
  }

  async function keepLines(): Promise<void> {
    const name = seriesName();
    if (!name) {
      keptNotice = () => local('Nhập tên bộ truyện để giữ câu.', 'Enter a series name to keep the lines.');
      render();
      series.focus?.();
      return;
    }
    if (busy()) return;
    try {
      const core = await editorCore();
      const next = pageJson(core, TranslationJsonOp.SERIES_REMEMBER, {
        memory: await loadSeriesLines(name) ?? [],
        lines: projectLines().map(line => memoryLine(line, line.text)),
      });
      if (next.count) {
        await saveSeriesLines(name, next.memory);
        await Promise.all([listNames(), load()]);
      }
      keptNotice = next.count
        ? () => local(`Đã thêm câu của các trang đang mở. ${keptCount()}`, `Added the lines of the open pages. ${keptCount()}`)
        : () => local('Các trang đang mở chưa có câu nào đủ cả chữ gốc và bản dịch.',
          'No line on the open pages has both its original text and a translation.');
    } catch (error) {
      keptNotice = error instanceof TooManySeriesError
        ? () => local(`Đã giữ câu của ${SERIES_LIMIT} bộ truyện. Hãy xóa một bộ rồi thử lại.`, `Lines are kept for ${SERIES_LIMIT} series. Delete one and try again.`)
        : () => local('Không lưu được trên máy này.', 'The lines could not be saved on this computer.');
    }
    render();
  }

  async function removeSeries(): Promise<void> {
    const name = seriesName();
    if (!memory || !window.confirm(local(`Xóa ${memory.length} câu đã giữ của “${name}” trên máy này?`,
      `Delete the ${count(memory.length, 'line')} kept for “${name}” on this computer?`))) return;
    try {
      await deleteSeriesLines(name);
      await Promise.all([listNames(), load()]);
    } catch {
      keptNotice = () => local('Không xóa được trên máy này.', 'The lines could not be deleted on this computer.');
      render();
    }
  }

  const keptCount = (): string => local(`Đang giữ ${memory?.length ?? 0} câu của “${seriesName()}”.`,
    `${count(memory?.length ?? 0, 'line')} kept for “${seriesName()}”.`);

  function render(): void {
    const open = new Set(offers.map(offer => offer.line));
    toggle.textContent = local('Câu đã dịch', 'Past lines') + (open.size ? ` (${open.size})` : '');
    kept.textContent = keptNotice?.() ?? (
      memory ? keptCount() :
      seriesName() ? local(`Chưa giữ câu nào của “${seriesName()}”.`, `No lines are kept for “${seriesName()}” yet.`) : '');
    help.hidden = Boolean(memory);
    remove.hidden = !memory;
    using.hidden = !memory;
    status.textContent = notice?.() ?? (open.size
      ? local(`Có bản dịch cũ cho ${open.size} câu, ${pageCount([...open])} trang.`,
        `Earlier translations for ${count(open.size, 'line')} on ${count(pageCount([...open]), 'page')}.`)
      : local('Không có câu nào khác bản dịch cũ.', 'No line differs from its earlier translation.'));
    useAll.disabled = !open.size;
    undo.hidden = !used;
    results.show(offers);
  }

  function offerRow({ line, translation }: Offer, at: number): HTMLLIElement {
    const row = element('li', 'studio-find-match studio-memory-offer');
    const go = button('', 'studio-quality-issue');
    const label = element('strong');
    label.textContent = lineName(line);
    const source = element('small');
    source.textContent = line.source;
    const text = element('span');
    if (line.text.trim()) {
      const now = element('mark');
      now.textContent = line.text;
      text.append(now);
    }
    const earlier = element('ins');
    earlier.textContent = translation;
    text.append(earlier);
    go.append(label, source, text);
    go.addEventListener('click', () => show(at));
    const use = button();
    use.textContent = local('Dùng', 'Use');
    use.setAttribute('aria-label', local(`Dùng “${translation}” ở ${label.textContent}`, `Use “${translation}” on ${label.textContent}`));
    use.addEventListener('click', () => void useOne(at));
    const drop = button();
    drop.textContent = '×';
    drop.title = local('Bỏ bản dịch cũ này', 'Forget this earlier translation');
    drop.setAttribute('aria-label', local(`Bỏ bản dịch cũ “${translation}”`, `Forget the earlier translation “${translation}”`));
    drop.addEventListener('click', () => void forgetOne(at));
    row.append(go, use, drop);
    return row;
  }

  /** Goes to the line of an offer on its page. */
  function show(at: number): boolean {
    const line = offers[at]?.line;
    if (!line || busy()) return false;
    const openPage = studioPageOpener(line.page);
    if (!openPage || !projectLines().some(now => sameLine(line, now))) {
      void refresh();
      return false;
    }
    openPage();
    line.page.handle.selectDialogue(line.index, false);
    return true;
  }

  function focusOffer(at: number): void {
    const next = Math.min(at, offers.length - 1);
    const row = next < 0 ? undefined : results.reveal(next);
    (row?.children[1] as HTMLElement | undefined ?? series).focus?.();
  }

  async function useOne(at: number): Promise<void> {
    if (!show(at)) return;
    const { line, translation } = offers[at];
    // The other translations of this line go from the list with this one.
    const following = offers.findIndex(offer => offer.line === line);
    line.page.handle.editLines([{ field: line.field, index: line.index, text: translation }], HISTORY_LABEL);
    await refresh();
    focusOffer(following);
  }

  async function useEvery(): Promise<void> {
    if (busy()) return;
    await refresh();
    const latest = new Map<SourceLine, string>();
    for (const { line, translation } of offers) if (!latest.has(line)) latest.set(line, translation);
    if (!latest.size) return;
    const edited = [...latest.keys()];
    const group = editStudioLines(Array.from(latest, ([line, text]) => ({ line, text })), HISTORY_LABEL);
    lines = projectLines();
    used = group;
    notice = () => local(`Đã dùng bản dịch cũ cho ${edited.length} câu, ${pageCount(edited)} trang.`,
      `Used the earlier translation for ${count(edited.length, 'line')} on ${count(pageCount(edited), 'page')}.`);
    await refresh();
    undo.focus?.();
  }

  async function undoUse(): Promise<void> {
    if (!used || busy()) return;
    const { changed, later } = lines[0].page.handle.undoGroup(used);
    forgetUse();
    await refresh();
    notice = () => groupMessage('undo', changed, later);
    render();
    useAll.focus?.();
  }

  async function forgetOne(at: number): Promise<void> {
    const { line, translation } = offers[at];
    const name = seriesName();
    try {
      const next = pageJson(await editorCore(), TranslationJsonOp.SERIES_FORGET, {
        memory: await loadSeriesLines(name) ?? [], lines: [memoryLine(line, translation)],
      });
      await saveSeriesLines(name, next);
      await load();
      focusOffer(at);
    } catch {
      keptNotice = () => local('Không lưu được trên máy này.', 'The lines could not be saved on this computer.');
      render();
    }
  }

  function renderLanguage(): void {
    help.textContent = local(
      'Giữ câu đã dịch của một bộ truyện. Khi gặp lại đúng câu gốc đó ở chương sau, bản dịch cũ hiện ở đây để bạn chọn. Các câu chỉ nằm trên máy này.',
      'Keep the translated lines of a series. When the same original comes up in a later chapter, its earlier translation is offered here. The lines stay on this computer.');
    seriesTitle.textContent = local('Bộ truyện', 'Series');
    series.placeholder = local('Nhập tên bộ truyện', 'Type a series name');
    keep.textContent = local('Giữ các câu này', 'Keep these lines');
    remove.textContent = local('Xóa', 'Delete');
    undo.textContent = local('Hoàn tác', 'Undo');
    useAll.textContent = local('Dùng tất cả', 'Use all');
    render();
  }

  series.addEventListener('input', () => {
    results.first();
    void load();
  });
  keep.addEventListener('click', () => void keepLines());
  remove.addEventListener('click', () => void removeSeries());
  useAll.addEventListener('click', () => void useEvery());
  undo.addEventListener('click', () => void undoUse());
  // The number on the button follows the pages while the panel is closed, too.
  onStudioLinesChange(() => {
    if (memory) void refresh();
  });
  onUiLanguageChange(renderLanguage);
  renderLanguage();
}
