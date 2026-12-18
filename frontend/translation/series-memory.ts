import { editorCore, loadedEditorCore, pageJson, requireEditorCore } from '../local-typeset/wasm.js';
import { type TargetLanguage } from '../types/domain.js';
import { TranslationJsonOp } from '../types/wasm-translation.js';
import {
  emptySeriesMemory,
  getActiveSeries,
  getSeriesMemory,
  listSeriesNames,
  normalizeSeriesName,
  onSeriesMemoryChange,
  resetSeriesMemory,
  saveSeriesMemory,
  SERIES_REGISTERS,
  setActiveSeries,
  type SeriesMemory,
  type SeriesRegister,
} from './memory-store.js';

export { getActiveSeries, seriesGuide, setActiveSeries } from './memory-store.js';
export { translateWithSeriesAi } from './memory-translation.js';

type Copy = readonly [vi: string, en: string];
type Surface = 'reader' | 'studio' | 'chapter';
type Notice = 'saved' | 'reset' | 'invalid' | 'storage' | '';

const REGISTERS: Record<SeriesRegister, Copy> = {
  natural: ['Tự nhiên', 'Natural'],
  literal: ['Sát nghĩa', 'Literal'],
  historical: ['Cổ trang', 'Historical'],
  school: ['Học đường', 'School'],
  xianxia: ['Tu tiên', 'Xianxia'],
};

const STATUS: Record<Exclude<Notice, ''>, Copy> = {
  saved: ['Đã lưu và bật bộ nhớ cho ngôn ngữ này.', 'Memory saved and enabled for this language.'],
  reset: ['Đã xóa bộ nhớ và bộ đệm của ngôn ngữ này.', 'Memory and cached translations cleared for this language.'],
  invalid: ['Hãy nhập đúng định dạng ghi bên dưới mỗi ô. Chưa lưu thay đổi.', 'Use the formats shown under the fields. Changes were not saved.'],
  storage: ['Không thể cập nhật lưu trữ của trình duyệt. Thay đổi chỉ áp dụng trong tab này.', 'Browser storage could not be updated. Changes apply only in this tab.'],
};

function copy([vi, en]: Copy): string {
  return document.documentElement?.lang === 'en' ? en : vi;
}

