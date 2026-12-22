import { getWorkbenchSelection } from '../editor/workbench.js';
import { getUiLanguage } from '../i18n.js';
import { maybeById } from '../types/dom.js';
import type { LineEdit, LineField } from './dialogue-inspector.js';
import { getPageEditor, type PageEditorHandle } from './session.js';

const local = (vi: string, en: string) => getUiLanguage() === 'en' ? en : vi;

/** A page open in Studio. `handle` is missing while only its image is open. */
export interface StudioPage {
  pageIndex: number;
  file: File;
  container?: HTMLElement;
  article?: HTMLElement;
  handle?: PageEditorHandle;
}

export function studioPages(files: readonly File[]): StudioPage[] {
  const pages = files.map((file, pageIndex): StudioPage => ({ pageIndex, file }));
  const container = maybeById('local-typeset-results');
  for (const article of Array.from(container?.children ?? []) as HTMLElement[]) {
    const handle = getPageEditor(article);
    if (!handle) continue;
    const slot = pages[handle.index];
    if (slot?.file === handle.file) Object.assign(slot, { article, container, handle });
  }
  return pages;
}

/** What shows this page and its lines, or nothing when the page was closed or made again since it was listed. */
export function studioPageOpener(page: StudioPage): (() => void) | undefined {
  const selection = getWorkbenchSelection();
  if (!selection) return;
  const { files } = selection;
  const index = files[page.pageIndex] === page.file ? page.pageIndex : files.indexOf(page.file);
  const thumbnail = maybeById('file-list')?.querySelectorAll?.<HTMLButtonElement>('.page-select')?.[index];
  if (index < 0 || (!thumbnail && selection.index !== index)) return;
  if (page.handle && (!page.article || page.article.parentElement !== page.container)) return;
  return () => {
    thumbnail?.click();
    if (!page.handle) {
      thumbnail?.focus?.();
      return;
    }
    const editTab = maybeById('dock-edit');
    if (editTab && !editTab.hidden) editTab.click();
  };
}

/** One line of an open page. */
export interface StudioLine {
  page: StudioPage & { handle: PageEditorHandle };
  field: LineField;
  index: number;
  text: string;
}

export const sameLine = (a: StudioLine, b: StudioLine | undefined): boolean =>
  a.page.handle === b?.page.handle && a.field === b.field && a.index === b.index && a.text === b.text;

/** “Page 2 · Line 3” */
export function lineName({ page: { pageIndex }, field, index }: StudioLine): string {
  const page = local(`Trang ${pageIndex + 1}`, `Page ${pageIndex + 1}`);
  if (field === 'unplaced') return page + local(` · Câu chưa gán ${index + 1}`, ` · Unplaced line ${index + 1}`);
  return page + local(` · Dòng ${index + 1}`, ` · Line ${index + 1}`) + (field === 'ja' ? local(' · Chữ gốc', ' · Original') : '');
}

export const pageCount = (lines: readonly StudioLine[]): number => new Set(lines.map(line => line.page.handle)).size;

/** Changes lines of several pages as one step and returns its group. */
export function editStudioLines(edits: ReadonlyArray<{ line: StudioLine; text: string }>, label: string): string {
  const pages = new Map<PageEditorHandle, LineEdit[]>();
  for (const { line: { page, field, index }, text } of edits) {
    pages.set(page.handle, [...pages.get(page.handle) ?? [], { field, index, text }]);
  }
  // The page on screen gets the step even if nothing changed on it, so that Undo there takes this one back.
  const selection = getWorkbenchSelection();
  const shown = selection && studioPages(selection.files)[selection.index]?.handle;
  if (shown && !pages.has(shown)) pages.set(shown, []);
  const group = crypto.randomUUID();
  for (const [handle, own] of pages) handle.editLines(own, label, group);
  return group;
}

/** Calls `update` a moment after lines were typed, undone or translated again, or pages were added or removed. */
export function onStudioLinesChange(update: () => void): void {
  let waiting: ReturnType<typeof setTimeout> | undefined;
  const wait = (): void => {
    clearTimeout(waiting);
    waiting = setTimeout(update, 120);
  };
  const results = maybeById('local-typeset-results');
  results?.addEventListener('lilyzono:page-dialogue', wait);
  if (typeof MutationObserver !== 'undefined') {
    const observer = new MutationObserver(wait);
    for (const pages of [results, maybeById('file-list')]) if (pages) observer.observe(pages, { childList: true });
  }
}
