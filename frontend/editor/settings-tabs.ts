import { onUiLanguageChange, t } from '../i18n.js';
import { byId } from '../types/dom.js';
import { editorState as state, type TranslationMode } from './state.js';

function translationModeLabel(mode: TranslationMode): string {
  switch (mode) {
    case 'free': return t('studio.tabFree', 'Google Dịch');
    case 'api': return byId<HTMLSelectElement>('api-provider').value === 'chatgpt' ? 'ChatGPT' : t('studio.tabApi', 'API Key');
    case 'jvr': return t('studio.tabJvr', 'JVR');
    case 'local': return t('studio.tabLocal', 'Index / Hy-MT3');
    case 'file': return t('studio.pickerFile', 'Dùng bản dịch có sẵn');
  }
}

/** Opens the translator setup in the Settings panel. */
export function showTranslatorSettings(): void {
  byId('dock-settings').click();
  byId('settings-api-tab').click();
}

/** Settings has two tabs: the API key and text removal. */
export function setupSettingsTabs(): void {
  const tabs = [byId('settings-api-tab'), byId('settings-cleanup-tab')];
  const panels = [byId('settings-api-panel'), byId('workspace-settings')];

  function open(index: number): void {
    tabs.forEach((tab, i) => {
      tab.tabIndex = i === index ? 0 : -1;
      tab.setAttribute('aria-selected', String(i === index));
      panels[i].hidden = i !== index;
    });
  }

  // A translator that runs on this device, or a script file, has its own setup in place of the key.
  function syncLabel(): void {
    tabs[0].textContent = translationModeLabel(state.translationMode === 'free' ? 'api' : state.translationMode);
  }

  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => open(i));
    tab.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : 1 - i;
      open(next);
      tabs[next].focus();
    });
  });
  document.addEventListener('translationmodechange', syncLabel);
  byId('api-provider').addEventListener('change', syncLabel);
  onUiLanguageChange(syncLabel);
  syncLabel();
}
