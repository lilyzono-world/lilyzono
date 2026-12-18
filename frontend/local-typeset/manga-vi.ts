import { LetteringJsonOp } from '../types/wasm-lettering.js';
import { pageJson, requireEditorCore } from './wasm.js';

export function balanceMangaVi(
  text: string,
  lines: string[],
  measure: (s: string) => number,
  available: number,
  rowWidths?: readonly number[],
): string[] {
  return pageJson(
    requireEditorCore(),
    LetteringJsonOp.BALANCE_MANGA_VI,
    { text, lines, available, ...(rowWidths ? { rowWidths } : {}) },
    measure,
  );
}
