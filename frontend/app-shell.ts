import { t } from './i18n.js';
import { maybeById } from './types/dom.js';

/**
 * Lilyzono Desktop (the Windows app) opens Studio with `?shell=desktop`.
 * theme.js marks `<html data-shell="desktop">` before first paint; this module
 * adds the few DOM pieces the app layout needs. Browsers never get the flag,
 * so the web layout is unchanged.
 */
export function isDesktopShell(): boolean {
  return typeof document !== 'undefined' && document.documentElement?.dataset?.shell === 'desktop';
}

export function setupAppShell(): void {
  if (!isDesktopShell()) return;
  setupScopeSwitch();
  labelToolShortcuts();
  mirrorDocumentTitle();
}

/** The app window shows the open chapter and page, e.g. "Chuyến tàu cuối / Trang 03". */
function mirrorDocumentTitle(): void {
  const source = maybeById('desk-document-title');
  if (!source) return;
  const sync = (): void => {
    const name = source.textContent?.trim() ?? '';
    document.title = name ? `${name} · Lilyzono` : 'Lilyzono';
  };
  sync();
  new MutationObserver(sync).observe(source, { childList: true, characterData: true, subtree: true });
}

/** Replaces the "Tất cả" toggle with an explicit "Trang này | Tất cả trang" choice. */
function setupScopeSwitch(): void {
  const toggle = maybeById<HTMLButtonElement>('process-all-pages');
  if (!toggle || maybeById('app-scope-switch')) return;
  const group = document.createElement('div');
  group.id = 'app-scope-switch';
  group.className = 'app-scope-switch';
  group.setAttribute('role', 'radiogroup');
  const make = (all: boolean): HTMLButtonElement => {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('role', 'radio');
    button.dataset.scope = all ? 'all' : 'page';
    button.addEventListener('click', () => {
      if ((toggle.getAttribute('aria-pressed') === 'true') !== all) toggle.click();
    });
    group.append(button);
    return button;
  };
  const page = make(false);
  const all = make(true);
  const sync = (): void => {
    const pressed = toggle.getAttribute('aria-pressed') === 'true';
    page.setAttribute('aria-checked', String(!pressed));
    all.setAttribute('aria-checked', String(pressed));
    page.disabled = all.disabled = toggle.disabled;
  };
  const label = (): void => {
    group.setAttribute('aria-label', t('appShell.scopeAria', 'Phạm vi xử lý'));
    page.textContent = t('appShell.scopePage', 'Trang này');
    all.textContent = t('appShell.scopeAll', 'Tất cả trang');
  };
  label();
  sync();
  toggle.after(group);
  new MutationObserver(sync).observe(toggle, { attributes: true, attributeFilter: ['aria-pressed', 'disabled'] });
  window.addEventListener('lilyzono:langchange', label);
}

/** Shows each tool's single-key shortcut, read from its tooltip, as a small badge. */
function labelToolShortcuts(): void {
  for (const button of document.querySelectorAll<HTMLButtonElement>('#canvas-toolrail [data-page-tool]')) {
    const key = /\(([A-Z])\b/.exec(button.title)?.[1];
    if (key) button.dataset.key = key;
  }
}
