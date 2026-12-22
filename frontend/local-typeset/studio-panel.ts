import { getUiLanguage } from '../i18n.js';
import { maybeById } from '../types/dom.js';

const local = (vi: string, en: string) => getUiLanguage() === 'en' ? en : vi;
const ROW_WINDOW = 24;

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  return el;
}

export function button(id = '', className = 'btn btn-ghost btn-sm'): HTMLButtonElement {
  const el = element('button', className);
  el.type = 'button';
  if (id) el.id = id;
  return el;
}

/** A control with its name beside it. */
export function labelled<T extends HTMLInputElement | HTMLSelectElement>(control: T, id: string) {
  const label = element('label', 'studio-find-field');
  const title = element('span');
  control.id = id;
  label.append(title, control);
  return { label, title, control };
}

export function textInput(limit: number): HTMLInputElement {
  const input = element('input');
  input.type = 'text';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.maxLength = limit;
  return input;
}

/** Adds a button beside "Project quality" and the panel it opens. Nothing where Studio has no such row, or has the panel already. */
export function addStudioPanel(name: string, onOpen: () => void) {
  const tools = maybeById('studio-quality-tools');
  const quality = maybeById('studio-quality-status');
  const bar = quality?.parentElement;
  if (!tools || !quality || !bar || maybeById(`studio-${name}-open`)) return;
  const toggle = button(`studio-${name}-open`);
  toggle.setAttribute('aria-controls', `studio-${name}-panel`);
  toggle.setAttribute('aria-expanded', 'false');
  bar.insertBefore(toggle, quality);
  const panel = element('div', 'studio-quality-panel studio-lines-panel');
  panel.id = `studio-${name}-panel`;
  panel.hidden = true;
  tools.append(panel);

  function setOpen(open: boolean): void {
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) onOpen();
  }
  toggle.addEventListener('click', () => setOpen(Boolean(panel.hidden)));
  panel.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing) return;
    event.stopPropagation();
    setOpen(false);
    toggle.focus?.();
  });
  return { tools, toggle, panel, setOpen };
}

/** A list of lines from all open pages, a window at a time. */
export function resultList<T>(id: string, row: (item: T, at: number) => HTMLLIElement) {
  const list = element('ol', 'studio-quality-list');
  list.id = id;
  const pager = element('div', 'studio-quality-actions');
  const previous = button();
  const next = button();
  const range = element('span');
  range.setAttribute('aria-live', 'polite');
  pager.append(previous, range, next);
  let items: readonly T[] = [];
  let offset = 0;

  function render(): void {
    // The rows are made anew when a page changes; the keyboard stays where it was.
    const rows = Array.from(list.children, li => Array.from(li.children));
    const held = rows.findIndex(controls => controls.includes(document.activeElement as Element));
    const control = rows[held]?.indexOf(document.activeElement as Element);
    list.replaceChildren(...items.slice(offset, offset + ROW_WINDOW).map((item, i) => row(item, offset + i)));
    if (control !== undefined) (list.children[held]?.children[control] as HTMLElement | undefined)?.focus();
    pager.hidden = items.length <= ROW_WINDOW;
    previous.disabled = offset === 0;
    next.disabled = offset + ROW_WINDOW >= items.length;
    previous.textContent = local('Trước', 'Previous');
    next.textContent = local('Sau', 'Next');
    range.textContent = `${offset + 1}–${Math.min(offset + ROW_WINDOW, items.length)} / ${items.length}`;
  }
  previous.addEventListener('click', () => { offset -= ROW_WINDOW; render(); if (previous.disabled) next.focus?.(); });
  next.addEventListener('click', () => { offset += ROW_WINDOW; render(); if (next.disabled) previous.focus?.(); });

  return {
    list,
    pager,
    render,
    show(found: readonly T[]): void {
      items = found;
      if (offset >= items.length) offset = 0;
      render();
    },
    first(): void {
      offset = 0;
    },
    /** Shows the window that holds an item, and returns its row. */
    reveal(at: number): Element | undefined {
      offset = Math.floor(at / ROW_WINDOW) * ROW_WINDOW;
      render();
      const shown = list.children[at - offset];
      shown?.scrollIntoView?.({ block: 'nearest' });
      return shown;
    },
  };
}
