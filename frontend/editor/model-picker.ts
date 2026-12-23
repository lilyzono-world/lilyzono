import { getUiLanguage, onUiLanguageChange, t } from '../i18n.js';
import { byId, maybeById } from '../types/dom.js';
import { onStudioProcessingChange, setTranslationMode } from './form.js';
import { showTranslatorSettings } from './settings-tabs.js';
import { editorState as state } from './state.js';

interface ModelChoice {
  mode: 'free' | 'api' | 'jvr' | 'local' | 'file';
  /** Value in the mode's model select; modes with a single translator have none. */
  value?: string;
  name: string;
  note: string;
}

const MODEL_SELECTS = { api: 'api-model', jvr: 'jvr-model', local: 'local-model' } as const;
const CUSTOM_MODEL = '__custom__';

/** Option labels read "name · size and languages": the name is the choice, the rest explains it. */
function choicesOf(mode: keyof typeof MODEL_SELECTS): ModelChoice[] {
  return Array.from(byId<HTMLSelectElement>(MODEL_SELECTS[mode]).options, option => {
    const [name, ...note] = option.text.split(' · ');
    return { mode, value: option.value, name: name.trim(), note: note.join(' · ') };
  });
}

function isCurrent(choice: ModelChoice): boolean {
  if (choice.mode !== state.translationMode) return false;
  return choice.value === undefined ||
    choice.value === byId<HTMLSelectElement>(MODEL_SELECTS[choice.mode as keyof typeof MODEL_SELECTS]).value;
}

/** The Studio header's list of translators. The settings tab stays the one place that stores the choice. */
export function setupModelPicker(): void {
  const root = maybeById('model-picker');
  if (!root) return;
  const toggle = byId<HTMLButtonElement>('model-picker-toggle');
  const current = byId('model-picker-name');
  const panel = byId('model-picker-panel');
  const search = byId<HTMLInputElement>('model-picker-search');
  const list = byId('model-picker-list');
  const empty = byId('model-picker-empty');

  function groups(): Array<[string, ModelChoice[]]> {
    const provider = byId<HTMLSelectElement>('api-provider').selectedOptions[0]?.text ?? 'API';
    return [
      [t('studio.pickerOnline', 'Trực tuyến'), [
        { mode: 'free', name: t('dyn.mode.free', 'Google Dịch'), note: t('studio.pickerFree', 'Miễn phí, không cần key') },
      ]],
      [`${provider} · API Key`, choicesOf('api')],
      ['JVR', choicesOf('jvr')],
      [t('studio.onDeviceBadge', 'Trên máy'), choicesOf('local')],
      [t('studio.pickerOther', 'Khác'), [
        { mode: 'file', name: t('studio.pickerFile', 'Dùng bản dịch có sẵn'), note: 'TXT, DOCX, XLSX' },
      ]],
    ];
  }

  function syncName(): void {
    const choice = groups().flatMap(([, choices]) => choices).find(isCurrent);
    const custom = choice?.value === CUSTOM_MODEL ? byId<HTMLInputElement>('api-model-custom').value.trim() : '';
    // "(recommended)" helps in the list, not once it is chosen.
    current.textContent = custom || choice?.name.replace(/\s*\([^)]*\)$/, '') || t('header.config', 'Cấu hình');
    // LilyDive reads the list also while it is closed.
    if (panel.hidden) render();
  }

  function close(restoreFocus = false): void {
    if (panel.hidden) return;
    panel.hidden = true;
    search.value = '';
    // While it was open the list was left as it was, also when a choice was made in it.
    render();
    toggle.setAttribute('aria-expanded', 'false');
    if (restoreFocus) toggle.focus();
  }

  function openSettings(fieldId: string): void {
    showTranslatorSettings();
    const target = byId(fieldId);
    target.scrollIntoView({ block: 'center' });
    target.focus();
  }

  function choose(choice: ModelChoice): void {
    setTranslationMode(choice.mode);
    if (choice.value !== undefined) {
      const select = byId<HTMLSelectElement>(MODEL_SELECTS[choice.mode as keyof typeof MODEL_SELECTS]);
      select.value = choice.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    syncName();
    close(true);
    // These choices are not usable until something else is filled in.
    if (choice.value === CUSTOM_MODEL) openSettings('api-model-custom');
    else if (choice.mode === 'api' && !byId<HTMLInputElement>('api-key').value) openSettings('api-key');
    else if (choice.mode === 'file') openSettings('translation-text');
  }

  function render(): void {
    const query = search.value.trim().toLocaleLowerCase(getUiLanguage());
    const sections = groups().flatMap(([title, choices]) => {
      const found = choices.filter(choice =>
        `${title} ${choice.name} ${choice.note}`.toLocaleLowerCase(getUiLanguage()).includes(query));
      if (!found.length) return [];
      const section = document.createElement('section');
      const heading = document.createElement('h3');
      heading.textContent = title;
      section.append(heading, ...found.map(choice => {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.translator = choice.value ?? choice.mode;
        button.setAttribute('aria-pressed', String(isCurrent(choice)));
        const name = document.createElement('span');
        name.textContent = choice.name;
        button.append(name);
        if (choice.note) {
          const note = document.createElement('small');
          note.textContent = choice.note;
          button.append(note);
        }
        button.addEventListener('click', () => choose(choice));
        return button;
      }));
      return [section];
    });
    list.replaceChildren(...sections);
    empty.hidden = sections.length > 0;
  }

  toggle.addEventListener('click', () => {
    if (!panel.hidden) { close(); return; }
    search.value = '';
    render();
    panel.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    search.focus({ preventScroll: true });
    const chosen = list.querySelector<HTMLElement>('[aria-pressed="true"]');
    list.scrollTop = chosen ? chosen.offsetTop - list.clientHeight / 2 : 0;
  });
  byId('model-picker-back').addEventListener('click', () => close(true));
  byId('model-picker-settings').addEventListener('click', () => {
    close();
    byId('dock-settings').click();
    byId('dock-settings').focus();
  });
  search.addEventListener('input', render);
  root.addEventListener('keydown', event => {
    if (panel.hidden) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    const buttons = Array.from(list.querySelectorAll<HTMLButtonElement>('button'));
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Enter' && event.target === search) {
      event.preventDefault();
      if (search.value.trim()) buttons[0]?.click();
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && buttons.length) {
      event.preventDefault();
      const next = at + (event.key === 'ArrowDown' ? 1 : -1);
      if (next < 0) search.focus();
      else buttons[Math.min(next, buttons.length - 1)].focus();
    }
  });
  document.addEventListener('pointerdown', event => {
    if (!root.contains(event.target as Node)) close();
  });
  document.addEventListener('translationmodechange', syncName);
  // Settings keep several selects in step; read the result once they have all run.
  document.addEventListener('change', () => queueMicrotask(syncName));
  new MutationObserver(syncName).observe(byId('api-model'), { childList: true });
  onStudioProcessingChange(() => {
    toggle.disabled = state.processing;
    if (state.processing) close();
  });
  onUiLanguageChange(() => { close(); syncName(); });
  syncName();
}
