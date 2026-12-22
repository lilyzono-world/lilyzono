import { editorState } from '../editor/state.js';
import { getWorkbenchSelection } from '../editor/workbench.js';
import { getUiLanguage, onUiLanguageChange } from '../i18n.js';
import type { EditorCoreExports } from '../types/wasm.js';
import { QualityJsonOp, type TextMatch, type TextSearch } from '../types/wasm-quality.js';
import type { LineField } from './dialogue-inspector.js';
import { groupMessage } from './session.js';
import {
  editStudioLines, lineName, onStudioLinesChange, pageCount, sameLine, studioPageOpener, studioPages, type StudioLine,
} from './studio-pages.js';
import { addStudioPanel, button, element, labelled, resultList, textInput } from './studio-panel.js';
import { editorCore, pageJson } from './wasm.js';

const local = (vi: string, en: string) => getUiLanguage() === 'en' ? en : vi;
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** Longer than any line of dialogue; a pasted page is a mistake. */
const TEXT_LIMIT = 500;

type Scope = 'translation' | 'ja' | 'both';

/** Every line that is searched, in the order of the Dialogue tab. */
function projectLines(scope: Scope): StudioLine[] {
  const lines: StudioLine[] = [];
  for (const page of studioPages(getWorkbenchSelection()?.files ?? [])) {
    const { handle } = page;
    if (!handle) continue;
    const add = (field: LineField, index: number, text: string) =>
      lines.push({ page: { ...page, handle }, field, index, text });
    for (const [index, entry] of handle.dialogueEntries.entries()) {
      if (scope !== 'translation') add('ja', index, entry.ja);
      if (scope !== 'ja') add('translation', index, entry.translation);
    }
    if (scope !== 'ja') for (const [index, text] of handle.unplacedLines.entries()) add('unplaced', index, text);
  }
  return lines;
}

