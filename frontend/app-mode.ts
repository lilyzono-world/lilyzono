import { trackAppScreen, trackFeatureUse } from './analytics.js';
import { maybeById } from './types/dom.js';

export type AppMode = 'read' | 'edit';

/** What the Studio tells the mode switch, so that Read can show the open pages. */
export interface StudioReading {
  hasPages(): boolean;
  changed(reading: boolean): void;
}

let currentMode: AppMode = 'read';
let studioReading = false;
let studio: StudioReading | undefined;

export function connectStudioReading(next: StudioReading): void {
  studio = next;
}

/** Read is pressed in Studio: the page alone, or the open-file panel, without the editing panels. */
export function isStudioReading(): boolean {
  return studioReading;
}

export function setStudioReading(reading: boolean, { focusTab = false, track = false }: { focusTab?: boolean; track?: boolean } = {}): void {
  const next = reading && currentMode === 'edit';
  const changed = next !== studioReading;
  studioReading = next;
  syncModeDom(currentMode);
  if (focusTab) maybeById(next ? 'mode-read-tab' : 'mode-edit-tab')?.focus?.();
  if (!changed) return;
  studio?.changed(next);
  if (track) trackFeatureUse(next ? 'mode_read' : 'mode_edit');
}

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
  const reading = mode === 'read' || studioReading;
  if (readTab) {
    readTab.setAttribute('aria-selected', String(reading));
    readTab.tabIndex = reading ? 0 : -1;
  }
  if (editTab) {
    editTab.setAttribute('aria-selected', String(!reading));
    editTab.tabIndex = reading ? -1 : 0;
  }
  if (readerView) readerView.hidden = mode !== 'read';
  if (workspace) workspace.hidden = mode !== 'edit';
  const body = (typeof document !== 'undefined' ? document.body : null) as
    | (HTMLElement & { dataset?: Record<string, string> })
    | null;
  if (body?.dataset) body.dataset.appMode = mode;
  else body?.setAttribute?.('data-app-mode', mode);
  body?.classList?.toggle?.('is-studio-reading', studioReading);
}

export function setAppMode(mode: AppMode, { focusTab = false, track = false }: { focusTab?: boolean; track?: boolean } = {}): void {
  if (studioReading) setStudioReading(false);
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
  const initial: AppMode = studioLink() || /^#(?:workspace|edit)/.test(locationHash()) ? 'edit' : 'read';
  setAppMode(initial);
  window.addEventListener?.('hashchange', () => {
    if (studioLink()) setAppMode('edit');
  });

  const readTab = maybeById('mode-read-tab');
  const editTab = maybeById('mode-edit-tab');
  const choose = (mode: AppMode, focusTab = false): void => {
    // The library, opened from the logo, has Read selected too. Read there goes back to the open pages.
    const leaveLibrary = currentMode === 'read' && mode === 'read' && studio?.hasPages() && maybeById('chapter-reader')?.hidden !== false;
    if (leaveLibrary) setAppMode('edit');
    if (currentMode === 'edit') {
      setStudioReading(mode === 'read', { focusTab, track: true });
    } else {
      setAppMode(mode, { focusTab, track: true });
    }
  };
  readTab?.addEventListener('click', () => choose('read'));
  editTab?.addEventListener('click', () => choose('edit'));

  for (const tab of [readTab, editTab]) {
    tab?.addEventListener('keydown', (event: KeyboardEvent) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next: AppMode =
        event.key === 'Home'
          ? 'read'
          : event.key === 'End'
            ? 'edit'
            : currentMode === 'read' || studioReading
              ? 'edit'
              : 'read';
      choose(next, true);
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
