import type { EditorCoreExports, LayoutResult, PageJsonContract } from '../types/wasm.js';
import { PageJsonOp } from '../types/wasm.js';
import { balanceMangaVi } from '../local-typeset/manga-vi.js';
import { withCompoundGaps } from '../local-typeset/vi-compounds.js';
import { editorCore, pageJson } from '../local-typeset/wasm.js';

type LayoutInput = PageJsonContract[2]['req'];
type Measure = (text: string, size: number, index: number) => number;

/** Low-level layout for callers supplying their own text metrics and renderer. */
export async function layout(input: LayoutInput, measure: Measure): Promise<LayoutResult> {
  return fitLayout(await editorCore(), input, measure);
}

export function fitLayout(core: EditorCoreExports, input: LayoutInput, measure: Measure): LayoutResult {
  const res = pageJson(core, PageJsonOp.LAYOUT,
    input.language === 'vi' ? { ...input, entries: withCompoundGaps(input.entries, core) } : input, measure);
  for (const [layerIndex, pos] of res.positions.entries()) {
    const region = input.entries[pos.index];
    const st = region.style;
    // A curved balloon needs the fitter's exact band limits, not its bounding box.
    const rectangular = !input.balloonContours?.[pos.index] && !region.balloon && !region.polygon;
    if (input.language === 'vi' && st?.mangaVi && !st.vertical && !st.curve && !st.rotate &&
        pos.align === 'center' && (pos.rowWidths || rectangular) &&
        (!region.shape || region.shape === 'block') && pos.lines.length > 1) {
      const width = (line: string) => measure(line, pos.size, pos.index);
      pos.lines = balanceMangaVi(region.translation, pos.lines, width, pos.box.width, pos.rowWidths);
      const layer = res.layers[layerIndex];
      if (layer) layer.text.text = pos.lines.join('\n');
    }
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
