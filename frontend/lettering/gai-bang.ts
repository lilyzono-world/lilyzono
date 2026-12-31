import { require2d } from '../types/dom.js';
import { type DialogueEntry } from '../types/domain.js';
import { PageJsonOp } from '../types/wasm.js';
import { uploadPixels } from '../core/imaging.js';
import { pageJson } from '../core/wasm.js';
import { readyDialogueFont } from './preset-fonts.js';

/** Fonts by role, and white letters on black, for a page translated automatically. */
export function applyGaiBang(image: Blob, entries: DialogueEntry[]): Promise<DialogueEntry[]> {
  return applyProfile(image, entries, false);
}

/** White letters on black alone, for lines the user types; their fonts are left as they are. */
export function applyInk(image: Blob, entries: DialogueEntry[]): Promise<DialogueEntry[]> {
  return applyProfile(image, entries, true);
}

async function applyProfile(image: Blob, entries: DialogueEntry[], inkOnly: boolean): Promise<DialogueEntry[]> {
  if (!entries.length) return entries;
  const raw = await createImageBitmap(image);
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 1000 / Math.max(raw.width, raw.height));
  canvas.width = Math.max(1, Math.round(raw.width * scale));
  canvas.height = Math.max(1, Math.round(raw.height * scale));
  const context = require2d(canvas, { willReadFrequently: true });
  try {
    context.drawImage(raw, 0, 0, canvas.width, canvas.height);
  } finally {
    raw.close();
  }
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  // Nothing may come between handing the pixels over and using them.
  const dialogueFont = inkOnly ? undefined : await readyDialogueFont();
  const core = await uploadPixels(data);
  const styled: DialogueEntry[] = pageJson(core, PageJsonOp.FONT_PROFILE_APPLY, {
    width: canvas.width,
    height: canvas.height,
    inkOnly,
    dialogueFont,
    entries: entries.map(({ layoutMask: _mask, ...entry }) => entry),
  });
  // PNG masks are binary resources, not JSON. Keep them across the font-only pass.
  return styled.map((entry, index) => ({ ...entry, ...(entries[index]?.layoutMask ? { layoutMask: entries[index].layoutMask } : {}) }));
}
