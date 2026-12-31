import type { EntryStyle, FontRole, NormalizedBox, TargetLanguage } from './domain.js';

export const LetteringJsonOp = {
  CLASSIFY_RENDER_ENTRIES: 65,
  ENTRY_FONTS: 66,
} as const;

export type LetteringJsonOpCode =
  (typeof LetteringJsonOp)[keyof typeof LetteringJsonOp];

export interface ArcGlyphPlacement {
  dx: number;
  dy: number;
  angle: number;
}

interface RenderEntryMetaInput {
  kind: string;
  manual: boolean;
  roomEdited: boolean;
  hasBalloon: boolean;
  hasShape: boolean;
  hasStyleKeys: boolean;
  fontRole: string | null;
  label: number | null;
  outlinedEffect: boolean;
  ja: string;
  sourceBox: NormalizedBox | null;
}

interface RenderEntryClassificationResult {
  kinds: number[];
  needsDisplayFont: boolean;
}

export interface LetteringJsonContract {
  65: {
    req: {
      entries: RenderEntryMetaInput[];
      width: number;
      height: number;
      family: string;
      defaultFont: string;
      language: TargetLanguage;
      cleanupStrategy?: string;
    };
    res: RenderEntryClassificationResult;
  };
  66: {
    req: {
      entries: Array<{ kind: string; fontRole?: FontRole; style: Pick<EntryStyle, 'font' | 'vertical' | 'leading' | 'italic' | 'uppercase'> }>;
      /** The fonts of the profile, and whether this computer has them. */
      roles: Array<{ role: string; family: string; ready: boolean }>;
      pageFont: string;
      defaultFont: string;
      language: TargetLanguage;
      installedDialogue?: string;
      chosenDialogue?: string;
      /** Open fonts that could not be loaded. */
      unavailable: string[];
    };
    /** Only what differs from the line as it is saved. */
    res: Array<{ fontRole?: FontRole; style: Pick<EntryStyle, 'font' | 'leading' | 'italic' | 'uppercase'> }>;
  };
}

export interface LetteringCoreExports {
  prepare_lettering_f64(len: number): number;
  prepare_lettering_u32(len: number): number;
  lettering_f64_output(): number;
  lettering_u32_output(): number;
  lettering_clamp_spacing(px: number): number;
  lettering_spaced_text_width(glyphWidthSum: number, glyphCount: number, spacing: number): number;
  lettering_aligned_text_start_x(x: number, totalWidth: number, align: number): number;
  lettering_curved_line_anchor_x(x: number, totalWidth: number, align: number): number;
  lettering_is_vertical_rotate_char(codepoint: number): number;
  lettering_sfx_scale(isVi: boolean | number): number;
  lettering_vertical_column_spans(lineCount: number, maxCharsPerCol: number): number;
  lettering_vertical_paint_plan(lineCount: number): number;
  lettering_horizontal_paint_plan(lineCount: number): number;
  lettering_arc_glyph_params(count: number, spacing: number, curve: number): number;
  lettering_layer_canvas_bounds(lineCount: number): number;
  lettering_reduce_glyph_metrics(wordCount: number): number;
  lettering_sfx_select_nominal(entryCount: number, posCount: number): number;
  lettering_sfx_trial_limits(entryCount: number, posCount: number, sfxScale: number): number;
  lettering_sfx_select_trial(entryCount: number, baseCount: number, trialCount: number): number;
}
