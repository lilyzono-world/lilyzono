import { trackAppScreen, trackFeatureUse } from './analytics.js';
import { maybeById } from './types/dom.js';

export type AppMode = 'read' | 'edit';

let currentMode: AppMode = 'read';

export function getAppMode(): AppMode {
  return currentMode;
}

export function trackVisibleAppScreen(): void {
  if (currentMode === 'edit') trackAppScreen('studio');
  else trackAppScreen(maybeById('chapter-reader')?.hidden === false ? 'reader' : 'library');
}

function syncModeDom(mode: AppMode): void {
  const readTab = maybeById('mode-read-tab');
  const editTab = maybeById('mode-edit-tab');
  const readerView = maybeById('reader-view');
  const workspace = maybeById('workspace');
  if (readTab) {
    readTab.setAttribute('aria-selected', String(mode === 'read'));
    readTab.tabIndex = mode === 'read' ? 0 : -1;
  }
  if (editTab) {
    editTab.setAttribute('aria-selected', String(mode === 'edit'));
    editTab.tabIndex = mode === 'edit' ? 0 : -1;
  }
  if (readerView) readerView.hidden = mode !== 'read';
  if (workspace) workspace.hidden = mode !== 'edit';
  const body = (typeof document !== 'undefined' ? document.body : null) as
    | (HTMLElement & { dataset?: Record<string, string> })
    | null;
  if (body?.dataset) body.dataset.appMode = mode;
  else body?.setAttribute?.('data-app-mode', mode);
}

export function setAppMode(mode: AppMode, { focusTab = false, track = false }: { focusTab?: boolean; track?: boolean } = {}): void {
  const changed = currentMode !== mode;
  currentMode = mode;
  syncModeDom(mode);
  trackVisibleAppScreen();
  if (focusTab) {
    maybeById(mode === 'read' ? 'mode-read-tab' : 'mode-edit-tab')?.focus?.();
  }
  if (changed && track) {
    trackFeatureUse(mode === 'read' ? 'mode_read' : 'mode_edit');
  }
}

export function studioLink(): 'studio' | 'demo' | undefined {
  const hash = locationHash();
  if (hash === '#studio-demo') return 'demo';
  if (hash === '#studio') return 'studio';
  return undefined;
}

function locationHash(): string {
  const loc = (typeof window !== 'undefined' ? window.location : undefined) ?? globalThis.location;
  return typeof loc?.hash === 'string' ? loc.hash : loc?.href?.match(/#.*$/)?.[0] ?? '';
}

export function setupAppMode(): void {
  const initial: AppMode = studioLink() || /^#(?:photoshop=|workspace|edit)/.test(locationHash()) ? 'edit' : 'read';
  setAppMode(initial);
  window.addEventListener?.('hashchange', () => {
    if (studioLink()) setAppMode('edit');
  });

  const readTab = maybeById('mode-read-tab');
  const editTab = maybeById('mode-edit-tab');
  readTab?.addEventListener('click', () => setAppMode('read', { track: true }));
  editTab?.addEventListener('click', () => setAppMode('edit', { track: true }));

  for (const tab of [readTab, editTab]) {
    tab?.addEventListener('keydown', (event: KeyboardEvent) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next: AppMode =
        event.key === 'Home'
          ? 'read'
          : event.key === 'End'
            ? 'edit'
            : currentMode === 'read'
              ? 'edit'
              : 'read';
      setAppMode(next, { focusTab: true, track: true });
    });
  }

  maybeById('brand-home')?.addEventListener('click', event => {
    event.preventDefault?.();
    maybeById('reader-view')?.classList.toggle('is-reading', false);
    const reader = maybeById('chapter-reader');
    if (reader) reader.hidden = true;
    setAppMode('read', { track: true });
  });
}
