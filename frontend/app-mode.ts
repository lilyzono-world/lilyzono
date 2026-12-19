import { trackFeatureUse, trackStudioScreen } from './analytics.js';
import { maybeById } from './types/dom.js';

/** What Studio does with its canvas when Read is switched on or off. */
export interface StudioReading {
  changed(reading: boolean): void;
}

let studioReading = false;
let studio: StudioReading | undefined;

export function connectStudioReading(next: StudioReading): void {
  studio = next;
}

/** Read is pressed: the page alone, or the open-file panel, without the editing panels. */
export function isStudioReading(): boolean {
  return studioReading;
}

export function setStudioReading(reading: boolean, { focusTab = false, track = false }: { focusTab?: boolean; track?: boolean } = {}): void {
  const changed = reading !== studioReading;
  studioReading = reading;
  syncTabs();
  if (focusTab) maybeById(reading ? 'mode-read-tab' : 'mode-edit-tab')?.focus?.();
  if (!changed) return;
  studio?.changed(reading);
  if (track) trackFeatureUse(reading ? 'mode_read' : 'mode_edit');
}

function syncTabs(): void {
  for (const [id, selected] of [['mode-read-tab', studioReading], ['mode-edit-tab', !studioReading]] as const) {
    const tab = maybeById(id);
    if (!tab) continue;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
  }
  document.body?.classList?.toggle?.('is-studio-reading', studioReading);
}

export function setupAppMode(): void {
  setStudioReading(false);
  trackStudioScreen();
  const readTab = maybeById('mode-read-tab');
  const editTab = maybeById('mode-edit-tab');
  readTab?.addEventListener('click', () => setStudioReading(true, { track: true }));
  editTab?.addEventListener('click', () => setStudioReading(false, { track: true }));
  for (const tab of [readTab, editTab]) {
    tab?.addEventListener('keydown', (event: KeyboardEvent) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const reading = event.key === 'Home' || (event.key !== 'End' && !studioReading);
      setStudioReading(reading, { focusTab: true, track: true });
    });
  }
  maybeById('brand-home')?.addEventListener('click', event => {
    event.preventDefault?.();
    setStudioReading(false, { track: true });
  });
}
