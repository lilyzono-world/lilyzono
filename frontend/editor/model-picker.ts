import { getUiLanguage, onUiLanguageChange, t } from '../i18n.js';
import { chatGptModels, hasNativeAgent, requestChatGptSignIn } from '../translation/native-agent.js';
import { byId, maybeById } from '../types/dom.js';
import { type ApiKeyProvider } from '../types/domain.js';
import { onStudioProcessingChange, setTranslationMode } from './form.js';
import { chosenTarget } from './process.js';
import { showTranslatorSettings } from './settings-tabs.js';
import { editorState as state } from './state.js';

interface ModelChoice {
  mode: 'free' | 'api' | 'jvr' | 'local' | 'file';
  /** Left out for the provider that is set up in Settings. */
  provider?: ApiKeyProvider;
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

/** The models of the user's ChatGPT plan, or how to get them. */
function chatGptChoices(): ModelChoice[] {
  const chatGpt = { mode: 'api', provider: 'chatgpt' } as const;
  const models = chatGptModels();
  return models.length ? models.map(({ id, label }) => ({ ...chatGpt, value: id, name: label, note: '' }))
    : [{ ...chatGpt, name: t('agent.signIn', 'Tiếp tục với ChatGPT'), note: t('studio.pickerChatGpt', 'Dùng gói ChatGPT của bạn, không cần key') }];
}

const apiProvider = () => byId<HTMLSelectElement>('api-provider');

function isCurrent(choice: ModelChoice): boolean {
  if (choice.mode !== state.translationMode) return false;
  if (choice.provider && choice.provider !== apiProvider().value) return false;
  return choice.value === undefined ||
    choice.value === byId<HTMLSelectElement>(MODEL_SELECTS[choice.mode as keyof typeof MODEL_SELECTS]).value;
}

function change(id: string, value: string): void {
  const select = byId<HTMLSelectElement>(id);
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Makes this the translator, in Settings as well. */
function chooseTranslator({ mode, provider, value }: Pick<ModelChoice, 'mode' | 'provider' | 'value'>): void {
  if (provider && provider !== apiProvider().value) change('api-provider', provider);
  setTranslationMode(mode);
  if (value !== undefined) change(MODEL_SELECTS[mode as keyof typeof MODEL_SELECTS], value);
}

/** Has ChatGPT translate from now on, into the same language as before. If it does already, the model chosen for that stays. */
export function translateWithChatGpt(model: string): void {
  if (state.translationMode === 'api' && apiProvider().value === 'chatgpt') return;
  const target = chosenTarget(state.translationMode);
  chooseTranslator({ mode: 'api', provider: 'chatgpt', value: model });
  if (byId<HTMLSelectElement>('api-target').value !== target) change('api-target', target);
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
    const provider = apiProvider();
    return [
      ...(hasNativeAgent() ? [['ChatGPT', chatGptChoices()] satisfies [string, ModelChoice[]]] : []),
      [t('studio.pickerOnline', 'Trực tuyến'), [
        { mode: 'free', name: t('dyn.mode.free', 'Google Dịch'), note: t('studio.pickerFree', 'Miễn phí, không cần key') },
      ]],
      ...(provider.value === 'chatgpt' ? []
        : [[`${provider.selectedOptions[0]?.text ?? 'API'} · API Key`, choicesOf('api')] satisfies [string, ModelChoice[]]]),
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
    const signedOut = choice?.provider && choice.value === undefined ? 'ChatGPT' : '';
    current.textContent = custom || signedOut || choice?.name.replace(/\s*\([^)]*\)$/, '') || t('header.config', 'Cấu hình');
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
    if (choice.provider && choice.value === undefined) {
      close(true);
      requestChatGptSignIn();
      return;
    }
    chooseTranslator(choice);
    syncName();
    close(true);
    // These choices are not usable until something else is filled in.
    if (choice.value === CUSTOM_MODEL) openSettings('api-model-custom');
    else if (choice.mode === 'api' && !choice.provider && !byId<HTMLInputElement>('api-key').value) openSettings('api-key');
    else if (choice.mode === 'file') openSettings('translation-text');
  }

  function render(): void {
    const all = groups();
    const plan = all.flatMap(([, choices]) => choices).filter(choice => choice.provider && choice.value !== undefined);
    // The one meant by "ChatGPT" alone.
    const chatGpt = plan.find(isCurrent) ?? plan[0];
    const query = search.value.trim().toLocaleLowerCase(getUiLanguage());
    const sections = all.flatMap(([title, choices]) => {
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
        button.toggleAttribute('data-sign-in', choice.provider !== undefined && choice.value === undefined);
        button.toggleAttribute('data-chat-gpt', choice === chatGpt);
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
  document.addEventListener('chatgptmodelschange', syncName);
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
