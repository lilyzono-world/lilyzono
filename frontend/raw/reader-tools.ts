import type { PageEditorHandle } from '../local-typeset/session.js';
import type { RawBox } from '../types/domain.js';
import { bubbleImageRect, bubblePoint } from './bubble-geometry.js';
import { loadedReaderCore } from './reader-wasm.js';
import { readerText } from './smart-reader.js';

interface ReaderLayer {
  editor: PageEditorHandle;
  original: HTMLImageElement;
}

// Only images registered by the local Reader can be used to address a hidden
// original. The rendered image supplies coordinates, never OCR pixels.
const layers = new WeakMap<HTMLImageElement, ReaderLayer>();
export const readerLayer = (image: HTMLImageElement): ReaderLayer | undefined => layers.get(image);

export function dialogueAt(image: HTMLImageElement, x: number, y: number): boolean {
  const editor = layers.get(image)?.editor;
  if (!editor || editor.tool || editor.viewMode !== 'rendered' || !loadedReaderCore()) return false;
  const rect = bubbleImageRect(image);
  const point = rect && bubblePoint(rect, x, y);
  return Boolean(point && editor.dialogueEntries.some(({ room }) => point.x >= room.left && point.x <= room.right &&
    point.y >= room.top && point.y <= room.bottom));
}

// Route touch and an approved region result through the very same hit test and
// inline inspector as a real double click (including expanded lettering rooms).
export function openReaderDialogue(image: HTMLImageElement, x: number, y: number): boolean {
  if (typeof MouseEvent !== 'function' || !dialogueAt(image, x, y)) return false;
  const event = new MouseEvent('dblclick', { clientX: x, clientY: y, bubbles: true, cancelable: true });
  image.dispatchEvent(event);
  return event.defaultPrevented;
}

function containsCenter(region: RawBox, box: RawBox): boolean {
  const x = (box.left + box.right) / 2, y = (box.top + box.bottom) / 2;
  return region.left <= x && x <= region.right && region.top <= y && y <= region.bottom;
}

export function regionEdit(image: HTMLImageElement, box: RawBox): ((text: string) => boolean) | undefined {
  const editor = layers.get(image)?.editor;
  if (!editor || editor.tool || editor.viewMode !== 'rendered' || !loadedReaderCore()) return;
  const entries = editor.dialogueEntries;
  const matches = entries.filter(({ room, source }) => containsCenter(box, source) || containsCenter(source, box) ||
    containsCenter(box, room) || containsCenter(room, box));
  if (matches.length !== 1) return;
  const entry = matches[0];
  const index = entries.indexOf(entry);
  return text => {
    // Never replace an intervening manual edit, or guess among overlapping rooms.
    if (!text.trim() || !image.isConnected || editor.dialogueEntries[index] !== entry) return false;
    const rect = bubbleImageRect(image);
    if (!rect || !openReaderDialogue(image, rect.left + rect.width * (entry.room.left + entry.room.right) / 2,
      rect.top + rect.height * (entry.room.top + entry.room.bottom) / 2) || editor.selectedDialogue !== index) return false;
    const field = image.parentElement?.querySelector<HTMLTextAreaElement>('.inline-bubble-editor:not([hidden]) textarea');
    if (!field) return false;
    field.value = text;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  };
}

// Keep the existing popover inside the visible (possibly cropped or zoomed)
// rectangle. Moving the editor out of its frame would break its event handlers.
function positionInline(frame: HTMLElement, view: HTMLElement, event: MouseEvent): void {
  const popover = frame.querySelector<HTMLElement>('.inline-bubble-editor:not([hidden])');
  if (!popover) return;
  const rect = frame.getBoundingClientRect(), area = view.getBoundingClientRect();
  const left = Math.max(0, rect.left, area.left), right = Math.min(window.innerWidth, rect.right, area.right);
  const top = Math.max(0, rect.top, area.top), bottom = Math.min(window.innerHeight, rect.bottom, area.bottom);
  const width = Math.max(1, Math.min(310, right - left - 8));
  popover.style.setProperty('--reader-edit-width', `${width}px`);
  popover.style.setProperty('--reader-edit-height', `${Math.max(1, bottom - top - 8)}px`);
  const x = Math.max(left + 4, Math.min(right - width - 4, event.clientX - width / 2));
  const h = popover.offsetHeight;
  const y = event.clientY + 16 + h < bottom ? event.clientY + 16 : Math.max(top + 4, event.clientY - h - 16);
  popover.style.setProperty('--reader-edit-left', `${x - rect.left}px`);
  popover.style.setProperty('--reader-edit-top', `${Math.min(bottom - h - 4, y) - rect.top}px`);
  popover.querySelector('textarea')?.setAttribute('aria-label', readerText('Sửa lời thoại', 'Edit dialogue'));
}

export function bindReaderEditor(editor: PageEditorHandle, original: HTMLImageElement, view: HTMLElement): void {
  const { image } = editor;
  const frame = image.parentElement;
  if (!frame?.classList?.contains?.('lettering-frame')) return;
  layers.set(image, { editor, original });
  image.setAttribute('data-reader-lettering', '');
  // A read-mode tap must not enable room dragging (which also intercepts swipes
  // and arrow keys). Do not interfere with the explicit full inspector or tools.
  frame.addEventListener('pointerdown', event => {
    if (event.target !== image || editor.tool || !editor.inspector.hidden) return;
    frame.querySelector<HTMLButtonElement>('.inline-bubble-editor:not([hidden]) .inline-bubble-done')?.click();
    event.stopPropagation();
  }, true);
  const divider = frame.querySelector<HTMLElement>('.split-compare-divider');
  for (const type of ['touchstart', 'touchend', 'click', 'dblclick', 'keydown'] as const) {
    divider?.addEventListener(type, event => {
      if (event.type !== 'keydown' || event.defaultPrevented || (event as KeyboardEvent).key.startsWith('Arrow')) event.stopPropagation();
    });
  }
  // The room editor only accepts dblclick when enabled or showing guides. Make
  // it eligible for this event alone without enabling drag or changing tools.
  let temporaryGuides = false;
  frame.addEventListener('dblclick', event => {
    if (event.target !== image || editor.tool || editor.viewMode !== 'rendered' || editor.boxesVisible) return;
    temporaryGuides = true;
    editor.setBoxesVisible(true);
  }, true);
  frame.addEventListener('dblclick', event => {
    if (temporaryGuides) {
      temporaryGuides = false;
      editor.setBoxesVisible(false);
    }
    if (event.defaultPrevented) positionInline(frame, view, event);
  });
  frame.addEventListener('keydown', event => {
    if (event.target !== frame || event.defaultPrevented || event.key !== 'Enter' || editor.tool) return;
    const entry = editor.dialogueEntries[editor.selectedDialogue] ?? editor.dialogueEntries[0];
    const rect = entry && bubbleImageRect(image);
    if (rect && openReaderDialogue(image, rect.left + (entry.room.left + entry.room.right) * rect.width / 2,
      rect.top + (entry.room.top + entry.room.bottom) * rect.height / 2)) event.preventDefault();
  });
}
