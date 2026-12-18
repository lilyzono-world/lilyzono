import type { EditorCoreExports, LayoutResult, PageJsonContract } from '../types/wasm.js';
import { PageJsonOp } from '../types/wasm.js';
import { editorCore, pageJson } from '../local-typeset/wasm.js';

type LayoutInput = PageJsonContract[2]['req'];
type Measure = (text: string, size: number, index: number) => number;

/** Low-level layout for callers supplying their own text metrics and renderer. */
export async function layout(input: LayoutInput, measure: Measure): Promise<LayoutResult> {
  return fitLayout(await editorCore(), input, measure);
}

export function fitLayout(core: EditorCoreExports, input: LayoutInput, measure: Measure): LayoutResult {
  const res = pageJson(core, PageJsonOp.LAYOUT, input, measure);
  for (const pos of res.positions) {
    const st = input.entries[pos.index].style;
    if (st?.rotate) pos.rotate = st.rotate;
    if (st?.shadow) pos.shadow = true;
    if (st?.vertical) pos.vertical = true;
    if (Array.isArray(st?.fillEnd) && st.fillEnd.length >= 3) pos.fillEnd = st.fillEnd;
    if (typeof st?.curve === 'number' && Number.isFinite(st.curve) && Math.abs(st.curve) >= 2) {
      pos.curve = st.curve;
    }
    if (typeof st?.letterSpacing === 'number' && Number.isFinite(st.letterSpacing) && st.letterSpacing !== 0) {
      pos.letterSpacing = st.letterSpacing;
    }
  }
  return res;
}