/** Adds "Find and replace" beside "Project quality", for the text of every open page. */
export function setupFindReplace(): void {
  const added = addStudioPanel('find', () => void refresh());
  if (!added) return;
  const { tools, toggle, panel, setOpen } = added;
  const find = labelled(textInput(TEXT_LIMIT), 'studio-find-text');
  const replace = labelled(textInput(TEXT_LIMIT), 'studio-find-replacement');
  const options = element('div', 'studio-quality-actions studio-find-options');
  const checkbox = (id: string) => {
    const label = element('label');
    const title = element('span');
    const input = element('input');
    input.id = id;
    input.type = 'checkbox';
    label.append(input, title);
    options.append(label);
    return { title, input };
  };
  const matchCase = checkbox('studio-find-case');
  const wholeWord = checkbox('studio-find-word');
  const { label: scopeLabel, title: scopeTitle, control: scope } = labelled(element('select'), 'studio-find-scope');
  const scopes = (['translation', 'ja', 'both'] as const).map(value => {
    const option = element('option');
    option.value = value;
    return option;
  });
  scope.append(...scopes);
  scope.value = 'translation';

  const actions = element('div', 'studio-quality-actions studio-find-actions');
  const replaceAll = button('studio-find-replace-all', 'btn btn-secondary btn-sm');
  const undo = button('studio-find-undo');
  const status = element('p', 'studio-quality-summary');
  status.id = 'studio-find-status';
  status.setAttribute('role', 'status');
  actions.append(status, undo, replaceAll);
  const results = resultList('studio-find-matches', matchRow);
  panel.append(find.label, replace.label, scopeLabel, options, actions, results.list, results.pager);

  let lines: StudioLine[] = [];
  let matches: TextMatch[] = [];
  /** The match that Enter goes on from. */
  let current = -1;
  let notice: (() => string) | undefined;
  /** The last replacement on all pages, while it can be taken back here. */
  let replaced: string | undefined;

  const search = (): TextSearch =>
    ({ text: find.control.value, matchCase: matchCase.input.checked, wholeWord: wholeWord.input.checked });

  /** Reads the lines as they are now and looks for the matches. */
  function collect(core: EditorCoreExports): void {
    const before = lines;
    lines = projectLines(scope.value as Scope);
    // A line edited elsewhere: what was said about the last replacement no longer describes the pages.
    if (lines.length !== before.length || !lines.every((line, i) => sameLine(line, before[i]))) forget();
    // The replaced text can hold the text looked for. Listing it again would invite a second replacement.
    matches = find.control.value && !replaced
      ? pageJson(core, QualityJsonOp.FIND_TEXT, { search: search(), lines: lines.map(line => line.text) }) : [];
    if (current >= matches.length) current = -1;
    render();
  }

  async function refresh(): Promise<void> {
    try {
      const core = await editorCore();
      if (!panel.hidden) collect(core);
    } catch {
      say(local('Chưa tải được lõi xử lý. Hãy thử lại.', 'The processing core did not load. Try again.'));
    }
  }

  /** Until the list changes. */
  function say(message: string): void {
    status.textContent = message;
  }

  function forget(): void {
    notice = undefined;
    replaced = undefined;
  }

  /** “12 matches in 9 lines on 3 pages”, without the period. */
  function extent(total: number, found: readonly { line: number }[]): string {
    const used = new Set(found.map(match => match.line));
    const pages = pageCount(Array.from(used, line => lines[line]));
    return local(`${total} chỗ trong ${used.size} dòng, ${pages} trang`,
      `${count(total, 'match', 'matches')} in ${count(used.size, 'line')} on ${count(pages, 'page')}`);
  }

  function renderStatus(): void {
    const total = matches.length;
    const searched = pageCount(lines);
    status.textContent = notice?.() ?? (
      !searched ? local('Chưa có trang nào có lời thoại.', 'No open page has dialogue yet.') :
      !find.control.value ? local(`Tìm trong lời thoại của ${searched} trang đang mở.`, `Searches the dialogue of ${count(searched, 'open page')}.`) :
      !total ? local(`Không tìm thấy trên ${searched} trang đang mở.`, `Not found on ${count(searched, 'open page')}.`) :
      `${extent(total, matches)}.`);
    replaceAll.disabled = !total;
    undo.hidden = !replaced;
  }

  function matchRow(match: TextMatch, at: number): HTMLLIElement {
    const row = element('li', 'studio-find-match');
    const go = button('', 'studio-quality-issue');
    if (at === current) go.setAttribute('aria-current', 'true');
    const label = element('strong');
    label.textContent = lineName(lines[match.line]);
    const text = element('span');
    const mark = element('mark');
    mark.textContent = match.text;
    text.append(match.before, mark);
    if (replace.control.value) {
      const added = element('ins');
      added.textContent = replace.control.value;
      text.append(added);
    }
    text.append(match.after);
    go.append(label, text);
    go.addEventListener('click', () => show(at, true));
    const swap = button();
    swap.textContent = local('Thay', 'Replace');
    swap.setAttribute('aria-label', local(`Thay ở ${label.textContent}`, `Replace on ${label.textContent}`));
    swap.addEventListener('click', () => void replaceOne(at));
    row.append(go, swap);
    return row;
  }

  function render(): void {
    renderStatus();
    results.show(matches);
  }

  function renderLanguage(): void {
    toggle.textContent = local('Tìm và thay', 'Find and replace');
    toggle.title = 'Ctrl+F';
    find.title.textContent = local('Tìm', 'Find');
    replace.title.textContent = local('Thay bằng', 'Replace with');
    replace.control.placeholder = local('Để trống để xóa', 'Leave empty to delete');
    matchCase.title.textContent = local('Phân biệt hoa thường', 'Match case');
    wholeWord.title.textContent = local('Nguyên từ', 'Whole word');
    scopeTitle.textContent = local('Tìm trong', 'Search in');
    const names = [local('Bản dịch', 'Translations'), local('Chữ gốc', 'Original text'), local('Cả hai', 'Both')];
    for (const [i, option] of scopes.entries()) option.textContent = names[i];
    replaceAll.textContent = local('Thay tất cả', 'Replace all');
    undo.textContent = local('Hoàn tác', 'Undo');
    render();
  }

  function busy(): boolean {
    if (editorState.processing) say(local('Đợi Studio xử lý xong rồi thử lại.', 'Wait for Studio to finish processing, then try again.'));
    return editorState.processing;
  }

  /** Goes to a match on its page. `edit` puts the caret in the line, with the match selected. */
  function show(at: number, edit: boolean): boolean {
    const match = matches[at];
    const line = lines[match?.line];
    if (!line || busy()) return false;
    const open = studioPageOpener(line.page);
    if (!open || !projectLines(scope.value as Scope).some(now => sameLine(line, now))) {
      void refresh();
      return false;
    }
    open();
    const { handle } = line.page;
    if (line.field === 'unplaced') handle.selectUnplacedLine(line.index);
    else {
      handle.selectDialogue(line.index, false);
      if (edit) handle.selectDialogueText(line.field, match.start, match.end);
    }
    current = at;
    renderStatus();
    results.reveal(at);
    return true;
  }

  const historyLabel = () => `Thay thế "${find.control.value}"`;

  async function replaceOne(at: number): Promise<void> {
    const core = await editorCore();
    if (!show(at, false)) return;
    const match = matches[at];
    const line = lines[match.line];
    const [change] = pageJson(core, QualityJsonOp.REPLACE_TEXT, {
      search: search(), lines: [line.text], replacement: replace.control.value, start: match.start,
    });
    if (!change) return;
    line.page.handle.editLines([{ field: line.field, index: line.index, text: change.text }], historyLabel());
    collect(core);
    // The new text can hold the text looked for, so go on behind it.
    const end = match.start + replace.control.value.length;
    const following = matches.findIndex(item => item.line > match.line || (item.line === match.line && item.start >= end));
    current = following;
    render();
    const focus = following < 0 ? find.control : results.reveal(following)?.lastElementChild as HTMLElement | null;
    focus?.focus?.();
  }

  async function replaceEvery(): Promise<void> {
    const core = await editorCore();
    if (busy()) return;
    collect(core);
    const changes = pageJson(core, QualityJsonOp.REPLACE_TEXT, {
      search: search(), lines: lines.map(line => line.text), replacement: replace.control.value,
    });
    if (!changes.length) return;
    const group = editStudioLines(changes.map(({ line, text }) => ({ line: lines[line], text })), historyLabel());
    current = -1;
    lines = projectLines(scope.value as Scope);
    replaced = group;
    const total = matches.length;
    notice = () => `${local('Đã thay', 'Replaced')} ${extent(total, changes)}.`;
    collect(core);
    undo.focus?.();
  }

  async function undoReplacement(): Promise<void> {
    const core = await editorCore();
    if (!replaced || busy()) return;
    const { changed, later } = lines[0].page.handle.undoGroup(replaced);
    forget();
    collect(core);
    notice = () => groupMessage('undo', changed, later);
    renderStatus();
    find.control.focus?.();
  }

  toggle.addEventListener('click', () => {
    if (!panel.hidden) find.control.focus?.();
  });
  const changed = (): void => {
    forget();
    current = -1;
    results.first();
    void refresh();
  };
  find.control.addEventListener('input', changed);
  for (const control of [matchCase.input, wholeWord.input, scope]) control.addEventListener('change', changed);
  replace.control.addEventListener('input', results.render);
  find.control.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    if (replaced) changed();
    if (!matches.length) return;
    const step = event.shiftKey ? -1 : 1;
    show(current < 0 ? (event.shiftKey ? matches.length - 1 : 0) : (current + step + matches.length) % matches.length, false);
  });
  replaceAll.addEventListener('click', () => void replaceEvery());
  undo.addEventListener('click', () => void undoReplacement());
  document.addEventListener('keydown', event => {
    if (event.key.toLowerCase() !== 'f' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
    // Hidden while reading; a dialog has nothing to search here.
    if (!tools.parentElement?.getClientRects().length || document.querySelector('dialog[open]')) return;
    event.preventDefault();
    const field = event.target as HTMLTextAreaElement | null;
    const picked = field?.tagName === 'TEXTAREA' ? field.value.slice(field.selectionStart, field.selectionEnd).trim() : '';
    if (picked && picked.length <= TEXT_LIMIT) {
      find.control.value = picked;
      changed();
    }
    setOpen(true);
    find.control.focus();
    find.control.select();
  });

  onStudioLinesChange(() => {
    if (!panel.hidden) void refresh();
  });
  onUiLanguageChange(renderLanguage);
  renderLanguage();
}
