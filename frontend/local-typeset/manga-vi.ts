import { PageJsonOp } from '../types/wasm.js';
import { pageJson, requireEditorCore } from './wasm.js';

export function balanceMangaVi(
  text: string,
  lines: string[],
  measure: (s: string) => number,
  available: number,
  rowWidths?: readonly number[],
): string[] {
  const result = pageJson(
    requireEditorCore(),
    PageJsonOp.BALANCE_MANGA_VI,
    { text, lines, available, ...(rowWidths ? { rowWidths: [...rowWidths] } : {}) },
    s => measure(s),
  );
  return result.length === lines.length && result.every((line, i) => line === lines[i]) ? lines : result;
}
