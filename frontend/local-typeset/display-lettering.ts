import type { DialogueEntry } from '../types/domain.js';
import { wasmU8 } from '../types/wasm.js';
import { requireEditorCore } from './wasm.js';

export const DISPLAY_FONT = '000 ObelixPro TB';
export const DISPLAY_POSTSCRIPT = '000ObelixProTB';

let encoder: TextEncoder | undefined;

export function isDisplayLettering(entry: DialogueEntry, width: number, height: number): boolean {
  if (
    entry.balloon ||
    entry.manual ||
    entry.roomEdited ||
    entry.shape ||
    (entry.style && Object.keys(entry.style).length) ||
    (entry.fontRole != null && entry.fontRole !== 'normal' && entry.fontRole !== 'sfx')
  ) {
    return false;
  }
  const box = entry.layoutSource ?? entry.source;
  if (!box) return false;
  const core = requireEditorCore();
  const ja = entry.ja ?? '';
  let jaLen = 0;
  if (ja) {
    const bytes = (encoder ??= new TextEncoder()).encode(ja);
    jaLen = bytes.length;
    wasmU8(core, core.prepare_studio_text(jaLen), jaLen).set(bytes);
  }
  const forceSfx =
    entry.kind === 'free_text' ||
    entry.label === 1 ||
    entry.outlinedEffect === true ||
    entry.fontRole === 'sfx';
  return Boolean(
    core.studio_is_display_lettering(box.left, box.top, box.right, box.bottom, width, height, jaLen, forceSfx),
  );
}