function mount(anchor: HTMLElement, surface: Surface): void {
  const prefix = `${surface}-series-memory`;
  const tracking = `${surface}_series`;
  if (typeof anchor.after !== 'function' || document.getElementById(prefix)) return;

  const localized: Array<[HTMLElement, Copy]> = [];
  function label<T extends HTMLElement>(element: T, text: Copy): T {
    localized.push([element, text]);
    return element;
  }
  function field(control: HTMLElement, text: Copy, hint?: Copy): HTMLLabelElement {
    const wrapper = document.createElement('label');
    wrapper.className = 'series-memory-field';
    wrapper.append(label(document.createElement('span'), text), control);
    if (hint) wrapper.append(label(document.createElement('small'), hint));
    return wrapper;
  }
  function button(kind: 'save' | 'reset', text: Copy): HTMLButtonElement {
    const element = label(document.createElement('button'), text);
    element.type = 'button';
    element.className = `btn btn-sm ${kind === 'save' ? 'btn-secondary' : 'btn-ghost'}`;
    element.id = `${prefix}-${kind}`;
    element.setAttribute('data-ga-button', `${tracking}_${kind}`);
    return element;
  }
  function option(text: Copy, value: string): HTMLOptionElement {
    const element = label(document.createElement('option'), text);
    element.value = value;
    return element;
  }
  function textArea(kind: string): HTMLTextAreaElement {
    const element = document.createElement('textarea');
    element.id = `${prefix}-${kind}`;
    element.rows = 3;
    element.maxLength = 8_000;
    return element;
  }

  const pane = document.createElement('details');
  pane.id = prefix;
  pane.className = 'inline-details series-memory';
  const summary = label(document.createElement('summary'), ['Bộ nhớ theo bộ truyện', 'Series memory']);
  summary.setAttribute('data-ga-button', `${tracking}_toggle`);
  const body = document.createElement('div');
  body.className = 'series-memory-body';
  const privacy = label(document.createElement('p'), [
    'Không cần đăng nhập. Bộ nhớ nằm trong trình duyệt. Khi bạn bấm dịch bằng API, chỉ nhà cung cấp API đang chọn nhận ghi chú phù hợp với bộ và ngôn ngữ đó. AI cục bộ xử lý ghi chú trên máy.',
    'No sign-in. Memory stays in this browser. When you translate with an API, only your selected provider receives the notes for that series and language. On-device AI processes them locally.',
  ]);
  const limits = label(document.createElement('p'), [
    'Google Dịch không dùng bộ nhớ nhân vật hay văn phong. Thay thế từ vẫn dùng sổ tay thường. Với AI cục bộ, Index và JVR hỗ trợ bộ nhớ; Hy-MT3 → Việt không áp dụng ngữ cảnh tiếng Việt vào bước dịch qua tiếng Anh.',
    'Google Translate does not use character memory or register. Term substitutions still use the standard glossary. Index and JVR support this memory; Hy-MT3 → Vietnamese cannot apply Vietnamese context in its English translation step.',
  ]);
  privacy.className = limits.className = 'series-memory-note';

  const selectors = document.createElement('div');
  selectors.className = 'series-memory-grid';
  const name = document.createElement('input');
  name.id = `${prefix}-name`;
  name.type = 'text';
  name.maxLength = 120;
  name.autocomplete = 'off';
  const names = document.createElement('datalist');
  names.id = `${prefix}-names`;
  name.setAttribute('list', names.id);
  const target = document.createElement('select');
  target.id = `${prefix}-target`;
  target.append(option(['Tiếng Việt', 'Vietnamese'], 'vi'), option(['Tiếng Anh', 'English'], 'en'));
  const initialTarget = document.getElementById(surface === 'studio' ? 'api-target' : 'raw-target') as HTMLSelectElement | null;
  target.value = initialTarget?.value === 'en' ? 'en' : 'vi';
  selectors.append(
    field(name, ['Tên bộ truyện', 'Series name']), names,
    field(target, ['Ngôn ngữ bản dịch', 'Translation language']),
  );

  const fields = document.createElement('fieldset');
  fields.className = 'series-memory-body series-memory-fields';
  const register = document.createElement('select');
  register.id = `${prefix}-register`;
  register.append(...SERIES_REGISTERS.map(value => option(REGISTERS[value], value)));
  const characters = textArea('characters');
  const relations = textArea('relations');
  const terms = textArea('terms');
  const learning = document.createElement('input');
  learning.type = 'checkbox';
  learning.id = `${prefix}-learn`;
  const persist = document.createElement('input');
  persist.type = 'checkbox';
  persist.id = `${prefix}-persist`;
  const learningField = field(learning, ['Thêm tên và thuật ngữ mới từ bản dịch API', 'Learn new names and terms from API translations']);
  const persistField = field(persist, ['Giữ bộ nhớ sau khi đóng tab', 'Keep memory after closing the tab']);
  learningField.classList.add('series-memory-check');
  persistField.classList.add('series-memory-check');
  const actions = document.createElement('div');
  actions.className = 'series-memory-actions';
  const save = button('save', ['Lưu và bật', 'Save & enable']);
  const reset = button('reset', ['Xóa và tắt', 'Reset & disable']);
  actions.append(save, reset);
  fields.append(
    field(register, ['Văn phong', 'Register']),
    field(characters, ['Nhân vật', 'Characters'], ['Tên | mô tả (tối đa 24 dòng)', 'Name | description (up to 24 lines)']),
    field(relations, ['Quan hệ xưng hô', 'Forms of address'], [
      'Người nói | người nghe | tự xưng | gọi | ghi chú (tối đa 36 dòng)',
      'Speaker | listener | self | address | note (up to 36 lines)',
    ]),
    field(terms, ['Thuật ngữ', 'Terminology'], ['Từ gốc | bản dịch (tối đa 40 dòng)', 'Source | translation (up to 40 lines)']),
    learningField, persistField, actions,
  );
  const status = document.createElement('p');
  status.id = `${prefix}-status`;
  status.className = 'series-memory-note';
  status.setAttribute('role', 'status');
  body.append(privacy, limits, selectors, fields, status);
  pane.append(summary, body);
  if (surface === 'chapter') anchor.append(pane);
  else anchor.after(pane);

  let active = '';
  let draft = false;
  let notice: Notice = '';
  let loadFailed = false;
  const language = (): TargetLanguage => target.value === 'en' ? 'en' : 'vi';
  const announce = (): void => {
    if ((active || name.value.trim()) && !loadedEditorCore()) {
      status.textContent = copy(loadFailed
        ? ['Chưa tải được lõi xử lý. Hãy kiểm tra mạng rồi chọn lại ngôn ngữ để thử lại.', 'The processing core did not load. Check the connection, then choose the language again to retry.']
        : ['Đang mở bộ nhớ…', 'Opening memory…']);
      return;
    }
    const saved = active && loadedEditorCore() ? getSeriesMemory(active, language()) : null;
    status.textContent = notice ? copy(STATUS[notice])
      : !active ? copy(['Nhập tên bộ truyện để bắt đầu.', 'Enter the series name to begin.'])
        : saved?.storageError ? copy(STATUS.storage)
          : saved ? (saved.persistent
            ? copy(['Đang bật · đã lưu trên trình duyệt', 'Enabled · saved in this browser'])
            : copy(['Đang bật · chỉ trong tab này', 'Enabled · this tab only']))
            : copy(['Đang tắt cho bộ và ngôn ngữ này.', 'Off for this series and language.']);
  };
  const render = (): void => {
    if (active !== getActiveSeries()) {
      active = getActiveSeries();
      name.value = active;
      draft = false;
      notice = '';
    }
    // Saved notes can be read only with the core; keep the form closed until then.
    if ((active || name.value.trim()) && !loadedEditorCore()) {
      loadFailed = false;
      fields.disabled = true;
      announce();
      void editorCore().then(render, () => {
        loadFailed = true;
        announce();
      });
      return;
    }
    const saved = active && loadedEditorCore() ? getSeriesMemory(active, language()) : null;
    fields.disabled = !active;
    reset.disabled = !saved;
    if (!draft) {
      const memory = saved?.memory ?? emptySeriesMemory();
      register.value = memory.register;
      learning.checked = memory.learnFromApi;
      persist.checked = saved?.persistent ?? false;
      const formatted = memory.characters.length || memory.relations.length || memory.terms.length
        ? pageJson(requireEditorCore(), TranslationJsonOp.SERIES_MEMORY_FIELDS, {
            kind: 'format',
            characters: memory.characters,
            relations: memory.relations,
            terms: memory.terms,
          })
        : { charactersText: '', relationsText: '', termsText: '' };
      characters.value = formatted.charactersText ?? '';
      relations.value = formatted.relationsText ?? '';
      terms.value = formatted.termsText ?? '';
    }
    names.replaceChildren(...(loadedEditorCore() ? listSeriesNames() : []).map(value => {
      const element = document.createElement('option');
      element.value = value;
      return element;
    }));
    announce();
  };
  const chooseSeries = (): void => {
    if (!loadedEditorCore()) {
      if (!name.value.trim()) return;
      loadFailed = false;
      fields.disabled = true;
      announce();
      void editorCore().then(() => {
        setActiveSeries(name.value);
        name.value = getActiveSeries();
      }, () => {
        loadFailed = true;
        announce();
      });
      return;
    }
    setActiveSeries(name.value);
    name.value = getActiveSeries();
  };
  name.addEventListener('change', chooseSeries);
  name.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    chooseSeries();
  });
  target.addEventListener('change', () => {
    draft = false;
    notice = '';
    render();
  });
  for (const control of [register, characters, relations, terms, learning, persist]) {
    control.addEventListener('input', () => {
      draft = true;
      notice = '';
      announce();
    });
  }
  save.addEventListener('click', () => {
    if (!active || normalizeSeriesName(name.value) !== active) return;
    const parsed = pageJson(requireEditorCore(), TranslationJsonOp.SERIES_MEMORY_FIELDS, {
      kind: 'parse',
      register: register.value,
      learnFromApi: learning.checked,
      charactersText: characters.value,
      relationsText: relations.value,
      termsText: terms.value,
    });
    if (!parsed.valid || !parsed.fields) {
      notice = 'invalid';
      announce();
      return;
    }
    const memory: SeriesMemory = parsed.fields as unknown as SeriesMemory;
    draft = false;
    notice = saveSeriesMemory(active, language(), memory, persist.checked) ? 'saved' : 'storage';
    announce();
  });
  reset.addEventListener('click', () => {
    if (!getSeriesMemory(active, language())) return;
    if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(copy([
      'Xóa bộ nhớ và bộ đệm của bộ truyện cho ngôn ngữ này?',
      'Clear this series’ memory and cached translations for this language?',
    ]))) return;
    draft = false;
    notice = resetSeriesMemory(active, language()) ? 'reset' : 'storage';
    announce();
  });

  const translateLabels = (): void => {
    for (const [element, text] of localized) element.textContent = copy(text);
    announce();
  };
  onSeriesMemoryChange(render);
  // The locale controller updates <html lang> before emitting this event.
  if (typeof window !== 'undefined') window.addEventListener?.('lilyzono:langchange', translateLabels);
  translateLabels();
  render();
}

/** Mount only where the existing Reader/Studio glossary is available. */
export function setupSeriesMemory(): void {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function' || typeof document.getElementById !== 'function') return;
  const reader = document.getElementById('raw-reader-options');
  const studio = document.getElementById('glossary-presets-bar');
  if (reader) mount(reader, 'reader');
  if (studio) mount(studio, 'studio');
  const chapter = document.getElementById('chapter-reader-extras');
  if (chapter) mount(chapter, 'chapter');
}
