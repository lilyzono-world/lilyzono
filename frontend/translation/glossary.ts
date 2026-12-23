import { getUiLanguage, onUiLanguageChange } from '../i18n.js';
import { editorCore, pageJson } from '../core/wasm.js';
import { maybeById } from '../types/dom.js';
import { QualityJsonOp } from '../types/wasm-quality.js';
import { editorState as state } from '../editor/state.js';

const local = (vi: string, en: string) => getUiLanguage() === 'en' ? en : vi;
/** The Rust core reads and stores no more than this (GLOSSARY_MAX_UTF16 in crates/pipeline/src/quality.rs). */
const TEXT_LIMIT = 24_000;
const SHOWN_LINES = 8;

const STORAGE_KEY = 'lilyzono.glossary.presets';

interface SavedGlossary {
  id: string;
  name: string;
  content: string;
  updatedAt: number;
}

/** Lists saved by series name on this device, newest first. Versions before 0.9.3 wrote the same format. */
function savedGlossaries(): SavedGlossary[] {
  try {
    const parsed: unknown = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is SavedGlossary =>
        Boolean(item) && typeof item.id === 'string' && typeof item.name === 'string' && typeof item.content === 'string')
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  } catch {
    return [];
  }
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function findSavedGlossary(series: string): SavedGlossary | undefined {
  return series.trim() ? savedGlossaries().find(item => sameName(item.name, series)) : undefined;
}

export function saveGlossary(series: string, content: string): boolean {
  const saved = savedGlossaries();
  const entry = {
    id: saved.find(item => sameName(item.name, series))?.id ?? crypto.randomUUID(),
    name: series.trim(),
    content,
    updatedAt: Date.now(),
  };
  try {
    globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify([entry, ...saved.filter(item => item.id !== entry.id)]));
    return true;
  } catch {
    return false;
  }
}

interface ReadGlossary {
  /** Name and translation, longest name first. */
  terms: Array<[string, string]>;
  /** One-based lines that are not used. */
  ignored: number[];
}

export async function readGlossary(text: string): Promise<ReadGlossary> {
  if (!text.trim()) return { terms: [], ignored: [] };
  return pageJson(await editorCore(), QualityJsonOp.READ_GLOSSARY, { text });
}

/** The open project's names and terms, one `name → translation` per line, for a translator's instructions. */
export async function glossaryGuide(): Promise<string> {
  const { terms } = await readGlossary(state.glossary);
  return terms.map(pair => pair.join(' → ')).join('\n');
}

let show = (): void => {};

/** Takes the names and terms of a project that was just opened. */
export function setGlossary(text: string): void {
  state.glossary = text;
  show();
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  return el;
}

function button(action: string): HTMLButtonElement {
  const el = element('button', 'btn btn-ghost btn-sm');
  el.type = 'button';
  el.id = action;
  return el;
}

