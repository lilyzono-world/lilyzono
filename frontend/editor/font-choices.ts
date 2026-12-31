import { onUiLanguageChange, t, tf } from '../i18n.js';
import { setStatus } from '../status.js';
import { byId, maybeById } from '../types/dom.js';
import {
  chosenDialogueFont, installedDialogueFont, listAvailableFonts, preparePresetFonts, setDialogueFont,
} from '../lettering/preset-fonts.js';

/** An option for every font Studio has, written in that font. */
export function fontOptions(): HTMLOptionElement[] {
  const labels = {
    custom: t('dyn.fonts.custom', 'Đã nạp'),
    preset: 'Gái Băng',
    builtin: t('dyn.fonts.builtin', 'Có sẵn'),
    system: t('dyn.fonts.system', 'Font trên máy'),
  };
  return listAvailableFonts().map(({ family, category }) => {
    const option = new Option(`${family} · ${labels[category]}`, family);
    if (option.style) option.style.fontFamily = `"${family.replace(/["\\\r\n]/g, '')}", sans-serif`;
    return option;
  });
}

/** Opens Settings at the default font. */
export function showDefaultFont(): void {
  byId('dock-settings').click();
  const select = byId('dialogue-font');
  select.scrollIntoView({ block: 'nearest' });
  select.focus();
}

export function setupDefaultFont(): void {
  const select = maybeById<HTMLSelectElement>('dialogue-font');
  if (!select) return;
  const fill = (): void => {
    const installed = installedDialogueFont();
    select.replaceChildren(
      new Option(installed ? tf('dyn.inspector.fontAuto', 'Tự động: {font}', { font: installed }) : t('studio.defaultFontAuto', 'Tự động'), ''),
      ...fontOptions(),
    );
    select.value = chosenDialogueFont() ?? '';
  };
  select.addEventListener('change', () => {
    setDialogueFont(select.value);
    setStatus(select.value
      ? tf('studio.defaultFontSet', 'Font thoại mặc định: {font}.', { font: select.value })
      : t('studio.defaultFontReset', 'Font thoại mặc định: tự động.'));
  });
  document.addEventListener('lilyzono:preset-fonts', fill);
  onUiLanguageChange(fill);
  fill();
  // The fonts the user added, and whether WildWords is here, are known only after this.
  setTimeout(() => void preparePresetFonts().catch(() => undefined), 1500);
}
