import { type EditorCoreExports } from '../types/wasm.js';
import { LetteringJsonOp } from '../types/wasm-lettering.js';
import { pageJson, requireEditorCore } from './wasm.js';

/** Gap indices (between word i and i + 1) that fall inside a known Vietnamese pair. */
export function compoundGaps(text: string, core: EditorCoreExports = requireEditorCore()): number[] {
  return pageJson(core, LetteringJsonOp.COMPOUND_GAPS, { text });
}

/** Ask the fitter to keep pairs together in automatic Vietnamese lettering. */
export function withCompoundGaps<T extends { translation: string; style?: { mangaVi?: boolean } }>(
  entries: readonly T[],
  core: EditorCoreExports = requireEditorCore(),
): Array<T & { joins?: number[] }> {
  return entries.map(entry => {
    if (!entry.style?.mangaVi) return entry;
    const joins = compoundGaps(entry.translation, core);
    return joins.length ? { ...entry, joins } : entry;
  });
}