/** Adds "Names and terms" beside "Project quality". `onChange` runs after every edit of the list. */
export function setupGlossary(onChange: () => void): void {
  const tools = maybeById('studio-quality-tools');
  const quality = maybeById('studio-quality-status');
  const bar = quality?.parentElement;
  if (!tools || !quality || !bar || maybeById('studio-names-open')) return;

  const toggle = button('studio-names-open');
  toggle.setAttribute('aria-controls', 'studio-names-panel');
  toggle.setAttribute('aria-expanded', 'false');
  bar.insertBefore(toggle, quality);

  const panel = element('div', 'studio-quality-panel');
  panel.id = 'studio-names-panel';
  panel.hidden = true;
  const help = element('p', 'studio-quality-hint');
  help.id = 'studio-names-help';
  const text = element('textarea');
  text.id = 'studio-names-text';
  text.rows = 6;
  text.maxLength = TEXT_LIMIT;
  text.spellcheck = false;
  text.setAttribute('aria-describedby', help.id);
  const textLabel = element('label', 'studio-quality-series');
  const textTitle = element('span');
  textLabel.append(textTitle, text);
  const status = element('p', 'studio-quality-summary');
  status.id = 'studio-names-status';
  status.setAttribute('role', 'status');

  const series = element('input');
  series.id = 'studio-names-series';
  series.type = 'text';
  series.autocomplete = 'off';
  series.maxLength = 80;
  const names = element('datalist');
  names.id = 'studio-names-saved';
  series.setAttribute('list', names.id);
  const seriesLabel = element('label', 'studio-quality-series');
  const seriesTitle = element('span');
  seriesLabel.append(seriesTitle, series);
  const save = button('studio-names-save');
  const load = button('studio-names-load');
  const actions = element('div', 'studio-quality-actions');
  actions.append(save, load);
  const savedStatus = element('p', 'studio-quality-summary');
  savedStatus.setAttribute('role', 'status');
  panel.append(help, textLabel, status, seriesLabel, names, actions, savedStatus);
  tools.append(panel);

  let found: ReadGlossary = { terms: [], ignored: [] };
  let reading = 0;
  let notice: (() => string) | undefined;

  function listSaved(): void {
    names.replaceChildren(...savedGlossaries().map(item => {
      const option = element('option');
      option.value = item.name;
      return option;
    }));
  }

  function render(): void {
    const count = found.terms.length;
    toggle.textContent = local('Tên và thuật ngữ', 'Names and terms') + (count ? ` (${count})` : '');
    help.textContent = local(
      'Mỗi dòng ghi chữ gốc = cách dịch, tối đa 150 dòng. Dán được hai cột chép từ Excel hoặc Google Trang tính. Các máy dịch dùng danh sách này cho trang đang mở và cho Theo lô. Danh sách được lưu trong tệp LZP.',
      'One original = translation per line, up to 150. Two columns copied from Excel or Google Sheets can be pasted. Every translator uses the list, for the open pages and in Batch. It is saved in the LZP file.');
    textTitle.textContent = local('Danh sách', 'List');
    text.placeholder = '凪 = Nagi\nジョン・スミス = John Smith';
    const lines = found.ignored.slice(0, SHOWN_LINES).join(', ') + (found.ignored.length > SHOWN_LINES ? '…' : '');
    status.dataset.tone = lines ? 'warning' : '';
    status.textContent = lines
      ? local(`Chưa dùng dòng ${lines}. Mỗi dòng cần một chữ gốc và một cách dịch, chỉ gồm chữ, số, dấu cách, dấu chấm, dấu nháy hoặc gạch nối. Một chữ gốc chỉ có một cách dịch.`,
        `Not used: line ${lines}. A line needs one original and one translation, made of letters, digits, spaces, periods, apostrophes or hyphens. One original has one translation.`)
      : count ? local(`Đang dùng ${count} mục.`, `${count} in use.`) : '';
    seriesTitle.textContent = local('Bộ truyện', 'Series');
    series.placeholder = local('Nhập tên bộ truyện', 'Type a series name');
    save.textContent = local('Lưu cho bộ này', 'Save for this series');
    load.textContent = local('Lấy danh sách đã lưu', 'Add the saved list');
    savedStatus.textContent = notice?.() ?? '';
  }

  async function read(): Promise<void> {
    const turn = ++reading;
    const next = await readGlossary(state.glossary);
    if (turn !== reading) return;
    found = next;
    render();
  }

  function edit(value: string): void {
    state.glossary = value;
    void read();
    onChange();
  }

  show = () => {
    text.value = state.glossary;
    void read();
  };

  toggle.addEventListener('click', () => {
    panel.hidden = !panel.hidden;
    toggle.setAttribute('aria-expanded', String(!panel.hidden));
    if (!panel.hidden) listSaved();
  });
  text.addEventListener('input', () => edit(text.value));
  save.addEventListener('click', () => {
    const name = series.value.trim();
    if (!name) notice = () => local('Nhập tên bộ truyện để lưu.', 'Enter a series name to save the list.');
    else if (saveGlossary(name, text.value)) {
      notice = () => local(`Đã lưu danh sách của “${name}” trên thiết bị này.`, `Saved the list for “${name}” on this device.`);
      listSaved();
    } else notice = () => local('Không lưu được danh sách trên thiết bị này.', 'The list could not be saved on this device.');
    render();
  });
  load.addEventListener('click', () => {
    const name = series.value.trim();
    const saved = findSavedGlossary(name);
    if (!saved) notice = () => local(`Chưa có danh sách nào được lưu cho “${name}”.`, `No list is saved for “${name}”.`);
    else {
      // Add to the open project's list instead of replacing what was typed.
      const has = new Set(text.value.split('\n').map(line => line.trim()));
      const added = saved.content.split(/\r?\n/).filter(line => line.trim() && !has.has(line.trim()));
      const next = [...(text.value.trim() ? [text.value.trimEnd()] : []), ...added].join('\n');
      if (next.length > TEXT_LIMIT) {
        notice = () => local('Hai danh sách gộp lại quá dài. Hãy bớt dòng rồi thử lại.', 'The two lists are too long together. Remove some lines and try again.');
      } else {
        if (added.length) {
          text.value = next;
          edit(next);
        }
        notice = () => local(`Đã thêm ${added.length} dòng từ “${name}”.`, `Added ${added.length} line(s) from “${name}”.`);
      }
    }
    render();
  });
  onUiLanguageChange(render);
  render();
  show();
}
